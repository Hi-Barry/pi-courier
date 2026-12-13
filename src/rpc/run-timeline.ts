/**
 * RunTimeline — run 级工具时间线状态机（spec #366）。
 *
 * 一次 agent run 的全部可见条目（工具行、旁白）按发生顺序追加到同一张
 * 「时间线卡」；只在单卡字符上限处滚动，滚动是唯一的多卡来源。与旧
 * 实现（turn 级活卡，已在票 4 删除）的本质区别：
 *   - 状态按 run 生命周期记账，不按 turn 边界开卡/清卡；
 *   - 卡局部渲染：只维护「本卡已落文本 + 未落新条目」，滚动只切新文本，
 *     绝不把旧卡历史重新渲染进新卡；
 *   - 编辑失败是卡片级、可恢复的：指数退避重试，耗尽后带 pending 换新卡，
 *     finalize 只做一次立即尝试，失败批量补发——不存在整轮降级。
 *
 * 出站动作经注入端口（sendLiveCard/editReply/sendReply），router 只负责
 * 把 pi 事件翻译成 append/finalize 调用。定时器归状态机独占：任何
 * finalize/restart/换 run 路径都必须先取消，配测试钉住「finalize 后零迟到
 * 编辑」。
 */

import { errorMessage } from "../errors.js";
import { splitMessage } from "../formatting.js";
import { logger } from "../logger.js";
import type { ReplyTarget } from "../types.js";
import { CHAT_MESSAGE_SPLIT_LIMIT } from "./card-limits.js";

/** 单卡字符上限：与 transport 单条消息上限同源（4000）。 */
/** 连续编辑失败上限：达到后不再自动重试，等 finalize 批量兜底。 */
export const RUN_TIMELINE_MAX_FAILURES = 5;
/** 退避基数：1s → 2s → 4s → 8s → 16s。 */
export const RUN_TIMELINE_BACKOFF_BASE_MS = 1000;
/** finalize 的有界等待：在途 editReply 挂起时，最多等这么久就放行终答。 */
export const RUN_TIMELINE_FINALIZE_TIMEOUT_MS = 2000;
/** A port call that never settles must not wedge the serial queue forever. */
const QUEUE_STEP_TIMEOUT_MS = 15_000;

export interface RunTimelinePort {
  sendLiveCard(chatId: string, transport: string, text: string): Promise<string | undefined>;
  editReply(chatId: string, transport: string, eventId: string, text: string): Promise<void>;
  sendReply(chatId: string, transport: string, text: string): Promise<void>;
}

export interface RunTimelineOptions {
  port: RunTimelinePort;
  /** 合并窗口（现读配置：生产传 workflowCardThrottleMs(store.get())）。 */
  throttleMs: () => number;
  /** 以下三项是策略覆盖口（测试与运维调参）；生产缺省即 spec 值。 */
  /** 单卡字符上限（默认 4000）。 */
  maxCardChars?: number;
  /** 连续失败重试上限（默认 5；第 6 次失败才耗尽）。 */
  maxFailures?: number;
  /** 退避基数（默认 1000ms；测试可调小）。 */
  backoffBaseMs?: number;
}

interface ActiveCard {
  eventId: string;
  /** 本卡最近一次成功落卡的全文（编辑 = 设为全文语义）。 */
  text: string;
  /** 最近一次成功编辑/开卡的时间（Date.now）。 */
  lastEditAt: number;
}

interface RolloverState {
  /** 待落卡的渲染块切片；上一片成功后才推进 next，重试不重发已发片。 */
  chunks: string[];
  next: number;
}

/** 渲染块拼接：块间空行；空块剔除（工具行块内已由调用方用单换行拼好）。 */
export function renderTimelineBlocks(blocks: readonly string[]): string {
  return blocks.filter((block) => block.length > 0).join("\n\n");
}

/** 卡全文 + 新块：卡局部拼接的唯一口径（不涉及 run 级历史）。 */
export function composeCardText(cardText: string, blocks: readonly string[]): string {
  const appended = renderTimelineBlocks(blocks);
  if (!appended) return cardText;
  return cardText ? `${cardText}\n\n${appended}` : appended;
}

/**
 * 单 rpc 的 run 时间线状态机。router 在 agent_start 调 beginRun，turn_end
 * 调 append，终答/agent_end 调 finalize/agentEnd，重启调 restart。
 */
export class RunTimeline {
  private target?: ReplyTarget;
  private active?: ActiveCard;
  private pending: string[] = [];
  private rollover?: RolloverState;
  private timer?: ReturnType<typeof setTimeout>;
  private queue: Promise<void> = Promise.resolve();
  private generation = 0;
  private failures = 0;
  private finalizing = false;

  constructor(private readonly opts: RunTimelineOptions) {}

  /** 新 run 起点：丢弃上一条 run 的卡片编辑权（卡片留在房间），清空状态。 */
  beginRun(target: ReplyTarget): void {
    this.generation += 1;
    this.target = target;
    this.resetRunState();
  }

  /** 追加一个 turn 的可见渲染块；首帧立即开卡，后续按合并窗口刷新。 */
  append(blocks: readonly string[]): void {
    if (!this.target || this.finalizing) return;
    const cleaned = blocks.filter((block) => block.trim().length > 0);
    if (cleaned.length === 0) return;
    this.pending.push(...cleaned);
    this.scheduleAfterAppend();
  }

  /** 强制一次结算（finalize/测试用）：取消窗口/重试定时器，立即尝试一次。 */
  flushNow(): Promise<void> {
    if (!this.target || this.finalizing) return Promise.resolve();
    this.clearTimer();
    // 代次在入队前捕获：入队后若 beginRun/restart 已切换 run，旧调用作废，
    // 不能把「旧 run 的 flush」打到新 run 的 pending 上。
    const gen = this.generation;
    return this.enqueue(async () => {
      if (gen !== this.generation) return;
      try {
        await this.flushAttempt(gen);
      } catch (err) {
        await this.handleFlushFailure(gen, err);
      }
    });
  }

  /**
   * 终答/退出结算：取消定时器，做一次立即 flush 尝试；失败则把 pending
   * 批量补发（不进入退避链），保证终答有界等待。结算后放弃卡片编辑权。
   */
  finalize(): Promise<void> {
    if (!this.target) return Promise.resolve();
    this.finalizing = true;
    this.clearTimer();
    const gen = this.generation;
    const task = this.enqueue(async () => {
      this.clearTimer();
      if (gen !== this.generation) return;
      const target = this.target;
      if (!target) return;

      // 先结算上一次失败留下的滚动。
      await this.drainRolloverForFinalize(target, gen);
      if (gen !== this.generation) return;

      // 未落卡条目：先一次立即尝试；失败批量补发，不等退避。
      if (this.pending.length > 0) {
        try {
          await this.flushAttempt(gen);
        } catch (err) {
          if (gen !== this.generation) return;
          logger.warn(`run timeline finalize flush failed; batching pending: ${errorMessage(err)}`);
        }
        if (gen !== this.generation) return;
        // P0 回归（评审）：flushAttempt 触发滚动后中途失败时，剩余切片在
        // rollover 而不是 pending；必须再 drain 一次，不能直接清状态。
        await this.drainRolloverForFinalize(target, gen);
        if (gen !== this.generation) return;
        if (this.pending.length > 0) {
          const text = renderTimelineBlocks(this.pending);
          this.pending = [];
          await this.batchSendForFinalize(target, gen, text);
          if (gen !== this.generation) return;
        }
      }

      this.target = undefined;
      this.resetRunState();
    });

    // 有界等待：在途 editReply 可能永远不 resolve（网络挂起）。终答不能被
    // 它无限拖住 —— 超时后先放行终答，finalize 任务继续在后台收敛。
    return new Promise<void>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        resolve();
      };
      timer = setTimeout(finish, RUN_TIMELINE_FINALIZE_TIMEOUT_MS);
      task.then(finish, finish);
    });
  }

  /** agent_end：自动重试期间（willRetry=true）不动卡，否则终态结算。 */
  agentEnd(willRetry: boolean): Promise<void> {
    if (willRetry) return Promise.resolve();
    return this.finalize();
  }

  /** 重启/轮次边界：取消定时器、作废在途写回；卡片留在房间不再编辑。 */
  restart(): void {
    this.generation += 1;
    this.target = undefined;
    this.resetRunState();
  }

  /** 清空 run 状态（不清 target；beginRun 先设 target，restart/finalize 置空）。 */
  private resetRunState(): void {
    this.clearTimer();
    this.active = undefined;
    this.pending = [];
    this.rollover = undefined;
    this.failures = 0;
    this.finalizing = false;
  }

  /** finalize 专用：滚动剩余切片按普通消息补发；单片失败不阻塞后续片。 */
  private async drainRolloverForFinalize(target: ReplyTarget, gen: number): Promise<void> {
    if (!this.rollover) return;
    const remaining = this.rollover.chunks.slice(this.rollover.next);
    this.rollover = undefined;
    for (const chunk of remaining) {
      try {
        await this.opts.port.sendReply(target.chatId, target.transport, chunk);
      } catch (err) {
        // 终态传输失败无法重试；把切片写进日志，至少内容可恢复。
        logger.warn(
          `run timeline finalize batch send failed (chunk logged): ${errorMessage(err)} chunk=${chunk.slice(0, 200)}`
        );
      }
      if (gen !== this.generation) return;
    }
  }

  /** finalize 专用：未落卡文本按 4000 分片补发；单片失败继续下一片。 */
  private async batchSendForFinalize(target: ReplyTarget, gen: number, text: string): Promise<void> {
    for (const chunk of splitMessage(text, this.maxCardChars())) {
      try {
        await this.opts.port.sendReply(target.chatId, target.transport, chunk);
      } catch (err) {
        logger.warn(
          `run timeline finalize batch send failed (chunk logged): ${errorMessage(err)} chunk=${chunk.slice(0, 200)}`
        );
      }
      if (gen !== this.generation) return;
    }
  }

  private maxCardChars(): number {
    return Math.max(1, this.opts.maxCardChars ?? CHAT_MESSAGE_SPLIT_LIMIT);
  }

  private maxFailures(): number {
    return Math.max(1, this.opts.maxFailures ?? RUN_TIMELINE_MAX_FAILURES);
  }

  private backoffBaseMs(): number {
    return Math.max(0, this.opts.backoffBaseMs ?? RUN_TIMELINE_BACKOFF_BASE_MS);
  }

  private throttleMs(): number {
    return Math.max(0, this.opts.throttleMs());
  }

  private enqueue(step: () => Promise<void>): Promise<void> {
    const bounded = (): Promise<void> =>
      new Promise<void>((resolve) => {
        let done = false;
        const finish = (): void => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(() => {
          logger.warn("[tool-timeline] port call did not settle; releasing the queue step");
          finish();
        }, QUEUE_STEP_TIMEOUT_MS);
        step().then(finish, finish);
      });
    const run = this.queue.then(bounded, bounded);
    this.queue = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private scheduleAfterAppend(): void {
    if (this.timer !== undefined) return; // 已有窗口/重试定时器，等它结算
    if (!this.active || this.rollover) {
      this.scheduleFlush(0);
      return;
    }
    const window = this.throttleMs();
    const elapsed = Date.now() - this.active.lastEditAt;
    this.scheduleFlush(elapsed >= window ? 0 : window - elapsed);
  }

  private scheduleFlush(delayMs: number): void {
    if (this.timer !== undefined) return;
    const gen = this.generation;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (gen !== this.generation) return;
      void this.flushNow();
    }, Math.max(0, delayMs));
  }

  private clearTimer(): void {
    if (this.timer !== undefined) {
      clearTimeout(this.timer);
      this.timer = undefined;
    }
  }

  /** 一次 flush：滚动优先 → 无卡开卡 → 有卡编辑；失败由调用方处理。 */
  private async flushAttempt(gen: number): Promise<void> {
    if (gen !== this.generation) return;
    const target = this.target;
    if (!target) return;
    if (this.rollover) {
      await this.continueRollover(gen);
      return;
    }
    if (this.pending.length === 0) return;

    const batch = this.pending;
    this.pending = [];
    const batchText = renderTimelineBlocks(batch);
    if (!batchText) return;

    const cardText = this.active?.text ?? "";
    const nextText = composeCardText(cardText, batch);
    const max = this.maxCardChars();

    // 无卡且本批本身超限：直接按切片滚动（最后一片开卡）。
    if (!this.active && nextText.length > max) {
      this.rollover = { chunks: splitMessage(nextText, max), next: 0 };
      await this.continueRollover(gen);
      return;
    }

    // 有卡且合并后超限：定稿旧卡，只切新文本，绝不重渲染旧卡历史。
    if (this.active && cardText && nextText.length > max) {
      this.rollover = { chunks: splitMessage(batchText, max), next: 0 };
      try {
        await this.opts.port.editReply(target.chatId, target.transport, this.active.eventId, this.active.text);
      } catch (err) {
        if (gen === this.generation) {
          this.rollover = undefined;
          this.pending = [...batch, ...this.pending];
        }
        throw err;
      }
      if (gen !== this.generation) return;
      this.active = undefined;
      await this.continueRollover(gen);
      return;
    }

    try {
      if (!this.active) {
        const eventId = await this.opts.port.sendLiveCard(target.chatId, target.transport, nextText);
        if (!eventId) throw new Error("sendLiveCard returned no event_id");
        if (gen !== this.generation) return;
        this.active = { eventId, text: nextText, lastEditAt: Date.now() };
      } else {
        await this.opts.port.editReply(target.chatId, target.transport, this.active.eventId, nextText);
        if (gen !== this.generation) return;
        this.active.text = nextText;
        this.active.lastEditAt = Date.now();
      }
    } catch (err) {
      if (gen === this.generation) this.pending = [...batch, ...this.pending];
      throw err;
    }
    this.failures = 0;
    if (this.pending.length > 0) this.scheduleAfterAppend();
  }

  /** 滚动结算：已发片推进 next；最后一片开新活卡。重试从 next 续发。 */
  private async continueRollover(gen: number): Promise<void> {
    const target = this.target;
    const roll = this.rollover;
    if (!target || !roll) return;
    while (roll.next < roll.chunks.length) {
      const chunk = roll.chunks[roll.next]!;
      if (roll.next < roll.chunks.length - 1) {
        await this.opts.port.sendReply(target.chatId, target.transport, chunk);
        if (gen !== this.generation) return;
        roll.next += 1;
        continue;
      }
      const eventId = await this.opts.port.sendLiveCard(target.chatId, target.transport, chunk);
      if (!eventId) throw new Error("sendLiveCard returned no event_id");
      if (gen !== this.generation) return;
      roll.next += 1;
      this.active = { eventId, text: chunk, lastEditAt: Date.now() };
    }
    this.rollover = undefined;
    this.failures = 0;
    if (this.pending.length > 0) this.scheduleAfterAppend();
  }

  private async handleFlushFailure(gen: number, err: unknown): Promise<void> {
    if (gen !== this.generation) return;
    const target = this.target;
    if (!target) return;
    this.failures += 1;
    const max = this.maxFailures();
    // max = 最多重试次数：1/2/4/8/16s 五档全部可达，第 max+1 次失败才耗尽。
    if (this.failures <= max) {
      const delay = this.backoffBaseMs() * 2 ** (this.failures - 1);
      logger.warn(
        `run timeline flush failed (attempt ${this.failures}/${max}); retrying in ${delay}ms: ${errorMessage(err)}`
      );
      this.scheduleFlush(delay);
      return;
    }
    logger.warn(`run timeline flush failed ${this.failures} times; keeping pending for finalize: ${errorMessage(err)}`);
    // 退避耗尽：不做逐轮降级；若没有滚动状态，尝试带 pending 换一张新卡。
    if (!this.rollover && this.pending.length > 0) {
      const text = renderTimelineBlocks(this.pending);
      try {
        if (text.length > this.maxCardChars()) {
          // 换卡也必须按单条上限切片：滚动仍是唯一多卡来源。
          this.rollover = { chunks: splitMessage(text, this.maxCardChars()), next: 0 };
          this.pending = [];
          await this.continueRollover(gen);
          if (gen !== this.generation) return;
          return;
        }
        const eventId = await this.opts.port.sendLiveCard(target.chatId, target.transport, text);
        if (gen !== this.generation) return;
        if (eventId) {
          this.active = { eventId, text, lastEditAt: Date.now() };
          this.pending = [];
          this.failures = 0;
        }
      } catch {
        // 保留 pending/rollover，finalize 批量兜底；不再自动重试。
      }
    }
  }
}
