# 1.9.0 真机验收：run 级工具时间线（spec #366 / #371）

- 日期：2026-12-02
- 版本：1.9.0（master `3bf76c3` / npm `pi-courier@1.9.0`）
- 目的：用真实 Matrix 房间（E2EE）验收「一个 run 一张时间线卡」及 A~G 场景

## 环境与拓扑

| 机器 | 部署 | bot 账号 | 版本 | E2EE | 验收房 | 工作目录 |
| --- | --- | --- | --- | --- | --- | --- |
| Linux 本机（`piremote` systemd 用户服务） | 生产实例升级 | `@test3:matrix.purplelin.com` | 1.8.1 → **1.9.0** | 开（Rust/SQLite） | `!DozZLRbLxKodXeCwXJ` | `/home/piremote/Projects/acceptance-190` |
| Windows 远程（`admin`，计划任务 `pi-courier`） | 测试实例升级 | `@agent-1794891188:matrix.purplelin.com` | 1.8.2 → **1.9.0** | 开（Rust/SQLite） | `!ikzOqmtnifZunIcUnN` | `D:\acceptance-190` |

- 两个实例使用**不同 bot 账号**，主账号 `@barry` 只作为管理员/受信用户同时测试两端。
- 验收用临时账号 `@agent-accept-1796201214`（设备 `YSPEJNPXGK`）驱动；测试期间临时加入两边 `auth.trustedUsers`，E 场景临时设为 `adminUserId`，测完已恢复。
- 测试端用 `matrix-bot-sdk 0.8.0` + Rust crypto 登录 tester，自动发加密消息、记录解密后的 bot 回复与编辑关系（`m.relates_to`）。
- 手工登记的项目房没有走 `/pmctl new` 的授权步骤，需在房内由受信用户发一次 `/enable trusted-only`，否则授权门会静默丢弃消息。

## 结论

| 场景 | Linux | Windows | 说明 |
| --- | --- | --- | --- |
| A 长 run 一张卡 | ✅ | ✅ | 25 个 bash + write + edit（+read），全部编辑同一张卡，终答独立 |
| B 错误轮不清卡 | ✅（部分） | ✅（部分） | 401 错误独立成条、上一张卡未被清；401 为终止性错误，**未触发 429 自动重试** |
| C 编辑失败退避 | ⏸ 未复现 | ⏸ 未复现 | 见下方限制；单测覆盖 |
| D 4000 字符滚动 | ✅ | ✅ | 旧卡约 3900~3950 字符停笔，新卡续写，STEP-1~40 无丢失/重复 |
| E 隐藏工具行 | ✅ | ✅ | off 后卡里只有旁白无工具行；status/on/auto 回执正确 |
| F run 中途重启 | ✅ | ✅ | 旧卡冻结在重启前，新 run 新卡 + 新终答 |
| G 逃生口 | ✅ | ✅ | `aggregateToolTurns:false` 后逐条消息，0 次编辑 |

**#371 不关闭**：C 场景未在真机复现，B 的 429 自动重试分支未走到；其余场景双端通过。

## 证据

### A：长 run 一张卡

- Linux：25 个 `echo STEP-N` + `write` + `edit` + `read` 共 28 次工具调用；27 次编辑全部指向同一条卡事件 `$zgTF4JdDCPL3Z4GpJbkL0us65bKIaoYsuYPYRbbNPpU`；终答为独立消息 `$AWbd2Th8pvQ…`。
- Windows：25 个 bash + write + edit；卡事件 `$q_u36X-6_bGPQ…` 被同事件编辑；终答独立 `$n6eRKh4wi…`。
- 两端日志均有：`[tool-timeline] run grouping=card visibility=show reason=owner`。

### B：错误轮不清卡（部分）

- Linux：临时把 `opencode-go` key 置为无效值后请求，bot 发出独立错误消息
  `❌ 本轮失败: 401: {"type":"authentication_error","message":"Invalid credential"}`；
  此前 C 运行留下的卡片保持 1538 字符不变。恢复 key 后，之前排队的消息被补答（`ERROR-OK` + `RECOVER-OK`），未丢失。
- Windows：同样得到独立 401 错误消息 `$aYY9Q25qk…`；此前的 FLAKY 卡片保持 1748 字符不变；恢复 key 后 `RECOVER-WIN-OK` 正常。
- 限制：401 是终止性错误，pi 不会自动重试；本场景未制造 429/5xx，因此 `auto_retry_start/end` 分支未在真机走过（单测覆盖）。

### C：编辑失败退避（未复现）

尝试过三种方式，均未得到干净的「编辑失败」：

1. 用 tester 撤回 bot 的卡片事件：Matrix 仍接受指向已撤回事件的编辑事件，编辑不失败。
2. 临时降低 bot 的 power level：tester 与 bot 同为 PL100，Synapse 拒绝降权（403）。
3. Windows 防火墙阻断 Matrix IP `38.55.193.147`：bot 已有 `Established` TCP 连接不受新规则影响，编辑继续成功；若重置网卡/中断已建立连接，会同时影响 LLM 与控制通道。

结论：当前环境无法在不破坏模型/控制链路的前提下复现编辑失败；需要 Synapse 管理端冻结账号/限速，或维护窗口断网。
该路径由 `tests/run-timeline.test.ts` 覆盖：1/2/4/8/16s 指数退避、耗尽后带 pending 换新卡、finalize 批量补发。

### D：4000 字符滚动

- Linux：旧卡 `$PKzZ8Q40mbI…` 在 3898 字符停笔；新卡 `$luvcs2zXw4d…` 从 STEP-23 开始；STEP-1~40 全部出现，旧卡在新卡创建后 0 次编辑；终答独立。
- Windows：旧卡 `$w4srBl7nO…` 在 3949 字符停笔；新卡 `$IYUab7U72…` 从 STEP-30 开始；STEP-1~40 全部出现；终答独立。

### E：隐藏工具行

- `/toggletools status`：`本房间工具流:显示(owner 单 bot 房);分组:时间线卡`
- `/toggletools off`：`✅ 本房间工具流已设为 off(当前:隐藏,原因:本房间强制隐藏)`
- 隐藏时执行两个 bash + 旁白：卡里只有旁白（Linux `$IxMe9…`，Windows `$sBKdG…`），**无 `🔧` 工具行**；终答 `HIDDEN-OK` 独立。
- `/toggletools on`：`显示,原因:本房间强制显示`
- `/toggletools auto`：`显示,原因:owner 单 bot 房`

### F：run 中途重启

- Linux：卡 `$-q7bCLXweCw…` 跑到 RESTART-11（869 字符）时 SIGKILL 服务；systemd 自动重启（新 PID 2504697），旧卡不再编辑；新 run 生成新卡 `$YXXSJQdCT…`（pwd）并终答 `NEW-RUN-OK`。
- Windows：卡 `$dsJqZAAClZ1…` 跑到 RESTART-4（302 字符）时 `taskkill /F /T` 杀进程树并重跑计划任务（新 PID 12376）；旧卡冻结；新 run 新卡 `$i8WY69Ym83V…` + `NEW-RUN-WIN-OK`。

### G：逃生口

- 两端临时设置 `aggregateToolTurns:false` 并重启；同一次短任务产生 **4 条独立消息**（用户消息、两条工具行、终答 `STREAM-OK`），**0 次编辑**（无 `m.replace`）。
- 测完已移除该配置并重启，恢复默认聚合。

## 附：发布/部署发现

1. **Windows npm 安装超时导致 crypto 原生库截断**：`npm install -g pi-courier@1.9.0` 在 600s 超时被切断，`matrix-sdk-crypto.win32-x64-msvc.node` 只有 5.5MB，sha256 与清单不符（`4a062b…` ≠ `5dce94…`），启动报 `ERR_DLOPEN_FAILED: not a valid Win32 application`。执行仓库自带 `scripts/ensure-crypto-native.mjs` 后从本地缓存恢复（sha256 校验通过），E2EE 正常。发布说明建议：网络慢的 Windows 机器安装后跑一次 doctor/ensure，或增加安装超时。
2. **Linux 模型凭据**：原 `opencode-go` key 所属 workspace 被禁用模型访问（403）；按用户决定复制 Windows 可用 key，并把 pi `defaultModel` 从 `glm-5.3-flash` 改为 `deepseek-v4.1-flash`，项目条目加 `model: opencode-go/deepseek-v4.1-flash` 避免既有会话钉在旧模型。
3. **手工登记项目房**：除在配置 `projects` 中加条目外，还需在房内发一次 `/enable trusted-only`；否则消息在授权门被静默丢弃，不会拉起 project pi。

## 当前状态与清理

- 两端均运行 **1.9.0**、E2EE 开启；管理员已恢复（Linux `adminUserId=@barry`，Windows 已移除临时 admin）；`aggregateToolTurns` 临时项已移除。
- 验收房与项目条目保留，便于复测；tester 已从两边 `trustedUsers` 与 `powerElevatedUsers` 移除，账号保留供以后复测（在验收房中仍有 PL100，属测试残留）；tester 客户端已停止。
- 已删除本次创建的凭据备份（piremote 的 `auth.json.bak-*` 与 `pi-courier.json.bak-1.9.0/accept/e-*`、Windows 的 4 个 `.bak-*`）；piremote 原有的 `pi-courier.json.bak`（2026-11-13）保留。
- #371 / #366 已按维护者决定关闭：C 场景接受单测覆盖。