/**
 * Reminder clock (issue #117): the scheduler half of /remind. Design rules:
 * - Disk is the truth, the timer is a handle: setTimeout handles don't
   survive a process, the persisted store does — start() reloads and re-arms.
 * - Overdue reminders on startup are delivered immediately with a late note
   (at most lateCap; the rest are dropped with one summary per room — a
   month-long outage must not fire 500 pings at the poor user).
 * - Node clamps setTimeout at 2^31-1 ms (~24.8 days): longer leads are armed
   in chunks and re-checked on each fire, so a reminder 3 months out still
   fires exactly once, on time.
 */

import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import { logger } from "../logger.js";
import type { ReminderEntry, ReminderStore } from "./reminder-store.js";

/** Node's setTimeout ceiling: delays beyond this are armed in chunks. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** Startup catch-up: never deliver more than this many overdue reminders. */
const LATE_DELIVERY_CAP = 50;
/** A tick delivery later than this counts as late (startup catch-up is
 *  always late; timer fires drift by milliseconds only). */
const LATE_THRESHOLD_MS = 60_000;
/** Failed delivery retry backoff: keep the reminder, retry without spinning. */
const RETRY_DELAY_MS = 60_000;

export interface ReminderDelivery {
  chatId: string;
  transport: string;
  text: string;
}

export interface ReminderController {
  /** Add + arm. False = room cap reached (caller replies with the refusal). */
  add(input: { chatId: string; transport: string; userId: string; username: string; text: string; dueAt: number }): boolean;
  listForRoom(chatId: string): ReminderEntry[];
  /** Remove the n-th (1-based) reminder of this room's list; undefined when
   *  the 序号 doesn't exist. */
  removeByIndex(chatId: string, index: number): ReminderEntry | undefined;
}

export class ReminderClock implements ReminderController {
  private timer: NodeJS.Timeout | undefined;
  private readonly lateCap: number;

  constructor(
    private readonly store: ReminderStore,
    private readonly deliver: (delivery: ReminderDelivery) => Promise<void> | void,
    opts: { lateCap?: number } = {}
  ) {
    this.lateCap = opts.lateCap ?? LATE_DELIVERY_CAP;
  }

  /** Startup: reload the store, catch up on overdue, arm the next timer. */
  async start(): Promise<void> {
    this.store.load();
    const now = Date.now();
    const overdue = this.store.due(now);
    if (overdue.length === 0) {
      this.arm();
      return;
    }
    logger.info(`reminders: ${overdue.length} overdue while offline — catching up`);
    const deliverable = overdue.slice(0, this.lateCap);
    const dropped = overdue.slice(this.lateCap);
    let failed = false;
    for (const entry of deliverable) {
      // A failed delivery keeps the entry on disk for the next tick/startup;
      // stop the catch-up loop instead of hammering the same broken transport.
      if (!(await this.deliverEntry(entry, now))) {
        failed = true;
        break;
      }
    }
    if (dropped.length > 0) {
      const byRoom = new Map<string, ReminderEntry[]>();
      for (const entry of dropped) {
        byRoom.set(entry.chatId, [...(byRoom.get(entry.chatId) ?? []), entry]);
      }
      for (const [chatId, entries] of byRoom) {
        await this.safeDeliver({
          chatId,
          transport: entries[0]!.transport,
          text: t("remind.dropped", { count: entries.length }),
        });
      }
      // The summary says they were dropped: remove them from the store too, or
      // the next tick delivers the whole batch and the lateCap is meaningless.
      for (const entry of dropped) this.store.remove(entry.id);
    }
    if (failed) {
      this.scheduleRetry();
      return;
    }
    this.arm();
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  add(input: { chatId: string; transport: string; userId: string; username: string; text: string; dueAt: number }): boolean {
    const added = this.store.add(input);
    if (added) this.arm();
    return added;
  }

  listForRoom(chatId: string): ReminderEntry[] {
    return this.store.listForRoom(chatId);
  }

  removeByIndex(chatId: string, index: number): ReminderEntry | undefined {
    const roomList = this.store.listForRoom(chatId);
    const entry = roomList[index - 1];
    if (!entry) return undefined;
    const removed = this.store.remove(entry.id);
    if (removed) this.arm();
    return removed;
  }

  /** Room-death cleanup (/pmctl rm): drop the room's reminders, re-arm, and
   *  return how many went away. */
  purgeRoom(chatId: string): number {
    const purged = this.store.purgeRoom(chatId);
    if (purged > 0) this.arm();
    return purged;
  }

  /** Arm exactly one timer for the earliest future reminder (chunked at
   *  Node's setTimeout ceiling). No timer when nothing is pending. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const next = this.store.list().find((entry) => entry.dueAt > Date.now());
    if (!next) return;
    const delay = Math.min(next.dueAt - Date.now(), MAX_TIMEOUT_MS);
    this.timer = setTimeout(() => void this.tick(), delay);
  }

  /** A delivery failed: the entry stays due, so retry after a fixed backoff
   *  instead of re-arming at 0 ms and spinning on the broken transport. */
  private scheduleRetry(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => void this.tick(), RETRY_DELAY_MS);
  }

  private ticking = false;

  private async tick(): Promise<void> {
    // 单飞守卫(审计稳定性批 票17):上一轮 tick 还在慢投递时,新触发的
    // tick 让位并重新排程 —— 既不叠着跑重复投递,也不让定时链断掉。
    if (this.ticking) {
      // 重入是异常态(慢投复盖到下一次触发),必须可见(审计稳定性批 票17)
      logger.warn("[reminders] tick re-entered while a delivery is still in flight — skipped and re-armed");
      this.arm();
      return;
    }
    this.ticking = true;
    try {
      this.timer = undefined;
      // 补捞循环(修复单飞守卫搁浅):慢投递窗口内可能有提醒到期 —— 它们
      // 不在第一轮 store.due(now) 快照里,而重入让位后的 arm() 与收尾
      // arm() 都只排 dueAt>now 的未来项,无未来提醒时定时链彻底断掉,到期
      // 项被永久搁浅。所以每轮投递后按当前时间重新检查,直到没有到期项才
      // 收尾;补捞发生在同一个单飞 tick 内,不重入、不重复投递。
      let failed = false;
      for (;;) {
        const now = Date.now();
        // Chunked arms can fire early (ceiling reached before dueAt): whatever
        // is still future stays in the store and re-arms.
        const due = this.store.due(now);
        if (due.length === 0) break;
        failed = false;
        for (const entry of due) {
          if (!(await this.deliverEntry(entry, now))) {
            failed = true;
            break;
          }
        }
        if (failed) break; // the entry stays due; retry after the backoff
      }
      if (failed) {
        this.scheduleRetry();
        return;
      }
      this.arm();
    } finally {
      this.ticking = false;
    }
  }

  /** Deliver + remove from the store. Late note when the fire slipped.
   *  Returns false when delivery failed; the caller must keep the entry. */
  private async deliverEntry(entry: ReminderEntry, now: number): Promise<boolean> {
    const slip = now - entry.dueAt;
    const late = slip >= LATE_THRESHOLD_MS ? t("remind.late", { minutes: Math.max(1, Math.round(slip / 60_000)) }) : "";
    const delivered = await this.safeDeliver({
      chatId: entry.chatId,
      transport: entry.transport,
      text: t("remind.due", { user: entry.username, text: entry.text }) + (late ? `\n${late}` : ""),
    });
    if (delivered) this.store.remove(entry.id);
    return delivered;
  }

  private async safeDeliver(delivery: ReminderDelivery): Promise<boolean> {
    try {
      await this.deliver(delivery);
      return true;
    } catch (err) {
      logger.warn(`reminder delivery failed: ${errorMessage(err)}`);
      return false;
    }
  }
}
