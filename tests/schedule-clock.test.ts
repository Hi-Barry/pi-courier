/**
 * ScheduleClock (spec #401 T03/T04): fake timers over a REAL JsonStateFile on a
 * temp dir, because the two rules that matter most — missed fires are skipped,
 * and a slow task never overlaps itself — are about what a *restart* and a *slow
 * run* do, not about arithmetic.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ScheduleClock } from "../src/schedule/schedule-clock";
import { setLocale } from "../src/i18n";
import { TaskStore, MAX_TASKS_PER_ROOM, type ScheduledTask } from "../src/schedule/task-store";
import type { Schedule } from "../src/schedule/schedule-rule";
import { JsonStateFile } from "../src/state/json-file";

const BASE = new Date(2026, 11, 2, 8, 0, 0, 0).getTime(); // Wednesday
const MIN = 60_000;
const HOUR = 3_600_000;

type Injection = { task: ScheduledTask; at: number };

function makeTask(overrides: Partial<ScheduledTask> = {}): Omit<ScheduledTask, "id" | "createdAt" | "runs" | "enabled" | "done"> {
  return {
    name: "build check",
    chatId: "!room:server",
    transport: "matrix",
    userId: "matrix:@barry:server",
    username: "barry",
    command: "summarise the CI failures",
    schedule: { kind: "interval", every: "5m", everyMs: 5 * MIN },
    times: 0,
    silent: false,
    nextDueAt: undefined,
    lastFiredAt: undefined,
    lastError: undefined,
    ...overrides
  };
}

describe("ScheduleClock (spec #401)", () => {
  let dir: string;
  let file: string;
  let store: TaskStore;
  let clock: ScheduleClock;
  let injections: Injection[];
  let notices: Array<{ chatId: string; text: string }>;
  let injectImpl: (task: ScheduledTask) => Promise<{ accepted: boolean; reason?: string } | boolean>;

  beforeEach(() => {
    // Notices are asserted in English, which also proves the `en` table is wired;
    // the suite's default locale is zh, and it is restored afterwards.
    setLocale("en");
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    dir = mkdtempSync(join(tmpdir(), "pi-courier-schedule-"));
    file = join(dir, "schedule.json");
    store = new TaskStore(new JsonStateFile<ScheduledTask[]>(file, []));
    store.load();
    injections = [];
    notices = [];
    injectImpl = async (task) => {
      injections.push({ task, at: Date.now() });
      return true;
    };
    clock = new ScheduleClock(store, injectImpl, (chatId, _transport, text) => void notices.push({ chatId, text }), {
      now: () => Date.now()
    });
  });

  afterEach(() => {
    setLocale("zh");
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Add through the store and let the clock arm it, exactly as the inbox does. */
  const add = (overrides: Partial<ScheduledTask> = {}): ScheduledTask => {
    const created = store.add(makeTask(overrides))!;
    clock.trackAdded(created.id);
    return store.byId(created.id)!;
  };

  const reload = async () => {
    const next = new TaskStore(new JsonStateFile<ScheduledTask[]>(file, []));
    next.load();
    return next;
  };

  it("arms a new task at its next fire and persists it", () => {
    const task = add();
    expect(task.nextDueAt).toBe(BASE + 5 * MIN);
    // The number survived the write, so a restart re-arms the same instant.
    void reload().then((reloaded) => {
      expect(reloaded.byId(task.id)?.nextDueAt).toBe(BASE + 5 * MIN);
    });
    expect(JSON.parse(readFileSync(file, "utf8"))).toHaveLength(1);
  });

  it("fires on the timer, charges the run, and advances to the next one", async () => {
    const task = add();
    await vi.advanceTimersByTimeAsync(5 * MIN + 1);
    expect(injections).toHaveLength(1);
    expect(injections[0]!.task.command).toBe("summarise the CI failures");
    const after = store.byId(task.id)!;
    expect(after.runs).toBe(1);
    expect(after.lastFiredAt).toBe(BASE + 5 * MIN);
    expect(after.nextDueAt).toBe(BASE + 10 * MIN);
  });

  it("announces the fire before the run, so the room can tell a machine from a person", async () => {
    const task = add();
    await vi.advanceTimersByTimeAsync(5 * MIN + 1);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.chatId).toBe("!room:server");
    expect(notices[0]!.text).toContain(task.id);
    expect(notices[0]!.text).toContain("every 5m");
    expect(notices[0]!.text).toContain("run 1");
  });

  it("never overlaps itself: a fire during a running task is skipped with one line", async () => {
    const task = add({ schedule: { kind: "interval", every: "1m", everyMs: MIN } });
    // The first run does not finish on its own: the mark only clears when the
    // room's run settles, which is what `markRunFinished` models.
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injections).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injections).toHaveLength(1);
    expect(notices.some((notice) => notice.text.includes("previous run"))).toBe(true);
    // Releasing the mark lets the next fire through again.
    clock.markRunFinished("!room:server");
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injections).toHaveLength(2);
  });

  it("runs a limited task exactly `times` times, then marks it done", async () => {
    const task = add({ times: 2, schedule: { kind: "interval", every: "1m", everyMs: MIN } });
    // Each fire releases its mark when the room's run settles — the same hand the
    // router's agent_end gives production.
    await vi.advanceTimersByTimeAsync(MIN + 1);
    clock.markRunFinished("!room:server");
    await vi.advanceTimersByTimeAsync(MIN + 1);
    clock.markRunFinished("!room:server");
    await vi.advanceTimersByTimeAsync(6 * MIN);
    expect(injections).toHaveLength(2);
    const after = store.byId(task.id)!;
    expect(after.done).toBe(true);
    expect(after.nextDueAt).toBeUndefined();
    expect(notices.some((notice) => notice.text.includes("finished after 2"))).toBe(true);
  });

  it("counts a skipped fire against nothing: only a delivered run decrements", async () => {
    // The pipeline refuses the message: the run is not charged, but the schedule
    // still moves on (otherwise a broken room would spin the clock forever).
    const refusing = new ScheduleClock(store, async () => false, (chatId, _t, text) => void notices.push({ chatId, text }), {
      now: () => Date.now()
    });
    const created = store.add(makeTask({ nextDueAt: BASE + MIN }));
    await refusing.start();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(store.byId(created!.id)!.runs).toBe(0);
    // Advanced from the scheduled instant by the task's own period (5m), so a
    // refused delivery costs one slot of the rhythm and nothing else.
    expect(store.byId(created!.id)!.nextDueAt).toBe(BASE + MIN + 5 * MIN);
  });

  it("skips what the downtime covered instead of running it late", async () => {
    const created = store.add(makeTask({ nextDueAt: BASE - 20 * MIN }));
    const restarted = new ScheduleClock(store, async (task) => {
      injections.push({ task, at: Date.now() });
      return true;
    }, (chatId, _transport, text) => void notices.push({ chatId, text }), { now: () => Date.now() });
    await restarted.start();
    // Four 5-minute fires were missed; none of them run.
    expect(injections).toHaveLength(0);
    expect(notices).toHaveLength(1);
    expect(notices[0]!.text).toContain("skipped 4");
    const row = store.byId(created!.id)!;
    expect(row.nextDueAt! > BASE).toBe(true);
    expect(row.runs).toBe(0);
  });

  it("a missed one-shot is retired, not delivered", async () => {
    const created = store.add(makeTask({ schedule: { kind: "once", at: BASE - HOUR } as Schedule, nextDueAt: BASE - HOUR }));
    const restarted = new ScheduleClock(store, async () => true, (chatId, _t, text) => void notices.push({ chatId, text }), {
      now: () => Date.now()
    });
    await restarted.start();
    expect(store.byId(created!.id)!.done).toBe(true);
    expect(injections).toHaveLength(0);
  });

  it("survives an injection that throws and records why", async () => {
    injectImpl = async () => {
      throw new Error("room is gone");
    };
    const broken = new ScheduleClock(store, injectImpl, (chatId, _t, text) => void notices.push({ chatId, text }), {
      now: () => Date.now()
    });
    const created = store.add(makeTask({ nextDueAt: BASE + MIN }));
    await broken.start();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(store.byId(created!.id)!.lastError).toContain("room is gone");
    expect(store.byId(created!.id)!.runs).toBe(0);
    expect(notices.some((notice) => notice.text.includes("could not start"))).toBe(true);
  });

  it("does not arm a room that reached the cap", () => {
    for (let i = 0; i < MAX_TASKS_PER_ROOM; i++) store.add(makeTask({ name: `task ${i}` }));
    expect(store.add(makeTask({ name: "one too many" }))).toBeUndefined();
    expect(store.countForRoom("!room:server")).toBe(MAX_TASKS_PER_ROOM);
  });

  it("a disabled task never fires until it is enabled again", async () => {
    const task = add({ schedule: { kind: "interval", every: "1m", everyMs: MIN } });
    store.update(task.id, (row) => {
      row.enabled = false;
    });
    clock.resync();
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(injections).toHaveLength(0);
    store.update(task.id, (row) => {
      row.enabled = true;
    });
    clock.trackAdded(task.id);
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injections).toHaveLength(1);
  });

  it("runNow fires without disturbing the schedule", async () => {
    const task = add({ schedule: { kind: "interval", every: "1h", everyMs: HOUR } });
    const ran = await clock.runNow(task.id);
    expect(ran).toBe(true);
    expect(injections).toHaveLength(1);
    expect(store.byId(task.id)!.runs).toBe(1);
    expect(store.byId(task.id)!.done).toBe(false);
    // The schedule itself is untouched: still armed for the hourly instant.
    expect(store.byId(task.id)!.nextDueAt).toBe(BASE + HOUR);
  });

  it("drops a stale in-flight mark rather than wedging a task forever", async () => {
    add({ schedule: { kind: "interval", every: "1m", everyMs: MIN } });
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injections).toHaveLength(1);
    // No agent_end ever arrives (crash, restart, lost event): after an hour the
    // mark has to expire on its own.
    await vi.advanceTimersByTimeAsync(HOUR + MIN);
    expect(injections.length).toBeGreaterThan(1);
  });

  it("drops a stored row whose rule cannot be evaluated, and still arms the rest", async () => {
    // 评审 #387:`isValid` 过去只看 `kind` 是不是一个字符串,于是磁盘上一条
    // `{kind:"cron"}`(没有 `expr`)能活到 `start()`,在那里 `parseCron(undefined)`
    // 抛 TypeError —— `arm()` 在这之后,于是再也没被走到,所有房间的调度一起停。
    const { writeFileSync } = await import("node:fs");
    const broken = {
      ...makeTask({ name: "broken" }),
      id: "badrow",
      createdAt: BASE,
      runs: 0,
      enabled: true,
      done: false,
      schedule: { kind: "cron" } as unknown as Schedule
    };
    const good = { ...makeTask({ name: "good" }), id: "goodrow", createdAt: BASE, runs: 0, enabled: true, done: false, nextDueAt: BASE + MIN };
    writeFileSync(file, JSON.stringify([broken, good]), "utf8");
    const fresh = new TaskStore(new JsonStateFile<ScheduledTask[]>(file, []));
    fresh.load();
    expect(fresh.list().map((row) => row.name)).toEqual(["good"]);

    // And the clock that reads it still arms: the bad row is gone before `start()`,
    // not merely survived inside it.
    const freshClock = new ScheduleClock(
      fresh,
      async (task) => {
        injections.push({ task, at: Date.now() });
        return true;
      },
      () => {},
      { now: () => Date.now() }
    );
    await freshClock.start();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injections.map((entry) => entry.task.name)).toEqual(["good"]);
    expect(fresh.byId("goodrow")!.runs).toBe(1);
  });

  it("drops every rule shape the clock cannot read, not only a missing expr", async () => {
    // Each of these used to be "a string kind is a rule": the gap moved from load()
    // to the first `nextFire`, which is where a throw is expensive.
    const rows = [
      { id: "a", schedule: { kind: "cron" } },
      { id: "b", schedule: { kind: "cron", expr: "not a cron" } },
      { id: "c", schedule: { kind: "interval", every: "5m", everyMs: 0 } },
      { id: "d", schedule: { kind: "interval", every: "5m" } },
      { id: "e", schedule: { kind: "once", at: "next tuesday" } },
      { id: "f", schedule: { kind: "whenever" } }
    ];
    const { writeFileSync } = await import("node:fs");
    const stored = rows.map((row) => ({
      ...makeTask({ name: row.id }),
      id: row.id,
      createdAt: BASE,
      runs: 0,
      enabled: true,
      done: false,
      nextDueAt: BASE + MIN,
      schedule: row.schedule
    }));
    writeFileSync(file, JSON.stringify(stored), "utf8");
    const fresh = new TaskStore(new JsonStateFile<ScheduledTask[]>(file, []));
    fresh.load();
    expect(fresh.list()).toEqual([]);
  });

  it("refuses a fire that re-enters its own task instead of recursing", async () => {
    // 评审 #387:`inFlight` 要等注入返回才落下,而注入的文本会再走一遍 slash 链路
    // (`/schedule run <序号>`),于是 a→run b→run a 无限递归,每一层还先喊一声
    // 「⏰ 已触发」。`firing` 把注入本身圈住:同一个任务在自己的注入还开着时
    // 再进来就被拒,递归停在第一层回路上,而不是停在栈溢出前。
    const calls: string[] = [];
    const a = store.add(makeTask({ name: "a", command: "/schedule run b", nextDueAt: BASE + MIN }))!;
    const b = store.add(makeTask({ name: "b", chatId: "!other:server", command: "/schedule run a", nextDueAt: undefined }))!;
    const looping = new ScheduleClock(
      store,
      async (task) => {
        calls.push(task.name);
        // What the injected text does on its way back into the clock.
        if (task.name === "a") await looping.runNow(b.id);
        if (task.name === "b") await looping.runNow(a.id);
        return true;
      },
      (chatId, _transport, text) => void notices.push({ chatId, text }),
      { now: () => Date.now() }
    );
    await looping.start();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(calls).toEqual(["a", "b"]);
    expect(store.byId(a.id)!.runs).toBe(1);
    expect(store.byId(b.id)!.runs).toBe(1);
  });

  it("persists the delivery's own reason, not the authorization line", async () => {
    // 评审 #387:发送失败曾被写成「创建者在该房间未受信任」—— 一边是去查子进程,
    // 一边是去查权限,`/schedule show` 指错方向比不指更糟。
    const created = store.add(makeTask({ nextDueAt: BASE + MIN }))!;
    const broken = new ScheduleClock(store, async () => ({ accepted: false, reason: "the send to pi failed (stage prompt)" }), () => {}, {
      now: () => Date.now()
    });
    await broken.start();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    const row = store.byId(created!.id)!;
    expect(row.lastError).toBe("the send to pi failed (stage prompt)");
    expect(row.lastError).not.toContain("authorized");
    expect(row.runs).toBe(0);
    expect(row.done).toBe(false);
  });

  it("reads a corrupt store as empty instead of failing startup", async () => {
    const { writeFileSync } = await import("node:fs");
    writeFileSync(file, "{ not json");
    const fresh = new TaskStore(new JsonStateFile<ScheduledTask[]>(file, []));
    fresh.load();
    expect(fresh.list()).toEqual([]);
  });
});
