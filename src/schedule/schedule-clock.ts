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
 *  - **A row that throws is set aside, not retried at 0 ms.** The clock keeps one
 *    timer for the earliest due row; a row that stays overdue and keeps throwing
 *    would therefore re-arm instantly, forever, burning a process and a log line
 *    per loop. It is quarantined for a window instead, and tried again when the
 *    window passes — the failure may be transient.
 */

import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import { logger } from "../logger.js";
import { describeSchedule, formatWhen, nextFire } from "./schedule-rule.js";
import type { ScheduledTask, TaskStore } from "./task-store.js";

/** 注入的判决。`accepted` 决定这次要不要记账;`reason` 是没送达时**由送达方**说的
 *  那句话 —— `deliver` 把它落盘成 `lastError`,因为 `/schedule show` 是房间里查得到
 *  的唯一去处,而「创建者不受信」与「发给 pi 失败」要采取的下一步正好相反(评审
 *  #387)。裸布尔仍然接受,那种情况落回「本房间管道拒绝了这次触发」这行通用文案。
 *  `settles: false` 说的是第三种送达:桥自己把命令执行了并回了房间(命令面的触发),
 *  这一轮记,但没有 agent 回合可等 —— 记了 `inFlight` 就没人来清它。 */
export type InjectVerdict = { accepted: boolean; reason?: string; settles?: boolean };

/** Node's `setTimeout` ceiling: longer delays are armed in chunks. */
const MAX_TIMEOUT_MS = 2 ** 31 - 1;
/** Cost ceiling for accounting missed occurrences after downtime. */
const MAX_SKIP_ACCOUNTING = 10_000;
/** An in-flight mark older than this is stale: the run it was tracking ended
 *  without telling us (crash, restart, lost event). It must not wedge the task. */
export const STUCK_RUN_MS = 60 * 60_000;
/** How long a row that threw outside its own error path is set aside before it is
 *  tried again (review #387, round 5). It cannot be zero: `arm()` schedules the
 *  earliest due row with `Math.max(0, next - now)`, so an overdue row that keeps
 *  throwing re-arms at 0 ms and the clock spins. Long enough to ride out a
 *  transient (a store write, a transport hiccup), short enough that a fixed row
 *  resumes by itself. */
export const FAIL_QUARANTINE_MS = 15 * 60_000;

export class ScheduleClock {
  private timer: NodeJS.Timeout | undefined;
  private ticking = false;
  /** taskId → when the fire was accepted. Cleared when that room's run settles. */
  private inFlight = new Map<string, number>();
  /** taskId → when its *injection* began. `inFlight` means "the agent is running",
   *  and it can only be set once the injection returns — so during the injection
   *  there was no mark at all, and the injected text walks the slash-command path
   *  again: a task whose command is `/schedule run <itself>` recursed without end,
   *  each level announcing itself first (review #387). This map bounds the
   *  injection itself; a fire re-entering the task it is running is refused. It is
   *  timestamped and swept like `inFlight`, because an injection that never
   *  settles must not refuse the task until the next restart. */
  private firing = new Map<string, number>();
  /** taskId → when one of its deliveries threw outside its own error path.
   *  Instance-level, not per tick: a per-tick set forgets the row the moment the
   *  pass ends, and `arm()` selects the still-overdue row again at 0 ms — the
   *  guard only bounded one tick, which is exactly what the test could not see
   *  (review #387, round 5). While a row is set aside its effective due time is
   *  the end of the window, so `arm()` waits for the window instead of spinning. */
  private quarantined = new Map<string, number>();
  private readonly clock: () => number;

  constructor(
    private readonly store: TaskStore,
    /** Inject the command into its room's session. Resolves accepted when the
     *  pipeline handed the text to this room's agent — that is what a run is
     *  charged against; the reason says why it did not. */
    private readonly inject: (task: ScheduledTask) => Promise<InjectVerdict | boolean>,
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
      try {
        this.armRow(task, now, skipped);
      } catch (err) {
        // Same guard as in `tick`: `arm()` runs after this loop, so one row the
        // clock cannot read left every room unscheduled (review #387 — a stored
        // `{kind:"cron"}` with no `expr` reached `parseCron`'s `expression.trim()`
        // from here). Skip that row, arm the rest — and set it aside, or `arm()`
        // picks the same unreadable row at 0 ms below.
        this.quarantined.set(task.id, this.clock());
        logger.warn(`schedule: task ${task.id} could not be armed at start: ${errorMessage(err)}`);
      }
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

  /** One row's share of start-up: derive or account for its next fire. Split out so
   *  a throw cannot escape the caller's per-row guard. */
  private armRow(task: ScheduledTask, now: number, skipped: Array<{ task: ScheduledTask; count: number }>): void {
    const due = task.nextDueAt;
    if (due === undefined) {
      // A row with no next fire (added by hand, or a schema gap) is re-derived
      // rather than trusted.
      this.advance(task, now, now, skipped);
      return;
    }
    if (due > now) return;
    this.advance(task, due, now, skipped);
  }

  stop(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    this.inFlight.clear();
    this.firing.clear();
    this.quarantined.clear();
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

  /** Was this fire's own injection still open when we were asked again? */
  private isFiring(taskId: string): boolean {
    return this.firing.has(taskId);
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
    // 注入同样会永不 settle(pi 子进程被 kill、注入的 Promise 被谁丢了)。没有
    // 这道过期,该任务的每次 `runNow` 都会被拒到重启为止。
    for (const [taskId, beganAt] of this.firing) {
      if (now - beganAt > STUCK_RUN_MS) {
        logger.warn(`schedule: task ${taskId} had an injection open for ${Math.round(STUCK_RUN_MS / 60_000)} min — releasing the firing mark`);
        this.firing.delete(taskId);
      }
    }
    // 隔离过的行如果已经被删掉,就不必再记着它 —— 否则这张表只会随着一次次的
    // 添加/删除单调增长,而被隔离的对象早就不存在了。
    for (const taskId of [...this.quarantined.keys()]) {
      if (!this.store.byId(taskId)) this.quarantined.delete(taskId);
    }
  }

  /** When this row may next be *looked at*: its own next fire, or the end of the
   *  window it was set aside for when it threw — whichever is later. A row whose
   *  due time lies in the past while it is quarantined must not be selected, and
   *  it must not pull `arm()` down to 0 ms either (review #387, round 5). */
  private effectiveDue(task: ScheduledTask, now: number): number | undefined {
    const due = task.nextDueAt;
    if (due === undefined) return undefined;
    const held = this.quarantined.get(task.id);
    if (held === undefined) return due;
    const release = held + FAIL_QUARANTINE_MS;
    if (release > now) return release;
    // Window passed: the row gets another chance, now or on its own schedule.
    this.quarantined.delete(task.id);
    return due;
  }

  /** Exactly one timer for the earliest next fire, chunked at the ceiling. */
  private arm(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
    const now = this.clock();
    let next: number | undefined;
    for (const task of this.store.active()) {
      const due = this.effectiveDue(task, now);
      if (due === undefined) continue;
      if (next === undefined || due < next) next = due;
    }
    if (next === undefined) return;
    this.timer = setTimeout(() => void this.tick(), Math.max(0, Math.min(next - now, MAX_TIMEOUT_MS)));
  }

  private async tick(): Promise<void> {
    // Swept before the re-entry guard: an injection that never settles wedges the
    // pass below (`ticking` stays set for its whole length), and marks expiring
    // behind that wall is exactly when they need expiring (review #387).
    this.sweepStuck();
    if (this.ticking) {
      logger.warn("[schedule] tick re-entered while a delivery is still in flight — skipped and re-armed");
      this.arm();
      return;
    }
    this.ticking = true;
    try {
      this.timer = undefined;
      for (;;) {
        const now = this.clock();
        const due = this.store
          .active()
          // 隔离窗口内的行不参与本轮:`effectiveDue` 把它推到窗口末尾,这里
          // 同步排除,两边口径必须一致(否则 `for(;;)` 会把它一路选回来)。
          .filter((task) => {
            const when = this.effectiveDue(task, now);
            return when !== undefined && when <= now;
          })
          .sort((a, b) => (a.nextDueAt ?? 0) - (b.nextDueAt ?? 0));
        if (due.length === 0) break;
        for (const task of due) {
          try {
            await this.handleDue(task, now);
          } catch (err) {
            // 本 tick 内不再碰它:否则 `for(;;)` 会永远选回同一条到期记录。而
            // 只记住本轮是不够的 —— 该行仍在过去,下一次 tick 又是一个 0ms 的
            // 定时器,整座时钟就此空转(评审 #387 第五轮)。记下时间戳,隔离
            // `FAIL_QUARANTINE_MS` 后再给它一次机会。
            this.quarantined.set(task.id, now);
            // `arm()` 在这个循环之后:一条任务的异常冒出循环,整座时钟就再也不上弦,
            // 所有房间的调度一起停(评审 #387)。它自己的错误路径本就该接住,这里是
            // 第二道:记一行,继续别的任务。
            logger.warn(
              `schedule: task ${task.id} threw outside its own error path — set aside for ${Math.round(FAIL_QUARANTINE_MS / 60_000)} min: ${errorMessage(err)}`
            );
          }
        }
      }
      this.arm();
    } finally {
      this.ticking = false;
    }
  }

  /** Would a `runNow` of this task be refused *right now*, for a reason both
   *  guards already know? The tool answers its `run` request synchronously, so
   *  it cannot await the fire to find out (spec #401). */
  declinesRun(taskId: string): "overlap" | "firing" | undefined {
    if (this.isFiring(taskId)) return "firing";
    if (this.inFlight.has(taskId)) return "overlap";
    return undefined;
  }

  /** Run one task right now, leaving its schedule alone (the `run` verb of both
   *  surfaces). The no-overlap rule still applies: a task that is busy stays
   *  busy, because the point of the rule is that a room never gets two of the
   *  same run at once. */
  async runNow(taskId: string): Promise<boolean> {
    const task = this.store.byId(taskId);
    if (!task) return false;
    const now = this.clock();
    if (this.isFiring(task.id)) {
      // 只有被注入的文本能走到这里(人敲不进同一个回合),所以这里安静的:
      // 房间已经看见这次触发,再补一句只会变成刷屏。
      logger.warn(`schedule: /schedule run of task ${task.id} refused — its own fire is still being injected`);
      return false;
    }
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
    if (this.isFiring(task.id)) {
      logger.warn(`schedule: task ${task.id} came due while its own fire was still being injected — skipped this occurrence`);
      this.advance(task, due, now);
      return;
    }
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

  /** The guard around one fire: a task cannot be firing twice at once. */
  private async deliver(task: ScheduledTask, now: number, opts: { charge: boolean }): Promise<boolean> {
    if (this.isFiring(task.id)) {
      logger.warn(`schedule: task ${task.id} was fired again while its own injection was open — refused (recursive fire)`);
      return false;
    }
    this.firing.set(task.id, now);
    try {
      return await this.deliverOnce(task, now, opts);
    } finally {
      this.firing.delete(task.id);
    }
  }

  /** Await the injection, but never longer than the window a mark expires on.
   *  The injection is awaited by the whole tick, so a promise that never settles
   *  — the child killed between accept and run — would quiet every task in every
   *  room, not just this one. Past the window the fire is written off, nothing is
   *  charged, and a late answer (the message did reach the room) is dropped
   *  rather than run twice (review #387). */
  private async awaitInjection(task: ScheduledTask): Promise<InjectVerdict | boolean | "wedged"> {
    let waiting: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.inject(task),
        new Promise<"wedged">((resolve) => {
          waiting = setTimeout(() => resolve("wedged"), STUCK_RUN_MS);
        })
      ]);
    } finally {
      if (waiting) clearTimeout(waiting);
    }
  }

  /** Notice → inject → charge. Returns whether the pipeline accepted the run. */
  private async deliverOnce(task: ScheduledTask, now: number, opts: { charge: boolean }): Promise<boolean> {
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
    /** 未送达时送达方给的那句话(见 `InjectVerdict`)。 */
    let refuseReason: string | undefined;
    /** 送达之后有没有一个 agent 回合要等(命令面的触发没有)。 */
    let settles = true;
    /** 抛错已写下真正原因,不能再被「管道拒绝」这行覆盖掉。 */
    let threw = false;
    try {
      const verdict = await this.awaitInjection(task);
      if (verdict === "wedged") {
        logger.error(`schedule: task ${task.id} injection never settled within ${Math.round(STUCK_RUN_MS / 60_000)} min — treating this fire as lost`);
        this.store.update(task.id, (row) => {
          row.lastError = t("schedule.lastError.wedged");
        });
        return false;
      }
      accepted = typeof verdict === "boolean" ? verdict : verdict.accepted;
      refuseReason = typeof verdict === "boolean" ? undefined : verdict.reason;
      settles = typeof verdict === "boolean" ? true : verdict.settles !== false;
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
          // 送达方说了原因就用它的;没说才落回「创建者不受信」那行 —— 那只是未送达
          // 的一种,过去被当成唯一一种写死在盘上(评审 #387)。
          row.lastError = refuseReason ?? t("schedule.lastError.notInjected");
        });
      }
      // A manual run at the times limit is not charged, but it still owns the
      // process while the turn runs: keep the no-overlap guard honest.
      if (accepted && !opts.charge && settles) this.inFlight.set(task.id, now);
      return accepted;
    }

    // `store.update` mutates the row this task reference points at, so every
    // number after here comes from `runNumber`, never from `task.runs` again.
    // 桥自己执行完的那一轮没有 agent_end 会来清标记,所以干脆不记(评审 #387)。
    if (settles) this.inFlight.set(task.id, now);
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
    // Hit the accounting cap with an occurrence still in the past: jump to the
    // first occurrence after now instead of letting the next tick fire late.
    if (next !== undefined && next <= now) {
      next = nextFire(task.schedule, now);
      let guard = 0;
      while (next !== undefined && next <= now && guard < 10) {
        next = nextFire(task.schedule, next);
        guard += 1;
      }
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
