# `/pmctl suspend`(手动挂起项目进程)spec #388(PR1)

来源 issue:#388(maintainer 评审意见拆分为 PR1 手动挂起 / PR2 自动挂起 `idleSuspendMinutes`;本文只覆盖 PR1)。

## Problem Statement

多工程模式下,每个项目房有自己的 pi 子进程(懒启动)。缺一个操作员动词:让某个项目的进程停掉、但绑定和 bot 都留在房里 —— 例如省资源、例如知道这个项目这几天不碰。现状只有两个极端:

- `/pmctl rm`:进程停了,但**绑定也删了**,bot 还退房 —— 回不来。
- 什么都不做:进程占着内存,session 一直续。

`/pmctl guard`/`/pmctl mv` 已有"停进程 + 从 `projectRpcs` 删掉、下一条消息再拉起"的模式,但没有一个只做这件事、不动绑定、不动目录、不动房间的命令。

## Solution

新增 `/pmctl suspend <name|roomId>` 与 `/pmctl resume <name|roomId>`:

1. **suspend**:复用 `guard`/`mv` 的 `stopWithWarn` + delete 模式 —— 停掉该房的 PiRpc,从 `projectRpcs` 删除;绑定(projects 映射)、bot、房间、工作目录全部保留。
2. **绝不复用已停实例**:停过的 PiRpc 监听器已清空,塞回映射会静默丢掉该房的事件绑定;下一条消息必须**新建**实例,重新挂监听器、重放预设(issue #119 语义不变)。
3. **挂起状态只在内存**(in-memory `Set<roomId>`),不落盘:桥重启后本就没有任何项目进程,状态自然坍缩为"未启动" —— 无需持久化,也没有迁移。`stopAll` 的代际在清空标记后再递增一次,因此**在 wipe 期间才开始**的挂起也不会把标记写回。
4. `/pmctl list` 第三状态:`⏸️ suspended`(已挂起),与"未启动"区分 —— 操作员能看见"这是我停的,不是坏了"。
5. **忙时拒绝、且与停止原子**(评审细节 2 + PR #392 评审阻塞项 2):房间有回合在跑(`isStreaming`)或队列非空(`pendingMessageCount > 0`)时,suspend **拒绝并明确回执**("回合进行中 —— 请等待或先 /stop"),绝不静默杀死正在生成的回答和排队消息。状态读不出来时按忙处理(安全侧);busy 探测有 5 秒上限,超时同样按忙处理,避免卡死的子进程把挂起门(以及等待门的 `/pmctl rm`)无限拖住。busy 检查与 stop 共用同一把挂起锁(`suspendProjectIfIdle`:先占 `suspending` 门、再在门内读状态)—— 检查与停止之间不存在可被消息钻入的缝隙。
6. **suspend 与 spawn 串行**(评审细节 1 + PR #392 评审阻塞项 1):挂起进行中(stop 未返回)到达的房间消息,`getRpcForRoom` 先 await 房间级"suspending" promise 再重新读绑定并 spawn —— 否则自动拉起场景下会出现在同一 session dir 上双进程的竞态。等待是**循环重读**的:当前实现下 owner 先删门、waiter 后恢复,单次等待已足够;循环是防御未来「门被替换而非仅在无门时安装」的实现变化(PR2 定时器)。手动 suspend 也走同一串行门。重叠的 suspend 调用(双命令并发、未来的自动挂起定时器)复用同一在途门,不互相覆盖;所有清理只删自己拥有的条目(ownership guard)。
7. **resume**:只清挂起标记,**不主动拉起** —— 回到懒启动路径,与从未挂起的项目一致;幂等。

PR2(`idleSuspendMinutes` 自动挂起)不在本 PR 范围;但第 5、6 条的 busy 检测与串行门是它复用的地基。

## User Stories

1. As 管理房里的操作员, I want `/pmctl suspend <name>` 停掉某项目的 pi 进程但保留绑定和 bot, so that 不碰的项目不占资源,回来时发条消息就能续上。
2. As 操作员, I want `/pmctl list` 显示 `⏸️ suspended` 第三状态, so that 一眼分清"我停的"和"没启动/坏了"。
3. As 操作员, I want 忙时 suspend 被拒绝并得到明确回执, so that 正在生成的回答和排队消息不会被静默杀死。
4. As 操作员, I want 挂起后的下一条消息拉起的是全新实例, so that 事件绑定和预设不因复用已停实例而静默丢失。
5. As 操作员, I want 挂起中的消息等挂起完成后再拉起, so that 同一 session dir 永远不会出现两个进程。
6. As 操作员, I want 桥重启后挂起状态自然消失, so that 不需要清理任何持久化状态,列表口径统一为"未启动"。
7. As 操作员, I want `/pmctl resume` 清除挂起标记而不拉起进程, so that 列表立即恢复口径,进程仍走懒启动。

## Acceptance

- 单测(测试即验收,`tests/project-manager.test.ts` + `tests/pmctl-controller.test.ts`):
  - binding 保留:suspend 后 projects 映射仍在,`removeProject` 从未被调用;
  - 进程停止:stop 被调、从 map 删除、`isRunning` false、无 respawn 触发;
  - 忙时拒绝:isStreaming / pendingMessageCount>0 / 状态不可读 → 不 suspend、回执明确;busy 检查与 stop 原子(同一锁内),busy 时锁释放不停进程;busy 探测 5s 超时同样按忙拒绝并释放门;
  - 串行竞态:stop 悬挂期间到达的 `getRpcForRoom` 等待后仅 spawn 一个新实例;重叠 suspend 复用在途门,不早释放、不删非自己拥有的条目;
  - 重启窗口:stopAll 进行中才开始的一次 suspend,wipe 完成后不得补写挂起标记;
  - 重生:`getRpcForRoom` 新建实例(非复用)、监听器重挂、预设重放、挂起标记清除;
  - 列表:挂起房显示 `⏸️ suspended`,resume 后不再显示;`/pmctl show` 同口径;rm/stopAll 清标记;
  - 未启动房 suspend 幂等(只标记不 spawn);未知目标回 `notFound` 不崩。
- 用户可见文案双表同步(`src/i18n/zh.ts` 键集基准,`en.ts` 镜像)。
