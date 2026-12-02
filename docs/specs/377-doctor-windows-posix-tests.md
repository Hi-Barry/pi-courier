# Spec #377: Windows CI 修复 —— doctor-fix 的 POSIX 权限用例按宿主跳过

> issue: https://github.com/Hi-Barry/pi-courier/issues/377
> 状态: 已发布，实施中

## 问题陈述(Problem Statement)

develop 基线（b241034）的 Windows CI 红：`tests/doctor-fix.test.ts` 有 4 条用例失败。

- `warn 档触发：配置 0644 → C3 动作`：期望 chmod 后 `mode & 0o777 === 0o600`，Windows 得到 0o666（438）。
- `不触发档：配置 0600 且自管目录健在`：期望 C3 `ok`，Windows 得到 `warn`。
- `D1/D2 按 target 选目录`：期望 D2 `ok`，Windows 得到 `warn`；目录 0700 断言也失败。
- `dataDir 缺失 → 只有 D2 动作`：Windows 因 stateDir 模式 0o666 误触发 D1，期望 D1 不存在却出现。

根因不是生产代码：`src/doctor/checks-c.ts` / `checks-d.ts` 已经按 `ctx.deps.platform === "win32"` 把 C3/D1/D2 标 ⏭️（Windows 无 POSIX mode 语义）。但测试用 `makeDoctorLayout("linux", home)` + `makeHarness({ platform: "linux" })` **强制模拟 Linux**，跑在 Windows 文件系统上：`fs.chmodSync` 只能表达只读位，`stat.mode` 恒为 0o666/0o444，于是权限检查误报、动作被误派生。Linux 与 Windows 的差异无法用同一套权限断言覆盖。

## 解决方案(Solution)

给这 4 条 POSIX 权限语义用例加宿主平台跳过：`it.skipIf(process.platform === "win32")`。

- Linux 上照常跑，覆盖 C3/D1/D2 的权限收紧与动作派生。
- Windows 上跳过，CI 恢复绿；生产 doctor 行为不变（本来就按 win32 跳过权限检查）。
- 与仓库既有先例一致：`tests/config.test.ts`、`tests/audit-log.test.ts`、`tests/doctor-config-state.test.ts` 都用 `it.skipIf(process.platform === "win32")` 处理 POSIX mode 断言。

## 用户故事(User Stories)

1. 作为维护者，我希望 develop 与 PR 的 Windows CI 变绿，这样合并门禁不再被已知平台差异卡住。
2. 作为维护者，我希望 Linux 上的权限修复覆盖一点不少，这样 C3/D1/D2 的回归仍能被抓住。
3. 作为维护者，我希望跳过理由明确（宿主平台无法模拟 POSIX mode），而不是悄悄删断言。
4. 作为 Windows 用户，我希望 doctor 在 Windows 上继续按“权限 ⏭️、存在性照查”的真实语义工作，不因测试改动改变生产行为。
5. 作为评审者，我希望这是纯测试改动，零生产代码/配置/迁移风险。

## 实现决策(Implementation Decisions)

- 只改 `tests/doctor-fix.test.ts` 的 4 条用例，统一加 `it.skipIf(process.platform === "win32")`：
  1. `warn 档触发：配置 0644 → C3 动作…`
  2. `不触发档：配置 0600 且自管目录健在 → 无 C3/D1/D2 动作`
  3. `D1/D2 按 target 选目录：删 stateDir → 只有 D1 动作…`
  4. `dataDir 缺失 → 只有 D2 动作（与 D1 互不串目录）`
- 跳过依据是**宿主** `process.platform`，不是测试里模拟的 `deps.platform`：测试故意模拟 Linux 语义，宿主必须是 POSIX 才能表达 mode。
- 不改 `makeDoctorLayout`/`makeHarness` 默认值，不改 `doctorReport` 的模拟平台——否则会改变其余用例的语义、减少 Windows 上的 Linux 覆盖。
- 保留文件内已有的 `if (process.platform !== "win32")` 局部 mode 断言写法。
- 不新增测试；这是 CI 可移植性修复，不是行为新增。

## 测试决策(Testing Decisions)

- Linux 本地：`npm test` 全量 + `tests/doctor-fix.test.ts` 单文件，确认 4 条仍执行且通过。
- Windows：GitHub Actions Windows job 必须绿；可用远程 Windows MCP 做一次 `tests/doctor-fix.test.ts` 定向复跑。
- 断言跳过数量：Windows 上 skipped 数 +4，Linux 不变。
- 不做权限行为的新测试：生产语义未变。

## 不做(Out of Scope)

- 让 Windows 真正强制 0600/0700（libuv 语义不支持，且生产代码已明确 ⏭️）。
- 修改 `src/doctor` 的检查/修复逻辑。
- 重构 doctor 测试 harness 或布局模拟。
- 处理其他 Windows CI 失败（本次日志只有这 4 条）。

## 进一步说明(Further Notes)

- Windows 的 `chmod` 只切换只读位，`stat.mode` 对普通文件恒为 0o666/0o444；POSIX group/other 位不可表达。
- 生产代码的选择是“win32 权限 ⏭️、存在性照查”，测试应尊重同一事实；强行在 Windows 上断言 0600 只会制造假红。
- 风险：纯测试改动，零生产行为变化；合并后 Windows CI 应恢复绿。
