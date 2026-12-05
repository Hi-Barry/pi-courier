/**
 * Cron evaluator (spec #401 T01): the acceptance table, the two Vixie rules
 * people get surprised by, and a property test that the next fire is always
 * strictly ahead of the moment it was computed from (a scheduler that can return
 * "now" would spin the clock loop forever).
 */
import { describe, expect, it } from "vitest";
import * as fc from "fast-check";
import { nextAfter, parseCron, validateCron } from "../src/cron/cron";

const LOCAL = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi, 0, 0).getTime();
const MIN = 60_000;
const DAY = 86_400_000;

/** Render back through local parts so a failure names the calendar, not a number. */
const show = (ms: number | undefined) => {
  if (ms === undefined) return "undefined";
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

describe("parseCron (acceptance)", () => {
  it.each([
    "0 9 * * 1-5",
    "*/15 9-17 * * *",
    "0 0 1 1 *",
    "@yearly",
    "@annually",
    "@monthly",
    "@weekly",
    "@daily",
    "@midnight",
    "@hourly",
    "0 0 * * MON",
    "0 0 * JAN-MAR MON,FRI",
    "0,30 8 1,15 * *",
    "5-30/10 * * * *",
    "0 0 * feb sun",
    // 6 fields are accepted when the seconds field says 0 (the clock resolves
    // whole minutes, so anything else would be a lie).
    "0 0 9 * * *"
  ])("accepts %s", (expression) => {
    expect(validateCron(expression)).toBeUndefined();
  });

  it.each([
    ["", "empty"],
    ["0 9 * *", "fields"],
    ["60 9 * * *", "minute"],
    ["0 24 * * *", "hour"],
    ["0 0 32 * *", "day-of-month"],
    ["0 0 * 13 *", "month"],
    ["0 0 * * 8", "day-of-week"],
    ["*/0 * * * *", "step"],
    ["5-1 * * * *", "backwards"],
    ["a * * * *", "not a number"],
    ["5 * * * * *", "seconds"],
    ["1,,2 * * * *", "empty item"]
  ])("rejects %s mentioning %s", (expression, mention) => {
    const error = validateCron(expression);
    expect(error).toBeDefined();
    expect(error!.toLowerCase()).toContain(mention.toLowerCase());
  });

  it("normalises weekday 7 to Sunday", () => {
    const parsed = parseCron("0 0 * * 7");
    expect(parsed.ok && parsed.rule.dows).toEqual([0]);
  });

  it("treats a plain value with a step as running to the field end", () => {
    // Vixie: `5/10` means from 5 to the end, every 10 — not from the field minimum.
    const parsed = parseCron("5/10 * * * *");
    expect(parsed.ok && parsed.rule.minutes).toEqual([5, 15, 25, 35, 45, 55]);
  });
});

describe("nextAfter", () => {
  const now = LOCAL(2026, 12, 2, 8, 0); // Wednesday

  it("steps by the minute", () => {
    expect(nextAfter("* * * * *", now)).toBe(now + MIN);
  });

  it("jumps to the next hour with @hourly", () => {
    expect(nextAfter("@hourly", now)).toBe(LOCAL(2026, 12, 2, 9, 0));
  });

  it("rolls over the day and the week for a weekday rule", () => {
    // 2026-12-02 is a Wednesday, so at 08:00 today's 09:00 is still ahead.
    expect(nextAfter("0 9 * * 1-5", now)).toBe(LOCAL(2026, 12, 2, 9, 0));
    // Past Friday 23:00 the next weekday morning is Monday.
    const fridayEvening = LOCAL(2026, 12, 4, 23, 0);
    expect(nextAfter("0 9 * * 1-5", fridayEvening)).toBe(LOCAL(2026, 12, 7, 9, 0));
  });

  it("honours month and day fields", () => {
    expect(nextAfter("0 0 1 * *", now)).toBe(LOCAL(2027, 1, 1, 0, 0));
    expect(nextAfter("0 0 1 1 *", now)).toBe(LOCAL(2027, 1, 1, 0, 0));
    expect(nextAfter("30 8 * feb *", LOCAL(2026, 12, 31, 23, 59))).toBe(LOCAL(2027, 2, 1, 8, 30));
  });

  it("unions day-of-month and day-of-week when both are restricted (Vixie)", () => {
    // First *or* Monday: from Wednesday the 2nd, the next match is Monday the 7th,
    // not the 1st of next month.
    expect(nextAfter("0 0 1 * 1", now)).toBe(LOCAL(2026, 12, 7, 0, 0));
  });

  it("never returns a time at or before `now`", () => {
    // The current minute is not the answer, even when it matches.
    const exact = LOCAL(2026, 12, 2, 9, 0);
    expect(nextAfter("0 9 * * *", exact)).toBe(exact + DAY);
  });

  it("gives up on a date that cannot occur", () => {
    expect(nextAfter("0 0 30 2 *", now)).toBeUndefined();
  });

  it("reaches a leap day instead of skipping the year", () => {
    expect(nextAfter("0 0 29 2 *", LOCAL(2027, 3, 1, 0, 0))).toBe(LOCAL(2028, 2, 29, 0, 0));
  });

  it("returns undefined for an invalid expression", () => {
    expect(nextAfter("nonsense", now)).toBeUndefined();
  });
});

describe("nextAfter (properties)", () => {
  const expressions = ["* * * * *", "0 9 * * 1-5", "*/15 * * * *", "@monthly", "0 0 1 * 1", "30 8 1,15 * *"];
  const starts = [LOCAL(2026, 1, 1, 0, 0), LOCAL(2026, 2, 28, 23, 30), LOCAL(2027, 12, 31, 23, 59), LOCAL(2028, 2, 29, 12, 0)];

  it("is strictly increasing over repeated fires", () => {
    fc.assert(
      fc.property(fc.constantFrom(...expressions), fc.constantFrom(...starts), fc.integer({ min: 1, max: 30 }), (expression, start, steps) => {
        let cursor = start;
        for (let i = 0; i < steps; i++) {
          const next = nextAfter(expression, cursor);
          if (next === undefined) return false;
          if (next <= cursor) return false;
          cursor = next;
        }
        return true;
      }),
      { numRuns: 200 }
    );
  });

  it("lands on a whole minute", () => {
    fc.assert(
      fc.property(fc.constantFrom(...expressions), fc.integer({ min: 0, max: 4_000_000 }), (expression, offset) => {
        const next = nextAfter(expression, LOCAL(2026, 6, 1, 0, 0) + offset * MIN);
        if (next === undefined) return true;
        const date = new Date(next);
        return date.getSeconds() === 0 && date.getMilliseconds() === 0;
      }),
      { numRuns: 200 }
    );
  });
});

describe("hour arithmetic stays local", () => {
  it("a daily rule fires 24h apart on ordinary days", () => {
    const first = LOCAL(2026, 6, 10, 9, 0);
    expect(nextAfter("0 9 * * *", first - 1)).toBe(first);
    expect(nextAfter("0 9 * * *", first)).toBe(first + DAY);
  });

  it("a 6-field expression with seconds 0 equals its 5-field form", () => {
    const now = LOCAL(2026, 6, 10, 8, 0);
    expect(nextAfter("0 0 9 * * *", now)).toBe(nextAfter("0 9 * * *", now));
  });

  it("a weekday range that ends on 7 spans to Sunday instead of refusing", () => {
    // 7 is Sunday (see the file header), so `1-7` is the whole week and `SAT-SUN` is
    // the weekend. Normalising 7 to 0 before comparing the bounds made `1-7` "run
    // backwards" and `0-7` Sunday alone (review #387, round 6).
    const week = parseCron("0 0 * * 1-7");
    expect(week.ok && week.rule.dows).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const named = parseCron("0 0 * * SAT-SUN");
    expect(named.ok && named.rule.dows).toEqual([0, 6]);
    const every = parseCron("0 0 * * 0-7");
    expect(every.ok && every.rule.dows).toEqual([0, 1, 2, 3, 4, 5, 6]);
    const loneSunday = parseCron("0 0 * * 7");
    expect(loneSunday.ok && loneSunday.rule.dows).toEqual([0]);
    // A range that walks back over the week is still the typo it looks like, and an
    // out-of-range bound is still out of range.
    expect(validateCron("0 0 * * 5-1")).toContain("runs backwards");
    expect(validateCron("0 0 * * 1-8")).toContain("outside");
  });

  it("a weekday range ending on 7 fires the days it names", () => {
    // The value set is one thing; the fire is the promise. 2026-12-02 is a Wednesday,
    // so `1-7` — the whole week — fires that same evening, and `SAT-SUN` walks
    // Wed → Sat → Sun instead of stopping on Saturday or jumping to Sunday alone.
    expect(show(nextAfter("0 9 * * 1-7", LOCAL(2026, 12, 2, 8, 0)))).toBe("2026-12-02 09:00");
    expect(new Date(nextAfter("0 9 * * SAT-SUN", LOCAL(2026, 12, 2, 8, 0))!).getDay()).toBe(6);
    expect(new Date(nextAfter("0 9 * * SAT-SUN", LOCAL(2026, 12, 5, 10, 0))!).getDay()).toBe(0);
    expect(new Date(nextAfter("0 9 * * 7", LOCAL(2026, 12, 2, 8, 0))!).getDay()).toBe(0);
  });
});
