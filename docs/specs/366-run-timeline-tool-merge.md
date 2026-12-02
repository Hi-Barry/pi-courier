# Spec #366: 工具调用消息聚合彻底重构 —— 一个 run 一张时间线卡

> issue: https://github.com/Hi-Barry/pi-courier/issues/366
> 状态: 已发布，拆票实施中（2026-12-02 自审更正后）

## 问题陈述(Problem Statement)

用户在 Matrix 里看 agent 跑长任务时，连续的工具调用仍然被拆成许多条独立消息：每条都带一次头像、一次时间戳，写文件（`write`）和多行 `bash` 还会把进度卡打断。用户已经经历多轮修复（#235 活卡、#242 代次、#248 旁白断链、#297 大段参数独立成卡），但问题反复出现，用户明确要求“彻底解决，不要再打补丁堆屎山”。

当前实现不是某一个 bug，而是**模型选错了**：

1. **按 turn 聚合，而不是按 run 聚合**。pi 每完成一条 assistant 消息就是一个 `turn_end`；活卡在每个 `turn_end` 上决定“开卡/编辑/清卡”。旁白、错误、大段参数、终答、`agent_start` 任何一个边界都可以清卡，连续调用天然被切碎。
2. **`standalone` 是补丁**。#297 为了避免多行参数把卡片正文搞乱，规定“任一字符串参数含换行 → 独立成卡 + 先清旧卡”。现在格式化层已经把换行压平、参数截断到 100 字符，这个“独立成卡”已经没有渲染上的必要性，只剩下打断卡片的副作用。
3. **一次编辑失败 = 整轮降级**。`editReply` 抛错后 `degraded=true`，本次 agent run 余下所有 `turn_end` 全部改走 `sendReply` 逐条直发，直到下一次 `agent_start`。Synapse 限速、E2EE 编辑失败、网络抖动都会触发，表现就是“先有一张卡，后面突然全散开”。
4. **房间模式把“可见性”和“分组方式”混在一起**。`showToolCalls: auto|on|off` 实际控制的是“开不开活卡”，`off` 仍然逐条显示工具行；`hideToolCalls` 又控制另一套可见性。两个轴纠缠，`auto` 还依赖 60 秒 TTL 的 bot 登记簿缓存，任务跑到一半模式会翻转。
5. **协作房判定把自己算成对端 bot**。`/pmctl new` 建房时 owner bot 会把自己写进房间登记簿；`roomToolCallsMode` 用“登记簿非空”判定协作房，没有排除自己，导致单 bot 的 owner 项目房也被判成协作房，`auto` 直接关掉工具卡。
6. **DM 的 `/toggletools` 是盲取反**。命令忽略 `on|off|auto` 参数，`/toggletools on` 在 DM 里反而把 `hideToolCalls` 设成 true，用户以为是“开”，实际是“隐藏”。

这些分支互相组合，例子测试无法覆盖；每次修一个边界，就会在另一个边界引入回归。要彻底解决，必须换模型、删旧分支、用不变量测试钉死，而不是继续加条件。

## 解决方案(Solution)

把“消息怎么发”从“回合编排”里彻底拿出来，改成一个 **run 级、追加式的时间线状态机**：

- **一个 agent run = 一条时间线卡**。工具调用行、旁白文本按发生顺序追加进同一张卡；只在卡片达到单条消息上限（4000 字符）时滚动到下一张卡。滚动是唯一允许“多张卡”的原因。
- **不再有 `standalone`**。`write`、多行 `bash`、`edit` 都只产出一行经过压平/截断的工具行，和安全调用一样进卡；不再清卡、不再独立成条。
- **旁白进卡，终答独立**。模型夹在工具调用之间的旁白按顺序进同一张卡；终答仍然是独立新消息（保留通知与状态脚注）。
- **错误/重试不清卡**。错误行作为独立消息发出（保证可见性），但当前时间线卡继续；重试成功后的工具调用继续追加到同一张卡。
- **编辑失败不再整轮降级**。失败按指数退避重试；重试耗尽就“定稿旧卡、带未落卡内容开新卡”；开新卡也失败时保留待落内容，终答时一次性批量补发。永远不回退到“每轮一条”。
- **可见性与分组彻底分开**：
  - 分组：全局 `aggregateToolTurns`（缺省开）+ Matrix 编辑缝；开 = 时间线卡，关 = 旧的逐条流（兼容逃生口）。
  - 可见性：全局 `hideToolCalls` 是 kill-switch；房间 `showToolCalls: auto|on|off` 只决定“本房间显示不显示工具行”，`off` 就是隐藏，不再表示“逐条”。
  - `auto`：owner 单 bot 房显示；guest 房或登记簿里有**对端** bot 时隐藏。判定排除自己，run 起点冻结，不再受 TTL 中途翻转影响。
- **命令语义修正**：DM 里 `/toggletools on|off` 明确设置显示/隐藏（不再盲取反），`/toggletools status` 显示当前模式、作用域和原因；项目房里 `auto|on|off` 只影响本房间可见性，回执说明“本房间”与原因。
- **删除旧代码，不是叠加新代码**：移除 `partitionToolCalls` / `ToolCallSegment` / `hasMultilineArg` / `standalone` 分支 / `degraded` 整轮标志；用一个新的 `RunTimeline` 状态机替代 `ToolTurnCards`，`WorkflowProgressCards` 与 bash 流式预览卡（#193）保持不动。

## 用户故事(User Stories)

1. 作为跑长任务的用户，我希望连续的工具调用始终刷新同一张进度卡，这样我不用在几十条消息里找上下文。
2. 作为跑长任务的用户，我希望 `write` / 多行 `bash` / `edit` 也只占卡片里的一行，而不是各自单独发一条消息。
3. 作为跑长任务的用户，我希望模型夹在工具调用之间的旁白按顺序出现在同一张卡里，这样进度是连续的故事，而不是被拆成“卡—旁白—新卡”。
4. 作为跑长任务的用户，我希望最终答案仍然是独立的一条消息并触发通知，这样重要结论不会被编辑吞掉。
5. 作为跑长任务的用户，我希望卡片超过单条消息上限时自动滚动到下一张，而不是被截断或丢内容。
6. 作为跑长任务的用户，我希望某一轮工具调用报错时先看到错误消息，但进度卡继续工作，而不是从头再开一张。
7. 作为跑长任务的用户，我希望自动重试期间进度卡继续累积，重试成功后接着写，而不是每次重试都换卡。
8. 作为 Matrix/Synapse 用户，我希望碰到限速或编辑失败时卡片会重试或换一张新卡，而不是突然退化成每轮一条刷屏。
9. 作为 E2EE 房间用户，我希望编辑失败时内容最终仍能送达，不丢工具行。
10. 作为手机用户，我希望一个长任务只产生少量通知（最终答案），而不是每一轮工具调用都震我一下。
11. 作为 owner 项目房用户，我希望 `auto` 模式在只有我一个 bot 的房间里正常显示工具卡，而不是被误判成协作房。
12. 作为协作房用户，我希望 `auto` 模式在真的存在对端 bot 时默认安静（隐藏工具行），而不是把工具行逐条刷出来。
13. 作为房间管理员，我希望 `/toggletools on` 在本房间明确“显示”，`off` 明确“隐藏”，`auto` 回到按房间类型，而不是猜当前状态取反。
14. 作为 DM 用户，我希望 `/toggletools on` 就是显示、`off` 就是隐藏、不带参数才是切换；我不希望 `on` 反而把工具隐藏。
15. 作为管理员，我希望 `/toggletools status` 告诉我当前生效模式、作用域和原因（例如“本房间 auto → 隐藏：登记簿有对端 bot @peer”），这样不用翻代码猜。
16. 作为维护者，我希望分组逻辑只有一个状态机，而不是 router 里散落的开卡/清卡/降级分支。
17. 作为维护者，我希望删除 `standalone` 和 `degraded` 这些补丁分支，而不是在它们上面继续加条件。
18. 作为维护者，我希望有属性测试随机生成“工具/旁白/错误/重试/限速/重启/溢出”的组合，并断言“不丢、不重、不乱序、最多一张活卡”。
19. 作为维护者，我希望分组与 auto 判定在 run 开始时确定，TTL、房间状态变化不会让同一个 run 中途换行为；显式命令（kill-switch、房间 on/off）则立即生效。
20. 作为旧部署/非 Matrix 用户，我希望 `aggregateToolTurns: false` 仍然逐字节回到旧的“每轮一条”行为，不因重构被迫升级。
21. 作为运维，我希望每个 run 有一条诊断日志（模式、可见性、原因、编辑失败次数），真机出问题能一眼定位。
22. 作为用户，我希望这次修复之后不用再为“为什么这次又拆开了”反复报 bug。
23. 作为跑长任务的用户，我希望工具行被隐藏或走逐条模式的房间里，typing 指示持续续期，静默期不像任务卡死。
24. 作为等结论的用户，我希望编辑持续失败也不会拖住最终答案——终答最多等一次立即补发尝试，不等重试链。

## 实现决策(Implementation Decisions)

### 1. 两个轴：分组 vs 可见性

- **分组（grouping）**：`card` | `stream`
  - `card`：启用时间线卡；全局 `aggregateToolTurns !== false` 且 `sendLiveCard` + `editReply` 双缝齐备。
  - `stream`：旧行为，逐 `turn_end` 发一条消息；`aggregateToolTurns: false` 或编辑缝缺失时使用。
  - 分组模式在 `agent_start` 解析一次，整个 run 冻结；mid-run 配置/房间变化只影响下一个 run。
- **可见性（visibility）**：`show` | `hide`，解析规则分两层（自审更正：消除“现读现判”与“快照冻结”的自相矛盾）：
  - **每回合现读**：全局 `hideToolCalls === true` → `hide`（kill-switch 立即生效）；房间显式 `showToolCalls: on` → `show`、`off` → `hide`（命令立即生效）。
  - **run 起点冻结**：房间 `auto` 的判定结果（guest 房 / 登记簿对端 bot）在 `agent_start` 解析一次，整 run 沿用；TTL 过期、登记簿中途变化不翻转本 run。
  - 可见性**只过滤工具行**，不影响旁白、终答和卡片分组；`stream` 路径同样吃这份有效可见性（否则 off=隐藏在全局关聚合时失效）。
- 现有的 `showToolCalls` 语义从“开不开活卡”改为“显示不显示工具行”。这是有意的语义修正：命令名和 README 一直是“显示开关”，代码却把它当“聚合开关”，两者不一致。逐条流的逃生口继续由全局 `aggregateToolTurns: false` 提供。
- **typing 续期跟随新语义**（自审补漏，#299 票06 机制迁移）：`visibility=hide` 或 `grouping=stream` 的房间按现有 5s 节流续期 typing，`turn_end` 主动停；`show+card` 房活卡表活、不叠加 typing。

### 2. `RunTimeline` 状态机

新增一个状态机模块（`card-session.ts` 内或独立 `run-timeline.ts`），router 只负责把 pi 事件翻译成状态机输入，并把状态机输出的出站动作交给现有 `sendLiveCard` / `editReply` / `sendReply`。

**卡局部渲染（自审更正 P0）**：运行时状态只维护“本卡已落文本 + 未落新条目”，**不维护 run 级全量条目账本**。全量渲染会在滚动后把旧卡内容重新渲染进新卡，造成内容重复与反复滚动的死循环；卡局部模型与现有 `LiveCard.text` 累积语义一致，且内存有界（长任务不无限增长）。不变量测试从出站调用重建房间时间线，不依赖内部账本。

状态形状（决策用伪代码，不是最终实现）：

```ts
type Grouping = "card" | "stream";
type Visibility = "show" | "hide";

interface RunState {
  generation: number;      // 与 CardGeneration 对齐，重启/清卡递增
  grouping: Grouping;      // agent_start 冻结
  autoVisibility: Visibility; // agent_start 冻结（仅 auto 判定部分）
  card?: {
    eventId: string;
    text: string;          // 本卡已落卡全文（编辑=设为全文语义）
    failures: number;      // 连续编辑失败计数（成功即清零）
  };
  pending: string[];       // 尚未落卡的渲染块（工具行块/旁白块）
  flushTimer?: Timer;      // 合并窗口尾部定时器，状态机独占
}
```

事件与转移：

```text
agent_start:
  generation++；取消 flushTimer
  grouping / autoVisibility 解析并冻结
  放弃旧卡编辑权（卡片留在房间，不删除）；清空 card/pending

turn_end(message):
  ── 保留现有前置分支，顺序不变（自审更正 P1）──
  1. buildTurnReply 后 fullText === null（aborted/空轮）→ 早退，
     不发消息、不动卡、不释放绑定
  2. recap 捕获判定优先：settled → finalize；wait → 不动卡；均早退
  3. 错误轮 fallbackStreak 计数照旧
  ── 然后才进时间线 ──
  visibility = 现读(kill-switch/显式 on/off) ?? autoVisibility
  entries = parseTurn(message, visibility)   // narration 块 + 工具行块
  若 grouping = stream:
      按旧路径发一条（旁白 + 过滤后工具行），结束
  若 stopReason = error:
      发独立错误消息（旁白 + 错误行），不进卡、不清卡，结束
  若 entries 非空:
      追加到 pending；scheduleFlush()        // 合并窗口，见 §3
  若本轮无工具调用且 fullText 非空（终答）:
      finalize()                            // 见下
      发终答独立消息（含状态脚注）
      绑定释放逻辑保持现状原位

agent_end(willRetry):
  willRetry === true → 不动卡（自动重试继续，自审更正 P1）
  否则 → finalize()

agent_settled:
  finalize()（兜底，prompt/continue 异常逃出路径）

restart / generation bump:
  取消 flushTimer；放弃旧卡编辑权；清空 card/pending
  在途编辑靠 CardGeneration 作废

config/room change:
  kill-switch 与显式 on/off 下一回合生效；grouping/autoVisibility 不变
```

**finalize 契约**（所有退出路径共用，自审更正 P0/P1）：

```text
finalize():
  取消 flushTimer
  若 pending 非空：做「一次立即 flush 尝试」——不等退避、不重试
    成功 → pending 清空
    失败 → pending 按 splitMessage(4000) 批量普通消息补发（一组，不是每轮一条）
  放弃本卡编辑权（卡片留在房间作为记录）；清空 card/pending
```

终答因此最多被一次网络往返拖住，不会被重试链阻塞；批量补发在终答消息之前入队（per-room FIFO 保证顺序）。

### 3. 追加与合并（coalescing）

- **窗口复用 `workflowCardThrottleMs`**（默认 3s；自审更正 P1：不新增第二套限速参数，对齐 #193 “零新增配置项”口径）。
- **首帧立即**：无卡时第一次 flush 立即 `sendLiveCard`（进度首现不延迟）。
- **编辑走“立即尝试 + 尾部定时器”**：距上次成功编辑不足窗口 → 跳过本次，但保证窗口尾部有一次定时器 flush——纯 skip 节流会让长工具执行期间卡片停更到下一个事件，尾部定时器保证最后一批条目最多延迟一个窗口落卡。
- 每次 flush：`nextText = card.text + "\n\n" + pending.join("\n\n")`（卡局部，块间空行；同 turn 工具行块内单换行）；无卡 → 开卡；有卡 → `editReply(eventId, nextText)`；成功 → `card.text = nextText`、pending 清空、failures 清零。
- **定时器生命周期是状态机契约**：flushTimer 每 rpc 至多一个；finalize、清卡、重启、generation bump 一律先取消；定时器触发的 flush 同样经 per-rpc FIFO 出站链与代次校验。配测试钉住“finalize 后不再有迟到编辑”。

### 4. 滚动（唯一的多卡来源）

复用现有溢出机件（自审更正 P0：只切**新文本**，不重渲染历史）：

- flush 时若 `card.text + pending` 超 `CHAT_MESSAGE_SPLIT_LIMIT`（4000）：
  - 先对旧卡做最后一次编辑，定稿为 `card.text`（既有累积，不含新条目）。
  - 新文本（pending 拼接）按 `splitMessage` 切块；前 n-1 块普通消息直发，最后一块 `sendLiveCard` 作新活卡，`card.text = 最后一块`。
  - 旧卡 event_id 从状态删除，永不再编辑。
- 定稿编辑失败 → 走 §5 失败路径（旧卡停在最后成功态，内容不丢）。
- 滚动开新卡失败 → 清卡状态、pending 保留，下次 flush 自然重试开卡（与现有“失败即不留状态”不变量一致）。
- `splitMessage` 的围栏感知逻辑复用，不新写切分。

### 5. 编辑失败：退避重试 + 换卡，不整轮降级

- `editReply`/`sendLiveCard` 抛错：**纯指数退避** 1s → 2s → 4s → 8s → 16s，最多 5 次（自审更正 P2：不解析 SDK 错误形状/`retry_after_ms`——matrix-bot-sdk 无稳定字段，解析它是新的上游镜像债；将来若需读限速提示，放 transport 适配层，不进 router）。
- 重试期间新条目继续进 pending，不丢；重试经尾部定时器/下次 flush 驱动，不阻塞出站链上的其他步骤。
- 重试耗尽（failures ≥ 5）：
  - 用 **pending 内容**（不是全量历史）开一张新卡；成功则旧卡保持最后成功态，新卡继续累积。
  - 开新卡也失败：pending 保留，下次 flush 再试；直到 finalize 仍失败 → 按 §2 finalize 契约批量补发。
- 删除 `degraded` 整轮标志。失败是卡片级、可恢复的，不允许把整个 run 降级成逐条。
- `CardGeneration` 继续用于“清卡/重启后在途写回作废”；所有清卡路径仍只经一个入口递增代次。

### 6. 模式判定与登记簿

- `botRegistry` 增加“对端 bot”读法（或在 router 过滤）：`peerBots(roomId, selfId)`，排除 `roomOps.getBotUserId()`。
- `auto` 判定：`isGuestRoom(roomId) || peerBots.length > 0` → `hide`；否则 `show`。结果在 `agent_start` 冻结（§1）。
- 登记簿读取失败：沿用旧缓存；无旧缓存按“无对端 bot”处理并留 warn 日志（与现有失败语义一致）。
- `auto` 冻结用的登记簿快照在 run 起点用 `lastKnown()` 同步取一次（`handleEvent` 是同步事件路径，不能 await 房间 API，否则会与 turn 事件竞态）；触发本次 run 的入站消息已由 botFilter 的 `botsOf` 保温，快照通常就是最新。命令/status 走 `botsOf` 主动刷新。代价：无触发消息的自动 run、或对端 bot 在快照之后才加入，本次 run 按快照处理，下一次 run 生效。

### 7. 命令语义

- **DM（全局作用域）**：
  - `/toggletools`（无参数）：取反当前 `hideToolCalls`，兼容旧行为。
  - `/toggletools on|show`：`hideToolCalls=false`。
  - `/toggletools off|hide`：`hideToolCalls=true`。
  - `/toggletools status`：显示全局可见性 + 生效分组 + 原因。
  - 未知参数：回 usage，不执行。
- **项目房（房间作用域）**：
  - `/toggletools auto|on|off`：写房间 `showToolCalls`；回执带“本房间”与生效原因。
  - `/toggletools status`：显示本房间生效可见性、原因、分组模式、编辑缝是否可用。
  - 非管理员沿用现有拒绝文案。
- **作用域边界**（自审补漏）：status 与房间级参数仅在 DM + 多项目项目房生效；普通群聊/非项目房维持现状透传 pi，不新增拦截。
- 回执必须说明作用域（“全局” vs “本房间”），不再让用户猜。

### 8. 清理与模块边界

- `formatting.ts`：删除 `ToolCallSegment`、`partitionToolCalls`、`hasMultilineArg`；**`formatToolCalls` 保持 string 返回签名**（自审更正 P2：行数组 join("\n")，stream 路径与非聚合输出逐字节不变）；`formatToolCallLine` 保留压平 + 截断，仍是“一行”口径唯一住处。
- `card-session.ts`：`ToolTurnCards` 由 `RunTimeline` 状态机替代；`WorkflowProgressCards`、`CardGeneration`、`RpcRestartHooks` 保留。
- **三台卡机并列互不触碰**（自审补漏）：工具时间线卡、工作流进度卡、bash 流式预览卡（#193）共用编辑缝与代次机件，但各自独立状态；工具时间线的清卡/finalize 不得触碰后两者的卡片，反之亦然。
- `message-router.ts`：`turn_end` 分支收敛为“保留前置分支 → 解析条目 → 喂状态机”；删除 standalone 段循环、`isDegraded` 预判、错误轮绕过聚合的特殊分支；空内容早退、recap 捕获、fallbackStreak 计数、绑定释放四个现有语义原位保留。
- `admin-commands.ts`：`/toggletools` 解析参数与作用域；新增 status。
- `bot-registry.ts` / `matrix-rooms.ts`：对端 bot 读法；登记簿写入侧不动。
- README 双语、i18n 双表同步；`src/i18n/zh.ts` 为键集基准。

### 9. 诊断

- 每个 run 在 `agent_start` 打一条 info：`[tool-timeline] run=<generation> grouping=<card|stream> visibility=<show|hide> reason=<owner|guest|peer-bot|global-hide|config>`
- 编辑失败 warn 带重试次数与最终落点（same-card / new-card / batch-fallback）。
- `/toggletools status` 与日志字段同源，避免“日志说一套、命令说一套”。

## 测试决策(Testing Decisions)

### 好测试的标准

- 只断言**房间可见行为**：`sendLiveCard` / `editReply` / `sendReply` 收到了什么、顺序如何；不断言内部状态字段。
- 测试里用出站调用重建“房间时间线”（每张卡取最后一次成功编辑全文 + 普通消息序列），断言用户最终看到的内容：卡片文本、消息条数、顺序、是否有重复/丢失。
- 属性测试断言**不变量**，而不是逐例枚举；随机事件序列 + 随机失败计划，任何 seed 都不能违反不变量。

### 测试缝

- **唯一行为缝**：`createMessageRouter` 的出站依赖（`sendReply` / `sendLiveCard` / `editReply`），与 `tests/router-livecard.test.ts` 现有做法一致。
- 纯函数测试：`formatToolCallLine` / `formatToolCalls` / 渲染拼接直接测字符串；`admin-commands` 的命令解析直接测纯函数。
- 不新增 transport 缝；Matrix 适配层只做透传，已有测试覆盖。
- 属性测试跑在同一条 router 缝上：用 `fast-check` 生成事件序列与故障序列，驱动 router，重建房间时间线。

### 必测场景

1. 长 run（20+ 个 `turn_end`，混合单行/多行参数）→ 恰好一张活卡，终答一条，中间没有 `sendReply`。
2. `write` / 多行 `bash` / `edit` → 全部进卡，不产生独立消息，不清卡。
3. 旁白 + 工具同 turn、跨 turn 交错 → 旁白按序进卡，不单独成消息。
4. 错误轮 → 独立错误消息；卡片不清，后续工具继续追加。
5. 自动重试（`agent_end willRetry=true` → 后续 turn）→ 卡片不定稿、继续同一张卡；重试回执独立。
6. 溢出滚动 → 旧卡定稿为既有累积（不含新条目）、新卡只装新文本；**滚动后继续追加不重复旧内容**（P0 回归钉）；内容拼接完整。
7. 编辑失败一次 → 退避后重试成功，同一张卡；无重复内容。
8. 编辑失败耗尽 → 新卡只带 pending 内容；旧卡不变；不出现逐轮直发。
9. 开新卡也失败 → finalize 时批量补发 pending；内容不丢；补发在终答之前。
10. **终答不被退避阻塞**：编辑持续失败时终答延迟 ≤ 一次立即 flush 尝试（P0 回归钉，用假件时钟断言）。
11. `agent_start` 跨 run → 旧卡不再编辑，新 run 新卡。
12. 重启/generation bump → 在途编辑作废；新 run 新卡；**finalize/重启后 flushTimer 不再有迟到编辑**（定时器契约钉）。
13. `auto` + 登记簿只有自己 → `show` + 卡；登记簿有对端 bot → `hide`；guest → `hide`；run 起点缓存过期也能正确判定（主动读）。
14. 登记簿缓存 60 秒过期在 run 中途 → auto 判定不翻转（run 起点冻结）。
15. `hideToolCalls` / 房间显式 on/off mid-run 切换 → 下一回合立即生效；卡片分组不变、不换卡。
16. `aggregateToolTurns: false` → 旧逐条行为逐字节保持（兼容钉）；stream 路径同样吃房间可见性过滤。
17. 编辑缝缺失/非 Matrix → 旧逐条行为保持。
18. **空内容/aborted 轮 → 不发消息、不动卡、不释放绑定**（P1 回归钉，现有语义保留）。
19. recap 捕获优先于时间线：settled 一并 finalize，wait 不动卡（现有语义保留）。
20. DM `/toggletools on` → 显示（不是隐藏）；`off` → 隐藏；无参数 → 切换；未知参数 → usage。
21. 项目房 `/toggletools auto|on|off` → 本房间可见性正确；回执带作用域与原因；status 正确；普通群聊透传不变。
22. typing 续期：hide 房 / stream 房续期，show+card 房不叠加；turn_end 主动停。
23. 合并窗口：窗口内多 turn 合并成一次编辑；窗口尾部定时器保证最后一批落卡；首帧开卡不延迟。
24. 三台卡机互不触碰：工具时间线 finalize 不影响工作流卡与 bash 预览卡的编辑权。
25. 属性测试不变量（见下）在随机序列上成立。

### 不变量（属性测试断言）

1. **不丢**：每个可见条目（工具行/旁白）在最终房间内容里恰好出现一次（滚动切块也算）。
2. **不重**：编辑/重试/滚动不会让同一条目重复出现——尤其滚动后新卡不得包含旧卡已落内容。
3. **不乱序**：条目按发生顺序出现在卡片序列里；批量补发在终答之前。
4. **最多一张活卡**：任意时刻只有一个 event_id 可被编辑；所有编辑指向它；finalize 后零编辑。
5. **不刷屏**：`card` 模式下，工具轮不产生 `sendReply`（错误/终答/批量兜底/滚动前 n-1 片除外）。
6. **失败可收敛**：编辑失败只会导致重试或换卡，不会导致整轮降级；内容最终送达。
7. **模式稳定**：同一个 run 内 `grouping` 与 auto 判定不变；显式可见性变化不引起换卡。
8. **重启安全**：generation bump 后，旧的在途编辑与定时器不能写进新卡。
9. **终答有界等待**：终答前的卡片结算至多一次立即尝试，与退避链无关。

### 先例

- `tests/router-livecard.test.ts`：出站调用记录 + 顺序断言。
- `tests/router-collab-gate.test.ts`：房间模式/登记簿假件。
- `tests/formatting.test.ts`：工具行压平/截断的纯函数测试。
- `tests/attachments.test.ts` / `tests/matrix.test.ts`：`fast-check` 属性测试先例。
- `tests/router-workflow-progress.test.ts`：节流 skip 模式与假件时钟先例。

### 真机验证

- Synapse + E2EE 房间跑 50+ 步工具循环（包含 `write` / 多行 `bash` / `edit` / 旁白 / 错误 / 重试）。
- 人为制造一次编辑失败（断开 Matrix 或注入限速），确认卡片重试/换卡，不逐条刷屏；终答不被拖住。
- 任务中途 `/reload`，确认旧卡不再编辑、新 run 新卡。
- 检查日志 `[tool-timeline]` 与 `/toggletools status` 一致。

## 不做(Out of Scope)

- agent 自己调 bash 的工具输出流式（`tool_execution_update` 进卡）——与消息分组是两个问题，另行决策。
- 工作流进度卡（`WorkflowProgressCards`）与 bash 流式预览卡（#193）的行为改动。
- Matrix 线程、reaction、富文本折叠等展示形式。
- 终答的发送/重试策略、状态脚注内容。
- 每个房间单独配置“分组模式”（本次只把可见性做成房间级；分组仍是全局开关）。
- 非 Matrix transport 的新编辑能力。
- 解析 Matrix SDK 限速错误内部形状（`retry_after_ms` 等）——若将来需要，属 transport 适配层职责。
- 旧版逐条模式的删除：`aggregateToolTurns: false` 永久保留为逃生口。

## 进一步说明(Further Notes)

- **为什么按 run 而不是按 turn**：turn 是 pi 的内部实现细节，用户感知的单位是“一次任务”。按 run 分组，边界唯一、可预测；按 turn 分组，任何新事件类型都会变成新的“断卡点”。
- **为什么旁白进卡**：旁白是进度的一部分；把它放进卡里，时间线连续，也不会出现“卡片在上、旁白在下、卡片继续编辑在上方”的视觉错位。终答仍然独立，通知语义不受影响。（用户已确认）
- **为什么删 `standalone`**：参数已经压平并截断，工具行本身就是安全的单行文本；“大段参数独立成卡”解决的是渲染问题，但代价是打断卡片。现在渲染问题已经在格式化层解决，独立成卡只剩副作用。
- **为什么失败只重试/换卡，不降级**：用户要的是“连续”，不是“失败后回到旧版刷屏”。失败是局部可恢复的，状态机应该继续维护“一张活卡”的不变量。
- **为什么需要属性测试**：事件空间是组合爆炸的（工具/旁白/错误/重试/限速/溢出/重启/模式变化）。例子测试只能钉住已知路径；不变量测试才能防止下一次修改在未知组合上回归。
- **迁移与发布**：这是一次行为修正，建议 minor 版本；README 双语说明“一个 run 一张卡”“off=隐藏”“DM 命令语义”。`aggregateToolTurns: false` 保持旧行为，给不愿升级的用户逃生口。
- **施工顺序建议**：先写状态机与属性测试（红），再替换 router 聚合路径，最后删除 standalone/degraded 旧分支与修命令语义；每一步都保持门禁全绿，不做大爆炸合并。

## 评审记录（2026-12-02 自审更正）

初稿存在以下缺陷，已全部更正进正文（本节留档防回退）：

| 级别 | 初稿缺陷 | 更正 |
|---|---|---|
| P0 | `renderTimeline(entries)` 全量渲染与“滚动后新卡只装末块”矛盾：滚动后下一次 flush 把全部历史重新渲染进新卡 → 内容重复 + 反复滚动死循环 | 改卡局部渲染（`card.text + pending`）；滚动只切新文本，复用现有溢出机件；删除 run 级 entries 账本（同时解决长任务内存无界） |
| P0 | 终答先 flushNow 再发，而 flush 走最长 30s×5 退避 → 编辑持续失败时终答被阻塞数分钟 | finalize 契约：一次立即尝试，失败即批量补发，然后发终答；退避只用于 run 进行中 |
| P1 | `agent_end → finalize` 无条件执行，但上游 `agent_end` 带 `willRetry`（已核实 router 可见）→ 自动重试被断卡，违反自身不变量 | `willRetry === true` 不动卡；`agent_settled` 无条件 finalize 兜底 |
| P1 | 伪代码“无工具调用 = 终答 → 发终答”丢失现有 `fullText === null` 早退 → aborted/空轮发空消息 | 显式保留四个前置语义：空内容早退、recap 捕获优先、fallbackStreak 计数、绑定释放原位 |
| P1 | 新造内部 1000ms 合并窗口，违反 #193 立的 `workflowCardThrottleMs` 配置单点 | 复用 `workflowCardThrottleMs`（默认 3s）；首帧立即 + 窗口尾部定时器（纯 skip 会让长工具执行期卡片停更）；定时器生命周期入状态机契约并配测试 |
| P1 | “可见性每回合现读”与“auto 对端判定 run 起点快照”同段矛盾 | 分层：kill-switch 与显式 on/off 每回合现读；auto 判定 run 起点冻结（起点 lastKnown 同步快照，触发消息已保温；命令/status 主动刷新） |
| P2 | 解析 SDK `retry_after_ms`（grep 证实 matrix-bot-sdk 无稳定字段）= 新的上游镜像债 | 纯指数退避 1/2/4/8/16s；错误形状解析列入 Out of Scope |
| P2 | 可见性 hide / stream 房丢失 typing 续期（#299 票06 机制键在旧模式上） | typing 跟随新语义：hide 或 stream 续期，show+card 不叠加 |
| P2 | `formatToolCalls` 签名写“数组/文本”含糊 | 钉死 string 返回，stream 路径逐字节不变 |
| P2 | stream 逃生口未声明吃可见性过滤 | stream 路径同样按有效可见性过滤工具行 |
| P2 | 与 bash 流式预览卡（#193）/工作流卡的边界未声明 | 三台卡机并列互不触碰，共用缝与代次机件；配测试 |
| P2 | `/toggletools status` 作用域未界定 | 仅 DM + 项目房；普通群聊维持透传 pi |

## 代码审查整改（2026-12-02，票 1）

两轴 code-review（Standards / Spec）对票 1 的发现与整改：

| 轴 | 级别 | 发现 | 整改 |
|---|---|---|---|
| Spec | P0 | finalize 的立即尝试触发滚动后，`sendReply` 中途失败时剩余切片留在 `rollover`、`pending` 已空，catch 后直接清状态 → 内容丢失 | finalize 在 attempt 后再 drain 一次 rollover；补 P0 回归测试（滚动第一片失败一次，断言所有块恰好一次） |
| Spec | P1 | 退避第 5 次失败即放弃，16s 档永不触发 | `failures <= max` 才排重试，1/2/4/8/16s 五档全可达，第 6 次失败耗尽；补 16s 档测试 |
| Spec | P1 | 退避耗尽换卡把 pending 全文直接 `sendLiveCard`，可超单条上限 | 超限时改走 rollover 切片（滚动仍是唯一多卡来源） |
| Spec | P1 | finalize 预存 rollover 补发一失败就 `break`，后续切片全丢 | 改为逐片尝试、失败记日志并继续；失败片内容写入日志可恢复 |
| Standards | 硬违规 | 测试断言 `activeCardId`/`pendingBlockCount` 内部状态，与“只断言房间可见行为”矛盾 | 删除两个诊断 getter 与全部内部断言；改用开卡/编辑/普通消息行为断言 |
| Standards | 硬违规 | `run-timeline.ts` 另立 4000，违反常量单源 | 新增 `card-limits.ts` 单一 `CHAT_MESSAGE_SPLIT_LIMIT`（票4 由 `LIVE_CARD_SPLIT_LIMIT` 改名），活卡与时间线共用 |
| Standards | 硬违规 | 退避注释写 16s 但实现只有 1/2/4/8 | 同 Spec P1，已修 |
| Standards | 判断题 | `beginRun`/`restart`/`finalize` 三处重复字段重置清单 | 收敛到 `resetRunState()` 单点 |
| Standards | 判断题 | `flushNow` 入队后才读 generation，跨 `beginRun` 的旧调用可能 flush 新 run | 代次在入队前捕获，任务开头校验 |
| Standards | 判断题 | 属性测试在状态机端口而非 router 缝 | 票 1 是纯模块缝；router 出站缝的同类属性测试在票 3，测试头已注明 |
| Standards | 判断题 | `maxCardChars`/`maxFailures`/`backoffBaseMs` 像测试钩子 | 判定为策略覆盖口：缺省即 spec 值，测试用于免构造 4000 字符与免真实等待；已在选项注释说明 |

票 1 整改后门禁：typecheck / lint / build 绿，122 文件 2031 通过 4 skipped；`run-timeline.test.ts` 21 条（含 P0 与 16s 回归钉）。

## 代码审查整改（2026-12-02，票 2）

两轴 code-review 对票 2 的发现与整改：

| 轴 | 级别 | 发现 | 整改 |
|---|---|---|---|
| Standards | 硬违规 | spec 留档只在票 1 分支，票 2 分支缺 `366-*.md` | 把最新 spec 复制进票 2 分支并随 PR 提交 |
| Standards | 判断题 | `autoVisibility` 只按 rpc 记账、不记 roomId；共享默认 rpc 中途改绑房间会套用旧房判定 | 快照改为 `{roomId, visibility, visibilityReason}`；`autoFor(rpc, roomId)` 校验房间，不匹配则回落实时判定 |
| Standards | 判断题 | `agent_start` 的 typing 续期块先读上一 run 旧快照，之后才写新快照 | auto 快照写入前移到 typing 块之前；`agent_start` 后段只负责清卡 |
| Standards | 判断题 | `BotRegistry.cached()` 已无引用；`groupingReason` 算出但无读者 | 删除 `cached()`；status 接入 `groupingReason`（stream 时显示“配置关闭/编辑缝缺失”） |
| Standards | 判断题 | `RoomToolMode.reason` 与 `groupingReason` 命名不对称，类型名未体现双轴 | 改名 `RoomToolPolicy` / `visibilityReason` |
| Standards | 判断题 | typing 条件 `hide||stream` 复制两处 | 收口 `needsTyping(policy)` |
| Standards | 判断题 | 房间回执复用 admin 命名空间的 i18n 碎片 | 新增 `collab.tools.visibility.*` / `collab.tools.grouping.*` 房间命名空间键 |
| Standards | 判断题 | 显式 on/off 也主动刷新登记簿，只为装饰回执，多打一次房间状态 | 仅 `auto` 才 `resolveAutoVisibilityFresh` |
| Spec | 缺失 | DM status 无原因；房间 status 无“编辑缝是否可用” | DM status 加“默认显示/全局隐藏开关”；房间 grouping 带 configOff/noSeam 原因 |
| Spec | 缺失 | 测试缺 mid-run 显式开关、全局 hide、hide+card typing、起点 TTL 过期 | 补 6 条 router 测试 + 1 条跨房快照测试 |
| Spec | 说明 | run 起点未 `await botsOf`，改用 `lastKnown` 同步快照 | `handleEvent` 是同步事件路径，await 会与 turn 事件竞态；触发消息已由 botFilter 保温，命令/status 主动刷新；代价已写入 §6 |
| Spec | 延后 | hide 时旁白仍走非聚合 `sendReply`，未进卡 | 属票 3 run 级时间线接线范围（当前仍是旧 ToolTurnCards）；票 3 覆盖“可见性只过滤工具行、不影响旁白进卡” |

票 2 整改后门禁：typecheck / lint / build 绿，121 文件 2024 通过 4 skipped；票 2 相关测试 68 条全绿。

## 代码审查整改（2026-12-02，票 3）

两轴 code-review 对票 3 的发现与整改：

| 轴 | 级别 | 发现 | 整改 |
|---|---|---|---|
| Standards | P0 | 终答 `await finalize()` 排在无超时的 per-rpc queue 后；在途 `editReply` 挂起会无限拖住终答 | `finalize()` 增加 2s 有界等待：超时先放行终答，finalize 任务后台继续收敛；补“在途编辑挂起仍发终答”回归测试 |
| Standards | P1 | recap settled 用 `void finalize()`，交接卡投递可能先于迟到工具行 | `deliverRecapCard` 开头 `await timelineFor(rpc)?.finalize()`；turn_end settled 分支不再 fire-and-forget |
| Standards | P1 | 终答/逐条流两段 dispatch 重复 chunks/footer/sendReply | 收敛 `dispatchText(finalizeCard)` 单点；错误/终答/stream 共用 |
| Spec | P1 | 错误轮新分支不挂状态脚注，违反旧通用路径语义（尤其 stream 逃生口） | `dispatchText` 在 `!pendingTools` 时统一 appendStatusFooter；补“错误轮无工具仍挂脚注”测试 |
| Spec | P1 | `resolveGrouping()` 每回合现读，未按 spec §1 在 run 起点冻结；mid-run 翻转会遗留旧卡 | 新增 `groupingSnapshot` WeakMap，`agent_start` 写入；turn_start/turn_end 传快照；补“mid-run 改 aggregateToolTurns 只影响下一 run”测试 |
| Standards | 判断题 | `order` 夹具只写不读；缺 router 缝的 rollover/编辑失败/多行 bash 用例 | `order` 用于断言；补 4000 溢出、编辑失败重试、终答有界、多行 bash、错误脚注、grouping 冻结用例 |
| Standards | 判断题 | `standalone`/`partitionToolCalls` 仍在 formatting（spec 要求删除） | 属票 4 contract 范围（本票只停止 router 使用，旧逐条流仍依赖 `formatToolCalls`）；票 4 删除并迁移测试 |

票 3 整改后门禁：typecheck / lint / build 绿，122 文件 2036 通过 4 skipped；`router-livecard.test.ts` 18 条（含 fast-check 属性测试与 P0 有界等待回归）。

## 代码审查整改（2026-12-02，票 4）

两轴 code-review 对票 4 的发现与整改：

| 轴 | 级别 | 发现 | 整改 |
|---|---|---|---|
| Standards | 判断题 | `card-limits.ts` 注释称与普通消息分片共用，但 router 仍写死 3 处 4000 | router 三处 `splitMessage` 改用 `CHAT_MESSAGE_SPLIT_LIMIT`，注释与事实一致 |
| Standards | 判断题 | `RUN_TIMELINE_MAX_CARD_CHARS` 与 `CHAT_MESSAGE_SPLIT_LIMIT` 同值双名（Middle Man） | 删除别名，`run-timeline` 直接使用共享常量 |
| Standards | 判断题 | `run-timeline.ts` 头注释仍以已删除的 `ToolTurnCards` 作对照 | 改为“旧实现（turn 级活卡，已在票 4 删除）” |
| Standards | 判断题 | `restart-hooks` 注释/测试仍用 `tool-turn-card` 僵尸键 | 注释改“时间线/工作流/降级链”；测试键改 `run-timeline` |
| Standards | 判断题 | `config.ts` 注释仍写“活卡按 4000 滚动” | 改为“时间线卡” |
| Spec | 判断题 | `LIVE_CARD_SPLIT_LIMIT` → `CHAT_MESSAGE_SPLIT_LIMIT` 改名属票 4 未要求 | 保留新名（旧名在活卡删除后已误导），spec §4 与票 1 整改记录同步改名 |
| Spec | 判断题 | `formatToolCalls` 与旧切段输出逐字节一致；工作流卡/bash 预览卡未误伤 | 无需改动 |

票 4 整改后门禁：typecheck / lint / build 绿，122 文件 2032 通过 4 skipped；旧符号 `partitionToolCalls`/`ToolCallSegment`/`hasMultilineArg`/`ToolTurnCards`/`CardDirectSend` 全仓零引用。

## 票 5 文档与真机验证记录（2026-12-02）

- README 双语更新：一个 run 一张卡、旁白进卡、write/多行 bash/edit 不独立成条、错误/重试不清卡、4000 滚动、编辑失败退避/换卡/终答 2s 有界等待、`off=隐藏`、`aggregateToolTurns:false` 逃生口、DM/项目房 `/toggletools` 语义与 status。
- 诊断日志：`agent_start` 输出 `[tool-timeline] run grouping=<card|stream> visibility=<show|hide> reason=<...>`，与 `/toggletools status` 同源字段。
- 真机清单：`docs/verification/366-run-timeline-real-machine.md`（A 长 run 一张卡 / B 错误重试 / C 编辑失败 / D 4000 滚动 / E 隐藏 / F 中途重启 / G 逃生口）。
- **状态**：文档、日志、i18n 已完成；真机执行需要部署方的 Synapse/E2EE 房间与 bot 凭据（开发机无生产凭据），issue #371 保持 open，验收证据贴回该 issue。




