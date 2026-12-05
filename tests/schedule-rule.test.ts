/**
 * Schedule rule normalisation (spec #401 T02): the boundary where the model's
 * fields become one canonical rule. Every rejection has to name the field, so the
 * assertions check the words as much as the verdict — a refusal the model cannot
 * read becomes a retry loop against the user.
 */
import { describe, expect, it } from "vitest";
import { MIN_INTERVAL_MS, describeSchedule, formatWhen, nextFire, normaliseRule, resolveTimes } from "../src/schedule/schedule-rule";

const NOW = new Date(2026, 11, 2, 8, 0, 0, 0).getTime(); // Wednesday
const MIN = 60_000;
const DAY = 86_400_000;

const okRule = (input: Parameters<typeof normaliseRule>[0]) => {
  const result = normaliseRule(input, NOW);
  if (!result.ok) throw new Error(`expected acceptance, got: ${result.error}`);
  return result.schedule;
};

describe("normaliseRule: one shape only", () => {
  it("refuses to choose between two rules and names both", () => {
    const result = normaliseRule({ every: "5m", cron: "0 9 * * *" }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toContain("cron");
      expect(result.error).toContain("every");
    }
  });

  it("refuses a call with no rule at all", () => {
    const result = normaliseRule({}, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("no time rule");
  });
});

describe("normaliseRule: intervals", () => {
  it("accepts minutes, hours and days in one canonical spelling", () => {
    expect(okRule({ every: "5m" })).toEqual({ kind: "interval", every: "5m", everyMs: 5 * MIN });
    expect(okRule({ every: "2h" })).toEqual({ kind: "interval", every: "2h", everyMs: 2 * 3_600_000 });
    expect(okRule({ every: "3d" })).toEqual({ kind: "interval", every: "3d", everyMs: 3 * DAY });
    expect(okRule({ every: "10 minutes" })).toEqual({ kind: "interval", every: "10m", everyMs: 10 * MIN });
    expect(okRule({ every: "2 hours" })).toEqual({ kind: "interval", every: "2h", everyMs: 2 * 3_600_000 });
  });

  it("refuses sub-minute rules instead of rounding them up", () => {
    for (const every of ["10s", "30 sec", "500ms"]) {
      const result = normaliseRule({ every }, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error).toContain("1 minute floor");
    }
  });

  it("refuses zero and nonsense", () => {
    expect(normaliseRule({ every: "0m" }, NOW).ok).toBe(false);
    expect(normaliseRule({ every: "soon" }, NOW).ok).toBe(false);
  });

  it("keeps the documented floor in one place", () => {
    expect(MIN_INTERVAL_MS).toBe(60_000);
  });
});

describe("normaliseRule: cron", () => {
  it("keeps the expression as written", () => {
    expect(okRule({ cron: "0 9 * * 1-5" })).toEqual({ kind: "cron", expr: "0 9 * * 1-5" });
    expect(okRule({ cron: "@daily" })).toEqual({ kind: "cron", expr: "@daily" });
  });

  it("passes the parser's complaint through", () => {
    const result = normaliseRule({ cron: "0 25 * * *" }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("hour");
  });

  it("refuses a rule that can never fire", () => {
    const result = normaliseRule({ cron: "0 0 30 2 *" }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("never fires");
  });
});

describe("normaliseRule: calendar sugar", () => {
  it("pins the minute when something coarser is named", () => {
    expect(okRule({ hour: 9 })).toEqual({ kind: "cron", expr: "0 9 * * *" });
  });

  it("keeps a bare minute as an hourly rule", () => {
    expect(okRule({ minute: 30 })).toEqual({ kind: "cron", expr: "30 * * * *" });
  });

  it("pins the day when only a month is named", () => {
    expect(okRule({ month: 12 })).toEqual({ kind: "cron", expr: "0 0 1 12 *" });
  });

  it("composes weekday with time", () => {
    expect(okRule({ weekday: 1, hour: 8, minute: 30 })).toEqual({ kind: "cron", expr: "30 8 * * 1" });
  });

  it("rejects an out-of-range part naming the field", () => {
    const result = normaliseRule({ hour: 24 }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("hour");
  });

  it("year with a date is a one-shot, not a yearly rule", () => {
    const schedule = okRule({ year: 2027, month: 3, day: 1, hour: 7 });
    expect(schedule.kind).toBe("once");
    if (schedule.kind === "once") expect(schedule.at).toBe(new Date(2027, 2, 1, 7, 0, 0, 0).getTime());
  });

  it("catches a date that does not exist", () => {
    const result = normaliseRule({ year: 2027, month: 2, day: 30 }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("does not exist");
  });

  it("refuses a year that names no day, instead of repeating it", () => {
    // 评审 #387 P1：`calendarToCron` 从不读 `year`，所以一个裸年过去会被
    // 编译成一条重复规则——「2027 年」变成每分钟、「2027 年 9 点」变成
    // 每天 09:00。年份只能钉住一个日期，钉不住就该拒绝，不该替用户猜。
    // A year without a date is not a rule: it used to reach the cron compiler,
    // which ignores the field, and came back as "every minute".
    for (const bare of [{ year: 2027 }, { year: 2027, hour: 9 }, { year: 2027, weekday: 3 }]) {
      const result = normaliseRule(bare, NOW);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toContain("year");
        expect(result.error).toContain("month");
      }
    }
  });

  it("still accepts a year pinned by a month alone (the day defaults to the 1st)", () => {
    const schedule = okRule({ year: 2027, month: 3 });
    expect(schedule.kind).toBe("once");
    if (schedule.kind === "once") expect(schedule.at).toBe(new Date(2027, 2, 1, 0, 0, 0, 0).getTime());
  });

  it("refuses a fractional year instead of letting Date truncate it", () => {
    // The schema says integer, but the rule module is the other door: Date would
    // silently turn 2027.5 into 2027 (review #387, round 6 follow-up).
    const result = normaliseRule({ year: 2027.5, month: 3, day: 1 }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("whole number");
  });
});

describe("normaliseRule: one-shot", () => {
  it("accepts a future ISO instant", () => {
    const schedule = okRule({ at: "2026-12-06T10:00" });
    expect(schedule.kind).toBe("once");
  });

  it("refuses the past and the unparsable", () => {
    expect(normaliseRule({ at: "2020-01-01T10:00" }, NOW).ok).toBe(false);
    const bad = normaliseRule({ at: "tuesday-ish" }, NOW);
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.error).toContain("at:");
  });
});

describe("resolveTimes", () => {
  it("treats recurring:false as exactly times:1", () => {
    expect(resolveTimes({ recurring: false })).toEqual({ ok: true, times: 1 });
    expect(resolveTimes({})).toEqual({ ok: true, times: 0 });
    expect(resolveTimes({ times: 12 })).toEqual({ ok: true, times: 12 });
  });

  it("refuses a contradiction and an out-of-range count", () => {
    expect(resolveTimes({ recurring: false, times: 5 }).ok).toBe(false);
    expect(resolveTimes({ times: 1000 }).ok).toBe(false);
    expect(resolveTimes({ times: -1 }).ok).toBe(false);
    expect(resolveTimes({ times: 1.5 }).ok).toBe(false);
  });
});

describe("nextFire and rendering", () => {
  it("steps an interval from the moment it is measured from", () => {
    const schedule = okRule({ every: "5m" });
    expect(nextFire(schedule, NOW)).toBe(NOW + 5 * MIN);
    expect(nextFire(schedule, NOW + 5 * MIN)).toBe(NOW + 10 * MIN);
  });

  it("a one-shot has exactly one future", () => {
    const at = NOW + DAY;
    const schedule = { kind: "once", at } as const;
    expect(nextFire(schedule, NOW)).toBe(at);
    expect(nextFire(schedule, at)).toBeUndefined();
  });

  it("renders the stored rule, not a paraphrase", () => {
    expect(describeSchedule(okRule({ cron: "0 9 * * 1-5" }))).toBe("0 9 * * 1-5");
    expect(describeSchedule(okRule({ every: "2h" }))).toBe("every 2h");
    expect(describeSchedule({ kind: "once", at: NOW })).toBe(`once at ${formatWhen(NOW)}`);
  });

  it("prints local time the way /remind does", () => {
    expect(formatWhen(new Date(2026, 11, 6, 9, 5).getTime())).toBe("2026-12-06 09:05");
  });
});

describe("normaliseRule (properties)", () => {
  it("any accepted rule has a next fire strictly after now", () => {
    const inputs = [
      { every: "1m" },
      { every: "999d" },
      { cron: "0 0 1 1 *" },
      { hour: 0 },
      { minute: 59, hour: 23 },
      { weekday: 0, hour: 10 },
      { at: new Date(NOW + 60_000).toISOString() }
    ];
    for (const input of inputs) {
      const schedule = okRule(input);
      const next = nextFire(schedule, NOW);
      expect(next, JSON.stringify(input)).toBeDefined();
      expect(next! > NOW, JSON.stringify(input)).toBe(true);
    }
  });
});


describe("normaliseRule: a pinned date is bounded like every other shape", () => {
  // The `year` + month/day branch built a `Date` directly, and `Date` rolls an
  // out-of-range field into another time instead of failing: `minute: 90` became
  // 01:30, `hour: 25` became tomorrow, `weekday` was dropped. Both paths now share
  // the calendar path's bounds (review #387, round 6).
  it.each([
    [{ year: 2027, month: 6, day: 1, minute: 90 }, "minute"],
    [{ year: 2027, month: 6, day: 1, hour: 25 }, "hour"],
    [{ year: 2027, month: 13, day: 1 }, "month"],
    [{ year: 2027, month: 6, day: 40 }, "day"]
  ])("refuses %j and names %s", (input, field) => {
    const result = normaliseRule(input, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain(field);
  });

  it("refuses `weekday` beside a pinned date instead of dropping it", () => {
    // One pinned date already is one weekday, so `weekday` can only contradict it —
    // and a silently ignored field is a rule that is not the one asked for.
    const result = normaliseRule({ year: 2027, month: 6, day: 1, weekday: 3 }, NOW);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error).toContain("weekday");
  });

  it("still pins a well-formed anniversary to the minute it names", () => {
    const schedule = okRule({ year: 2027, month: 6, day: 1, hour: 9, minute: 30 });
    expect(schedule.kind).toBe("once");
    if (schedule.kind === "once") {
      expect(schedule.at).toBe(new Date(2027, 5, 1, 9, 30, 0, 0).getTime());
    }
  });
});
