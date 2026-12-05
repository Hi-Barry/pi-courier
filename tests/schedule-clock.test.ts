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
import { FAIL_QUARANTINE_MS, ScheduleClock, STUCK_RUN_MS } from "../src/schedule/schedule-clock";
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

  it("arms a new task at its next fire and persists it", async () => {
    const task = add();
    expect(task.nextDueAt).toBe(BASE + 5 * MIN);
    // The number survived the write, so a restart re-arms the same instant. Awaited:
    // an assertion inside a floating `.then` says nothing at all when it fails.
    const reloaded = await reload();
    expect(reloaded.byId(task.id)?.nextDueAt).toBe(BASE + 5 * MIN);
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

  it("writes off a fire whose injection never settles instead of wedging the clock", async () => {
    // 评审 #387:注入这一半也得有「过期」这道保险。让注入永不 settle(pi 子进程在
    // 接单与运行之间被 kill 就是这种形状)—— 注入是被整轮 tick await 的,不设界
    // 就不止这一条任务安静,是所有房间所有任务都安静。过了窗口:这一记作废(不
    // 记账、原定时间不动、写下行说明原因),迟到的回答被丢掉,不会被跑第二遍。
    const task = store.add(makeTask({ nextDueAt: BASE + MIN }))!;
    let releaseLate: (() => void) | undefined;
    const wedged = new ScheduleClock(
      store,
      () =>
        new Promise<boolean>((resolve) => {
          releaseLate = () => resolve(true);
        }),
      () => {},
      { now: () => Date.now() }
    );
    await wedged.start();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    // 它自己那一轮还开着:拒绝是对的,这是护栏在做事。
    expect(wedged.declinesRun(task!.id)).toBe("firing");
    expect(await wedged.runNow(task!.id)).toBe(false);

    await vi.advanceTimersByTimeAsync(STUCK_RUN_MS + 1);
    const row = store.byId(task!.id)!;
    expect(row.runs).toBe(0); // 不记账:这一记到底跑没跑,没人知道
    expect(row.lastError).toContain("never came back");
    // 和「管道拒了这次触发」一样:不记账,但把这一次发生让过去,免得每一轮都
    // 重新选中同一条正在卡死的行。
    expect(row.nextDueAt).toBeGreaterThan(BASE + MIN!);
    releaseLate?.();
    await wedged.stop();
  });

  it("gives up on a due task that throws instead of selecting it forever", async () => {
    // 评审 #387:`for (;;)` 只在 `handleDue` 正常返回时才向前推进,而它抛在
    // `advance` 之前的那条路(投递自己出问题)没有推进任何东西 —— 少一道护栏,
    // 这一轮就永远选同一行。已知路径已被 `deliverOnce` 吞掉注入异常堵住,所以这里
    // 直接把 `handleDue` 打成会抛,测护栏本身:抛一次就放手,别的任务照跑。
    const boom = store.add(makeTask({ nextDueAt: BASE + MIN }))!;
    const other = store.add(makeTask({ name: "also due", command: "other", nextDueAt: BASE + MIN }))!;
    const sick = new ScheduleClock(store, async () => true, () => {}, { now: () => Date.now() });
    const guts = sick as unknown as { handleDue: (task: ScheduledTask, now: number) => Promise<void> };
    const healthy = guts.handleDue.bind(sick);
    guts.handleDue = async (task: ScheduledTask, at: number) => {
      if (task.id === boom!.id) throw new Error("boom");
      return await healthy(task, at);
    };
    await sick.start();
    await vi.advanceTimersByTimeAsync(MIN + 10);
    expect(store.byId(boom!.id)!.runs).toBe(0);
    expect(store.byId(other!.id)!.runs).toBe(1);
    await sick.stop();
  });

  it("keeps a row that keeps throwing set aside across ticks, then lets it back in", async () => {
    // 评审 #387 第五轮:`failed` 曾是 `tick()` 里的局部集合 —— 抛错的行留在过去,
    // `arm()` 取最早到期并用 `Math.max(0, next - now)` 上弦,于是下一轮 tick 以
    // 0ms 选中同一行、再抛、再 0ms:整座时钟围着一行坏记录空转。上一轮那条
    // 测试只推进 `MIN + 10`,只看得见一个 tick,看不出这件事。
    const boom = store.add(makeTask({ nextDueAt: BASE + MIN }))!;
    const steady = store.add(
      makeTask({ name: "steady", command: "steady", nextDueAt: BASE + MIN, schedule: { kind: "interval", every: "1m", everyMs: MIN } })
    )!;
    let attempts = 0;
    let broken = true;
    const sick = new ScheduleClock(store, async () => true, () => {}, { now: () => Date.now() });
    const guts = sick as unknown as { handleDue: (task: ScheduledTask, at: number) => Promise<void> };
    const healthy = guts.handleDue.bind(sick);
    guts.handleDue = async (task: ScheduledTask, at: number) => {
      if (task.id === boom!.id) {
        attempts++;
        if (broken) throw new Error("boom");
      }
      return await healthy(task, at);
    };
    await sick.start();

    // 好几个 tick 之后仍然只有一次:隔离是实例级的,不随 tick 遗忘。
    await vi.advanceTimersByTimeAsync(MIN + 10);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(5 * MIN);
    expect(attempts).toBe(1);
    // 而别的任务照被服务:被隔离的是一行,不是整座时钟。(不比 `runs`:注入没有
    // agent_end,不叠加规则本来就会跳过后面的触发 —— 这里要看的正是调度本身。)
    expect(store.byId(steady.id)!.runs).toBe(1);
    expect(store.byId(steady.id)!.nextDueAt!).toBeGreaterThan(BASE + 5 * MIN);

    // 窗口过去后它自己回来 —— 抛错可能是瞬时的(一次写盘、一次网络抖动)。
    broken = false;
    await vi.advanceTimersByTimeAsync(FAIL_QUARANTINE_MS + MIN);
    expect(attempts).toBeGreaterThanOrEqual(2);
    expect(store.byId(boom!.id)!.runs).toBe(1);
    await sick.stop();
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
