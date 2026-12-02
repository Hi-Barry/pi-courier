/**
 * Schedule clock (spec #401): the half of the scheduler that owns time.
 *
 * It inherits four lessons already paid for in `reminder-clock.ts`:
 *  - disk is the truth, the timer is a handle (`start()` reloads and re-arms);
 *  - Node clamps `setTimeout` at 2^31-1 ms, so long leads are armed in chunks;
 *  - exactly one timer is ever armed, for the earliest next fire;
 *  - `tick()` is single-flight, and a re-entry warns and re-arms rather than
 *    running twice.
 *
 * Two rules are specific to recurring work, and both are decisions, not
 * accidents:
 *  - **Missed fires are skipped, never run late.** A late reminder is still a
 *    reminder; a late run is work nobody asked for today. The bridge wakes up,
 *    says how many it skipped, and arms the next occurrence.
 *  - **No overlap.** A fire that arrives while that task's previous run is still
 *    going is skipped with one notice line, so a slow task can never queue behind
 *    itself and spam its room.
 */

import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import { logger } from "../logger.js";
import { describeSchedule, formatWhen, nextFire } from "./schedule-rule.js";
import type { ScheduledTask, TaskStore } from "./task-store.js";

/** Node's `setTimeout` ceiling: longer delays are armed in chunks. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** Cost ceiling for accounting missed occurrences after downtime. */
const MAX_SKIP_ACCOUNTING = 10_000;
/** An in-flight mark older than this is stale: the run it was tracking ended
 *  without telling us (crash, restart, lost event). It must not wedge the task. */
const STUCK_RUN_MS = 60 * 60_000;

export class ScheduleClock {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  /** taskId → when the fire was accepted. Cleared when that room's run settles. */
  private inFlight = new Map<string, number>();
  private readonly clock: () => number;

  constructor(
    private readonly store: TaskStore,
    /** Inject the command into its room's session. Resolves true when the
     *  pipeline accepted the message — that is what a run is charged against. */
    private readonly inject: (task: ScheduledTask) => Promise<boolean>,
    /** One notice line into a room (the ⏰ lines). Best-effort by contract. */
    private readonly notify: (chatId: string, transport: string, text: string) => Promise<void> | void,
    opts: { now?: () => number } = {}
  ) {
    this.clock = opts.now ?? (() => Date.now());
  }

  /** Startup: reload, account for whatever was missed while we were down, arm. */
  async start(): Promise<void> {
    this.store.load();
    const now = this.clock();
    const skipped: Array<{ task: ScheduledTask; count: number }> = [];
    for (const task of this.store.active()) {
      const due = task.nextDueAt;
      if (due === undefined) {
        // A row with no next fire (added by hand, or a schema gap) is re-derived
        // rather than trusted.
        this.advance(task, now, now, skipped);
        continue;
      }
      if (due > now) continue;
      this.advance(task, due, now, skipped);
    }
    this.arm();
    for (const entry of skipped) {
      if (entry.task.silent) continue;
      await this.safeNotify(
        entry.task.chatId,
        entry.task.transport,
        t("schedule.skippedOffline", { count: entry.count, name: entry.task.name, next: this.describeNext(entry.task.id) })
      );
    }
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.inFlight.clear();
  }

  /** Arm a freshly added task (the store write is the caller's). */
  trackAdded(taskId: string): void {
    const task = this.store.byId(taskId);
    if (!task) return;
    const now = this.clock();
    const next = nextFire(task.schedule, now);
    this.store.update(task.id, (row) => {
      row.nextDueAt = next;
      row.done = next === undefined;
    });
    this.arm();
  }

  /** Re-arm after any external change (enable/disable/remove/silent). */
  resync(): void {
    this.arm();
  }

  listForRoom(chatId: string): ScheduledTask[] {
    return this.store.listForRoom(chatId);
  }

  /** The room's run finished: release its in-flight marks so the next fire of
   *  those tasks is allowed again. */
  markRunFinished(chatId: string): void {
    for (const [taskId, markedAt] of this.inFlight) {
      if (this.store.byId(taskId)?.chatId === chatId) this.inFlight.delete(taskId);
      else if (this.clock() - markedAt > STUCK_RUN_MS) {
        logger.warn(`schedule: dropped a stale in-flight mark for task ${taskId}`);
        this.inFlight.delete(taskId);
      }
    }
  }

  /** Expire marks whose run outlived the window. Deliberately loud: it means an
   *  end-of-run event was lost somewhere. */
  private sweepStuck(): void {
    const now = this.clock();
    for (const [taskId, markedAt] of this.inFlight) {
      if (now - markedAt > STUCK_RUN_MS) {
        logger.warn(`schedule: task ${taskId} was still marked running after ${Math.round(STUCK_RUN_MS / 60_000)} min — releasing the mark`);
        this.inFlight.delete(taskId);
      }
    }
  }

  /** Exactly one timer for the earliest next fire, chunked at the ceiling. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.clock();
    let next: number | undefined;
    for (const task of this.store.active()) {
      const due = task.nextDueAt;
      if (due === undefined) continue;
      if (next === undefined || due < next) next = due;
    }
    if (next === undefined) return;
    this.timer = setTimeout(() => void this.tick(), Math.max(0, Math.min(next - now, MAX_TIMEOUT_MS)));
  }

  private async tick(): Promise<void> {
    if (this.ticking) {
      logger.warn("[schedule] tick re-entered while a delivery is still in flight — skipped and re-armed");
      this.arm();
      return;
    }
    this.ticking = true;
    try {
      this.timer = undefined;
      // Self-healing: a run that ended without an event (crash, restart, lost
      // agent_end) must not keep its mark forever, or the task is wedged.
      this.sweepStuck();
      for (;;) {
        const now = this.clock();
        const due = this.store
          .active()
          .filter((task) => task.nextDueAt !== undefined && task.nextDueAt <= now)
          .sort((a, b) => (a.nextDueAt ?? 0) - (b.nextDueAt ?? 0));
        if (due.length === 0) break;
        for (const task of due) await this.handleDue(task, now);
      }
      this.arm();
    } finally {
      this.ticking = false;
    }
  }

  /** Run one task right now, leaving its schedule alone (the `run` verb of both
   *  surfaces). The no-overlap rule still applies: a task that is busy stays
   *  busy, because the point of the rule is that a room never gets two of the
   *  same run at once. */
  async runNow(taskId: string): Promise<boolean> {
    const task = this.store.byId(taskId);
    if (!task) return false;
    const now = this.clock();
    if (this.inFlight.has(task.id)) {
      if (!task.silent) {
        await this.safeNotify(task.chatId, task.transport, t("schedule.overlap", { id: task.id, name: task.name }));
      }
      return false;
    }
    return await this.deliver(task, now, {
      // `run` is a deliberate fire: it may not consume the last of `times`.
      charge: task.times === 0 || task.runs < task.times
    });
  }

  /** One task whose time came: overlap first, then inject, then advance. */
  private async handleDue(task: ScheduledTask, now: number): Promise<void> {
    const due = task.nextDueAt ?? now;
    if (this.inFlight.has(task.id)) {
      // The previous run has not finished: skip, and say so once.
      if (!task.silent) {
        await this.safeNotify(task.chatId, task.transport, t("schedule.overlap", { id: task.id, name: task.name }));
      }
      this.advance(task, due, now);
      return;
    }
    await this.deliver(task, now, { charge: true });
    // A task that reached its limit is finished: advancing here would hand it a
    // next fire it has no right to.
    if (task.done) return;
    this.advance(task, due, now);
  }

  /** Notice → inject → charge. Returns whether the pipeline accepted the run. */
  private async deliver(task: ScheduledTask, now: number, opts: { charge: boolean }): Promise<boolean> {
    // The notice comes first: the room should see the fire before the agent's
    // first reply, which is what makes a machine fire distinguishable.
    const runNumber = task.runs + 1;
    if (!task.silent) {
      await this.safeNotify(
        task.chatId,
        task.transport,
        t("schedule.fired", {
          id: task.id,
          name: task.name,
          rule: describeSchedule(task.schedule),
          run: runNumber,
          of: task.times === 0 ? "" : `/${task.times}`
        })
      );
    }

    let accepted = false;
    /** 抛错已写下真正原因,不能再被「管道拒绝」这行覆盖掉。 */
    let threw = false;
    try {
      accepted = await this.inject(task);
    } catch (err) {
      threw = true;
      const reason = errorMessage(err);
      logger.warn(`schedule: fire of task ${task.id} failed: ${reason}`);
      this.store.update(task.id, (row) => {
        row.lastError = reason;
      });
      if (!task.silent) await this.safeNotify(task.chatId, task.transport, t("schedule.failed", { id: task.id, name: task.name, error: reason }));
    }

    if (!accepted || !opts.charge) {
      if (!accepted && !threw) {
        // 响亮且落盘:房间自己管道拒绝的那次触发,人在聊天里看不见,而
        // `/schedule show` 正是下一个人会去查的地方 —— 不写就等于静默。
        logger.warn(`schedule: task ${task.id} was not injected; no run is charged`);
        this.store.update(task.id, (row) => {
          row.lastError = t("schedule.lastError.notInjected");
        });
      }
      return accepted;
    }

    // `store.update` mutates the row this task reference points at, so every
    // number after here comes from `runNumber`, never from `task.runs` again.
    this.inFlight.set(task.id, now);
    this.store.update(task.id, (row) => {
      row.runs = runNumber;
      row.lastFiredAt = now;
      row.lastError = undefined;
    });
    const finished = task.times !== 0 && runNumber >= task.times;
    if (finished) {
      this.store.update(task.id, (row) => {
        row.done = true;
        row.nextDueAt = undefined;
      });
      if (!task.silent) {
        await this.safeNotify(task.chatId, task.transport, t("schedule.finished", { id: task.id, name: task.name, runs: runNumber }));
      }
    }
    return true;
  }

  /** Move `nextDueAt` past `now`, counting what that skipped. Advancing from the
   *  *scheduled* instant rather than from now keeps an interval aligned to its
   *  own rhythm, and the downtime in between is what gets counted as skipped. */
  private advance(
    task: ScheduledTask,
    from: number,
    now: number,
    skipped?: Array<{ task: ScheduledTask; count: number }>
  ): number | undefined {
    let next = nextFire(task.schedule, from);
    let count = 0;
    while (next !== undefined && next <= now && count < MAX_SKIP_ACCOUNTING) {
      count++;
      next = nextFire(task.schedule, next);
    }
    const nextDue = next;
    // A schedule with no next occurrence is finished, whatever `times` says.
    this.store.update(task.id, (row) => {
      row.nextDueAt = nextDue;
      if (nextDue === undefined) row.done = true;
    });
    if (count > 0 && skipped) skipped.push({ task, count });
    return nextDue;
  }

  private describeNext(taskId: string): string {
    const task = this.store.byId(taskId);
    const due = task?.nextDueAt;
    return due === undefined ? "—" : formatWhen(due);
  }

  private async safeNotify(chatId: string, transport: string, text: string): Promise<void> {
    try {
      await this.notify(chatId, transport, text);
    } catch (err) {
      logger.warn(`schedule notice failed: ${errorMessage(err)}`);
    }
  }
}
