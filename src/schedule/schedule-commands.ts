/**
 * The `/schedule` command view (spec #401).
 *
 * Same shape as the `/remind` slot the router already binds: the command layer
 * never touches `chatId` or the store, it gets a view pre-bound to the room that
 * asked. Rows are addressed by id or by the 1-based number the list prints, since
 * nobody reads a hex id off a phone screen.
 */

import type { ScheduleClock } from "./schedule-clock.js";
import type { ScheduledTask, TaskStore } from "./task-store.js";

/** What the composition root hands the router; the router binds it per message. */
export interface ScheduleCommandPort {
  store: TaskStore;
  clock: ScheduleClock;
}

/** Why a deliberate "run this now" did not run (spec #401). `overlap` and `firing`
 *  are both known before the fire starts, so the caller can answer the person
 *  instead of announcing a run that never happened — and they are different
 *  sentences: one previous *run* is still going, the other is this task's own
 *  *injection* (the recursion guard) (review #387, round 5). */
export type RunVerdict = "started" | "overlap" | "firing" | "refused";

/** The room-bound surface `command-map` consumes. */
export interface BoundScheduleCommands {
  /** This room's tasks, in list order. */
  list(): ScheduledTask[];
  /** Resolve `id` or a 1-based list number within this room. */
  find(target: string): ScheduledTask | undefined;
  remove(target: string): ScheduledTask | undefined;
  setEnabled(target: string, enabled: boolean): ScheduledTask | undefined;
  setSilent(target: string, silent: boolean): ScheduledTask | undefined;
  /** Fire it now; the schedule itself is untouched. The verdict says whether it
   *  actually started, so the reply can be true (review #387). */
  run(target: string): Promise<RunVerdict>;
  /** Drop every task of this room (room removal bookkeeping). */
  purge(): number;
}

export function bindScheduleCommands(port: ScheduleCommandPort, chatId: string): BoundScheduleCommands {
  const { store, clock } = port;

  const find = (target: string): ScheduledTask | undefined => {
    const trimmed = target.trim();
    if (!trimmed) return undefined;
    const direct = store.byId(trimmed);
    if (direct && direct.chatId === chatId) return direct;
    const index = Number(trimmed);
    if (Number.isInteger(index) && index > 0) return store.indexOfRoom(chatId, index);
    return undefined;
  };

  return {
    list: () => store.listForRoom(chatId),
    find,
    remove: (target) => {
      const task = find(target);
      if (!task) return undefined;
      const removed = store.remove(task.id);
      clock.resync();
      return removed;
    },
    setEnabled: (target, enabled) => {
      const task = find(target);
      if (!task) return undefined;
      store.update(task.id, (row) => {
        row.enabled = enabled;
      });
      // Enabling re-derives the next fire when the row has none *or* when its
      // stored fire is already past. A row paused across its own interval keeps a
      // stale `nextDueAt`, and arming that runs one late occurrence — the rule is
      // that missed fires are skipped, never delivered late (review #387, round 6).
      const stale = task.nextDueAt === undefined || task.nextDueAt <= Date.now();
      if (enabled && stale && !task.done) clock.trackAdded(task.id);
      else clock.resync();
      return store.byId(task.id);
    },
    setSilent: (target, silent) => {
      const task = find(target);
      if (!task) return undefined;
      return store.update(task.id, (row) => {
        row.silent = silent;
      });
    },
    run: async (target) => {
      const task = find(target);
      if (!task) return "refused";
      // Asked before firing: both guards answer now, and `runNow` would only
      // repeat one of them as a notice nobody asked for.
      const declined = clock.declinesRun(task.id);
      if (declined) return declined;
      return (await clock.runNow(task.id)) ? "started" : "refused";
    },
    purge: () => store.purgeRoom(chatId)
  };
}
