/**
 * Cron expressions (spec #401): a deliberately small evaluator for the
 * scheduler, in tree because the runtime dependency count is something this
 * project defends (three) and the grammar we accept is smaller than any
 * published parser.
 *
 * Accepted: 5 fields (`min hour dom month dow`) or 6 fields whose seconds field
 * is exactly `0`, plus the nicknames `@yearly` `@annually` `@monthly` `@weekly`
 * `@daily` `@midnight` `@hourly`. Each field takes a star, a value, a range
 * (`1-5`), a step (`5/10`, `1-30/5`, or a star with a step), and comma lists;
 * months and weekdays also take three-letter names (`JAN`, `MON`), and weekday
 * `7` is Sunday.
 *
 * Two rules people get surprised by, both inherited from Vixie cron on purpose
 * so a rule copied from a crontab behaves like the crontab it came from:
 *  - when BOTH day-of-month and day-of-week are restricted, a day matches if
 *    EITHER matches (it is a union, not an intersection);
 *  - everything is evaluated in the host's local timezone (spec #401 *Time
 *    base*): there is no `tz` field, so "09:00" means 09:00 where the bridge
 *    runs.
 *
 * Daylight saving is handled by construction rather than by table: a candidate
 * is built from local calendar parts and rejected when the built date does not
 * name those parts back. That drops the 02:30 that does not exist on a
 * spring-forward day, and makes the ambiguous 02:30 on a fall-back day fire once,
 * at its first occurrence, which is what `Date` itself decides.
 */

/** Field bounds, in the order the expression lists them after the seconds. */
interface FieldSpec {
  name: string;
  min: number;
  max: number;
  names?: Record<string, number>;
}

const MONTH_NAMES: Record<string, number> = {
  JAN: 1, FEB: 2, MAR: 3, APR: 4, MAY: 5, JUN: 6,
  JUL: 7, AUG: 8, SEP: 9, OCT: 10, NOV: 11, DEC: 12
};

const DOW_NAMES: Record<string, number> = {
  SUN: 0, MON: 1, TUE: 2, WED: 3, THU: 4, FRI: 5, SAT: 6
};

const FIELDS: FieldSpec[] = [
  { name: "minute", min: 0, max: 59 },
  { name: "hour", min: 0, max: 23 },
  { name: "day-of-month", min: 1, max: 31 },
  { name: "month", min: 1, max: 12, names: MONTH_NAMES },
  // 7 is Sunday in every cron implementation; normalised to 0 after parsing.
  { name: "day-of-week", min: 0, max: 7, names: DOW_NAMES }
];

const NICKNAMES: Record<string, string> = {
  "@yearly": "0 0 1 1 *",
  "@annually": "0 0 1 1 *",
  "@monthly": "0 0 1 * *",
  "@weekly": "0 0 * * 0",
  "@daily": "0 0 * * *",
  "@midnight": "0 0 * * *",
  "@hourly": "0 * * * *"
};

/** A parsed expression: the matching value sets, and whether the two day
 *  fields were restricted (which decides union vs intersection). */
export interface CronRule {
  /** The expression as written, for lists and confirmations. */
  raw: string;
  minutes: number[];
  hours: number[];
  doms: number[];
  months: number[];
  dows: number[];
  domRestricted: boolean;
  dowRestricted: boolean;
}

export type CronParseResult = { ok: true; rule: CronRule } | { ok: false; error: string };

/** One day-walk limit for every expression: four years covers every calendar
 *  rule that can exist (including a leap-day-only date), so anything unmatched
 *  after that never matches. It is also the cost ceiling of `nextAfter`. */
// Eight years: covers the century leap-year gap (2096-03 → 2104-02) that a
// four-year window misreads as "never fires".
const MAX_LOOKAHEAD_DAYS = 366 * 8 + 1;

/** Parse one field into the sorted value set it selects. */
function parseField(token: string, spec: FieldSpec): number[] | string {
  const values = new Set<number>();
  for (const part of token.split(",")) {
    if (part === "") return `${spec.name}: empty item in list "${token}"`;
    const [rangePart, stepPart] = part.split("/");
    if (stepPart !== undefined && !/^\d+$/.test(stepPart)) {
      return `${spec.name}: step "${stepPart}" is not a number`;
    }
    const step = stepPart === undefined ? 1 : Number(stepPart);
    if (step === 0) return `${spec.name}: step must be at least 1`;

    let from = spec.min;
    let to = spec.max;
    if (rangePart !== "*") {
      const bounds = rangePart.split("-");
      const start = resolveValue(bounds[0]!, spec);
      if (typeof start === "string") return `${spec.name}: ${start}`;
      from = start;
      // A lone value selects only itself; the two step forms are what widen it
      // back out to the field end.
      to = start;
      if (bounds.length === 2) {
        const end = resolveValue(bounds[1]!, spec);
        if (typeof end === "string") return `${spec.name}: ${end}`;
        to = end;
      } else if (bounds.length > 2) {
        return `${spec.name}: "${rangePart}" has more than one range separator`;
      } else if (stepPart !== undefined) {
        // `5/10` means "from 5 to the end of the field, every 10" (Vixie), not
        // "every 10 starting from the field minimum".
        to = spec.max;
      }
    }
    // A weekday range that ends on Sunday means the *end of the week*, not a
    // step back to the start: `SAT-SUN` is Sat and Sun, the way every cron
    // spells it. Only a resolved 0 at the end of a weekday range gets the 7
    // reading, so `5-1` stays the typo it is (review #387, round 6).
    if (spec.name === "day-of-week" && to === 0 && from > 0) to = 7;
    if (from > to) return `${spec.name}: range "${rangePart}" runs backwards`;
    for (let value = from; value <= to; value += step) {
      // A star over the weekday field spans 0-7 in some crontabs; 7 is Sunday, so
      // it must not survive as a value no `Date` will ever name.
      values.add(spec.name === "day-of-week" && value === 7 ? 0 : value);
    }
  }
  if (values.size === 0) return `${spec.name}: nothing selected`;
  // A field that selects every value of its range is unrestricted: that is what
  // separates `* * * * *` from `* * 1-31 * *` under the union rule.
  return [...values].sort((a, b) => a - b);
}

/** Resolve one value: numeric, or a three-letter name for the two fields that
 *  have names. Weekday 7 stays 7 here on purpose — it is a legal bound, and
 *  normalising before the range comparison is what made `1-7` look like it ran
 *  backwards and `0-7` look like Sunday (review #387, round 6). The mapping to
 *  Sunday happens when the selected values are collected. */
function resolveValue(token: string, spec: FieldSpec): number | string {
  let value: number;
  const named = spec.names?.[token.toUpperCase()];
  if (named !== undefined) {
    value = named;
  } else if (/^\d+$/.test(token)) {
    value = Number(token);
  } else {
    return `"${token}" is not a number${spec.names ? " or a name" : ""}`;
  }
  if (value < spec.min || value > spec.max) {
    return `${token} is outside ${spec.name} (${spec.min}-${spec.max})`;
  }
  return value;
}

/** True when the field token asks for everything it can match. */
function isWildcard(token: string): boolean {
  return token === "*";
}

/** Parse an expression into a rule. Never throws; every rejection names the
 *  field so the caller can tell the model which part to restate. */
export function parseCron(expression: string): CronParseResult {
  const raw = expression.trim();
  if (!raw) return { ok: false, error: "expression is empty" };
  const expanded = NICKNAMES[raw.toLowerCase()];
  const body = expanded ?? raw;
  const tokens = body.split(/\s+/);
  if (expanded === undefined && tokens.length !== 5 && tokens.length !== 6) {
    return {
      ok: false,
      error: `expected 5 fields (min hour dom month dow) or 6 with a leading seconds field, got ${tokens.length}`
    };
  }
  if (tokens.length === 6) {
    // Seconds are not a scheduling granularity here (the clock fires per
    // minute), so a 6-field expression is accepted only when it says 0.
    if (tokens[0] !== "0") {
      return { ok: false, error: `seconds field "${tokens[0]}" must be 0 — the scheduler resolves whole minutes` };
    }
    tokens.shift();
  }

  const sets: number[][] = [];
  for (let i = 0; i < FIELDS.length; i++) {
    const spec = FIELDS[i]!;
    const parsed = parseField(tokens[i]!, spec);
    if (typeof parsed === "string") return { ok: false, error: parsed };
    sets.push(parsed);
  }

  const domRestricted = !isWildcard(tokens[2]!);
  const dowRestricted = !isWildcard(tokens[4]!);
  return {
    ok: true,
    rule: {
      raw,
      minutes: sets[0]!,
      hours: sets[1]!,
      doms: sets[2]!,
      months: sets[3]!,
      dows: sets[4]!,
      domRestricted,
      dowRestricted
    }
  };
}

/** Whether a calendar day satisfies the two day fields (union when both are
 *  restricted, per Vixie cron). */
function dayMatches(rule: CronRule, day: number, weekday: number): boolean {
  const domOk = rule.doms.includes(day);
  const dowOk = rule.dows.includes(weekday);
  if (rule.domRestricted && rule.dowRestricted) return domOk || dowOk;
  if (rule.domRestricted) return domOk;
  if (rule.dowRestricted) return dowOk;
  return true;
}

/** The next epoch ms strictly after `now` that matches, or undefined when the
 *  expression cannot match (invalid) or never fires within four years. */
export function nextAfter(expression: string, now: number): number | undefined {
  const parsed = parseCron(expression);
  if (!parsed.ok) return undefined;
  return nextAfterRule(parsed.rule, now);
}

/** `parseCron` + `nextAfter` for a rule the caller already validated. */
export function nextAfterRule(rule: CronRule, now: number): number | undefined {
  const cursor = new Date(now);
  cursor.setHours(0, 0, 0, 0);
  const months = new Set(rule.months);
  for (let offset = 0; offset <= MAX_LOOKAHEAD_DAYS; offset++) {
    const day = new Date(cursor.getFullYear(), cursor.getMonth(), cursor.getDate() + offset);
    if (!months.has(day.getMonth() + 1)) continue;
    if (!dayMatches(rule, day.getDate(), day.getDay())) continue;
    for (const hour of rule.hours) {
      for (const minute of rule.minutes) {
        const candidate = new Date(day.getFullYear(), day.getMonth(), day.getDate(), hour, minute, 0, 0);
        // A DST hole names back different parts (02:30 became 03:30); a candidate
        // at or before `now` is in the past. Both are not the answer.
        if (candidate.getHours() !== hour || candidate.getMinutes() !== minute) continue;
        if (candidate.getTime() > now) return candidate.getTime();
      }
    }
  }
  return undefined;
}

/** Cheap validation for the tool surface: an error message, or undefined. */
export function validateCron(expression: string): string | undefined {
  const parsed = parseCron(expression);
  return parsed.ok ? undefined : parsed.error;
}
