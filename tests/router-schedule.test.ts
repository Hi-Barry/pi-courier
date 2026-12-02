/**
 * Scheduled tasks through the router (spec #401 T06): the `/schedule` command
 * family over the room-bound view, and the fire path — a task's command must
 * reach the room's own pi session as if its creator had typed it, with the notice
 * line in front of it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { MessageRouter } from "../src/rpc/message-router";
import type { PiRpc } from "../src/rpc/pi-rpc";
import { ScheduleClock } from "../src/schedule/schedule-clock";
import { TaskStore, type ScheduledTask } from "../src/schedule/task-store";
import { JsonStateFile } from "../src/state/json-file";
import { makeMsg, makeRouterFixture } from "./helpers";

const BASE = new Date(2026, 11, 2, 8, 0, 0, 0).getTime();
const MIN = 60_000;
const HOUR = 3_600_000;

describe("/schedule and scheduled fires (spec #401)", () => {
  let dir: string;
  let store: TaskStore;
  let clock: ScheduleClock;
  let router: MessageRouter;
  let replies: Array<{ chatId: string; transport: string; text: string }>;
  let prompt: ReturnType<typeof vi.fn>;
  let injected: ScheduledTask[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    dir = mkdtempSync(join(tmpdir(), "pi-courier-schedule-router-"));
    replies = [];
    injected = [];
    prompt = vi.fn().mockResolvedValue(undefined);

    const rpc = {
      prompt,
      getState: vi.fn().mockResolvedValue({ isStreaming: false, model: { id: "m" }, pendingMessageCount: 0 }),
      label: undefined,
      onEvent: vi.fn()
    } as unknown as PiRpc;
    const sendReply = async (chatId: string, transport: string, text: string) => {
      replies.push({ chatId, transport, text });
    };
    store = new TaskStore(new JsonStateFile<ScheduledTask[]>(join(dir, "schedule.json"), []));
    store.load();
    clock = new ScheduleClock(
      store,
      async (task) => {
        injected.push(task);
        // Same shape as the bridge's real injection: the command travels the
        // inbound path, so a fire looks like its creator typing it.
        await router.handleIncoming(
          makeMsg({ text: task.command, userId: task.userId, username: task.username, wasMentioned: true, origin: "schedule" })
        );
        return true;
      },
      (chatId, transport, text) => sendReply(chatId, transport, text),
      { now: () => Date.now() }
    );
    router = makeRouterFixture({ rpc, sendReply, extra: { schedules: { store, clock } } }).router;
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  const lastReply = () => replies.at(-1)!.text;

  /** Seed one task the way the inbox would. */
  const seed = (overrides: Partial<ScheduledTask> = {}): ScheduledTask => {
    const created = store.add({
      name: "build check",
      chatId: "!dm:server",
      transport: "matrix",
      userId: "matrix:@barry:server",
      username: "barry",
      command: "summarise the CI failures",
      schedule: { kind: "interval", every: "1h", everyMs: HOUR },
      times: 0,
      silent: false,
      nextDueAt: BASE + HOUR
    })!;
    if (Object.keys(overrides).length > 0) store.update(created.id, (row) => Object.assign(row, overrides));
    return store.byId(created.id)!;
  };

  it("lists this room's tasks and nothing else's", async () => {
    seed();
    store.add({
      name: "elsewhere",
      chatId: "!other:server",
      transport: "matrix",
      userId: "matrix:@other:server",
      username: "other",
      command: "not mine",
      schedule: { kind: "interval", every: "1h", everyMs: HOUR },
      times: 0,
      silent: false,
      nextDueAt: BASE + HOUR
    });
    await router.handleIncoming(makeMsg({ text: "/schedule list" }));
    expect(lastReply()).toContain("build check");
    expect(lastReply()).not.toContain("not mine");
    expect(lastReply()).toContain("every 1h");
  });

  it("says so when the room has none", async () => {
    await router.handleIncoming(makeMsg({ text: "/schedule list" }));
    expect(lastReply()).toContain("没有定时任务");
  });

  it("shows one task with its prompt", async () => {
    const task = seed();
    await router.handleIncoming(makeMsg({ text: `/schedule show ${task.id}` }));
    expect(lastReply()).toContain(task.id);
    expect(lastReply()).toContain("summarise the CI failures");
  });

  it("toggles silent, disables, enables and removes by number", async () => {
    seed();
    await router.handleIncoming(makeMsg({ text: "/schedule silent 1" }));
    expect(lastReply()).toContain("已静默");
    await router.handleIncoming(makeMsg({ text: "/schedule off 1" }));
    expect(lastReply()).toContain("已停用");
    await router.handleIncoming(makeMsg({ text: "/schedule on 1" }));
    expect(lastReply()).toContain("已启用");
    await router.handleIncoming(makeMsg({ text: "/schedule rm 1" }));
    expect(lastReply()).toContain("已删除定时任务");
    expect(store.list()).toHaveLength(0);
  });

  it("answers an unknown target and an unknown verb usefully", async () => {
    await router.handleIncoming(makeMsg({ text: "/schedule rm 7" }));
    expect(lastReply()).toContain("没有这个序号");
    await router.handleIncoming(makeMsg({ text: "/schedule wat" }));
    expect(lastReply()).toContain("用法");
  });

  it("fires into the room's session as its creator, with the notice first", async () => {
    const task = seed({ nextDueAt: BASE + MIN });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injected).toHaveLength(1);
    // Notice line first, then the agent's own prompt reaching pi.
    expect(replies[0]!.text).toContain("定时任务");
    expect(replies[0]!.text).toContain(task.id);
    expect(prompt).toHaveBeenCalledWith("summarise the CI failures");
    expect(store.byId(task.id)!.runs).toBe(1);
  });

  it("a silent task fires without the notice line", async () => {
    seed({ nextDueAt: BASE + MIN, silent: true });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injected).toHaveLength(1);
    expect(replies.some((reply) => reply.text.includes("定时任务"))).toBe(false);
    expect(prompt).toHaveBeenCalledWith("summarise the CI failures");
  });

  it("run fires once now and leaves the schedule armed", async () => {
    const task = seed();
    await router.handleIncoming(makeMsg({ text: `/schedule run ${task.id}` }));
    await vi.advanceTimersByTimeAsync(1);
    expect(injected).toHaveLength(1);
    expect(store.byId(task.id)!.nextDueAt).toBe(BASE + HOUR);
    expect(lastReply()).toContain("已立即运行");
  });

  it("a task with no room view never fires once its room is gone", async () => {
    const task = seed({ nextDueAt: BASE + MIN });
    store.purgeRoom("!dm:server");
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    expect(injected).toHaveLength(0);
    expect(store.list()).toHaveLength(0);
  });
});
