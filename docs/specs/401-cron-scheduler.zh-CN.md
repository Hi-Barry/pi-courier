# Spec #401:Cron 调度器 —— 到点在频道自己的会话里跑一段存好的提示词

[English](401-cron-scheduler.md) | [简体中文](401-cron-scheduler.zh-CN.md)

> issue: 本仓库自有需求(上游无对应票面)。姊妹票:issue #117(`/remind` 一次性文本提醒)
> —— 那张管「到点说一句话」,这张管「到点干一次活」。
>
> 提出于 2026-12-02。命名说明:原始需求写的是 `401-cron-schedular`,文件名按正确拼写取
> `401-cron-scheduler.md`。
>
> 评审结论(2026-12-02):三条已定 —— 重叠跳火(不叠加、不刷屏)、只用桥的本地时区
> (`tz` 归后续票)、spec 双语(en + zh-CN)。

## 问题陈述

`/remind`(issue #117)已经有钟、有落盘的 store,以及与之配套的那套纪律。但它按设计就
是这张票**不是**的两样东西:

- **一次性** —— `ReminderEntry.dueAt` 是一个瞬间,投递完就把这行删掉;
- **是一段文本,不是一个任务** —— 它的投递回调是 `sendReply(chatId, transport, text)`,
  产物是一条聊天消息,永远不是一次工作。

缺的是一条能跑**代理要做的事**的调度:在提出请求的那个房间里跑,并且带着那个房间已经
聊出来的上下文。一个频道说「每个工作日 09:00 汇总一下这里的 CI 失败」,它要的就是那个
知道「这里」指什么的会话。

三条性质定义了这个特性:

1. **模型是作者。** 主入口是工具调用,不是手打命令:频道成员用自己的话讲("next sunday
   10am"、"elk 5 min"),由模型把它变成结构化规则。桥永远不去猜散文。
2. **执行复用入站链路。** 一次触发就是把存好的命令注入成「这个房间的用户刚打进来」,于是
   实例选择、忙碌房间排队、回复绑定、typing 指示、工具卡片、路径护栏全部和真实消息一样
   生效。
3. **钟归桥。** pi 是 RPC 子进程,按房间起停。要活得比任何子进程都久,是桥的职责;而它的
   状态必须磁盘优先,重启不能忘记任务。

**非目标。** 不引入外部 crontab,不加守护进程,不做跨桥实例的任务队列,不做 shell 任务
执行器(载荷是提示词,它能碰什么仍由该会话自己的护栏裁决),也不在 TypeScript 里写自然
语言解析器。

## 已经落地的形状

| 部件 | 文件 | 负责 |
|---|---|---|
| cron 求值 | `src/cron/cron.ts` | 5/6 段表达式 + `@daily` 别名 → `nextAfter(expr, now)` |
| 规则归一 | `src/schedule/schedule-rule.ts` | 工具入参 → 唯一的规范 `Schedule`;每个拒绝都点名是哪个字段 |
| store | `src/schedule/task-store.ts` | `<stateDir>/schedule.json` 上的 `JsonStateFile<ScheduledTask[]>`、每房间上限、形状校验 |
| 时钟 | `src/schedule/schedule-clock.ts` | 只挂一个定时器、单飞 tick、触发 → 注入 → 重挂或退役 |
| 收件通道 | `src/schedule/schedule-inbox.ts` | 排空 `<stateDir>/schedule-inbox/*.jsonl`(来自各 pi 子进程) |
| pi 侧接口 | `extensions/scheduler.ts` | `schedule_task` 工具 + 用 `resources_discover` 交出新技能 |
| 技能 | `skills/scheduler/SKILL.md` | 何时该建调度、自然语言 → 规则的对照表、汇报规则 |
| 注入 | `src/rpc/message-router.ts` | 管道上的 `origin: "schedule"` 标记,位置在授权之前 |
| 聊天命令 | `src/rpc/command-map.ts` + `src/i18n/{en,zh}.ts` | `/schedule list \| rm \| enable \| disable \| silent` |
| 接线 | `src/standalone.ts`、`src/rpc/project-manager.ts` | `-e <extension>`、子进程环境变量、护栏放行清单 |

不新增运行时依赖。`cron.ts` 内置在树里,理由和 `reminder-parse.ts` 一样:运行时依赖只有
三个,是这个项目要守住的数字,而我们接受的语法本来就不大。

## 时间规则:模型解析语言,桥解析结构

`reminder-parse.ts` 写下了这张票继承的那条规矩:*在出人意料的时间响起的提醒,比一个拒绝
解析的提醒更糟。* 所以这条边界不动。

- **模型**负责把话变成字段。`next sunday 10am` → `{ weekday: 0, hour: 10 }` 或
  `cron: "0 10 * * 0"`;`elk 5 min` → `every: "5m"`。对照表放在技能里讲。
- **桥**只接受结构化入参,做归一,并把含糊的东西退回去。拒绝的返回值要指明是哪个字段出错,
  这样模型会去问用户,而不是一直换个能解析通过的写法重试。

原始需求里的 `times` 和 `cron` 只是同一个 schema 的两个成员;schema 在调用处刻意保持扁平:

| 字段 | 类型 | 默认 | 含义 |
|---|---|---|---|
| `action` | `add \| list \| show \| remove \| enable \| disable \| run` | `add` | 做哪件事 |
| `command` | string | — | 注入到该房间会话里的提示词 |
| `every` | string(`5m`、`2h`、`3d`) | — | 间隔规则 |
| `cron` | string(5 或 6 段,或别名) | — | 日历规则 |
| `at` | string(ISO-8601,本地或 `Z`) | — | 一次性规则 |
| `minute` `hour` `weekday` `day` `month` | int | — | 日历语法糖,归一成 `cron` |
| `year` | int | — | 没有 `at` 时,把一次性触发钉在该 `month`/`day`/`hour` |
| `recurring` | bool | `at` 之外为 true | `false` ≡ `times: 1` |
| `times` | int `0..999` | `0` | 允许触发次数;`0` = 不限 |
| `name` | string | `command` 前 40 字符 | 列表与提示行里的标签 |
| `channel` | string | 本实例所在房间 | 仅管理员房间可指定 |
| `silent` | bool | false | 触发时不发 ⏰ 提示行 |

**时间基准:桥的本地时区,没有别的。** #401 不出 `tz` 字段。时区感知是一个 cron 求值器里
最麻烦的大头(会在规则中途改变的偏移、春进时不存在的 02:30、秋退时重复的那一小时),而这
座桥的每一个部署都是一台单机,本来就住在使用者心里的那个时区。所以 `nextAfter(expr, now)`
直接读宿主日历,时区运算交给*本票之外*那条后续票。

每个任务只允许一种规则形状(`every` | `cron` | `at` | 日历语法 | `year`+字段);给两种就是
拒绝,而不是排优先级。存储里只保留规范式 `{kind: "cron" | "interval" | "once", …}`,于是
时钟只有一条路径,测试也只需要比对一种形状。下限是 **1 分钟**:`every: "10s"` 直接拒绝,
因为聊天桥里亚分钟级的任务是披着功能外衣的 bug。

## 投递:注入的那条消息

一次触发会构造 `ExternalMessage`,然后交给现成的 `router.handleIncoming()`:

- `chatId` / `transport` 取自任务,`payload.kind: "text"`,`text: command`;
- **`userId` / `username` 用创建者的。** 于是授权阶段按它自己的规矩放行,回复与点名行为也
  照旧。这里没有授权旁路,顺带把权限天花板钉死了:一个任务永远超不过提出它的人;
- **`wasMentioned: true`。** 不带这个,`mentions-trusted` 房间会把它当成没被点名的消息丢掉,
  而这种房间恰恰是这个功能最有用的地方;
- `replayed: false`,免得走离线积压那条「要不要执行」的征询路径;
- `origin: "schedule"`,这是唯一新增的管道标记:它独立于 `wasMentioned` 越过点名门槛,所以
  哪天 Matrix 层的字段改名,这个标记的含义也不会跟着烂掉;同时让审计能把这次触发记成机器
  发起,而不是某个人打了字。

下游全都写好了:`getRpcForRoom()` 会把死掉的实例拉起(`--continue` + 该房间自己的
`--session-dir`),忙碌的房间会像排队一个打字很快的人那样排队,`bindReplyTarget()` 把答案
送回房间。**进度不需要新代码** —— 代理平时的回复就是进度流。注入之前先发一行提示,让房间
能区分机器触发和人类消息:

```
⏰ schedule a1b2c3 · build check · 0 9 * * 1-5 · run 4/10
```

`/schedule silent <n>` 按任务切换这一行;结果照常发送。

## pi 子进程如何提交一个调度

工具在 pi 子进程里执行,钟必须活在桥里。两者之间的通道是文件,不是 socket:

- 子进程把每次调用**追加**成一行 JSON 写进 `<stateDir>/schedule-inbox.jsonl`(`O_APPEND`,
  单次 `write()` 小于 4 KB,所以记录不会互相插入);
- 桥在启动时、`fs.watch` 事件上、以及每个时钟 tick 各排空一次;排空按记录里的 `uuid` 幂等,
  于是在「已排空」与「已截断」之间崩溃也不可能重复入库;
- 桥保持 `schedule.json` 的**唯一**写入者。两份写入者去重写同一个 JSON 文档就是腐化的入口,
  这个形状就是为了躲它;
- 排空时校验失败的行连同原因挪去 `schedule-rejected.log`,不重试,也绝不进 store。

用文件意味着:桥死掉前两秒创建的调度依然存在;而部署里不会多出新端口、新 token、新的重启
耦合。

三个接线后果,每一个都是承重的:

1. **`-e <extensions/scheduler.ts>` 要进 `baseOptions.args`**(`standalone.ts`),这样默认 RPC
   和每个项目 RPC 都拿到它。今天护栏会在每个受保护房间里加自己的 `-e`,两者叠加。
2. **护栏的环境变量是白名单。** `guardEnvironment()` 把 `GUARD_ENV_KEYS` 之外的键全部清空,
   所以 `PI_COURIER_ROOM_ID` 和 `PI_COURIER_SCHEDULE_SPOOL` 必须像 `PI_COURIER_GUARD_*` 那样
   显式合并进去,值由桥算好。子进程继承到的东西一律不可信;这些值本来就是逐次 spawn 生成。
3. **技能必须可读。** `guardReadOnlyPaths()` 放行的是 `<agentDir>/skills` 和 `~/.agents`,
   不含本包,所以随包的 `skills/` 目录要加进 `guardSpawnOptions()` 的 `extraAllow`。否则
   工具会被播报出来,而它的说明书恰好在开了护栏的房间里读不到。

## 房间归属

任务属于哪个房间,就是**提出请求时所在的那个房间**,成员永远不需要手打 Matrix 房间号。

- **房间独占实例**(绑定的项目房间,或任何受保护房间):桥在 spawn 时就知道房间,于是传
  `PI_COURIER_ROOM_ID`,工具读它。
- **共享的默认实例**(单工程模式,或多工程模式下未绑定的房间):一个进程服务好几个房间,
  spawn 时抓到的 env 会永远指着第一个。所以桥把它正在服务的房间写进
  `PI_COURIER_SERVING_ROOM` 指的文件,工具读不到 env 时回退到它。工具调用必然发生在当轮
  正在被服务的时候,这个值可靠的理由和回复绑定完全相同。
- **marker 什么时候可以挪。** prompt 真正被房间的 pi 进程接受的那一刻 —— `prompt` 阶段,以及
  命令面直接调用 `rpc.prompt` / `promptQueued` 的几处(`/queue`、`/interrupt`、未识别斜杠的
  fallthrough)—— 而不是更早。收到不等于被服务:被闸门拦下的消息、桥自己回答的消息、积压里
  回放的消息,过去都会在消息到达时给共享实例改名,于是 A 房回合里发的 `schedule_task` 被
  登记到 B 房、挂在 B 的最后发言人名下。`delivers` 和 `needsRpc` 都不是判据:捕获阶段可以
  deliver 却不启动回合,命令面则会跳过 `delivers` 直接启动回合(评审 #387 第六、七轮)。
- **新鲜度不是拒绝的理由。** marker 只在**换房**时重写,不是每条消息都重写;于是一个
  `updatedAt` 一小时前的 marker,正是一个房间同一个共享会话聊了一个小时该有的样子。读取侧
  曾有十分钟的有效期,恰好让这种会话回答「本会话没有绑定房间」——「每 30 分钟」因此根本
  没法安排。marker 永远不能独自决定的只有「是哪个房间」:桥在执行请求时会把认领的房间号与
  实例键再对一遍(`ScheduleInbox.claimsRoomFor`)。认领**只**在共享实例上被读,而且必须先过
  `claimsRoomFor`;专属实例根本不看它 —— `resolveRoom` 先返回绑定的房间,所以伪造的认领不是
  被报错拒绝,而是压根没被读到。读取侧之所以可以宽容,是因为权威在管子的另一头。
- 工具上的 `channel` **只在发起房间是管理员房间时**生效,而且只用来指名另一个房间。成员指名
  别人的房间一律拒绝:调度是一个房间给自己的权限,绝不是它给别人的权限。
- **`channel` 换的是房间,不是身份。** 任务登记在**提出请求那一房**的请求者名下,不是目标房
  最后发言的人:触发以创建者身份注入,借一个陌生人的身份要么让每次触发都撞在他的授权门上,
  要么让任务带着他的权限跑。通知用目标房自己的 transport 发 —— 通知本来就发去那里。

## 时钟语义

`schedule-clock.ts` 继承 `reminder-clock.ts` 已经付过学费的四条:磁盘是真相、定时器只是把手;
Node 把 `setTimeout` 夹在 2^31-1 毫秒,所以更长的提前量要分段挂;任何时刻只为最早的下一次
触发挂一个定时器;`tick()` 单飞,重入时告警而不是叠着跑。

两条与周期任务专属的规则:

- **错过的触发只跳过,绝不补跑。** 错过了 09:00 那次而停机的桥醒来后,打一行
  `⚠️ skipped 3 run(s) of <name> while offline`,重新挂上下一次,不去补发一份没人要的昨天的
  汇总。这一点和 `/remind` 相反,而 `/remind` 补投是对的:迟到的提醒仍是提醒,迟到的执行是
  没人想要的工作。
- **不叠加(2026-12-02 评审确认)。** 如果某任务上一次触发还在跑,这次触发就跳过并发一行
  提示,绝不排到自己后面 —— 慢任务因此不可能把自己房间刷屏。执行时间超过自己间隔的周期任务
  就是 bug,最省的正确反应是大声说出来并让调度继续。
- **不叠加覆盖不到的:命令面。** 执行这道规则的是 `inFlight` 标记,而只有 `agent_end` 会清它。
  桥自己答完的那次触发按 `settles: false` 记账,因此不留下这个标记 —— 一条 `!` 命令或一个较慢的
  `/pmctl new` 若超过了自己的间隔,**确实**可以和下一次 occurrence 重叠。这是接受的交易:挂一个
  没人会清的标记会把任务锁死到卡死窗口结束,那是两个里更坏的那个。「注入本身」的重叠是另一道
  护栏(`firing`),它确实拦得住 —— 任务在 `/schedule run` 里指向另一个任务时,界就来自这里。

### 一次触发记什么账

一次触发只在一个地方记账(`deliverOnce`),而管线回的是一个**判决**,不再是一个布尔(评审 #387
第三至第五轮)。三个阶段标记说的是这个阶段**能**做什么;阶段级标记永远不是某一条消息的证据 ——
所以本次只回了一句「不行」的阶段自己答 `REFUSED`,它优先于本阶段的 `executes`:

| 管线做了什么 | 记账? | 有 agent 回合要等吗? | `lastError` 写什么 |
| --- | --- | --- | --- |
| 注入成功,agent 接了 | 记 | 有 | 清空 |
| 桥自己把命令执行了(`executes`:斜杠面、`!` 命令) | 记 | 没有 —— 所以绝不能占 `inFlight` | 清空 |
| 桥在执行前就拒了(`REFUSED`:用法、目标不存在、权限、功能未装配) | 不记 | 没有 | 命令被拒绝,点名阶段 |
| 发给 pi 抛错(`deliveryFailed`) | 不记 | 没有 | 发送失败,点名阶段 |
| 房间不信任创建者(`deniesCreator`:只剩 `authorizationGate`) | 不记 | 没有 | 「创建者未受信任」那句 |
| 被别的阶段接走 | 不记 | 没有 | 点名那个阶段 |

把与信任无关的那几行写成「它的创建者在本房间未受信任」是冤枉:任务 `a` 跑 `/schedule run b` 是被
`slashCommands` 挡下的,房间并不关心 `a` 是谁创建的。标记就写在每个阶段旁边;没标记的阶段按
「触发停在这里」处理,而不是按「创建者不受信」处理。桥自己执行的那一轮**仍算一次运行** ——
`times` 必须管住它,否则 `times: 1` 的周期任务会每一次 occurrence 永远触发下去。

同一轮还改了两处标记。`roomBinding` 不再声称 `executes`:它的 handle 只解析房间的进程,然
后恒返 `false`,根本不消费消息。`guestTrigger` 也不再声称 `deniesCreator`:调度触发在
`origin === "schedule"` 那一行就离开该阶段,信任问题根本不会被问 —— 那个标记描述的是一条触发
永远走不到的路,只会把不存在的情形归锅到创建者身上。

故意**不算拒绝**的:跑了但失败的命令 —— `❌ 命令执行失败` 那条回执、`/compact` 被打断、扩展
取消了 `/new`。房间听到的是「一次运行的结果」,而重跑一条已经执行了一半的命令比记上这一轮更糟。
`REFUSED` 说的是「什么都没尝试」。

`/schedule run` 回的是真实结局 —— `started`、`overlap`、`firing`、`refused` —— 三种「没跑」各有各的
措辞:「上一次运行还没结束」与「它自己那次触发还在注入中」是两个不同的事实,读的人要做的事也不同。
被拒的 `run` 在命令面也回 `REFUSED`,因此那一次在那边同样不记账。工具的 `run` 动作在回执之前问同
一个问题 —— 那个回执是同步的,所以它读一个探针,而不是等真正投出去。

两道界限让一次坏触发安静不掉整台时钟:

- 注入的等待以卡死窗口为期限。一个永不 settle 的 Promise(pi 子进程在接单与运行之间被 kill)
  会把这一记**作废**:不记账、这一次发生让过去、日志大声一行。它必须是期限,而不只是一枚会过期的
  标记 —— 整轮 tick 都在 await 这个注入,否则那一轮永远不会返回。
- 这一轮里抛过错的到期行,会被**时钟自己**按时间戳隔离,而不是只记到本轮为止:该行被隔离期间,
  它的「有效到期时刻」就是窗口末尾(`FAIL_QUARANTINE_MS`,15 分钟)—— `for (;;)` 与 `arm()` 两边
  同口径,而 `arm()` 取的是最早到期行,等 `Math.max(0, next - now)`。只记本轮不够:下一轮 tick 开始
  时该行仍在过去,护栏恰好在该起作用的那一刻失效,于是时钟以 0ms 反复选中同一行抛错的记录,把进程
  和日志烧在一行坏数据上。窗口过去后该行会再被试一次 —— 抛错可能只是一次写盘或一次网络抖动 ——
  而这段时间里别的任务照常运行。

`times` 只在**真正投递**的触发上递减 —— 跳过不消耗次数。到达上限时把该行标成 `done` 并汇报
一次,而不是删除,这样 `/schedule list` 仍然答得出「它为什么停了」。移除房间(`/pmctl rm`)
会像清理提醒一样清理它的任务。

## 技能:教什么,怎么被发现

`exposure: "direct"` —— 每个由桥驱动的会话都把工具播报给模型,技能负责的是**会用**,
不是**找得到**。deferred 的工具在被 `tool_search` 激活之前对模型不可见,入口就成了两跳,
而「每天早上跑这个」必须在第一次开口时就能用。代价是这套 schema 每轮给每个会话添几百
token —— 想换取舍就把 `extensions/scheduler.ts` 里那一行改回 `"deferred"`。无论选哪个,
技能正文都得和代码说的一样:它翻转之后还写着 deferred,等于叫模型去找一个已经摆在眼前的工具。

`extensions/scheduler.ts` 在 `resources_discover` 里返回 `skillPaths: [<package>/skills]`,
于是技能不用把 pi-courier 装成 pi 包就能到达每一个由桥驱动的会话。扩展保持护栏那条规矩:
不 import pi 包任何东西。它是按路径加载的,运行时依赖会让调度器依赖一个本该被它无视版本
变化的包的形状。

`package.json` 的 `files` 里带了 `dist/`、`extensions/`、`scripts/`、`assets/`,但**没有**
`skills/` —— 补上它属于本票工作,而这个漏项在装好的包找不到自己技能之前都是隐形的。

技能正文覆盖:什么样的请求是调度、什么只是提问;语言 → 规则对照表(含「next sunday 10am」
「every 5 min」以及它们的拒绝案例);`add` 之后必须汇报任务 id、人类可读的规则、下一次触发
时间;绝不替用户编一条他没说的规则,而是去问;一次触发延续本房间上下文,因此打算活得比这段
对话更久的任务要自己复述所需信息;命令是提示词,继承房间的护栏;以及每房间上限。

## 安全说明

- 调度文件与收件通道都在 `stateDir`(0700,桥私有)。
- 一个任务是一段稍后以创建者身份执行的提示词。不受信任的成员建不出任务:房间模式会在消息
  进入会话前挡住它,而工具自己的归属解析也会拒绝没被授权的 `channel`。
- 收件通道的记录有长度上限,并走与工具同一个归一校验器,所以恶意的子进程塞不进一条工具本会
  拒绝的规则。
- 触发不提升权限:注入的消息走的就是人类消息走的那道授权。

## 本票之外

`/remind` 保持原样。诚实的终局是一个钟、两种投递模式(`text` 与 `command`)、`times: 1`
覆盖提醒;但合并会改 `/remind` 的存储与回复文案,所以那是后续票,不是本票顺带的副作用。

另外两条刻意不在这里:**按任务的 `tz`**(见*时间基准* —— 需要显式时区的日历运算外加一套
DST 测试表),以及 **`/schedule edit`**(原地改规则,要有可信的规则 diff 回执才敢做)。

## 拆票

- **T01** `cron.ts`:5/6 段解析、别名、`nextAfter`、DST 边界、错误码。测试:基于性质的单调性
  (`nextAfter(nextAfter(t)) > nextAfter(t)`)、每个别名、每条拒绝。
- **T02** `schedule-rule.ts`:归一表、规则形状唯一性的拒绝、1 分钟下限、只用宿主本地时间
  (不出 `tz` 字段)。测试:表驱动 + 一条性质测试(任何被接受的规则,其下次触发必然严格晚于
  `now`)。
- **T03** `task-store.ts`:`JsonStateFile` 形状校验、每房间上限(20)、`markDone`、`purgeRoom`。
  测试对齐 `reminder-store` 的覆盖面。
- **T04** `schedule-clock.ts`:周期重挂、分段挂、单飞 tick、错过就跳、上一次还在跑就跳、只有
  真正投递才扣次数。用假定时器测。
- **T05** `schedule-inbox.ts`:排空、`uuid` 幂等、拒绝文件、排空后截断。用真实临时文件测。
- **T06** 路由器注入:`origin` 标记、创建者身份过授权、`mentions-trusted` 接受触发、忙碌房间
  排队路径、提示行与 `silent`。测试 `router-schedule-*.test.ts`,风格照 `router-remind.test.ts`。
- **T07** `extensions/scheduler.ts`:schema、环境变量归属、serving-room marker 文件
  (`PI_COURIER_SERVING_ROOM`,没有过期拒绝 —— 见「房间归属」)、管理员专属的 `channel`、
  direct exposure、`resources_discover`。用临时 spool 与 stub 环境测
  (`tests/scheduler-extension-claim.test.ts`、`tests/scheduler-extension-spool.test.ts`)。
- **T08** 接线:`baseOptions.args` 里的 `-e`、护栏 env 合并、技能目录进护栏 `extraAllow`。测试:
  照现有 `project-manager` 测试风格断言 spawn 参数。
- **T09** `/schedule` 命令族、`en` + `zh` 文案、README(双语)特性表、`package.json` 的 `files`
  加 `skills/`、`pi-courier doctor` 检查收件通道可写且钟已挂上。`command-map.ts` 目前没有
  `/schedule`,名字是空的;注意桥是在 pi 之前拦截 slash 命令的,所以别的包里的 pi 级
  `/schedule` 会被这个盖住。

## 验收

每张票跑 `npm run typecheck && npm run test && npm run lint`。手工冒烟,按顺序:在绑定房间里
建一个 `every 1m` 的任务并看着它触发;在 `mentions-trusted` 房间里建一个;`/schedule silent`;
跨两次触发停掉桥,确认只有一行跳过提示且没有补跑;`/pmctl rm` 一个有任务的房间并确认清理;
再跑一次受保护房间的冒烟,证明技能读得到、且工具会拒绝未被授权的 `channel`。

## 实现状态

已在 `feat/401-cron-scheduler` 落地: `src/cron/cron.ts`(解析器 + DST 安全的求值器)、
`src/schedule/{schedule-rule,task-store,schedule-clock,schedule-inbox,schedule-commands,schedule-paths}.ts`、
`extensions/scheduler.ts`(工具 + 经 `resources_discover` 交付技能)、
`skills/scheduler/SKILL.md`、`/schedule` 命令族, 以及 spawn 侧接线(每个实例都带
`schedulerSpawnArgs`、逐房间 `schedulerChildEnv`、护栏 `extraAllow` 加上技能目录)。
115 个用例分布在 `tests/{cron,schedule-rule,schedule-clock,schedule-inbox,router-schedule,guest-policy}.test.ts`。

与上文的偏差:

- **只有真正由共享 default 进程服务的房间才能移动 serving-room marker。** 项目房
  跑自己的 pi 进程,收件箱文件名就已经写明房间号;让它改写 marker 等于把共享实例
  每一条请求的房间偷走。实测:DM 里刚建的任务在项目房开口几秒后被登记到项目房,
  触发也就发去了那里。现在共享实例换房还会留一行告警 —— 两个房间共用一个会话,
  是这个 marker 无法消除的剩余歧义。

- **触发沿用房间自己的私聊/群聊判定**, 不再自己推导。初版按「是否项目房或
  管理房」设 `isGroupChat`, 于是在普通群聊房里 `authorizationGate` 把每一次触发
  都静默吐掉 —— `⏰` 提示到了, 命令却从未进 pi。现在 `noteSpeaker` 从该房间
  真实入站消息里记下 `isGroupChat`, 触发直接复用; 本进程还没听过这个房间时先做
  一次 `MatrixProvider.isRoomGroupChat` 查询, 再不成才回退群聊语义。

- **`exposure: "direct"`,而非 `"deferred"`。** deferred 的工具在被 `tool_search`
  激活之前对模型不可见,入口就成了两跳;而「每天早上跑这个」必须在第一次开口时就能用。
  代价是这套 schema 每轮给每个会话添几百 token —— 若你更想要另一个取舍,把
  `extensions/scheduler.ts` 里那一行改回 `"deferred"` 即可。

- **访客被挡在调度器的每一个动作之外**, 不只是 slash 命令。周期运行是安排好的主动
  发送, 让访客经由工具走到它就等于推翻了 `/remind` 的规则; 收件箱在执行任何请求前,
  会拿存储下来的请求者去问 `auth.isGuestUser`。
- **只有真正把命令交给 agent 的阶段才算跑了一轮。** 桥以前对自己的注入恒回
  `true`,于是被 `authorizationGate` 拦下的触发(房间不认的创建者,例如跨桥
  身份)照样计入一次运行:任务显示已完成,房间里一个字也没出现过。现在
  `handleIncoming` 回一份 `PipelineOutcome`,`delivers: true` 标出哪几个阶段真的把
  文本交给了本房间 agent(`loginCapture`、`extensionCapture`、`prompt`);被拒的
  触发不记运行、保留下一次,并写下 `lastError` —— `/schedule show <id>` 能回答
  「它为什么停了」。
- **收件箱文件名对不安全的实例键做转义。** 房间号带 `!` 与 `:`,而 `:` 在 Windows
  文件名里根本不合法 —— windows CI 上专属房的所有请求因此写不出文件,静默消失。
  现在键本身安全(如 `default`)就原样命名,否则取可读前缀 + 键的十六进制:可逆、
  不撞名;转义之前落盘的文件名照旧认得。
- **还没有 `doctor` 检查。** `doctor` 目前不验证 spool 目录可写、也不报告时钟是否已
  上弦。记为后续项: spool 不可写今天表现为工具自己的"桥没有回答"回执, 而不是启动告警。

评审 PR #387 之后又添三条 —— 它们同属一类:桥把没有发生的事报成了成功。

- **裸的 `year` 如今被拒绝。** `{year: 2027}` 会走到 cron 编译器手里,而编译器不读这个
  字段,于是它变成 `* * * * *` —— 每分钟。「2027 年」成了每分钟一次,`{year: 2027, hour: 9}`
  成了每天 09:00 直到永远。年份要么钉住一个日期,要么什么也没说;后一种该拒绝,不该替用户
  猜。所以 `normaliseRule` 现在拒绝没有 `month` 也没有 `day` 的 `year`。只给 `{year, month}`
  仍然接受(日默认 1 号,这与 `calendarToCron` 对「只给月份」本来的处理一致)。
- **发给 pi 失败不算送达。** `prompt` 阶段过去在抛错之后仍然回答「这条我处理了」,于是房间
  收到 `❌ 无法发送给 pi`,时钟那边却记了一次成功运行:`runs + 1`、`times: 1` 的任务被标成
  `done`,失败回执上面还叠了一句「✅ 已跑完 1 次」。阶段现在还能回答**消费了但没送达**
  (`NOT_DELIVERED`):后面的阶段不会再去碰一条信箱已退款的消息,而调用方拿到的是
  `accepted: false` 加 `deliveryFailed: true`。不记运行,任务保留下一次触发,告警行写的
  是发送失败,不再是某个阶段吞了它。
- **扩展进了测试。** `extensions/scheduler.ts` 每次 spawn 都由 jiti 从源码加载,而过去没有任何
  测试 import 过它 —— marker 的有效期和 ack 偏移两处缺陷因此能一路走进评审。
  `tests/scheduler-extension-claim.test.ts` 钉住 marker 文件(能解析,且新鲜度不是拒绝理由),
  `tests/scheduler-extension-spool.test.ts` 用临时 spool 走工具自己的路径:它追加的那一行请求、
  它附上的房间、桥的回答与拒绝原样交回、属于别次调用的 ack 被跳过,以及桥始终不回答时模型
  听到什么。

第二版评审又添五条 —— 还是同一类:桥报的是一回事,做的是另一回事。

- **经 `channel` 建的任务属于提出请求的人。** `applyAdd` 过去按**目标房**再取一次请求者,
  于是管理员替别的房间安排时,任务登记在那间房最后发言的人名下:那人不受信 → 每次触发
  都被授权门拦停;受信 → 触发带着他的权限跑。现在传进去的是发起房的请求者,测试也让两间房
  的发言人不同,好让这个字段被断言而不是被默认。
- **一次触发不能重进自己。** `inFlight` 说的是「agent 正在跑」,它只能在注入返回之后落下 ——
  于是注入期间没有任何标记,而注入的文本会再走一遍 slash 链路:命令为 `/schedule run 1` 的
  任务因此无限递归,每层还先喊一声,直到栈或 crash guard 收走。现在 `firing` 集合把注入本身
  圈住:重进一个自己那次注入还开着头的任务会被拒并记日志;A↔B 互指也在一轮之后停下,而不是
  每小时再来一轮。
- **一条读不懂的记录只该丢它自己,不该丢整座调度。** `isValid` 过去只要 `kind` 是字符串就
  放行,于是没有 `expr` 的 `{kind:"cron"}` 能活过重载,在启动时撞上 `parseCron(undefined)` ——
  抛出后时钟再也不上弦,所有房间一起停;带 `nextDueAt` 的那条在 `tick` 里抛,而 `arm()` 排在
  循环之后。现在每种 kind 按自己求值真正会读的字段校验,两处循环也逐行加护:坏记录最多丢掉
  自己并留一行告警。
- **被拒的触发要说清是哪一种拒。** 每种未送达都曾被写成「创建者在该房间未受信任」,连发给
  pi 时抛错也算。注入现在交回一份判决(`{ accepted, reason }`),原因落进 `lastError`;而
  管道结果与「记不记运行」之间的映射只有 `fireScheduledTask` 一份 —— 测的是这份映射本身,
  不是在 fixture 里重写一遍。
- **触发就是那一房的一个回合。** 触发过去不走旧的逐消息 `noteRoomActivity`,于是共享实例里
  marker 一直指着最后**开口说话的人**所在那间房:A 房触发时工具调用会把新任务登记到 B、并以
  B 的发言人身份运行。现在注入一次触发,和人类 prompt 在同一个时点移动 marker。

## 评审之后记录在案、本轮不改

记下来是为了下一个读文档的人不必再去评审串里重新推导。每条都测过;没有一条在合入的路上。

- **单工程模式下触发的在途标记终于会被释放。** `onRunSettled` 挂在回复目标上,而最后一个
  `turn_end` 会删掉未 pinned 的绑定 —— 单工程模式下所有绑定都是未 pinned 的:钩子一次都不会响,
  `inFlight` 一路活到 60 分钟卡死清扫,于是小于一小时的间隔每次都被当 overlap 跳过(`every: 5m`
  变成一小时一次)。现在「刚跑完这轮的房间」在绑定释放处记下,收尾时从那里读。此前没有一条用例
  发过 `agent_end`,这就是它藏住的原因。
- **收件箱只丢下真正消费掉的字节。** `drainFile` 整文件读、逐行 apply、整文件写回 —— 子进程在
  这两步之间追加的那一行既不在读到的内容里也不在尾巴里,于是不入库、不回 ack、拒绝日志也没有地
  消失了。现在每轮写回前重读一次,把长出来的尾巴一起吃掉,写回只删已 apply 的部分。
- **重新启用不是一次迟到补跑。** 两个入口都只在「这行没有下次触发」时重算,于是暂停超过自己
  间隔的任务恢复时带着过期的 `nextDueAt`,以 0 ms 上弦、真跑一次迟到的触发。现在「存在但已过期」
  等同于「没有」,从此刻重算。
- **钉死的日期和普通规则一样受范围校验。** `year` + month/day 这条分支直接构造 `Date`,而 `Date`
  只会滚动不会失败:`minute: 90` 变 01:30,`hour: 25` 变明天,`weekday` 被丢掉。范围现在与日历
  路径共用一套,钉死日期同时给 `weekday` 一律拒绝而不是静默忽略;工具 schema 也带上同样的区间,
  让模型在猜之前就被告知。
- **day-of-week 的范围可以以 7 收尾。** `resolveValue` 在比较边界之前就把 7 归一成了周日,于是
  `1-7`、`SAT-SUN` 被判成「倒着走」,`0-7` 缩成只剩周日。现在先展开范围,收集值时才把 7 映射成
  周日。
- **调度器在 RPC 起来之后才上弦。** 启动窗口内到期的触发会打进一个还没人开的信箱:记
  `sendFailed`,而这一次 occurrence 也就花掉了。`clock.start()` 现在排在 `rpc.start()` 之后;那个
  窗口里错过的触发按错过记账 —— 这正是规则本身。
- **被拒的一次性任务像跑过一样被退役。** `fireOne` 在注入之前就调了 `retireOneShot`,于是一个
  房间不认其创建者的一次性任务会带着 `runs: 0` 消失,连一句提示都没有。修掉的是被吐掉的
  **周期**任务。
- **`applyOne` 与 `rememberApplied` 之间崩溃会重复添加。** 收件箱是先写存储、后记已应用;
  介于其间的进程死亡会在下次启动时重放这条请求。要么和应用一起落盘已应用集合,要么把两者
  放进一个事务。
- **ack 偏移与 ack 截断都在和子进程抢。** 扩展在追加之后才取读取偏移,桥在同一毫秒内写下的
  回答就可能被跨过去;桥又在收到请求时截断 ack 文件,可能删掉另一个子进程还没读的回答。
  同一处竞态的两端,都没修 —— 扩展自己的测试只钉住了「后到的 ack 会读到」,没钉住「先到的
  不会被弄丢」。
- **执行中抛错的请求会被无限重试。** `drainFile` 会拒绝解析不出的行(实测:回一条拒绝就
  继续),每个文件的排空也各自包了 try,所以 `apply` 里抛错既杀不了桥也吃不掉队列。它会
  做的是:文件不截断、uuid 不记为已用,于是同一条请求在下一次排空(文件监听,或 15 秒一次
  的兜底扫描)时再应用一次,每次留一行新告警。
  要么给 `apply` 加护栏,要么在应用之前先把 uuid 记为已用。
- **两处 i18n 缺口。** `every …` 与 `once at …` 是在代码里拼的英文字符串,工具自己的那些
  拒绝(低于下限、两种规则形状、目标不存在)也只有英文 —— 而这座桥的默认语言是 zh。
  `/schedule list` 把 `interval` 这个词原样放进中文输出,也是同一个原因。
- **`origin: "schedule"` 没接进主动发送审计。** 审计的来源表里只有 `slash`、`reminder`、
  `forward`、`reaction`、`loop` —— 调度和模型直接写出的发送因此长得分不开。
- **`name` 在代码里是 80 字符,在本文里是 40。** 代码是对的;上限改动时漏改了这句话。
- **不点名任务的 `agent_end` 会被忽略。** 那种情况下真正放开 `inFlight` 标记的是兜底计时器。
  桥本来可以退回「按本房间频道调用不带参数的 `markRunFinished()`」—— `agent-side.ts` 接受不带
  参数,桥也知道它唤醒的是哪个任务 —— 但**误结束另一个房间的**运行比多等一个计时器贵得多。
- **`lastError` 只有一行,而且下一次尝试会把它清掉。** 所以 `/schedule show` 显示的是*最后*一次
  出错,对一个被重试过的任务来说那不是*最要命*的那次。按显示口径保留,不当 bug 修:运维日志里
  每一次拒绝都留了行。
- **正好整点到期的触发立刻执行。** `nextFire` 从 `from + 1000` 起算,所以 09:00:00.000 问
  `0 * * * *` 会在 09:00 就跑。对用过去时写下的任务(「每小时 :00,现在开始」)这是对的,
  而且 `parseOnce` 对光给一个时刻从来就是这么做的。
- **`deliver()` 的记账护栏有两个判决口径不同的调用方。** `handleDue` 是在自己那道重叠检查之后才
  走到它那里,所以对一次到期触发而言它只是第二道复核;真正依赖它的是 `runNow`,而信箱路径在问之前
  就拒绝了飞行中的那次。两种走法护栏都对,但改动只能从 `/schedule run` 与信箱观察得到 —— 普通的
  到期触发看不出来。
- **三个阶段分不出「拒了」与「跑了」。** `pmctl`、`adminCommands` 与 `/mcp` 的内层分支只能回答「我接走了」,于是一句
  卡在 admin 门上的 `/pmctl rm …` 仍旧消耗自己的一次 `times`,而 `groupEnable`、`slashCommands` 里的
  同构情形已经不会。要把它们分开,得改控制器与纯模块的返回值(`PmctlController` 每个动词都改回
  `CommandVerdict`,`AdminCommandResult` 加一个 `refused` 位);判决本身已经就位,它们照口径上报即可。
