/**
 * Schedule rules (spec #401): the only place that decides what "when" means.
 *
 * The boundary is the whole design. The **model** turns a member's words into
 * fields ("next sunday 10am" → `{ weekday: 0, hour: 10 }`), and this module
 * turns fields into exactly one canonical `Schedule`. Nothing here reads prose,
 * which is the rule `reminder-parse.ts` already states: a task that fires at a
 * surprising time is worse than one that refuses to parse. Every rejection names
 * the field it tripped on, so the model asks the user instead of hunting for a
 * spelling that happens to pass.
 *
 * Time base: the host's local timezone. There is no `tz` field in #401 — see the
 * spec's *Time base* section for why, and *Out of scope* for the ticket that owns
 * zone arithmetic.
 */

import { type CronRule, nextAfter, parseCron } from "../cron/cron.js";

/** One interval of a minute or more. Sub-minute work does not belong in a chat
 *  bridge: it is a runaway loop wearing a feature's clothes, and the clock, the
 *  agent turn, and the room's rate limits all disagree with it. */
export const MIN_INTERVAL_MS = 60_000;

/** The tool's `times` ceiling (spec #401): enough for any real plan, low enough
 *  that a typo cannot schedule the heat death of the universe. */
export const MAX_TIMES = 999;

/** Canonical interval units the tool speaks: minutes, hours, days. */
const INTERVAL_UNITS: Record<string, number> = { m: 60_000, h: 3_600_000, d: 86_400_000 };
const INTERVAL = /^(\d+)\s*(m|min|mins|minute|minutes|h|hr|hrs|hour|hours|d|day|days)$/i;
/** Units people reach for that this scheduler will not honour. */
const TOO_FINE = /^\d+\s*(s|sec|secs|second|seconds|ms)$/i;

/** The canonical rule. Storage keeps only this, so the clock has one path and
 *  the tests compare one shape. */
export type Schedule =
  | { kind: "cron"; expr: string }
  | { kind: "interval"; every: string; everyMs: number }
  | { kind: "once"; at: number };

/** The rule-shaped fields of a tool call, before normalisation. */
export interface RuleInput {
  cron?: string;
  every?: string;
  at?: string;
  minute?: number;
  hour?: number;
  weekday?: number;
  day?: number;
  month?: number;
  year?: number;
}

export type RuleResult = { ok: true; schedule: Schedule } | { ok: false; error: string };

function isFilled(value: number | undefined): value is number {
  return value !== undefined && value !== null && Number.isFinite(value);
}

/** The calendar field names, so a rejection can list them as the user typed them. */
const CALENDAR_FIELDS = ["minute", "hour", "weekday", "day", "month", "year"] as const;

/** The numeric calendar fields except `year`, which is handled as a date pin. */
type CalendarKey = Exclude<(typeof CALENDAR_FIELDS)[number], "year">;

/** Which rule shapes the input names. `year` is not a shape of its own: it only
 *  pins a one-shot date, so it travels with the calendar fields. */
function shapesOf(input: RuleInput): string[] {
  const shapes: string[] = [];
  if (input.cron) shapes.push("cron");
  if (input.every) shapes.push("every");
  if (input.at) shapes.push("at");
  const given = CALENDAR_FIELDS.filter((field) => isFilled(input[field]));
  if (given.length > 0) shapes.push(`calendar fields (${given.join(", ")})`);
  return shapes;
}

type CalendarError = { error: string };

/** The calendar fields and the range each one accepts. Shared by the repeating
 *  path and the pinned-date path: `Date` rolls `minute: 90` into 01:30 and
 *  `hour: 25` into the next day instead of failing, and a rule that quietly
 *  means another time is worse than a refusal (review #387, round 6). */
const CALENDAR_BOUNDS: Array<[CalendarKey, number, number]> = [
  ["minute", 0, 59],
  ["hour", 0, 23],
  ["day", 1, 31],
  ["month", 1, 12],
  ["weekday", 0, 6]
];

function calendarBoundsError(input: RuleInput): CalendarError | undefined {
  for (const [field, low, high] of CALENDAR_BOUNDS) {
    const value = input[field];
    if (!isFilled(value)) continue;
    if (!Number.isInteger(value) || value < low || value > high) {
      return { error: `${field} must be a whole number from ${low} to ${high}, got ${value}` };
    }
  }
  return undefined;
}

/**
 * Calendar sugar → a cron expression.
 *
 * A field stays `*` unless it is named, with two deliberate exceptions, both in
 * service of the reading a person actually means: naming an instant coarser than
 * a minute pins the minute to 0 (`{ hour: 9 }` is 09:00 daily, not minute 9 of
 * every hour), and naming a month without a day pins the day to 1 (`{ month: 12 }`
 * is once a year in December, not all thirty-one days of it).
 *
 * Naming BOTH `day` and `weekday` is a union, not an intersection, because that is
 * what cron does — the skill says so, since a model that assumes intersection
 * builds a rule that fires more often than the user asked for.
 */
function calendarToCron(input: RuleInput): { expr: string } | CalendarError {
  const boundsError = calendarBoundsError(input);
  if (boundsError) return boundsError;

  const hasCoarserThanMinute = isFilled(input.hour) || isFilled(input.day) || isFilled(input.weekday) || isFilled(input.month);
  const hasCoarserThanHour = isFilled(input.day) || isFilled(input.weekday) || isFilled(input.month);
  const minute = isFilled(input.minute) ? input.minute : hasCoarserThanMinute ? 0 : "*";
  const hour = isFilled(input.hour) ? input.hour : hasCoarserThanHour ? 0 : "*";
  const dom = isFilled(input.day) ? input.day : isFilled(input.month) && !isFilled(input.weekday) ? 1 : "*";
  const month = isFilled(input.month) ? input.month : "*";
  const dow = isFilled(input.weekday) ? input.weekday : "*";
  return { expr: `${minute} ${hour} ${dom} ${month} ${dow}` };
}

/** Parse an `every` duration into canonical form. Seconds are refused with a
 *  reason rather than rounded: rounding turns "10s" into a task that fires six
 *  times less often than the member asked for. */
function parseEvery(every: string): { every: string; everyMs: number } | CalendarError {
  const text = every.trim().toLowerCase();
  if (TOO_FINE.test(text)) {
    return { error: `every: "${text}" is below the 1 minute floor — the smallest accepted rule is "1m"` };
  }
  const match = INTERVAL.exec(text);
  if (!match) return { error: `every: "${text}" is not a duration — use e.g. "5m", "2h", "3d"` };
  const amount = Number(match[1]);
  if (amount === 0) return { error: 'every: the amount must be at least 1 (the smallest rule is "1m")' };
  const unit = match[2]![0] as "m" | "h" | "d";
  const everyMs = amount * INTERVAL_UNITS[unit];
  if (everyMs < MIN_INTERVAL_MS) return { error: `every: "${text}" is below the 1 minute floor` };
  return { every: `${amount}${unit}`, everyMs };
}

/** A one-shot `at`. Accepts what `Date.parse` accepts, which is what the model
 *  already emits (`2026-12-06T10:00`, the `Z` form, plain ISO dates). */
function parseAt(at: string, now: number): { at: number } | CalendarError {
  const parsed = Date.parse(at.trim());
  if (Number.isNaN(parsed)) return { error: `at: "${at.trim()}" is not a timestamp — use ISO-8601, e.g. "2026-12-06T10:00"` };
  if (parsed <= now) return { error: `at: "${at.trim()}" is in the past` };
  return { at: parsed };
}

/** A rule that cannot fire inside the lookahead is a rule nobody meant: a date
 *  like `0 0 30 2 *` would otherwise sit in the store forever, silently. */
function firesWithinLookahead(rule: CronRule, now: number): boolean {
  return nextAfter(rule.raw, now) !== undefined;
}

/** Normalise one rule. `now` is a parameter so the past-check is testable. */
export function normaliseRule(input: RuleInput, now: number): RuleResult {
  const shapes = shapesOf(input);
  if (shapes.length === 0) {
    return { ok: false, error: "no time rule: give one of cron, every, at, or a calendar field" };
  }
  if (shapes.length > 1) {
    return { ok: false, error: `conflicting time rules: ${shapes.join(" and ")} — give exactly one` };
  }

  if (input.cron) {
    const parsed = parseCron(input.cron);
    if (!parsed.ok) return { ok: false, error: `cron: ${parsed.error}` };
    if (!firesWithinLookahead(parsed.rule, now)) {
      return { ok: false, error: `cron: "${input.cron.trim()}" never fires in the next four years` };
    }
    return { ok: true, schedule: { kind: "cron", expr: parsed.rule.raw } };
  }

  if (input.every) {
    const every = parseEvery(input.every);
    if ("error" in every) return { ok: false, error: every.error };
    return { ok: true, schedule: { kind: "interval", every: every.every, everyMs: every.everyMs } };
  }

  if (input.at) {
    const at = parseAt(input.at, now);
    if ("error" in at) return { ok: false, error: at.error };
    return { ok: true, schedule: { kind: "once", at: at.at } };
  }

  // `year` together with month/day pins an exact one-shot date, because "in 2027"
  // is not something a repeating rule can express.
  if (isFilled(input.year) && (isFilled(input.month) || isFilled(input.day))) {
    if (!Number.isInteger(input.year)) return { ok: false, error: `year must be a whole number, got ${input.year}` };
    if (input.year < 1970 || input.year > 9999) return { ok: false, error: `year must be 1970-9999, got ${input.year}` };
    // One pinned date already is one weekday, so `weekday` next to it can only
    // mean a contradiction. Refuse it instead of dropping it silently: the
    // person asked for two things and one of them was ignored (review #387).
    if (isFilled(input.weekday)) {
      return {
        ok: false,
        error: `weekday cannot be combined with year + month/day: a pinned date is already one weekday (got weekday=${input.weekday})`
      };
    }
    // Same bounds as the repeating path — below them `Date` would roll the value
    // into a different hour or day rather than fail (review #387, round 6).
    const boundsError = calendarBoundsError(input);
    if (boundsError) return { ok: false, error: boundsError.error };
    const month = isFilled(input.month) ? input.month - 1 : 0;
    const day = isFilled(input.day) ? input.day : 1;
    const stamp = new Date(
      input.year,
      month,
      day,
      isFilled(input.hour) ? input.hour : 0,
      isFilled(input.minute) ? input.minute : 0,
      0,
      0
    );
    // `Date` rolls 2027-02-30 into March instead of failing; the round trip is
    // how an impossible date gets caught.
    if (stamp.getMonth() !== month || stamp.getDate() !== day) {
      return { ok: false, error: `that date does not exist: year=${input.year} month=${month + 1} day=${day}` };
    }
    if (stamp.getTime() <= now) return { ok: false, error: `that date (${formatWhen(stamp.getTime())}) is in the past` };
    return { ok: true, schedule: { kind: "once", at: stamp.getTime() } };
  }

  // 一个裸的 `year` 没有指定任何日期。`calendarToCron` 根本不读这个
  // 字段,所以 `{year: 2027}` 会变成「每分钟」、`{year: 2027, hour: 9}`
  // 会变成「每天 09:00」——谁也没要的重复规则。`year` 的存在理由是钉住
  // 一个纪念日,而纪念日离不开 month/day:没有它们就拒绝,不猜规则。
  // A bare `year` names no date, and refusing it is the only honest option left
  // at this point: the one-shot branch above needs month or day, and a repeating
  // rule cannot carry a year at all.
  if (isFilled(input.year)) {
    return {
      ok: false,
      error: `year=${input.year} needs month or day: a year alone names no date, and it cannot be a repeating rule`
    };
  }

  const calendar = calendarToCron(input);
  if ("error" in calendar) return { ok: false, error: calendar.error };
  const parsed = parseCron(calendar.expr);
  if (!parsed.ok) return { ok: false, error: `cron: ${parsed.error}` };
  if (!firesWithinLookahead(parsed.rule, now)) {
    return { ok: false, error: `that date never occurs in the next four years (${calendar.expr})` };
  }
  return { ok: true, schedule: { kind: "cron", expr: parsed.rule.raw } };
}

/** `times` resolution: `recurring: false` *is* `times: 1`, and the two agree
 *  rather than fight (spec #401). Absent `times` means unlimited. */
export function resolveTimes(input: { times?: number; recurring?: boolean }): { ok: true; times: number } | { ok: false; error: string } {
  const explicit = input.times;
  if (explicit !== undefined && !Number.isFinite(explicit)) {
    return { ok: false, error: `times must be a whole number from 0 to ${MAX_TIMES}` };
  }
  if (input.recurring === false) {
    if (explicit !== undefined && explicit !== 1) {
      return { ok: false, error: "recurring: false contradicts a times other than 1 — send one or the other" };
    }
    return { ok: true, times: 1 };
  }
  if (explicit === undefined) return { ok: true, times: 0 };
  if (!Number.isInteger(explicit) || explicit < 0 || explicit > MAX_TIMES) {
    return { ok: false, error: `times must be a whole number from 0 to ${MAX_TIMES} (0 is unlimited)` };
  }
  return { ok: true, times: explicit };
}

/** The next epoch ms this schedule fires, measured from `from` (now, or the last
 *  fire for an interval). Undefined means the schedule is finished. */
export function nextFire(schedule: Schedule, from: number): number | undefined {
  switch (schedule.kind) {
    case "once":
      return schedule.at > from ? schedule.at : undefined;
    case "interval":
      return from + schedule.everyMs;
    case "cron":
      return nextAfter(schedule.expr, from);
  }
}

/** One-line rendering for lists, notices, and tool results. Deliberately the
 *  stored rule rather than a prose paraphrase: `0 9 * * 1-5` can be checked
 *  against what the user asked for, "weekday mornings" cannot. */
export function describeSchedule(schedule: Schedule): string {
  switch (schedule.kind) {
    case "interval":
      return `every ${schedule.every}`;
    case "once":
      return `once at ${formatWhen(schedule.at)}`;
    case "cron":
      return schedule.expr;
  }
}

/** Deterministic local render: YYYY-MM-DD HH:MM (the shape `/remind` prints). */
export function formatWhen(at: number): string {
  const date = new Date(at);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}
