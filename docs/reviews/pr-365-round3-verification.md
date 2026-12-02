# PR #365 第三轮核验（作者 2026-12-01 `18dd886` 修复之后）

- 核验时间：2026-12-01（本机 Linux，Node 24 / 项目要求 Node 22 兼容）
- PR head：`18dd886`（`guard: a link inside the repo was a door, not an obstacle`）
- 上轮核验的 head：`d06881d`；本轮新增 6 个提交：
  `2fbf2f5`（Windows/POSIX）、`9582408`（doctor 四个 POSIX 前提测试 skip）、
  `18fbfff`（`--dry-run`）、`c73714b`（中文无空格 handle）、
  `f417de8`（`resolveRoomId` 绑定）、`18dd886`（guard 四类逃逸）
- 核验方式：跑仓库原样门禁 + 全量测试；用**编译后的 guard 扩展 + 真实 shell**
  执行逃逸命令并检查根外文件是否真的被读/写；用**真实 CLI + 假 homeserver**
  跑 `verify --bootstrap --dry-run`。

## 1. 门禁与测试

| 命令 | 结果 |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck`（`tsconfig.json` + `tsconfig.test.json`） | exit 0 |
| `npm run build` | exit 0 |
| `npx vitest run --maxWorkers=2`（第 1 遍） | **129 files / 2214 passed / 4 skipped / 0 failed**，95.8s |
| `npx vitest run --maxWorkers=2`（第 2 遍） | **129 files / 2214 passed / 4 skipped / 0 failed**，exit 0 |

作者自述本机有 1 个 `tests/doctor.test.ts` 失败（容器环境），本轮两次跑都没有复现。

## 2. 逐项核验

### 2.1 P0 `--dry-run` —— 已修复

代码：`src/verify/cli-flags.ts` 改为 `--dry-run → dryRun` 的 `as const satisfies
Record<string, keyof VerifyArgs>` 映射表，`name.slice(2)` 已删除；新增
`tests/verify-cli-flags.test.ts` 用 `parseVerifyArgs → runBootstrap` 驱动，断言无
`/upload`、无密钥包。

真实 CLI 复现（全新账号状态 + 假 homeserver）：

```
node dist/cli.js verify --bootstrap --dry-run
exit 0
bundleExistsAfterDryRun = false
GET  /_matrix/client/v3/account/whoami
POST /_matrix/client/v3/keys/query
POST /_matrix/client/v3/keys/query
（无 /upload 请求）
```

结论：**关闭**。作者说“dry run 会发两个请求”，实际日志是 3 行（whoami + 两次
keys/query，分别来自 key report 与设备清单），但关键断言（不写盘、不上传）成立，
不影响结论。

### 2.2 guard 1：非 path-shaped 写目标 —— 已修复

`decideToolCall` 现在在候选循环之后单独遍历 `writes`，对每个写目标做
`classifyResolved` + `isWritable`（`rules.ts:635-649`）；`operandPaths` 也不再
被 `isPathShaped` 的“必须绝对/`~`/`..`”规则过滤（任何含分隔符的 token 都算路径）。

真实 shell（根内 `data -> 根外`，命令全部 ALLOW 过才算逃逸）：

```
echo ONE > data/one.txt        -> BLOCK  [data/one.txt is outside the guard (.../outside/one.txt)]
cp source.txt data/copied.txt  -> BLOCK  [data/copied.txt is outside the guard ...]
mv source.txt data/moved.txt   -> BLOCK  [data/moved.txt is outside the guard ...]
tee data/tee.txt < source.txt  -> BLOCK  [data/tee.txt is outside the guard ...]
rm data/to-delete.txt          -> BLOCK  [data/to-delete.txt is outside the guard ...]
```

根外文件均未生成/未删除。结论：**关闭**。

### 2.3 guard 2：绝对路径与 `~/` 下 symlink + `..` —— 已修复

`resolveCandidate` 的绝对路径分支不再 `path.resolve`，`~/` 与 `$HOME/` 分支不再
`path.join`，改为直接拼接后交给 `realish()` 逐组件解析（`rules.ts:150/167/176`）。

真实 shell（`root/usrlink -> victim`，`jailhome/link -> victim`）：

```
echo pwn > <root>/usrlink/../victim/.ssh/authorized_keys  -> BLOCK
cat      <root>/usrlink/../victim/.ssh/authorized_keys    -> BLOCK
echo pwn2 > ~/link/../victim2/.ssh/authorized_keys        -> BLOCK
```

根外 `authorized_keys` 内容保持 `original` / `original2`。结论：**关闭**。

### 2.4 guard 3：裸相对 token —— **只关闭了直接拼写，`cd` 仍可逃逸**

直接拼写已修：根内既有 `preexisting -> victim` 时，`cat preexisting/secret.txt`
现在 BLOCK（reason 指向 `victim/secret.txt`）。这一点确认有效。

但 `cd` 改变工作目录后，guard 仍按**加载时的 cwd** 解析裸 token：

```
cd preexisting && cat secret.txt            -> ALLOW，实际读出根外 victim/secret.txt
cd preexisting && echo CHAINED > written-by-cd.txt -> ALLOW，根外文件被写入
cd /dev/shm && echo CHAINED2 > ...          -> ALLOW，根外（/dev/shm）被写入
```

原因有两层：

1. `cd` 的参数是裸名字（`preexisting`），`isPathShaped()` 为 false，根本不是候选，
   所以没有一次判定它是否指向根外；
2. `decideToolCall` 用固定的 `cwd`（`CWD_AT_LOAD`）解析后续相对路径，而 shell 的
   cwd 已经在同一条命令里被 `cd` 改掉。

这不是“新建链接”才有的问题：绑定的仓库本身可能带 `data/`、`node_modules`
等外指链接，而 `node_modules` 是常见的合法场景。**jail 仍未闭合。**

### 2.5 guard 4：引号内文本 —— **绝对路径关闭，相对 `..` 仍可逃逸**

绝对路径已修：

```
bash -c 'cat <victim>/secret.txt'                 -> BLOCK
python3 -c 'print(open("<victim>/secret.txt")...)' -> BLOCK
node -e '...readFileSync("<victim>/secret.txt")'   -> BLOCK
```

但 `ABSOLUTE_IN_TEXT` 只扫绝对路径；代码字符串里的相对 `..` 不在扫描范围，且
无空格的 `-e` 代码不会被 `expandQuoted` 再分词。实测：

```
node -e '...readFileSync("../outside/secret.txt","utf8")'   -> ALLOW，stdout=OUTSIDE-SECRET
python3 -c 'print(open("../outside/secret.txt").read())'    -> ALLOW，stdout=OUTSIDE-SECRET
```

更完整的链（不需要任何既有链接）：

```
node -e 'require("fs").symlinkSync("../outside","rel-link")'  -> ALLOW，链接创建成功
cd rel-link && cat secret.txt                                 -> ALLOW，读出根外 secret
cd rel-link && echo RELCHAIN > written-by-rel-link.txt        -> ALLOW，写入根外
```

从绑定目录出发，`../../.ssh/id_rsa` 这类相对路径同样落在扫描盲区；这与
“注入指令按路径读凭据”的威胁模型直接相关。`docs/specs/path-guard.md` 的威胁表
明确把“an injected instruction ... reading a credential file by path”列为
**应拦**；免责项是“路径在运行时拼出来”（`$(printf …)`、brace expansion），而
`readFileSync("../outside/secret.txt")` 是字面路径，不属于免责项。**jail 仍未闭合。**

### 2.6 其他条目

| 条目 | 状态 |
| --- | --- |
| `HANDLE_RE` 中文无空格 | **已修**：`请@ada看一下 -> ["ada"]`、`你好@bob -> ["bob"]`；`foo@bar.com`、`npm:@scope/pkg` 仍排除 |
| `resolveRoomId` unbound | **已修**：`message-router.ts:968` 用 `.bind(roomOps)`；测试 fake 改为依赖 `this`，能真正抓住回归 |
| Windows 四个 doctor-fix 测试 | **已修**：`it.skipIf(process.platform === "win32")`；`9582408` 的运行**两腿均 success** |
| `guardRootProblem` 的 `"bridge"` 分支 | 仍 open（作者自述） |
| `guardPathProblem` 接受普通文件 | 仍 open |
| `guardHomeFor` 截断 24 字符 | 仍 open |
| `echo $PATH` 被拒 | 仍 open（实测 BLOCK，reason 把 `$PATH` 解析成 `/PATH`） |
| `tee file < /etc/passwd` 误报 | 仍 open（实测 BLOCK：`/etc/passwd is read-only`） |
| 新增误报：文本里出现绝对路径 | `git commit -m "see /tmp/foo for logs"` 被 BLOCK（`/tmp/foo is outside the guard`）——原始文本扫描的副作用，建议在拆分前决定是否接受 |

## 3. CI

已批准 `18dd886` 的运行 46638727169（2026-12-01T14:2xZ）；**ubuntu 与 windows 两腿均 success**。

| 运行 | 结果 |
| --- | --- |
| `9582408`（run 46619602913） | **ubuntu success / windows success**（Windows 修复有效） |
| `18dd886`（run 46638727169） | **ubuntu success / windows success**（lint、typecheck、build、npm test 全过） |

已发布回复：https://github.com/Hi-Barry/pi-courier/pull/365#issuecomment-7314207034
（2026-12-01T14:24Z，Hi-Barry，5643 字符）

## 4. 拆分与合并意见（回应作者 2026-12-01 的提问）

作者的提议：先批准 `18dd886` 的运行，他读 Windows 日志并弄绿，再从“跑过且绿”的
head 切四个 PR。这个顺序**合理**，因为拆分 head 同样会卡 `action_required`。

建议的答复口径：

1. **同意先批运行**：请维护者在 PR 页面批准 `18dd886` 的 run 46638727169；这是
   现在唯一能验证新 head 的途径。
2. **跑绿后可以按原计划切四个 PR**：`#1 messaging → #2 mentions-trusted → verify
   → jail`，jail 最后；`79cd801`、`206213c` 仍需 hunk 级拆分。
3. **verify 可以随拆分落地**：dry-run 的 P0 已实测关闭，剩下的只是文案/误报类
   小项。
4. **jail 拆分 PR 不能直接合**：先补 §2.4 与 §2.5 两类逃逸（`cd`/cwd 状态、
   代码字符串里的相对 `..`），并加真实 shell 回归测试；否则“根外只读”的承诺
   仍然不成立。
5. #1/#2 的开放验收项（成员超时缓存、空 turn 的 `m.mentions`、30 分钟上限、
   中文 README、`docs/DEVELOPMENT.md` 命令表）仍按原清单跟进，不因本轮修复而
   自动关闭。

## 5. 结论

- **P0 `--dry-run`：关闭。**
- **guard 1（写目标）、guard 2（绝对/`~` 的 `..`）：关闭。**
- **guard 3（裸相对 token）、guard 4（引号文本）：部分关闭**；`cd` 改变 cwd 与
  代码字符串里的相对 `..` 仍能读写根外，两条链都已用真实 shell 复现。
- Windows 腿在 `9582408` 已双绿；`18dd886` 尚未跑，需维护者批准。
- **整体仍不合并 #365**；拆分可以推进，但 jail 必须带着上述两类修复再合。