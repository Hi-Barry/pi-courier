/**
 * Scheduled-task persistence (spec #401): the same thin domain layer over
 * JsonStateFile that `/remind` proved out. Disk is the truth, the timer is a
 * handle; every mutation rewrites the file so a crash loses at most the task
 * being added, and a fresh process reloads exactly what the old one saved.
 *
 * The clock owns `nextDueAt`; nothing else may write it. That single field is
 * what makes three things fall out of the same arithmetic: which task is next,
 * how many occurrences were missed while the bridge was down, and when a task is
 * finished.
 */

import { randomUUID } from "node:crypto";
import { parseCron } from "../cron/cron.js";
import { logger } from "../logger.js";
import type { JsonStateFile } from "../state/json-file.js";
import { MIN_INTERVAL_MS, type Schedule } from "./schedule-rule.js";

export interface ScheduledTask {
  /** Short id for chat and notices (`/schedule rm a1b2c3`). */
  id: string;
  /** Label shown in lists and fire notices. */
  name: string;
  /** The room this task belongs to — the room that asked for it. */
  chatId: string;
  transport: string;
  /** Who created it. A fire is injected **as this user**, which is what keeps a
   *  task from ever outranking the person who asked for it (spec #401). */
  userId: string;
  username: string;
  /** The prompt injected into that room's session. */
  command: string;
  schedule: Schedule;
  /** Fires allowed; `0` is unlimited. */
  times: number;
  /** Fires delivered so far. */
  runs: number;
  enabled: boolean;
  /** Reached its `times` limit, or a one-shot that has been dealt with. Kept in
   *  the list so "why did this stop?" has an answer. */
  done: boolean;
  /** Suppress the ⏰ notice on fire; the run's own replies still post. */
  silent: boolean;
  createdAt: number;
  /** Authoritative next fire (epoch ms). Undefined once finished. */
  nextDueAt?: number;
  lastFiredAt?: number;
  lastError?: string;
}

/** One room may hold at most this many tasks (anti-runaway, same number as
 *  `/remind` so the two features feel like one product). */
export const MAX_TASKS_PER_ROOM = 20;

/** A task's `name` is bounded so one paste cannot make every notice unreadable. */
export const MAX_NAME_LENGTH = 80;

/** A command is a prompt for an agent, not a log line: generous, but bounded. */
export const MAX_COMMAND_LENGTH = 4_000;

/** The rule has to be one the clock can actually evaluate, not merely an object
 *  with a `kind` on it. 评审 #387:一条 `{kind:"cron"}` 没有 `expr` 的记录过去算
 *  合法,于是 `start()` 里 `nextFire(undefined)` 在 `parseCron` 第一行抛
 *  `expression.trim()` —— 时钟再也不上弦,所有房间的调度一起停;带
 *  `nextDueAt` 的那条则在 `tick` 里抛,rejection 直通 crash guard。一行坏数据
 *  不该有这种威力,所以每种 kind 各自验它自己会读的那几个字段。
 *  A malformed row is dropped with the warning `load()` already logs. */
function isValidSchedule(schedule: Schedule | undefined): boolean {
  switch (schedule?.kind) {
    case "cron":
      return typeof schedule.expr === "string" && parseCron(schedule.expr).ok;
    case "interval":
      return typeof schedule.every === "string" && Number.isFinite(schedule.everyMs) && schedule.everyMs >= MIN_INTERVAL_MS;
    case "once":
      return Number.isFinite(schedule.at);
    default:
      return false;
  }
}

function isValid(entry: ScheduledTask): boolean {
  return (
    typeof entry?.id === "string" &&
    typeof entry?.name === "string" &&
    typeof entry?.chatId === "string" &&
    typeof entry?.transport === "string" &&
    typeof entry?.userId === "string" &&
    typeof entry?.username === "string" &&
    typeof entry?.command === "string" &&
    isValidSchedule(entry?.schedule) &&
    Number.isFinite(entry?.createdAt) &&
    Number.isInteger(entry?.times) &&
    Number.isInteger(entry?.runs) &&
    typeof entry?.enabled === "boolean" &&
    typeof entry?.done === "boolean" &&
    typeof entry?.silent === "boolean" &&
    (entry.nextDueAt === undefined || Number.isFinite(entry.nextDueAt))
  );
}

/** A short id is only short if it is unused: 24 bits over a few hundred rows collides
 *  rarely and unrecoverably — one row would shadow another in every `find`. The loop that
 *  prevents it costs nothing (review #387, round 6). */
function uniqueId(taken: string[]): string {
  const used = new Set(taken);
  for (;;) {
    const id = randomUUID().slice(0, 6);
    if (!used.has(id)) return id;
  }
}

export class TaskStore {
  private entries: ScheduledTask[] = [];

  constructor(private readonly file: JsonStateFile<ScheduledTask[]>) {}

  /** Load from disk. A missing/corrupt file degrades to empty per the
   *  JsonStateFile contract; malformed entries are dropped with a warning rather
   *  than breaking the clock later. */
  load(): void {
    const loaded = this.file.load();
    const valid = loaded.filter((entry) => isValid(entry));
    if (valid.length !== loaded.length) {
      logger.warn(`schedule store: dropped ${loaded.length - valid.length} malformed entr(ies) from disk`);
    }
    this.entries = valid;
  }

  /** Everything, newest creation first within equal due times. */
  list(): ScheduledTask[] {
    return [...this.entries].sort((a, b) => (a.nextDueAt ?? Infinity) - (b.nextDueAt ?? Infinity) || a.createdAt - b.createdAt);
  }

  listForRoom(chatId: string): ScheduledTask[] {
    return this.list().filter((entry) => entry.chatId === chatId);
  }

  countForRoom(chatId: string): number {
    return this.entries.filter((entry) => entry.chatId === chatId).length;
  }

  byId(id: string): ScheduledTask | undefined {
    return this.entries.find((entry) => entry.id === id);
  }

  /** The n-th (1-based) task of one room's list, the way `/remind rm` addresses
   *  rows — a member should not have to read a hex id off a screen. */
  indexOfRoom(chatId: string, index: number): ScheduledTask | undefined {
    return this.listForRoom(chatId)[index - 1];
  }

  /** Add and persist. Undefined when the room hit its cap; the caller turns that
   *  into a refusal, the store never silently drops. The created row is returned
   *  so a caller can act on it without guessing which row it just wrote. */
  add(input: Omit<ScheduledTask, "id" | "createdAt" | "runs" | "enabled" | "done">): ScheduledTask | undefined {
    if (this.countForRoom(input.chatId) >= MAX_TASKS_PER_ROOM) return undefined;
    const row: ScheduledTask = {
      ...input,
      id: uniqueId(this.entries.map((row) => row.id)),
      runs: 0,
      enabled: true,
      done: false,
      createdAt: Date.now()
    };
    this.entries.push(row);
    this.persist();
    return row;
  }

  /** Mutate and persist. `fn` returns false to leave the row untouched. */
  update(id: string, mutate: (entry: ScheduledTask) => void): ScheduledTask | undefined {
    const entry = this.byId(id);
    if (!entry) return undefined;
    mutate(entry);
    this.persist();
    return entry;
  }

  remove(id: string): ScheduledTask | undefined {
    const index = this.entries.findIndex((entry) => entry.id === id);
    if (index === -1) return undefined;
    const [removed] = this.entries.splice(index, 1);
    this.persist();
    return removed;
  }

  /** Room-death cleanup (`/pmctl rm`): unfulfillable tasks should not wait out
   *  the clock of a room that no longer exists. */
  purgeRoom(chatId: string): number {
    const before = this.entries.length;
    this.entries = this.entries.filter((entry) => entry.chatId !== chatId);
    const removed = before - this.entries.length;
    if (removed > 0) this.persist();
    return removed;
  }

  /** Active (enabled, unfinished) tasks — the only ones the clock arms for. */
  active(): ScheduledTask[] {
    return this.entries.filter((entry) => entry.enabled && !entry.done);
  }

  persist(): void {
    this.file.save(this.entries);
  }
}
