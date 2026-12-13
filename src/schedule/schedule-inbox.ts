/**
 * The request channel from pi children to the bridge's scheduler (spec #401).
 *
 * The tool executes inside a pi child process; the clock has to outlive every
 * child. The channel between them is a file, not a socket, and the shape is the
 * whole point:
 *
 *  - a child **appends** one JSON record per call to
 *    `<stateDir>/schedule-inbox/<instanceKey>.jsonl` (`O_APPEND`, one `write()`
 *    under 4 KB, so records cannot interleave);
 *  - the bridge drains every file on start, on a file-system event, and once per
 *    clock tick, and it stays the **only** writer of `schedule.json` — two writers
 *    rewriting one JSON document is the corruption this shape exists to avoid;
 *  - which room a request belongs to comes from the **file name**, never from the
 *    payload: a child can write anything into its own record, so a claim inside it
 *    is not authority;
 *  - a record that fails validation goes to `schedule-rejected.log` with its
 *    reason and is never retried — a hostile or buggy child cannot smuggle a rule
 *    the tool would have refused;
 *  - every answer is appended to `schedule-acks.jsonl`, which the tool polls
 *    briefly so its own result text can carry the task id and the next run time.
 *
 * Idempotency is by record `uuid` against a small persisted set: without it, a
 * crash between "applied" and "truncated" would add the same task twice.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { errorMessage } from "../errors.js";
import { type MessageKey, t } from "../i18n/index.js";
import { logger } from "../logger.js";
import type { JsonStateFile } from "../state/json-file.js";
import type { ScheduleClock } from "./schedule-clock.js";
import { instanceKeyOfFileName } from "./schedule-paths.js";
import { describeSchedule, formatWhen, normaliseRule, resolveTimes } from "./schedule-rule.js";
import { MAX_COMMAND_LENGTH, MAX_NAME_LENGTH, MAX_TASKS_PER_ROOM, type ScheduledTask, type TaskStore } from "./task-store.js";

// `rm` is accepted beside `remove` because that is what both a model and the
// `/schedule` command reach for; one verb, two spellings, one code path.
export const SCHEDULE_ACTIONS = ["add", "list", "show", "remove", "rm", "enable", "disable", "silent", "run"] as const;
export type ScheduleAction = (typeof SCHEDULE_ACTIONS)[number];

/** A record older than this is not a request, it is debris: a spool file copied in
 *  from elsewhere, or a child that slept for an hour. Rejected rather than
 *  applied, because replaying an hour-old "add" is worse than losing it. */
export const MAX_REQUEST_AGE_MS = 10 * 60_000;

/** The ack file is a mailbox, not an archive: rotate past this size. */
const ACK_ROTATE_BYTES = 128 * 1024;

/** Bound on remembered uuids (36 chars each). */
const SEEN_UUID_CAP = 500;

/** How many read/apply/rewrite passes one drain makes before it leaves the rest
 *  of the file to the sweep. A child that appends faster than we apply is not a
 *  case to win against, it is a case to stay honest about. */
const DRAIN_PASSES = 8;

/** A tool-side request, as written by `extensions/scheduler.ts`. */
export interface ScheduleRequest {
  uuid: string;
  sentAt: number;
  action: ScheduleAction;
  /** Only consulted for an instance that serves several rooms (the shared default
   *  process); a room-dedicated instance is already named by its file name. */
  chatId?: string;
  command?: string;
  name?: string;
  times?: number;
  recurring?: boolean;
  silent?: boolean;
  cron?: string;
  every?: string;
  at?: string;
  minute?: number;
  hour?: number;
  weekday?: number;
  day?: number;
  month?: number;
  year?: number;
  id?: string;
  index?: number;
  value?: boolean;
  channel?: string;
}

export interface ScheduleRequestDeps {
  /** `<stateDir>/schedule-inbox` — one jsonl per pi instance. */
  inboxDir: string;
  ackFile: string;
  rejectFile: string;
  /** Persisted uuids of already-applied requests. */
  seen: JsonStateFile<string[]>;
  store: TaskStore;
  clock: ScheduleClock;
  /** The room a dedicated instance is bound to, from the bridge's own spawn-time
   *  knowledge. Undefined for a shared instance, which answers `claimsRoomFor`. */
  roomOfInstance: (instanceKey: string) => { chatId: string; transport: string } | undefined;
  /** For a shared instance: does the bridge agree that `chatId` is the room this
   *  process is serving? The child's claim is only ever a hint. */
  claimsRoomFor: (instanceKey: string, chatId: string) => boolean;
  transportOf: (chatId: string) => string;
  isAdminRoom: (chatId: string) => boolean;
  /** Whose identity a created task is filed under — the fire runs as this user. */
  requesterOf: (chatId: string) => { userId: string; username: string } | undefined;
  /** 该请求者是否访客(与 `/remind` 访客拦同一条线)。未接线时视同受信。 */
  isGuestRequester?: (userId: string, transport: string) => boolean;
  now?: () => number;
}

type Ack = { ok: boolean; text: string };

type Parsed = { ok: true; request: ScheduleRequest } | { ok: false; reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Validate the envelope. Field-level rules (the time rule, the caps) are judged
 *  where they are applied, so a rejection always names one field. */
function parseRequest(line: string, now: number): Parsed {
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch (err) {
    return { ok: false, reason: `not JSON: ${errorMessage(err)}` };
  }
  if (!isRecord(raw)) return { ok: false, reason: "record is not an object" };
  const request = raw as unknown as ScheduleRequest;
  if (typeof request.uuid !== "string" || request.uuid.length < 8) return { ok: false, reason: "uuid missing" };
  if (!SCHEDULE_ACTIONS.includes(request.action)) return { ok: false, reason: `unknown action "${String(request.action)}"` };
  if (!Number.isFinite(request.sentAt) || now - request.sentAt > MAX_REQUEST_AGE_MS) {
    return { ok: false, reason: "request is stale or has no sentAt" };
  }
  if (request.command !== undefined) {
    if (typeof request.command !== "string" || request.command.length === 0) return { ok: false, reason: "command must be a non-empty string" };
    if (request.command.length > MAX_COMMAND_LENGTH) return { ok: false, reason: `command is longer than ${MAX_COMMAND_LENGTH} characters` };
  }
  if (request.name !== undefined && typeof request.name !== "string") return { ok: false, reason: "name must be a string" };
  const rec = request as unknown as Record<string, unknown>;
  for (const field of ["chatId", "cron", "every", "at", "id", "channel"] as const) {
    if (rec[field] !== undefined && typeof rec[field] !== "string") {
      return { ok: false, reason: `${field} must be a string` };
    }
  }
  for (const field of ["times", "minute", "hour", "weekday", "day", "month", "year", "index"] as const) {
    if (rec[field] !== undefined && !Number.isFinite(rec[field])) {
      return { ok: false, reason: `${field} must be a number` };
    }
  }
  for (const field of ["recurring", "silent", "value"] as const) {
    if (rec[field] !== undefined && typeof rec[field] !== "boolean") {
      return { ok: false, reason: `${field} must be a boolean` };
    }
  }
  // A future sentAt would keep a poisoned line "fresh" forever (the age check
  // never trips); allow a small clock-skew window only.
  if (request.sentAt > now + 5 * 60_000) return { ok: false, reason: "sentAt is in the future" };
  return { ok: true, request };
}

export class ScheduleInbox {
  private readonly seen: Set<string>;
  private watching: fs.FSWatcher | undefined;

  constructor(private readonly deps: ScheduleRequestDeps) {
    this.seen = new Set(deps.seen.load().filter((id) => typeof id === "string"));
  }

  /** Start watching the inbox directory. A failed watch is not fatal: every clock
   *  tick drains as well. */
  start(): void {
    try {
      fs.mkdirSync(this.deps.inboxDir, { recursive: true, mode: 0o700 });
    } catch (err) {
      logger.warn(`schedule inbox: cannot create ${this.deps.inboxDir}: ${errorMessage(err)}`);
      return;
    }
    this.drain();
    try {
      this.watching = fs.watch(this.deps.inboxDir, (_event, name) => {
        // Watch only the file that changed when the name is usable; a full drain
        // is the fallback and is cheap at this scale.
        if (name && !String(name).endsWith(".jsonl")) return;
        this.drain();
      });
      this.watching.on("error", (err) => {
        logger.warn(`schedule inbox watcher failed, falling back to tick drains: ${errorMessage(err)}`);
        this.watching = undefined;
      });
    } catch (err) {
      logger.warn(`schedule inbox: fs.watch unavailable, draining on every tick: ${errorMessage(err)}`);
    }
  }

  stop(): void {
    try {
      this.watching?.close();
    } catch {
      // an already-closed watcher is not an error worth reporting
    }
    this.watching = undefined;
  }

  /** Drain every instance file once. Safe to call repeatedly and often. */
  drain(): void {
    let files: string[];
    try {
      files = fs.readdirSync(this.deps.inboxDir).filter((name) => name.endsWith(".jsonl"));
    } catch {
      return;
    }
    for (const name of files) {
      try {
        this.drainFile(path.join(this.deps.inboxDir, name), instanceKeyOfFileName(name));
      } catch (err) {
        logger.warn(`schedule inbox: drain of ${name} failed: ${errorMessage(err)}`);
      }
    }
  }

  /** One file, one instance. A trailing line without a newline is a write still in
   *  flight, so it stays for the next drain instead of being read as corrupt.
   *
   *  Draining is a read-modify-write while the child appends, so the rewrite may
   *  only drop bytes that were actually applied. Each pass applies the complete
   *  lines it read and then re-stats the file before rewriting: a line the child
   *  appended while we were applying was in neither the read nor the tail, and it
   *  used to vanish with no store entry, no ack and no rejection log. It now keeps
   *  its bytes and gets its own pass (bounded by `DRAIN_PASSES`, with the 15 s
   *  sweep as the backstop). Already-applied requests are safe to re-read — the
   *  `seen` ledger drops them (review #387, round 6). */
  private drainFile(file: string, instanceKey: string): void {
    for (let pass = 0; pass < DRAIN_PASSES; pass++) {
      const raw = fs.readFileSync(file, "utf8");
      if (raw.length === 0) return;
      const lines = raw.split("\n");
      const tail = raw.endsWith("\n") ? "" : (lines.pop() ?? "");
      for (const line of lines) {
        const text = line.trim();
        if (!text) continue;
        const parsed = parseRequest(text, this.now());
        if (!parsed.ok) {
          this.reject(text, parsed.reason);
          continue;
        }
        if (this.seen.has(parsed.request.uuid)) continue;
        const ack = this.apply(instanceKey, parsed.request);
        this.ack(parsed.request.uuid, ack.ok, ack.text);
        this.remember(parsed.request.uuid);
      }
      if (tail === raw) return; // only a partial line: nothing was consumed
      // Nothing landed since the read? Then, and only then, rewrite the tail.
      if (fs.statSync(file).size === Buffer.byteLength(raw)) {
        fs.writeFileSync(file, tail, { mode: 0o600 });
        return;
      }
      logger.debug(`schedule inbox: ${file} grew during drain, taking another pass`);
    }
    logger.warn(`schedule inbox: ${file} kept growing through ${DRAIN_PASSES} passes; the rest waits for the next sweep`);
  }

  /** Apply one request and answer with the text the tool reports. */
  private apply(instanceKey: string, request: ScheduleRequest): Ack {
    const room = this.resolveRoom(instanceKey, request);
    if (!room) return { ok: false, text: t("schedule.tool.noRoom", { instance: instanceKey }) };
    // Parity with the `/schedule` command and `/remind`, both guest-blocked: a
    // recurring run is a scheduled proactive send, so the tool must not be the
    // way round the rule. Checked on the stored requester, not on anything the
    // request itself claims.
    // 身份取发起那一房的最后发言人 —— 不是目标房的。评审 #387:先前这里换成
    // `target` 之后,`applyAdd` 再按目标房取一次 requester,于是管理员在管理房
    // 代为安排的任务以「目标房最后说话的那个人」的身份落盘:那人不受信时每次
    // 触发都被 authorizationGate 拦停(任务看着永远不跑),受信时触发就带着他
    // 的权限跑 —— 与「任务永远不越过发起人」正好相反。
    const requester = this.deps.requesterOf(room.chatId);
    if (requester && this.deps.isGuestRequester?.(requester.userId, room.transport)) {
      return { ok: false, text: t("schedule.tool.guestBlocked") };
    }
    let target = room.chatId;
    let transport = room.transport;
    // A child may only act on another room from the admin room, and only by naming
    // it: scheduling is a privilege a room grants itself, never one it grants
    // elsewhere.
    if (request.channel && request.channel !== room.chatId) {
      if (!this.deps.isAdminRoom(room.chatId)) return { ok: false, text: t("schedule.tool.channelDenied") };
      target = request.channel;
      // The notice and the reply go to the room the task lives in, so its own
      // transport is the one to use, not the admin room's.
      transport = this.deps.transportOf(target);
    }

    switch (request.action) {
      case "add":
        return this.applyAdd(target, transport, request, requester);
      case "list":
        return this.applyList(target);
      case "show":
        return this.applyShow(target, request);
      case "remove":
      case "rm": {
        const found = this.find(target, request);
        if (!found.ok) return { ok: false, text: found.error };
        const removed = this.deps.store.remove(found.task.id);
        this.deps.clock.resync();
        return removed ? { ok: true, text: t("schedule.tool.removed", { id: found.task.id, name: found.task.name }) } : notFound();
      }
      case "enable":
        return this.mutate(target, request, (row) => {
          this.deps.store.update(row.id, (entry) => {
            entry.enabled = true;
          });
          // Re-derive the next fire when the row has none *or* its stored fire is
          // already past: a row paused across its own interval would otherwise arm
          // at 0 ms and deliver one late run, and the rule is that missed fires are
          // skipped, never delivered late (review #387, round 6).
          const stale = row.nextDueAt === undefined || row.nextDueAt <= this.now();
          if (stale && !row.done) this.deps.clock.trackAdded(row.id);
          else this.deps.clock.resync();
        }, "schedule.tool.enabled");
      case "disable":
        return this.mutate(target, request, (row) => {
          this.deps.store.update(row.id, (entry) => {
            entry.enabled = false;
          });
          this.deps.clock.resync();
        }, "schedule.tool.disabled");
      case "silent":
        return this.mutate(target, request, (row) => {
          this.deps.store.update(row.id, (entry) => {
            entry.silent = request.value !== false;
          });
        }, "schedule.tool.silent");
      case "run": {
        const found = this.find(target, request);
        if (!found.ok) return { ok: false, text: found.error };
        // 「正在运行」要说实话:不重叠规则与本轮还在注入的触发都是在调用那一刻
        // 就能看出来的,所以这里先问一次再回执(评审 #387 同款:`/schedule run`
        // 过去对没跑起来的那次也回「已立即运行」)。`runNow` 本身仍异步执行。
        if (this.deps.clock.declinesRun(found.task.id)) {
          return { ok: false, text: t("schedule.tool.runDeclined", { id: found.task.id, name: found.task.name }) };
        }
        void this.deps.clock.runNow(found.task.id);
        return { ok: true, text: t("schedule.tool.running", { id: found.task.id, name: found.task.name }) };
      }
    }
  }

  /** File a new task in `chatId`. The identity is **`actor`** — whoever asked, in
   *  the room where they asked it — never the target room's last speaker: a fire is
   *  injected as this user, and that is what keeps a task from outranking the person
   *  who created it (spec #401). */
  private applyAdd(
    chatId: string,
    transport: string,
    request: ScheduleRequest,
    actor: { userId: string; username: string } | undefined
  ): Ack {
    const command = (request.command ?? "").trim();
    if (!command) return { ok: false, text: t("schedule.tool.needCommand") };
    const rule = normaliseRule(
      {
        cron: request.cron,
        every: request.every,
        at: request.at,
        minute: request.minute,
        hour: request.hour,
        weekday: request.weekday,
        day: request.day,
        month: request.month,
        year: request.year
      },
      this.now()
    );
    if (!rule.ok) return { ok: false, text: t("schedule.tool.rejected", { error: rule.error }) };
    const times = resolveTimes({ times: request.times, recurring: request.recurring });
    if (!times.ok) return { ok: false, text: t("schedule.tool.rejected", { error: times.error }) };

    if (!actor) return { ok: false, text: t("schedule.tool.noRequester") };
    const name = (request.name?.trim() || command).replace(/\s+/g, " ").slice(0, MAX_NAME_LENGTH);
    const created = this.deps.store.add({
      name,
      chatId,
      transport,
      userId: actor.userId,
      username: actor.username,
      command,
      schedule: rule.schedule,
      times: times.times,
      silent: request.silent === true,
      nextDueAt: undefined
    });
    if (!created) return { ok: false, text: t("schedule.tool.limit", { max: MAX_TASKS_PER_ROOM }) };
    this.deps.clock.trackAdded(created.id);
    return {
      ok: true,
      text: t("schedule.tool.added", {
        id: created.id,
        name,
        rule: describeSchedule(rule.schedule),
        times: times.times === 0 ? t("schedule.tool.unlimited") : String(times.times),
        next: created.nextDueAt === undefined ? "—" : formatWhen(created.nextDueAt)
      })
    };
  }

  private applyList(chatId: string): Ack {
    const rows = this.deps.store.listForRoom(chatId);
    if (rows.length === 0) return { ok: true, text: t("schedule.tool.listEmpty") };
    const lines = rows.map((row, index) => {
      const state = row.done ? t("schedule.tool.done") : row.enabled ? t("schedule.tool.active") : t("schedule.tool.paused");
      const next = row.nextDueAt === undefined ? "" : ` · ${t("schedule.tool.next")} ${formatWhen(row.nextDueAt)}`;
      const quiet = row.silent ? ` · ${t("schedule.tool.silentTag")}` : "";
      return `${index + 1}. ${row.id} ${row.name} — ${describeSchedule(row.schedule)} · ${state}${next}${quiet}`;
    });
    return { ok: true, text: lines.join("\n") };
  }

  private applyShow(chatId: string, request: ScheduleRequest): Ack {
    const found = this.find(chatId, request);
    if (!found.ok) return { ok: false, text: found.error };
    const row = found.task;
    const state = row.done ? t("schedule.tool.done") : row.enabled ? t("schedule.tool.active") : t("schedule.tool.paused");
    const lines = [
      `${row.id} · ${row.name}`,
      `${t("schedule.tool.rule")}: ${describeSchedule(row.schedule)}`,
      `${t("schedule.tool.command")}: ${row.command}`,
      `${t("schedule.tool.runs")}: ${row.runs}${row.times === 0 ? "" : `/${row.times}`}`,
      `${t("schedule.tool.state")}: ${state}${row.silent ? ` (${t("schedule.tool.silentTag")})` : ""}`
    ];
    if (row.nextDueAt !== undefined) lines.push(`${t("schedule.tool.next")}: ${formatWhen(row.nextDueAt)}`);
    if (row.lastFiredAt !== undefined) lines.push(`${t("schedule.tool.last")}: ${formatWhen(row.lastFiredAt)}`);
    if (row.lastError) lines.push(`${t("schedule.tool.lastError")}: ${row.lastError}`);
    return { ok: true, text: lines.filter(Boolean).join("\n") };
  }

  private mutate(chatId: string, request: ScheduleRequest, mutate: (task: ScheduledTask) => void, ackKey: MessageKey): Ack {
    const found = this.find(chatId, request);
    if (!found.ok) return { ok: false, text: found.error };
    mutate(found.task);
    return { ok: true, text: t(ackKey, { id: found.task.id, name: found.task.name }) };
  }

  /** Rows are addressed by id or by the 1-based position in that room's list, which
   *  is what `/schedule` uses and what a member can actually read off a screen. */
  private find(chatId: string, request: ScheduleRequest): { ok: true; task: ScheduledTask } | { ok: false; error: string } {
    if (request.id) {
      const task = this.deps.store.byId(request.id);
      if (task && task.chatId === chatId) return { ok: true, task };
      return { ok: false, error: t("schedule.tool.notFound") };
    }
    if (request.index !== undefined) {
      const task = this.deps.store.indexOfRoom(chatId, request.index);
      if (task) return { ok: true, task };
      return { ok: false, error: t("schedule.tool.notFound") };
    }
    return { ok: false, error: t("schedule.tool.needTarget") };
  }

  /** Which room a request belongs to: file name first, and the child's claim only
   *  for a shared instance and only when the bridge agrees with it. */
  private resolveRoom(instanceKey: string, request: ScheduleRequest): { chatId: string; transport: string } | undefined {
    const bound = this.deps.roomOfInstance(instanceKey);
    if (bound) return bound;
    const claimed = request.chatId;
    if (!claimed) return undefined;
    if (!this.deps.claimsRoomFor(instanceKey, claimed)) return undefined;
    return { chatId: claimed, transport: this.deps.transportOf(claimed) };
  }

  private ack(uuid: string, ok: boolean, text: string): void {
    try {
      if (fs.existsSync(this.deps.ackFile) && fs.statSync(this.deps.ackFile).size > ACK_ROTATE_BYTES) {
        fs.writeFileSync(this.deps.ackFile, "", { mode: 0o600 });
      }
      fs.appendFileSync(this.deps.ackFile, `${JSON.stringify({ uuid, ok, text, at: this.now() })}\n`, { mode: 0o600 });
    } catch (err) {
      logger.warn(`schedule ack failed: ${errorMessage(err)}`);
    }
  }

  private reject(line: string, reason: string): void {
    try {
      fs.appendFileSync(this.deps.rejectFile, `${new Date(this.now()).toISOString()} ${reason}: ${line.slice(0, 500)}\n`, { mode: 0o600 });
    } catch (err) {
      logger.warn(`schedule reject log failed: ${errorMessage(err)}`);
    }
    logger.warn(`schedule request rejected: ${reason}`);
  }

  private remember(uuid: string): void {
    this.seen.add(uuid);
    if (this.seen.size > SEEN_UUID_CAP) {
      // Oldest-out: this set is a duplicate guard, not a history.
      let drop = this.seen.size - SEEN_UUID_CAP;
      for (const id of this.seen) {
        this.seen.delete(id);
        if (--drop <= 0) break;
      }
    }
    this.deps.seen.save([...this.seen]);
  }

  private now(): number {
    return this.deps.now?.() ?? Date.now();
  }
}

function notFound(): Ack {
  return { ok: false, text: t("schedule.tool.notFound") };
}
