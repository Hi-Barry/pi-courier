# PR #365 第四轮核验（作者 2026-12-01 `9d8853d` 修复之后）

- 核验时间：2026-12-02（本机 Linux）
- PR head：`9d8853d`（`guard: cd moved the base, and .. inside code was invisible`）
- 上一轮 head：`18dd886`；本轮只改两个文件：`src/guard/rules.ts`（+72/-6）、
  `tests/guard-rules.test.ts`（+53）
- 核验方式：仓库原样门禁 + 全量测试；编译后的 guard 扩展 + 真实 shell；
  真实 CLI + 假 homeserver 复验 dry-run。

## 1. 门禁与测试

| 命令 | 结果 |
| --- | --- |
| `npm run lint` | exit 0 |
| `npm run typecheck`（两个 project） | exit 0 |
| `npm run build` | exit 0 |
| `npx vitest run --maxWorkers=2` | **129 files / 2218 passed / 4 skipped / 0 failed**，exit 0 |

CI：`9d8853d` 的运行 **46668481438 已自动创建并完成，ubuntu success /
windows success**。作者留言说“这个 head 没有 run”，实际是留言之后才创建的；
现在不需要再批准。

dry-run 复验（9d8853d 的 dist）：exit 0、`bundleExistsAfterDryRun=false`、
只有 whoami + 两次 keys/query，无 `/upload`。P0 保持关闭。

## 2. 作者声明的两个阻断项：主路径已修

- **顶层 `cd`**：`cd preexisting && cat secret.txt`、`cd preexisting && echo … >
  written.txt` 均 BLOCK，reason 为 `cd leaves the guard (...)`；根外文件未读/未写。
- **`cd` 到只读但可写的目录**：`cd /dev/shm && echo … > loot.txt` BLOCK。
- **`cd ..`**：BLOCK；`cd build && cat file.txt`、`cd build` ALLOW（根内正常）。
- **`$(…)` 与反引号里的 `cd`**：`echo $(cd preexisting && cat secret.txt)`、
  `echo \`cd preexisting && cat secret.txt\`` 均 BLOCK。
- **代码里的相对 `..`**：
  `node -e '…readFileSync("../outside/secret.txt")'`、
  `python3 -c 'print(open("../outside/secret.txt").read())'`、
  `node -e 'require("fs").symlinkSync("../outside","rel-link")'` 全部 BLOCK。
- **误报修正**：`git commit -m "see /tmp/foo for logs"` 现在 ALLOW；
  同文本但作为代码执行（`bash -c 'cat <outside>/secret.txt'`）仍 BLOCK。

## 3. 仍未闭合（jail 仍不能合）

### 3.1 引号/包装器里的 `cd` 完全没被 `cdTargetsInCommand` 看见

`cdTargetsInCommand()` 只遍历 `tokenizeRaw(command)` 的顶层 token；引号里的整段
代码是一个 token，里面的 `cd` 不是 token。实测：

```
bash -c 'cd preexisting && cat secret.txt'                 -> ALLOW，stdout=VICTIM-SECRET
bash -c 'cd /dev/shm && echo NESTED > pr365-guard-nested.txt' -> ALLOW，/dev/shm 文件被写
```

第一条真实读出根外文件；第二条真实写入根外。`writeTargetsInCommand` 已经会
`expandQuoted`，同样的展开没有用到 `cd` 判定上。

### 3.2 `pushd` 与 `eval` 没有按 `cd` 处理

```
pushd preexisting && cat secret.txt   -> ALLOW，stdout 含 VICTIM-SECRET
eval 'cd preexisting && cat secret.txt' -> ALLOW，stdout=VICTIM-SECRET
```

`pushd` 换目录的效果和 `cd` 一样；`eval` 的参数按定义就是代码。`looksLikeCode`
会把 `eval` 的引号内容展开给路径扫描，但 `cd` 判定仍然只看顶层 token。

### 3.3 `cd` 的选项参数被跳过，成了绕行口

```ts
const next = tokens[i + 1];
if (!next || next.startsWith("-")) continue; // `cd` alone is $HOME, which is inside.
```

`cd -P preexisting`、`cd -- preexisting` 都因为下一个 token 以 `-` 开头被
`continue`，而 bash 会正常换目录：

```
cd -P preexisting && cat secret.txt  -> ALLOW，stdout=VICTIM-SECRET
cd -- preexisting && cat secret.txt  -> ALLOW，stdout=VICTIM-SECRET
```

### 3.4 新增误报：`/dev/null` 重定向被当成写文件拒绝

`/dev/null` 在 `SYSTEM_READ_PATHS` 里（`/dev`），但不在 `isWritable` 的
root/home 里，所以写目标循环把它判成“read-only inside the guard”：

```
echo hi > /dev/null   -> BLOCK  [/dev/null is read-only inside the guard]
ls 2>/dev/null        -> BLOCK  [同上]
```

这是 18dd886 的写目标循环带来的，所有 `> /dev/null`、`2>/dev/null` 的常见命令
都会被拒。至少应把 `/dev/null`（以及 `/dev/stdout`、`/dev/stderr`、`/dev/fd/*`
这类 fd 通道）排除在“写文件”判定之外。

### 3.5 测试覆盖缺口

新增的四组测试覆盖了：顶层 `cd`、`/tmp` 的 `cd`、代码里的 `..`、commit 文案。
**没有**覆盖：引号里的 `cd`、`pushd`、`eval`、`cd -P/--`、`/dev/null` 重定向。
这正是测试全绿但上述逃逸仍存在的原因。

## 4. 拆分与合并意见

- CI 已双绿，作者可以按约定切四个 PR：`#1 messaging → #2 mentions-trusted →
  verify → jail`。
- `verify` 组可以直接落地（dry-run 已闭环）。
- **jail 组仍不能合**：§3.1–3.3 是同一类“换目录后相对路径重定向”的逃逸，
  §3.4 是常见命令误杀；这两类都需要在 jail PR 里补上并加真实 shell 回归测试。
- 作者列的四个小项（`guardRootProblem` 死分支、`guardPathProblem` 接受文件、
  `guardHomeFor` 截断、`$PATH`）仍然 open；`echo $PATH` 与
  `tee f < /etc/passwd` 本轮复测仍被拒。

## 5. 结论

- 作者声明的“两个阻断项”在**主路径**上确实修好了：顶层 `cd`、`cd /dev/shm`、
  `$(…)`/反引号、代码里的相对 `..` 都实测关闭。
- 但同一类逃逸还有四个口子：引号内 `cd`、`pushd`、`eval`、`cd -P/--`；
  另有 `/dev/null` 重定向误杀。
- **jail 仍不合并**；拆分可以继续，jail PR 必须带上 §3 的修复与测试。

## 6. 已发布评论（2026-12-02）

- 复核结论：https://github.com/Hi-Barry/pi-courier/pull/365#issuecomment-7325627579
- 功能肯定 + jail 风险提示：https://github.com/Hi-Barry/pi-courier/pull/365#issuecomment-7325628398