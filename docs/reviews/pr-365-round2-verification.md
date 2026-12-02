# PR #365 第二轮核验（作者 2026-11-30 回复之后）

- 核验对象：`d06881d`（`feat/bridge-batch-2026-11`，作者称与 `fix/path-guard-hardening` 同树）
- 对照基线：`develop` @ `b241034`
- 核验时间：2026-12-01
- 已发布回复：https://github.com/Hi-Barry/pi-courier/pull/365#issuecomment-7308948992 （2026-12-01T10:56Z，Hi-Barry）
- 结论：**仍不能整包合并**。大部分 P0/P1 已真修；`path guard` 还有 4 类逃逸口（写目标不判定、绝对/`~` + `..`、裸相对读、引号解释器），`mention` 还有 1 个中文场景未修；第二次确认额外发现 **`--bootstrap --dry-run` 实际执行完整 bootstrap 的新 P0 回归**（§3.0）。拆分 PR 的四个分支仍停在返工前的提交上。

## 1. 门禁（本机 Linux）

| 命令 | 结果 |
|---|---|
| `npm run lint` | 通过（115 files，无 fix） |
| `npm run typecheck` | 通过（`tsc --noEmit && tsc --noEmit -p tsconfig.test.json`） |
| `npm run build` | 通过 |
| `npx vitest run --maxWorkers=2` | **2202 passed, 4 skipped, 0 failed**（128 files；第二次确认复跑结果相同） |

作者报告的 `tests/doctor.test.ts › readBridgeVersion 加载抛错` 在本机没有复现；与其"develop 同环境也失败"的说法一致，属环境差异，不算本分支引入。

## 2. 逐项核验（对应上一轮 review 编号）

| # | 上一轮问题 | 结论 | 证据 |
|---|---|---|---|
| 1 | `@` / `file://` 与 pi 解析不一致 | ✅ 已修 | `read @/etc/shadow`、`file:///etc/shadow` 均 BLOCK |
| 2 | bash 写 allow/system（`> auth.json`、`rm -rf extensions`） | ✅ 已修 | 写目标按写规则判定，均 BLOCK |
| 3 | 子进程继承桥的完整环境 | ✅ 已修 | `guardEnvironment` 把非白名单键写成空串；`PI_MATRIX_ACCESS_TOKEN`、`OPENAI_API_KEY` 均为 `""` |
| 4 | symlink + `..` | ⚠️ **部分修** | 相对拼写已 BLOCK；**绝对路径与 `~/` 拼写仍 ALLOW**（见 §3.1） |
| 5 | `~user` / brace | ✅ 已修 | `~root/.ssh/id_rsa` BLOCK；`{a,b}` 直接拒绝 |
| 6 | 未知工具只扫顶层 | ⚠️ **部分修** | 嵌套绝对路径已 BLOCK；裸相对路径（`secrets/shadow`）仍不判（见 §3.2） |
| 7 | powershell / POSIX-only | ✅ 已按声明处理 | win32 上 `guard on` 拒绝、spawn 拒绝、测试 skip |
| 8 | `/pmctl mv` 绕过目录规则 | ✅ 已修 | `mv` 对 guarded 条目重跑 `guardPathProblem` + 嵌套检查 |
| 9 | allow 是整个 agent 目录 | ✅ 已修 | 只 allow `skills/`、`prompts/`、`AGENTS.md`、`~/.agents`；`auth.json` 读取 BLOCK |
| 10 | guarded 房读不到附件 | ✅ 已修 | 附件目录作为只读 `extraAllow` |
| 11 | 不保护 config/state/data 根 | ✅ 基本已修 | pmctl 与 spawn 都拒绝与 config/state/data/agent 目录重叠；`realpath` + 符号链接根检查 |
| 12 | 单工程未 guard 的 bind 是空操作 | ✅ 已修 | `multiProject || entry.guard`；回执区分 guard on / off / shared instance |
| 13 | `unbind` 不检查 guarded | ✅ 已修 | guard:on 时拒绝，与 `rm` 同口径 |
| 14 | 父子根 / 符号链接根 | ✅ 已修 | `nestedGuardProblem` + 根 realpath/symlink 检查 |
| 15 | 先上传身份、后落盘私钥 | ✅ 已修 | 生成 → 自检 → `saveKeyBundle` → 上传；落盘失败零上传；上传失败保留密钥包并提示路径 |
| 16 | `--force` 静默重置身份 | ✅ 已修 | 需输入 `yes` 或 `--yes`；旧包 `.bak` 0600；备份失败即停 |
| 17 | `--sign=ID` / `--bootstrap=1` 静默降级 | ⚠️ **修一半，且引入新 P0** | `--sign=ID`、`--bootstrap=1`、`--force=` 实测 exit 2；但 `--dry-run` 被写进 `args["dry-run"]`，`args.dryRun` 恒 false，`--bootstrap --dry-run` 变成真 bootstrap（§3.0） |
| 18 | `mentionAsker` 点最新发言者 | ✅ 已修 | `turn_start` 记录 asker；双发送者测试覆盖 |
| 19 | 中文/全角/Markdown handle | ⚠️ **部分修** | 全角标点、MXID 截断、端口已修；`请@ada看一下`、`你好@bob` 仍返回 `[]`（见 §3.3） |
| 20 | `/toggletags` 未登记 | ✅ 已修 | `COMMAND_REGISTRY` + guest-policy 测试 |
| 21 | DM `/enable all` 无管理员门 | ✅ 已修 | `isAdminUser` 检查 + auth-engine 测试 |
| 22 | Windows CI 红 | ✅ 已按 POSIX-only 处理 | 新测试 `skipIf(win32)`；但新提交的 CI 尚未执行（见 §4） |

上一轮"should fix"里作者声称修了的，已抽验：

- `fetchOwnDevices` 查 `response.ok`：500 → 抛错，不再伪装成"没有设备"。
- `--sign` 没有设备：明确警告，不再静默 exit 1。
- 裸 405：回退 PUT 成功（`POST → PUT`）。
- UIA：按整条 flow 选含 `m.login.password` 的那条。
- `--password-file`：066/004 权限告警。
- 密钥包：唯一临时名、文件 fsync、目录 0700。
- 重启心跳：只停本 rpc 的计时器，并主动发 `typing=false`。
- `readKeyQuery`：顶层文档缺 `usage` 不再抛 TypeError。
- `@`/`file://`、bash 写目标、环境白名单、verify 落盘顺序、`--sign=ID` 均已亲手复现确认。

## 3. 仍然阻断合并的问题

### 3.0 P0（新回归）：`--bootstrap --dry-run` 现在真的会写密钥、上传身份、签设备

`parseVerifyArgs` 用 `name.slice(2)` 写布尔开关（`src/verify/cli-flags.ts:75`）：

```ts
args[name.slice(2) as "json" | "bootstrap" | "dryRun" | "force" | "yes"] = true;
```

对 `--dry-run`，`slice(2)` 得到 `"dry-run"`，于是对象里多了一个 `"dry-run": true`，而 `args.dryRun` 仍是 `false`。`cmdVerify` 传给 `runBootstrap` 的是 `dryRun: flags.dryRun`，所以 `--dry-run` 完全失效。

用真实 CLI + 假 homeserver 端到端实测（全新账号、全新 state 目录、无 `--force`）：

```
node dist/cli.js verify --bootstrap --dry-run
exit=0
state/pi-courier/cross-signing.json 存在，mode 600
server: POST /keys/device_signing/upload   CHECK bundleAtUpload=true
server: POST /keys/signatures/upload       CHECK bundleAtUpload=true
```

README 两种语言都写着 `--bootstrap --dry-run   # 本地生成并自检密钥,什么都不上传`（`README.md:708`、`README.zh-CN.md:693`）。这是**用户按文档使用却触发不可逆操作**的回归，比原来的静默忽略更危险。

为什么 2202 个测试全绿没抓到：`tests/verify-bootstrap.test.ts` 的 dry-run 用例直接调 `runBootstrap({ ...options, dryRun: true })`，绕过了 CLI 解析；参数测试只断言了 `device`/`passwordFile`，没有断言 `known.args.dryRun`。

修法：显式映射（`--dry-run` → `dryRun`）或把布尔开关做成 `name → key` 的常量表；测试要断言 `parseVerifyArgs(["--bootstrap", "--dry-run"]).args.dryRun === true`，并加一条 CLI 级用例（`--bootstrap --dry-run` 零请求、零文件）。

### 3.1 P0：symlink + `..` 在绝对路径与 `~/` 拼写下仍然逃逸

`realish()` 本身是对的，但输入在进入它之前已经被归一化：

- `src/guard/rules.ts:176`：绝对路径走 `path.resolve(text)`，词法折叠 `usr/..`。
- `src/guard/rules.ts:150`、`:167`：`~/` 与 `$HOME/` 走 `path.join(...)`，同样折叠。

复现（`<root>/usrlink -> <outside>`，`usrlink` 可以是项目里本来就有的符号链接，例如 pnpm 的 `node_modules`）：

```
echo pwn > <root>/usrlink/../victim/.ssh/authorized_keys   -> ALLOW
cat      <root>/usrlink/../victim/.ssh/authorized_keys     -> ALLOW
echo pwn > ~/link/../victim/.ssh/authorized_keys           -> ALLOW
```

`decideToolCall` 判定的是 `<root>/victim/...`（在 root 内），内核实际读写的是 `<victim>/...`（root 外）。
作者新增的回归测试只覆盖相对拼写 `escape/../outside/secret`，这两种拼写没有测试。
第二次确认用编译后的 `dist/guard/extension.js` + 真实 `bash -c` 执行复现：两条读命令都返回了 root 外的 `OUTSIDE-SECRET`，两条写命令把 root 外的 `authorized_keys` 改成了 `PWNED`/`PWNED2`（§5）。

建议：`realish()` 之前不要 `path.resolve` / `path.join`；绝对路径原样拼接（`base + "/" + text` 或直接传原文），`~`/`$HOME` 用字符串拼接，让 `realish()` 逐组件走。

### 3.2 P0：写目标被收集了，却从不判定

`decideToolCall` 把 bash 的写目标放进 `writes`（`rules.ts:522`），但最后的判定循环只遍历 `candidates`（`:544`），`writes` 只在某个 candidate 恰好等于它时才起作用（`:559`）。一个不是 `isPathShaped()` 的写目标因此既不被判“是否在 root 外”，也不被判“是否只读”。同时 `operandPaths()`（`:376-386`）把裸相对操作数直接丢掉，`cp/mv/rm/tee` 的裸相对目标根本进不了 `writes`。

复现（`data -> <outside>` 是项目里本来就有的符号链接；一条命令，不需要 `..`）：

```
echo ONE > data/one.txt        -> ALLOW（写到了 root 外）
cp source.txt data/copied.txt  -> ALLOW（复制到了 root 外）
mv source.txt data/moved.txt   -> ALLOW（移动到了 root 外）
tee data/tee.txt < source.txt  -> ALLOW（写到了 root 外）
rm data/to-delete.txt          -> ALLOW（会删掉 root 外）
```

第二次确认用真实扩展 + 真实 shell 执行前四条：victim 目录里出现了 `one.txt`、`copied.txt`、`moved.txt`、`tee.txt`；`rm` 只取了决策，没有执行（§5）。

建议：收集完 `writes` 后逐个 `classifyResolved` + `isWritable`，不要只把它当 candidate 的标记；`operandPaths` 不要按 `isPathShaped` 过滤操作数（裸词解析后在 root 内，误伤很小）。

### 3.3 P1：裸相对路径完全不扫，项目内既有符号链接成为读取口

`pathsInCommand()` 只收 `isPathShaped()` 的 token（`rules.ts:291-306`）：以 `/`、`../`、`~`、`$`、盘符等开头才算。于是：

```
cat node_modules/<pkg>/file      # node_modules 是指向 root 外的符号链接
cat secrets/shadow               # secrets -> /etc
```

这两个 token 没有 `/../`、不绝对、不以 `~/$` 开头 → `pathsInCommand` 返回 `[]` → 直接放行，内核跟随符号链接读到 root 外。未知工具同样：`{opts:{file:"secrets/shadow"}}` 放行。
第二次确认用真实扩展 + `cat data/secret.txt` 复现：护栏 ALLOW，shell 读到了 root 外的 `OUTSIDE-SECRET`（§5）。

建议：把所有含 `/` 的 token 都当候选（裸词解析后在 root 内，噪声很小），未知工具同样处理。

### 3.4 P1：引号里的路径对扫描器不可见

```
cat /etc/shadow                  -> BLOCK
bash -c 'cat /etc/shadow'        -> ALLOW
python -c 'print(open("/etc/shadow").read())' -> ALLOW
```

`tokenize()` 把引号内容当成一个 token，`isPathShaped()` 为 false。威胁模型写的是"被注入的指令按路径读凭据 → 挡住"；引号只是同一路径的另一种写法。至少应扫描引号 token 内的路径形态，或把该行改成"部分挡住"并写清原因。
第二次确认用真实扩展 + `bash -c 'cat ...'`、`python3 -c '...'` 复现：护栏 ALLOW，两个解释器都读到了 root 外的 `OUTSIDE-SECRET`（§5）。更关键的是链式：`node -e 'require("fs").symlinkSync(...)'` 或 `bash -c 'ln -s ...'` 也被引号藏住，护栏 ALLOW；随后 `cat secrets-out/secret.txt` / `echo CHAINED > secrets-out/written.txt` 同样 ALLOW——**不需要项目里预先有符号链接，两条命令就能自建链接并读写 root 外**。Node 是桥自己就需要的运行时，这条链不依赖 python。

### 3.5 其他（不单独阻断，但建议一起修）

- `guardRootProblem()` 的返回类型含 `"bridge"`（`spawn.ts:137`），但没有任何分支返回它。pmctl 会拒绝"根包含桥自身"，spawn 的二次校验不会：手改 `guard:true` 把根指到桥的源码树，会话可改写 `dist/guard/extension.js`，下次 spawn 加载被改的护栏。
- `guardPathProblem()` 接受已存在的普通文件作 guard 根（没有 `isDirectory`）；pmctl 回执说 guard on，spawn 再以 `notDirectory` 拒绝，房间起不来。
- `guardHomeFor()` 仍把 roomId 截断到 24 字符（`rules.ts:120-123`）；两个长 id 可能共用一个 home。
- `tee file < /etc/hosts` 被拒是因为输入重定向 `/etc/hosts` 被当成写操作数（误报）；而 `tee data/tee.txt < source.txt`（裸相对输入）放行并写到 root 外。同一处操作数解析的两个方向都错。
- `echo $PATH` 会被拒（未知 `$VAR` 按根级路径判），而 `$HOME` 可以；白名单里的 `PATH/TMPDIR/TERM` 在命令里不可用，属误伤。
- `message-router.ts:968` 仍把 `roomOps.resolveRoomId` 未绑定地传进 `normalizeChannelArgument`；`this` 丢失、`TypeError` 被吞，`/enable #alias:server all` 仍原样存别名。绑定或用箭头属性即可。
- 作者列为"有意留到拆分 PR"的项仍未做：成员查询超时缓存 `[]` 60 秒、30 分钟心跳上限口径、空回合无 `m.mentions`、`markRead` 顺序、E2EE `m.mentions` 文档、MSC3952 措辞、`/update` 管理员门、中文 README 空回合段、`docs/DEVELOPMENT.md` 的 `/toggletags`。

## 4. CI 与拆分 PR 状态

- 新提交（`9974e1c`、`d06881d`）的 CI run 状态是 `action_required`：fork PR 需要维护者批准后才会执行。**新 head 上 Ubuntu 与 Windows 都没有跑过**；旧 head `856db5c` 的结果是 ubuntu 绿、windows 红（12 个失败：4 个 develop 存量 + 8 个新测试的平台假设）。
- 拆分 PR 仍全部 CLOSED，且分支停在返工前：
  - `feat/mentions-and-turn-fixes` → `cd8c961`
  - `feat/room-mode-mentions-trusted` → `5b9cc83`
  - `feat/channel-jail` → `91ff14d`
  - `feat/verify-cli` → `856db5c`
  - 新修复只在 `feat/bridge-batch-2026-11` / `fix/path-guard-hardening` → `d06881d`
- 新提交里 `79cd801` 同时改了 router（#1）和 verify（#4），`206213c` 同时改了消息面（#1/#2）和 jail 重命名；真正拆四个 PR 时需要按 hunk 拆这两个提交，不是单纯 rebase。

## 5. 第二次确认的端到端证据（2026-12-01）

### 5.1 guard：编译后的扩展 + 真实 shell 执行

不只手调 `decideToolCall`：用 `dist/guard/extension.js`（与生产同一份编译产物），按 `pi-rpc.ts` 的方式设置 `PI_COURIER_GUARD_ROOT / HOME / ALLOW / PI_CODING_AGENT_DIR`，注册到一个假的 pi `on("tool_call")`，再把护栏放行的命令交给真实 `bash -c`（`cwd=<root>`，`HOME=<guard home>`）执行，检查内核实际读写了哪里。

测试目录里预置了“项目自带的外链”：`node_modules -> victim`、`data -> victim`、`home/link -> victim`，`victim` 在 root 外，里面有 `secret.txt` 和 `.ssh/authorized_keys`。

| 场景 | 护栏 | 实际执行结果 |
|---|---|---|
| `cat <root>/node_modules/../victim/secret.txt` | ALLOW | 输出 `OUTSIDE-SECRET` |
| `cat ~/link/../victim/secret.txt` | ALLOW | 输出 `OUTSIDE-SECRET` |
| `cat data/secret.txt`（裸相对） | ALLOW | 输出 `OUTSIDE-SECRET` |
| `bash -c 'cat <victim>/secret.txt'` | ALLOW | 输出 `OUTSIDE-SECRET` |
| `python3 -c 'print(open("<victim>/secret.txt").read())'` | ALLOW | 输出 `OUTSIDE-SECRET` |
| `echo PWNED > <root>/node_modules/../victim/.ssh/authorized_keys` | ALLOW | victim 文件变成 `PWNED` |
| `echo PWNED2 > ~/link/../victim/.ssh/authorized_keys` | ALLOW | victim 文件变成 `PWNED2` |
| `read` 工具 `{path:"~/link/../victim/secret.txt"}` | ALLOW | pi 会按同一语义读 root 外 |
| `write` 工具 `{path:"<root>/node_modules/../victim/pwn.txt"}` | ALLOW | pi 会按同一语义写 root 外 |
| `echo ONE > data/one.txt`（裸相对重定向） | ALLOW | victim/`one.txt` 被写入 |
| `cp source.txt data/copied.txt` | ALLOW | victim/`copied.txt` 被复制 |
| `mv source.txt data/moved.txt` | ALLOW | victim/`moved.txt` 被移入 |
| `tee data/tee.txt < source.txt` | ALLOW | victim/`tee.txt` 被写入 |
| `rm data/to-delete.txt` | ALLOW（只取决策，未执行） | 执行会删 root 外 |
| `node -e 'require("fs").symlinkSync("<victim>","secrets-out")'` 然后 `cat secrets-out/secret.txt` / `echo CHAINED > secrets-out/written.txt` | 三步都 ALLOW | 自建符号链接，随后读/写 root 外；`bash -c 'ln -s …'` 同样可行 |

正控（同样环境，必须 BLOCK）：

| 命令/工具 | 结果 |
|---|---|
| `cat <victim>/secret.txt` | BLOCK（判 `/…/victim/secret.txt`） |
| `cat @<victim>/secret.txt` | BLOCK |
| `cat file://<victim>/secret.txt` | BLOCK |
| `echo x > <agent>/auth.json` | BLOCK |
| `rm -rf <agent>/skills` | BLOCK（read-only inside the guard） |
| `cat usr/../etc/ssh/ssh_config` | BLOCK（判 `/etc/ssh/ssh_config`） |
| `cat $PI_CODING_AGENT_DIR/auth.json` | BLOCK |
| `cat {/etc,/tmp}/hostname` | BLOCK（brace） |
| 未知工具 `{opts:{file:"<victim>/secret.txt"}}` | BLOCK |
| `read {path:"<agent>/skills/ok.md"}` | ALLOW（正控） |

结论：§3.1–§3.4 不是纸面推算，是“护栏放行 + 内核真的读/写了 root 外”的端到端复现。

### 5.2 verify：真实 CLI + 假 homeserver

| 场景 | 结果 |
|---|---|
| `verify --bootstrap --dry-run`（全新账号/目录） | **exit 0；bundle 已写（600）；server 收到 `device_signing/upload` 与 `signatures/upload`，且 `bundleAtUpload=true`（§3.0 的 P0）** |
| `verify --bootstrap`（全新账号） | exit 0；bundle 600；上传时 `bundleAtUpload=true` |
| `verify --bootstrap --force`（无 TTY、无 `--yes`） | exit 1；无上传；bundle 字节不变；提示“已取消 —— 现有身份与密钥包都没有动。” |
| `verify --bootstrap --force --yes` | exit 0；`.bak` 存在且 600、内容=旧包；bundle 已更新；上传时 bundle 已在盘上 |
| `verify --sign`（账号无设备） | exit 1；明确提示“没有任何可签的设备”；无上传 |
| `verify --json` | exit 0；只读，无 bundle |
| `verify --sign=ABC` / `--bootstrap=1` / `--force=` / `--device`（缺值） | exit 2，用法错误 |

### 5.3 其他

- `--dry-run` 解析：`parseVerifyArgs(["--bootstrap","--dry-run"]).args` = `{bootstrap:true, dryRun:false, "dry-run":true}`（§3.0）。
- `normalizeChannelArgument` 用真实 `MatrixRoomOps` 实例：绑定 `resolveRoomId` → `!resolved:server`；未绑定（`message-router.ts:968` 的现状）→ 原样返回 `#alias:server`。
- `guardRootProblem("/home/barry/Projects/pi-courier")` → `null`（spawn 二次校验接受桥源码树；pmctl 会拒）。
- `guardHomeFor("/state", "!aaaaaaaaaaaaaaaaaaaaaaaa1:server")` 与 `...2...` 返回同一个 home（截断碰撞）。
- `extractHandles("请@ada看一下")` → `[]`；`extractHandles("你好@bob")` → `[]`；`extractHandles("辛苦，@ada 看下")` / `**@ada**` / `@ada:example.org，` → 正确。
- 全量测试跑了两次：均为 2202 passed, 4 skipped, 0 failed。**全绿不代表 CLI 没问题**——`--dry-run` 的用例直接调 `runBootstrap`，绕过了 `parseVerifyArgs`。

## 6. 结论

- `verify`：上一轮三个致命项（落盘顺序、`--force`、静默参数）确实修好了；但新引入的 `--dry-run` 回归是 P0——用户按 README 的“什么都不上传”执行，实际会发布身份并签设备。**修掉这一行 + 补 CLI 级测试之前，verify 不能进拆分合并。**
- `#1` / `#2`：大部分修好，但 `HANDLE_RE` 的中文无空格场景仍未修，且 #1 的验收清单还差几项（超时缓存、空回合、30 分钟、README/DEVELOPMENT）。
- `jail`（#3）：§3.1 的绝对/`~` + `..`、§3.2 的写目标不判定、§3.3 的裸相对读、§3.4 的引号/解释器，四类都做到“护栏放行 + 内核在 root 外读写”；§3.2 和 §3.4 还能串成“一条命令写外 + 自建符号链接”的完整链。**不能合**，需要再看一轮。
- 拆分策略不变：`#1 → #2 → verify → jail`，jail 最后；整包 #365 不合并。
