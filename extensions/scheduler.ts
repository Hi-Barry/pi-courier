/**
 * The scheduler extension (spec #401): the pi side of scheduled tasks.
 *
 * Loaded with `-e <this file>` by the bridge for **every** instance it starts, so
 * a session reached from a chat room can offer "do this every weekday at 09:00".
 * Like the path guard, it deliberately imports nothing from the pi package: this
 * file is loaded by path at a location inside the bridge's own package, and a
 * runtime dependency would make the scheduler depend on the shape of a package it
 * is supposed to survive unchanged. `typebox` is different — pi's extension loader
 * aliases it to its own copy, so it is the one import that is guaranteed to
 * resolve, and a tool needs a schema.
 *
 * What it does: validate the call, append one JSON request to the bridge's inbox,
 * and wait briefly for the bridge's answer so the tool result can carry the real
 * task id and next-run time. It does not keep a clock, does not know Matrix, and
 * cannot run anything: the bridge owns time, and the room's own session owns the
 * work.
 *
 * Wiring it reads (all set by the bridge at spawn, never inherited from a shell):
 *  - `PI_COURIER_SCHEDULE_INBOX`  this instance's request file
 *  - `PI_COURIER_SCHEDULE_ACKS`   where the bridge writes answers
 *  - `PI_COURIER_INSTANCE_KEY`    room id for a dedicated instance, `default`
 *  - `PI_COURIER_SERVING_ROOM`    JSON the bridge keeps fresh for a shared
 *                                 instance, naming the room it is serving now
 */

import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { Type } from "typebox";

/** Minimal structural view of the pi extension API we touch. Deliberately not
 *  imported from the pi package — see the header. */
interface PiToolResult {
  content: Array<{ type: "text"; text: string }>;
  details?: Record<string, unknown>;
}

interface PiApi {
  registerTool(tool: {
    name: string;
    label: string;
    description: string;
    promptSnippet?: string;
    promptGuidelines?: string[];
    parameters: unknown;
    exposure?: string;
    execute(toolCallId: string, params: Record<string, unknown>): Promise<PiToolResult>;
  }): void;
  on(event: "resources_discover", handler: () => { skillPaths: string[] }): void;
}

/** How long to wait for the bridge before answering "queued, no ack yet". The
 *  drain runs on a file-system event, so a healthy bridge answers in tens of
 *  milliseconds; a missing ack therefore means the bridge is not there. */
const ACK_WAIT_MS = 5_000;
const ACK_POLL_MS = 120;

const ACTIONS = ["add", "list", "show", "remove", "enable", "disable", "silent", "run"] as const;

const parameters = Type.Object({
  action: Type.Optional(
    Type.String({
      enum: [...ACTIONS],
      description:
        'What to do. Omit for "add" (the common case, and what a request like "every morning …" means). The other actions inspect or manage this room\'s tasks.'
    })
  ),
  command: Type.Optional(
    Type.String({
      description:
        "add: the prompt injected into THIS room's session when the task fires. Write it self-contained — a run months from now should not depend on today's chat."
    })
  ),
  name: Type.Optional(Type.String({ description: "add: short label for lists and notices (defaults to the command's first words)." })),
  every: Type.Optional(Type.String({ description: 'add: interval rule, minutes/hours/days only — "5m", "2h", "3d". Nothing below 1 minute.' })),
  cron: Type.Optional(
    Type.String({
      description:
        'add: cron rule, 5 fields "min hour dom month dow" (or 6 with a leading 0), or @daily/@weekly/@monthly/@yearly/@hourly. Local time of the bridge. day-of-month and day-of-week are a UNION when both are set.'
    })
  ),
  at: Type.Optional(Type.String({ description: "add: one-shot ISO timestamp, e.g. 2026-12-06T10:00." })),
  minute: Type.Optional(Type.Integer({ minimum: 0, maximum: 59, description: "add: calendar sugar → minute 0-59 (0 when a coarser field is given)." })),
  hour: Type.Optional(Type.Integer({ minimum: 0, maximum: 23, description: "add: calendar sugar → hour 0-23." })),
  weekday: Type.Optional(Type.Integer({ minimum: 0, maximum: 6, description: "add: calendar sugar → day of week 0 (Sunday) to 6." })),
  day: Type.Optional(Type.Integer({ minimum: 1, maximum: 31, description: "add: calendar sugar → day of month 1-31." })),
  month: Type.Optional(Type.Integer({ minimum: 1, maximum: 12, description: "add: calendar sugar → month 1-12." })),
  year: Type.Optional(Type.Integer({ minimum: 1970, maximum: 9999, description: "add: with month/day, pins a one-shot on that exact date." })),
  times: Type.Optional(Type.Integer({ minimum: 0, maximum: 999, description: "add: fires allowed; 0 (default) is unlimited." })),
  recurring: Type.Optional(Type.Boolean({ description: "add: false is exactly times: 1." })),
  silent: Type.Optional(Type.Boolean({ description: "add: true suppresses the ⏰ notice on each fire; replies still post. With action=silent, sets it." })),
  value: Type.Optional(Type.Boolean({ description: 'action=silent: true to silence, false to restore the notice (default true).' })),
  id: Type.Optional(Type.String({ description: "Target a task by its id (from action=list or an earlier add)." })),
  index: Type.Optional(Type.Integer({ description: "Or target it by its 1-based number in this room's list." })),
  channel: Type.Optional(Type.String({ description: "Admin room only: act on another room by id. Refused everywhere else." }))
});

/** Read only the bytes after `offset`, so a long-lived session never re-reads the
 *  whole ack mailbox. The offset only advances past complete lines: advancing
 *  past a half-written one would drop it. */
function readAcks(acksFile: string, offset: number): { lines: string[]; next: number } {
  let buffer: string;
  let size: number;
  try {
    size = fs.statSync(acksFile).size;
  } catch {
    return { lines: [], next: offset };
  }
  if (size < offset) {
    // Smaller than our offset means the file was rotated: read from the top.
    offset = 0;
  }
  if (size === offset) return { lines: [], next: offset };
  try {
    const fd = fs.openSync(acksFile, "r");
    try {
      const chunk = Buffer.alloc(size - offset);
      fs.readSync(fd, chunk, 0, chunk.length, offset);
      buffer = chunk.toString("utf8");
    } finally {
      fs.closeSync(fd);
    }
  } catch {
    return { lines: [], next: offset };
  }
  const boundary = buffer.lastIndexOf("\n");
  if (boundary === -1) return { lines: [], next: offset };
  const consumed = buffer.slice(0, boundary + 1);
  return {
    lines: consumed
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean),
    next: offset + Buffer.byteLength(consumed, "utf8")
  };
}

/** The room this session is serving. Only the shared default instance needs it —
 *  a dedicated instance is named by its own inbox file. The bridge writes this
 *  file, and the bridge re-checks the claim, so a copy of it is a hint and never
 *  an authority.
 *
 *  Age is deliberately not a rejection reason. The bridge rewrites the marker only
 *  when the served room *switches* (`noteRoomActivity` in standalone.ts keeps disk
 *  off the hot path), so a `updatedAt` older than the conversation is the normal
 *  shape of a room that has been talking to one shared session for an hour — and
 *  the bridge answers `claimsRoomFor` from memory with no age test. A stricter
 *  client-side rule than the authority's own would refuse work the bridge would
 *  accept, which is how "every 30 minutes" died in any long-lived session. The
 *  shape check stays because this file is a hint, and a hint has to at least parse.
 *
 *  Exported for the test only — nothing in this file may trust its result: the
 *  bridge decides, and a forged `chatId` in the request payload is refused there
 *  (ScheduleInbox `claimsRoomFor`). */
export function claimedRoom(): { chatId: string } | undefined {
  const file = process.env.PI_COURIER_SERVING_ROOM;
  if (!file) return undefined;
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as { chatId?: unknown; updatedAt?: unknown };
    if (typeof parsed.chatId !== "string" || !parsed.chatId) return undefined;
    if (!Number.isFinite(parsed.updatedAt)) return undefined;
    return { chatId: parsed.chatId };
  } catch {
    return undefined;
  }
}

export default function register(pi: PiApi): void {
  pi.registerTool({
    name: "schedule_task",
    label: "Schedule task",
    description: [
      "Create or manage a scheduled task for THIS chat room (spec: pi-courier #401).",
      "A task is a stored prompt plus a time rule. When it fires, the bridge injects",
      "that prompt into this room's own session — so the conversation is still behind",
      "it — and the agent's normal replies are the progress feed in the room.",
      "Convert the user's own words into exactly one rule shape: `every` for",
      "\"every 5 min\" / \"each 2 hours\", `cron` or the calendar fields for \"next sunday",
      "10am\" / \"weekdays at 9\", `at` for a single date, and `year`+month+day for an",
      "exact anniversary. Never invent a rule the user did not state — ask.",
      "Times are the bridge's local timezone. Minimum interval is 1 minute.",
      "Answer the user with the task id, the rule, and the next run time the result",
      "reports.",
      "Creating a task is not running it: after a rule is stated, do the schedule",
      "call and stop — run the command itself now only if the user said \"now\"."
    ].join(" "),
    promptSnippet: "schedule_task — run a prompt in this room on a schedule (asked for with \"every …\", \"each morning\", \"at 9 tomorrow\")",
    promptGuidelines: [
      "Use schedule_task when a request names a time or a repetition; use it with action=add only after the rule is unambiguous.",
      "After schedule_task returns, repeat the task id, the rule, and the next run time to the user.",
      "schedule_task stores a prompt for this room's session; write it self-contained, since a later run should not depend on today's chat."
    ],
    parameters,
    // Declared to the model in every bridge-spaced session. `deferred` is the
    // token-cheaper option (the skill would point `tool_search` at it), but it
    // makes the entry point a two-hop chain — a model that does not think to
    // search never finds the tool, and "run this every morning" has to work on
    // the first ask. Flip to "deferred" here if the schema's cost per turn is
    // what you rather trade.
    exposure: "direct",
    async execute(_toolCallId, params) {
      const text = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined);
      const inbox = process.env.PI_COURIER_SCHEDULE_INBOX;
      const acks = process.env.PI_COURIER_SCHEDULE_ACKS;
      if (!inbox || !acks) {
        return {
          content: [
            {
              type: "text",
              text:
                "The scheduler is not wired into this session (no inbox path was passed at spawn). " +
                "Tell the user to check `pi-courier doctor`, or use the built-in /remind for a single reminder."
            }
          ],
          details: { ok: false, reason: "not-wired" }
        };
      }

      const action = text(params.action) ?? "add";
      const uuid = randomUUID();
      const record: Record<string, unknown> = { uuid, sentAt: Date.now(), action };
      for (const key of [
        "command",
        "name",
        "every",
        "cron",
        "at",
        "minute",
        "hour",
        "weekday",
        "day",
        "month",
        "year",
        "times",
        "recurring",
        "silent",
        "value",
        "id",
        "index",
        "channel"
      ]) {
        if (params[key] !== undefined && params[key] !== null) record[key] = params[key];
      }
      if (process.env.PI_COURIER_INSTANCE_KEY === "default" || !process.env.PI_COURIER_INSTANCE_KEY) {
        const claim = claimedRoom();
        if (claim) record.chatId = claim.chatId;
      }

      try {
        fs.mkdirSync(path.dirname(inbox), { recursive: true, mode: 0o700 });
        // One append, one line: the bridge treats a line without a newline as a
        // write still in flight, so the newline is what publishes it.
        fs.appendFileSync(inbox, `${JSON.stringify(record)}\n`, { mode: 0o600 });
      } catch (err) {
        return {
          content: [{ type: "text", text: `Could not reach the scheduler inbox: ${err instanceof Error ? err.message : String(err)}` }],
          details: { ok: false, reason: "append-failed" }
        };
      }

      const answer = await waitForAck(acks, uuid);
      if (answer === undefined) {
        return {
          content: [
            {
              type: "text",
              text: `Request ${action} was queued for the bridge but not answered within ${ACK_WAIT_MS / 1000}s. Ask for /schedule list to see whether it landed.`
            }
          ],
          details: { ok: false, reason: "no-ack", uuid }
        };
      }
      return { content: [{ type: "text", text: answer.text }], details: { ok: answer.ok, uuid, action } };
    }
  });

  // The skill that teaches this tool ships beside it. Passing the path through
  // the bridge's own env (rather than deriving it here) keeps this file
  // location-agnostic: an ESM extension has no reliable `__dirname`.
  pi.on("resources_discover", () => {
    const dir = process.env.PI_COURIER_SKILLS_DIR;
    return { skillPaths: dir ? [dir] : [] };
  });
}

/** Wait for this uuid's line in the bridge's ack mailbox. */
async function waitForAck(acksFile: string, uuid: string): Promise<{ ok: boolean; text: string } | undefined> {
  const deadline = Date.now() + ACK_WAIT_MS;
  let offset = 0;
  try {
    offset = fs.statSync(acksFile).size;
  } catch {
    offset = 0;
  }
  for (;;) {
    const { lines, next } = readAcks(acksFile, offset);
    offset = next;
    for (const line of lines) {
      try {
        const entry = JSON.parse(line) as { uuid?: unknown; ok?: unknown; text?: unknown };
        if (entry.uuid === uuid) {
          return { ok: entry.ok === true, text: typeof entry.text === "string" ? entry.text : "(no answer text)" };
        }
      } catch {
        // Not parsable is not ours; the bridge writes one JSON object per line.
      }
    }
    if (Date.now() >= deadline) return undefined;
    await new Promise((resolve) => setTimeout(resolve, ACK_POLL_MS));
  }
}
