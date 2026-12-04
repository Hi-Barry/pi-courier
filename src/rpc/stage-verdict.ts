/**
 * Verdicts a pipeline stage can answer with (spec #401, review #387).
 *
 * A stage consumed a message for two very different reasons, and the scheduler
 * charges a run off this answer: it ran something the room asked for, or it
 * told the room "no". One boolean conflated them, so a fire that only earned a
 * permission refusal still consumed one of its `times`.
 *
 * Lives in its own module because both halves of the pipeline need it — the
 * stage table in `message-router.ts` and the command plane in `command-map.ts`
 * — and the command plane must not import the router that imports it.
 */

/** 阶段返回这个值而不是 `true`:消息归本阶段,可它没送出去。与 `false` 的区别是
 *  后面的阶段不该再接到它(附件已取、信箱已退款,重复投递只会多一份);与 `true`
 *  的区别是调用方不能记账。
 *  Stage verdict `true` cannot say: this stage took the message and the send to pi
 *  then failed. Not `false` — the later stages must not also act on a message whose
 *  attachments were already taken and whose mailbox was already refunded. Only the
 *  prompt stage can answer this way, and only because its send can fail. */
export const NOT_DELIVERED = "not-delivered" as const;

/** 阶段接住了消息,回给房间的是一句「不行」(权限、用法、目标不存在、功能未装配),
 *  但它**没有执行**任何东西。与 `true` 的差别只有一处,而调度器正靠它判决:`true`
 *  是房间拿到了要的效果(桥自己执行了命令),`REFUSED` 是房间拿到一句拒绝 —— 给
 *  后者记一次运行,就是让 `times: 1` 的任务在一次「你没权限」之后静默退休。
 *  The stage took the message and replied a refusal (permission, usage, unknown
 *  target, feature not wired) without running anything. `true` means the room got
 *  the effect it asked for; this means it got a "no". Charging it would retire a
 *  `times: 1` task after a refusal nobody saw in `/schedule show`. */
export const REFUSED = "refused" as const;

/** Verdict of one pipeline stage. */
export type StageVerdict = boolean | typeof NOT_DELIVERED | typeof REFUSED;

/** What the command plane (`handleSlashCommand`) answers: the same three minus
 *  `NOT_DELIVERED`, which only the prompt send can produce. */
export type CommandVerdict = boolean | typeof REFUSED;
