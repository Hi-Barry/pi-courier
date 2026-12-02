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

/** The room-bound surface `command-map` consumes. */
export interface BoundScheduleCommands {
  /** This room's tasks, in list order. */
  list(): ScheduledTask[];
  /** Resolve `id` or a 1-based list number within this room. */
  find(target: string): ScheduledTask | undefined;
  remove(target: string): ScheduledTask | undefined;
  setEnabled(target: string, enabled: boolean): ScheduledTask | undefined;
  setSilent(target: string, silent: boolean): ScheduledTask | undefined;
  /** Fire it now; the schedule itself is untouched. */
  run(target: string): Promise<boolean>;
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
      // A row that lost its next fire (paused past its own horizon) needs the
      // arithmetic redone, not just an arm.
      if (enabled && task.nextDueAt === undefined && !task.done) clock.trackAdded(task.id);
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
      if (!task) return false;
      return await clock.runNow(task.id);
    },
    purge: () => store.purgeRoom(chatId)
  };
}
