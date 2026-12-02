# Spec #383: 测试配置写盘防护 —— 修复 router-livecard 覆盖真实用户配置

> issue: https://github.com/Hi-Barry/pi-courier/issues/383
> 状态: 已发布,实施中

## 问题陈述(Problem Statement)

v1.9.0 的 `tests/router-livecard.test.ts` 用 `new ConfigStore({...})` 建夹具时没传内存落盘缝(persist no-op),而 `cbe211d`(spec #366 票3 评审整改)给该文件新增了本文件史上第一处 `store.update()`。`update()` 走默认 `saveConfig`,于是:

- `npx vitest run tests/router-livecard.test.ts` 一条命令,就把开发者真实的 `~/.config/pi-courier/pi-courier.json` 整体替换成夹具内容 `{"workflowProgressCardThrottleMs":1,"aggregateToolTurns":false}`;
- `matrix`(homeserver / access token / encryption)、`auth`(trustedUsers / adminUserId / channels)、`projects`(房间→目录 + guard)、`workdir`、`deviceId` 全部丢失;#296 的原子替换保证文件不损坏,因此连 `.broken` 备份都不会有;
- 作者的生产桥接在跑完全量测试后重启,直接报 `Matrix connection not configured`,看起来像 1.9.0 升级故障,实际是测试套件写的。

1.9.0 之前(`b241034`)该文件 `store.update` 出现 0 次,属 1.9.0 自带回归;CI 发现不了——runner 上没有值得丢的用户配置,且该用例只断言出站调用。

## 解决方案(Solution)

两层修复,先止血、再防复发:

1. **止血**:`router-livecard` 两处夹具补 `() => {}`(与 `tests/helpers.ts` 的夹具默认值同源);同文件第 426 行与 `error-visibility.test.ts` 的同类漏缝一并补上,消除潜伏风险。
2. **防复发**:测试进程(`process.env.VITEST`)里,若没有显式钉过临时布局(`setRuntimeLayoutForTests`),任何落盘尝试都**直接抛错**;`ConfigStore.update()` 对"默认 persist"的 store 不再吞掉这个错误,让漏缝的夹具变红灯,而不是静默清空开发机。
3. **写进规范**:在 `docs/DEVELOPMENT.md` 测试体系一节写明——凡会调用 `store.update()` 的夹具 store 必须是内存 store(或显式钉临时布局)。

## 用户故事(User Stories)

1. 作为开发者,我希望跑任何测试都不会改写我真实的 `~/.config/pi-courier/pi-courier.json`,这样我不用在跑测试前备份配置。
2. 作为开发者,当新夹具漏传内存 store 时,我希望测试**当场红**,这样问题在提交前就被发现,而不是等我下次重启桥接才发现 token 没了。
3. 作为维护者,我希望防护覆盖直接 `saveConfig()` 与 `ConfigStore.update()` 两条写路径,这样漏缝不会从另一条路绕过。
4. 作为维护者,我希望测试里**故意**测落盘的用例仍能通过显式钉临时布局继续跑,这样防护不牺牲真实写盘行为的覆盖。
5. 作为 CI,我希望 Linux/Windows 两腿都保持绿,这样修复不会引入平台差异。
6. 作为未来接手的贡献者,我希望 `docs/DEVELOPMENT.md` 有一条明确规范,知道"会 update 的夹具必须用内存 store",不用靠踩坑学习。
7. 作为作者/报告者,我希望修复附带一条可复现的回归用例,证明"未钉布局的 update 会抛错、钉了布局的 update 正常写临时目录"。

## 实现决策(Implementation Decisions)

- **夹具止血**:`tests/router-livecard.test.ts` 第 110、426 行与 `tests/error-visibility.test.ts` 第 58 行的 `ConfigStore` 构造补第二参 `() => {}`。只改测试,不改生产行为。
- **布局钉死状态**:`src/config.ts` 增加模块级布尔 `layoutPinnedForTests`;`setRuntimeLayoutForTests(layout, ...)` 在 `layout !== undefined` 时置真,传 `undefined` 复位为假(显式恢复自然解析不算"已隔离")。
- **统一断言**:新增内部函数 `assertConfigWriteAllowed()`:
  - 条件:`process.env.VITEST` 为真、`layoutPinnedForTests` 为假,且当前 `configPath` 等于「进程原本配置路径」(基准在模块加载时从 `HOME`/`USERPROFILE` 与当时的进程环境解析,不经过可被测试 mock 的 `os.homedir`,也不受测试后续改 env 影响);
  - 行为:抛出带路径与修复指引的错误(说明用内存 store 或 `setRuntimeLayoutForTests`);
  - 把 `os.homedir` mock 到临时目录的存量用例(如 `bot-avatar`/`space`)属于合法隔离,不拦截;
  - 生产环境(无 `VITEST`)恒不触发。
- **两条写路径都守**:
  - `saveConfig()` 入口调用断言,覆盖直接落盘与 doctor/setup 等调用方;
  - `ConfigStore` 记录 persist 是否由调用方注入;`update()` 在"未注入 persist"时先调用断言,再走原有 try/catch。这样默认 persist 的漏缝会**穿透 update 的容错语义**变成测试失败;显式注入 persist 的测试(含故意测持久化失败的用例)行为不变。
- **不改** `update()` 对生产错误的容错:非测试环境落盘失败仍只 warn,内存副本继续权威。
- **回归用例**:新增 `tests/config-write-guard.test.ts`,只测外部行为:
  1. 未钉布局 + 默认 persist 的 `store.update()` 抛错,错误信息含修复指引;
  2. 钉临时布局后同一操作正常写进临时目录,真实布局不参与;
  3. 未钉布局时直接 `saveConfig()` 抛错;
  4. 显式注入 no-op persist 的 store 在任何布局下都不写盘、不抛错。
- **文档规范**:`docs/DEVELOPMENT.md` 的「5.3 测试体系」补一条夹具规范,指明本条 issue 作为依据。
- 跳过 `to-tickets`:改动集中在测试夹具 + 一个内部守卫 + 一条文档规范,不需要拆票;理由记录在本 spec 与 PR。

## 测试决策(Testing Decisions)

- 好测试只断言外部行为:构造 store → 调用 `update()`/`saveConfig()` → 断言抛错或临时目录文件内容;不断言内部标志位。
- 新增 `tests/config-write-guard.test.ts`,先例:`tests/config-atomic-write.test.ts`(钉布局 + 临时家目录 + 校验真实落盘)、`tests/config.test.ts`(`setRuntimeLayoutForTests` + `vi.resetModules`)。
- 用隔离 HOME 做一次人工验收:跑修复前单文件会把 canary 覆盖成夹具内容;修复后 canary 原样保留(此步骤不进 CI,作为 PR 证据记录)。
- 四门禁原样跑:`npm run lint`、`npm run typecheck`、`npm run build`、`npm test`;Windows CI 由仓库 workflow 覆盖。

## 不做(Out of Scope)

- 恢复本机/作者机器上已被覆盖的旧配置(没有 `.broken`,原内容不可知);只保证不再发生。
- 在 `tests/setup.ts` 里全局钉临时布局:那会把漏缝静默重定向,掩盖问题;本 spec 选择"响亮失败"。
- 修改生产环境 `saveConfig`/`update` 的容错与原子写语义。
- 清理其他历史测试的夹具风格(仅修同类的 `error-visibility` 漏缝)。

## 进一步说明(Further Notes)

- `process.env.VITEST` 由 Vitest 在测试进程注入;若未来换测试框架,需要同步调整守卫条件。
- 守卫只拦"写",不拦"读":未钉布局的测试仍可能读到开发机真实配置(只读不破坏);如未来要连读也隔离,可另开票把布局钉进进程级临时目录。
- 风险:守卫会让所有"默认 persist + 未钉布局 + update"的存量测试立刻变红——这是预期的,已在实现阶段用全量测试确认没有漏网文件。