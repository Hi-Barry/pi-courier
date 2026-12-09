# Spec: Retro 测试环境加固（CI 配置哨兵 / 测试文档 / 发版 runbook）

> 来源：1.9.0/1.9.1 配置覆盖事故与本次会话 retro
> 状态：实施中（PR1 / PR2 / PR3）

## 问题陈述(Problem Statement)

1.9.0 的 `router-livecard` 夹具漏传内存 store，一次 `vitest run` 就把开发者真实 `~/.config/pi-courier/pi-courier.json` 覆盖成夹具内容；CI 全绿，因为 runner 的 HOME 是一次性的，配置被写坏也看不出来。事故最终由外部作者报告发现。1.9.1 加了运行时守卫，但 CI 仍没有端到端检查；测试隔离知识散落在 1006 行 `docs/DEVELOPMENT.md` 与多个测试文件的复制粘贴里；发版步骤（registry 延迟、tarball 校验、develop 同步）只存在于维护者记忆。

## 解决方案(Solution)

三个独立 PR，按顺序落地：

- **PR1 — CI 配置哨兵**：新增 `scripts/ci-config-sentinel.mjs`（`seed` / `verify`），CI 在 `npm test` 前把哨兵写进真实 `configPath`，测试后校验哈希未变；变了就让 CI 红。
- **PR2 — 测试与发版文档**：新增 `docs/TESTING.md`（夹具规范、`vi.doMock('os')` 在 CI 的坑、哨兵机制）与 `docs/RELEASE.md`（发版/校验/同步/关单清单）；项目 `AGENTS.md` 在本机加指针并补“小任务可跳过 to-tickets”的例外（该文件被 `.gitignore` 忽略，不入库）。
- **PR3 — 测试 store/layout helper**：在 `tests/helpers.ts` 收敛 `makeMemoryStore` 与 `pinTempLayout`，迁移本次涉及的调用点，减少复制粘贴。

仓库外：全局 `~/.zcode/AGENTS.md` 同步改三处（三段式汇报、删除范围、生产升级备份）。

## 用户故事(User Stories)

1. 作为维护者，我希望任何测试再写真实用户配置时 CI 立刻变红，而不是等用户升级后报“token 丢了”。
2. 作为贡献者，我希望知道“会 update() 的 store 必须内存 persist”“os mock 在 CI 不可靠”这两条规则，且能在一个短文档里找到。
3. 作为贡献者，我希望有个 helper 能一行建好内存 store / 临时布局，不用复制 5 处。
4. 作为发版人，我希望按一份固定清单完成合并、发版、registry 校验、develop 同步，不漏步骤。
5. 作为评审者，我希望“小任务跳过拆票”有明确依据，不再和项目五步流程打架。
6. 作为用户，我希望生产升级前有备份、升级后有同路径副本回归，配置不会静默丢失。

## 实现决策(Implementation Decisions)

- 哨兵脚本复用 `dist/paths.js` 的 `resolveLayout`，与运行时配置路径同源；CI 在 build 之后运行。
- `seed` 绝不覆盖已存在的非哨兵配置：本地验证必须把 `HOME`/`USERPROFILE` 指到临时目录；CI runner 上是新建文件。
- 哨兵内容固定、哈希存临时状态文件；verify 同时校验 state 目标与本次解析路径一致；失败只输出路径/大小/哈希，不打印配置内容（避免 CI 日志泄漏凭据）。
- workflow 在 `npm test` 后以 `if: always()` 运行 verify，测试失败也能拿到哨兵结果。
- 文档放在 `docs/`；项目 `AGENTS.md` 只加指针与例外，不搬运正文；该文件被 `.gitignore` 忽略，改动仅在本机生效，不入 PR。
- helper 只收敛本次涉及的写法，不做全仓库大迁移；`tests/` 是否纳入 biome 先测量，改动过大另开票。
- 全局 AGENTS 的三处措辞由用户批准后直接改（不在仓库 PR 内）。

## 测试决策(Testing Decisions)

- 本地：`npm run build` → 用临时 HOME 执行 `node scripts/ci-config-sentinel.mjs seed`（脚本拒绝覆盖真实配置）→ `npm test` → `verify`，全绿且哨兵哈希不变。
- 负向：seed 后手工覆盖哨兵，`verify` 必须 exit 1；对已存在真实配置执行 seed 必须 exit 1 且文件原样保留。
- 新增 `tests/ci-config-sentinel.test.ts` 覆盖 seed/verify/拒绝覆盖/state 不一致/state 缺失，并断言失败输出不泄漏配置内容。
- 四门禁原样跑：`npm run lint` / `npm run typecheck` / `npm run build` / `npm test`。
- CI 由 ubuntu / windows 两腿验证跨平台路径与 `if: always()` 行为。

## 不做(Out of Scope)

- 编写完整 release 自动化脚本（先落 runbook，脚本另开票）。
- 把全部测试迁移到 helper 或给 `tests/` 加 biome 规则（先测量，避免巨型机械 diff）。
- 修改生产代码行为；哨兵与文档只影响测试/发布流程。

## 进一步说明(Further Notes)

- 哨兵会让所有测试在“真实配置路径存在一个最小配置”的环境下运行；实施时需用本地全量套件确认没有测试依赖“配置不存在”。
- 失败输出刻意不含配置内容；需要看内容时由维护者在本机检查。