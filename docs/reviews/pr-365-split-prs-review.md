# PR #365 拆分 PR 评审（#373 / #374 / #375）

- 评审时间：2026-12-02
- 三个拆分 PR 均基于 `develop`（`b241034`），作者 `enimatek-nl`，
  `maintainerCanModify=true`
- 目的：确认三组能独立评审/独立落地，且没有在 hunk 级拆分时漏掉已复核过的修复

## 1. 三个 PR 与门禁

| PR | head | 主题 | 本地 lint/typecheck/build | 本地全量测试 |
| --- | --- | --- | --- | --- |
| #373 | `7e14d28` | messaging：typing 心跳、已读回执、终答点名、mentionHandles、空回合提示、footer 开关、`/commands` | 全绿 | **2058 passed / 4 skipped / 0 failed** |
| #374 | `2e6e238` | `mentions-trusted` 模式 + `m.mentions` pill | 全绿 | **2018 passed / 4 skipped / 0 failed** |
| #375 | `9eda446` | `verify`：只读视图 / `--bootstrap` / `--sign` / `--dry-run` | 全绿 | **2070 passed / 4 skipped / 0 failed** |

## 2. CI（已批准并跑完）

| PR | ubuntu | windows |
| --- | --- | --- |
| #373 | success | **success** |
| #374 | success | **failure**：4 个 `tests/doctor-fix.test.ts`（develop 存量） |
| #375 | success | **failure**：4 个 doctor-fix + 2 个 `tests/verify-bootstrap.test.ts`（POSIX 0600 断言） |

原因很具体：

- 4 个 doctor-fix 测试在 `develop` 的 Windows 上本来就红；修它们的提交
  `9582408`（`it.skipIf(win32)`）只进了 **#373**，所以 #374/#375 原样继承红。
- #375 另外两个 `verify-bootstrap` 测试的 skipIf 来自 guard 组的
  `68bf7c6`（`jail: declare the guard POSIX-only...`），拆分时留在了 #365，
  所以 #375 在 Windows 上仍会断言 0600 模式。

## 3. 拆分完整性

- 三个分支都真正基于 `develop`，互不导入对方代码；`src/guard/` 没有混进
  任何一组（`grep` 过 import 与文件列表）。
- **#373 少了 channel-keys / `resolveRoomId` 这一组**（`fix(auth): channel keys
  an event can match`、`fix(startup): repair channel keys after connect()`、
  `rpc: resolveRoomId was passed unbound`）。这三个提交带
  `docs/specs/channel-jail.md`，被作者归到 guard 组，留在 #365。
  后果：`/enable #alias:server all` 在 #373 上仍会存别名（与 develop 相同，
  不是新回归），但上一轮在 `9d8853d` 上验证过的修复不会随 #373 落地。
  如果希望这个修复早点进 develop，它应该在 #373 或一个独立小 PR，而不是 guard。
- **#375 少了两个 Windows skipIf**（见 §2），这是拆分时把 guard 组提交里的
  测试改动留下的结果，不是 verify 逻辑问题。
- 其余文件与 `9d8853d` 的差异都能归到「另一组的功能」或「guard 组」，
  没发现消息面/mentions-trusted/verify 的其他拆丢修复。

## 4. 合并顺序

- 三个 PR 单独合入 `develop` 都干净。
- **顺序落地会冲突**：本地实测 `#373 → #374` 在 `README.md`、
  `README.zh-CN.md`、`docs/DEVELOPMENT.md`、`src/i18n/en.ts`、`src/i18n/zh.ts`、
  `tests/auth-engine.test.ts` 冲突；代码逻辑文件（router/admin/types 等）能
  自动合并。冲突都是文档/i18n 登记表，解决成本低，但作者说的
  “landed in any order” 需要改成 “each reviews independently; later PRs
  rebase after the first lands”。
- 建议顺序仍是 `#373 → #374 → #375`；#374/#375 在 #373 合入后 rebase，
  会顺带继承 `9582408` 的 doctor skip 和 config 环境修复。

## 5. 结论与建议

- **#373 可以进入合并队列**：双绿、本地全绿，内容与上一轮复核一致。
- **#374 不能直接合**：Windows 红是 4 个存量 doctor-fix；给 #374 补上
  `9582408` 的那个 skip（或先合 #373 再 rebase）即可。
- **#375 不能直接合**：除同样 4 个存量失败外，还缺两个 verify-bootstrap 的
  Windows skipIf；补上后即可双绿。Linux/Ubuntu 侧逻辑没有发现问题。
- guard 仍在 #365，五个口子（引号内 `cd`、`pushd`、`eval`、`cd -P/--`、
  `/dev/null`）没有变化，继续不合并。

## 6. 基线变化与接管方案（2026-12-02 晚）

`develop` 已从 `b241034` 前进到 `25604fa`，期间合入了：
- Windows CI 修复（#378，doctor-fix 的 4 个 POSIX 测试按宿主 skip）；
- run-timeline（#372）；
- 工具可见性/分组（#376，改 `message-router`、`admin-commands`、i18n、
  `auth-engine.test`、`router-collab-gate.test`）。

拿最新 `develop` 重新预演合并：

| PR | 更新到 `25604fa` | 冲突文件 |
| --- | --- | --- |
| #375 | 干净 | 无 |
| #374 | 干净 | 无 |
| #373 | 冲突 | `src/auth/admin-commands.ts`、`src/i18n/en.ts`、`src/i18n/zh.ts`、`src/rpc/message-router.ts`、`tests/auth-engine.test.ts`、`tests/doctor-fix.test.ts` |

另外 `#374` 与 `#375` 彼此在 `25604fa` 上双向都干净；所以最优顺序不是作者原来的
`#373 → #374 → #375`，而是：

**#375（verify）→ #374（mentions-trusted）→ #373（messaging）**

理由：#374/#375 是干净的，先落地只花 CI 时间；#373 是唯一与 #376 冲突的，
放最后一次性解决 6 个文件的冲突，避免先合 #373 后让 #374/#375 再各自解一遍
文档/i18n 冲突。落地后用 merge commit（不用 squash、不 rebase、不 force），
作者原有提交与署名保留。

#375 还缺两个 `tests/verify-bootstrap.test.ts` 的
`it.skipIf(process.platform === "win32")`（来自 guard 提交 `68bf7c6`），
更新到最新 develop 后单独补一个提交即可。

接管 guard 时，若 #365 更新到 develop 后冲突过大，退路是从 develop 新建
`feat/guard-only` 分支，按作者原顺序 cherry-pick guard 组提交（cherry-pick
保留原作者），再开新 PR；#365 关闭并注明去向。

## 7. 执行结果（2026-12-02）

- **#375 已合并**：`c237263`（verify；补了 2 个 Windows skipIf，双绿）。
- **#374 已合并**：`5ac8b01`（mentions-trusted；同步 develop 后双绿）。
- **#373 已合并**：`ddef45f`（messaging；解 6 个共享文件冲突后双绿）。
- **guard（#365）**：作者在 `cd8fde7` 自己修了五个口子，并发现
  `expandQuoted` 是死代码（引号内写重定向一直没被看见）——这一版比维护者
  的临时修复更完整，因此**以作者版为准**。最终合并提交 `04d97ca`：
  - 父节点：`cd8fde7`（作者修复）+ `ddef45f`（develop，含三个拆分 PR）；
  - 合并 develop 的 6 个冲突文件；
  - 补三个作者未覆盖的小项：`pmctl` 拒绝普通文件、`guardRootProblem`
    返回 `bridge`、`guardHomeFor` 全 id 哈希；
  - 补 `tee f < file` 输入重定向不当作写目标；
  - 本地全量测试 2249 passed / 4 skipped；真实 shell 复验五个口子 BLOCK、
    fd sink 与根内命令 ALLOW。
- 所有合并均为 merge commit，未 rebase / squash / force；作者提交与署名保留。
- **#365 已合并**：`e5b034d`（2026-12-02T07:23Z）。develop 历史中保留了
  `cd8fde7`（作者五口子 + 死代码修复）、`9eda446`、`649082a` 等作者提交；
  最终 guard 树含 `isDiscardSpelling`/`quotedPrograms`/`createHash`/
  `return "bridge"` 与 `pmctl.bind.notDirectory`。
- develop 的 post-merge CI 运行：`e5b034de`（46832218338），**ubuntu / windows
  两腿均 success**。
- 最终四个 PR：`#375 c237263`、`#374 5ac8b01`、`#373 ddef45f`、`#365 e5b034d`，
  全部 MERGED。