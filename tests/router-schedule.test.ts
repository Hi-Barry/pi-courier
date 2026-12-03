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
import { fireScheduledTask } from "../src/schedule/schedule-fire";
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
  let logs: string[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    dir = mkdtempSync(join(tmpdir(), "pi-courier-schedule-router-"));
    replies = [];
    injected = [];
    logs = [];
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
      (task) =>
        fireScheduledTask(task, {
          // Same shape as the bridge's real injection: the command travels the
          // inbound path, so a fire looks like its creator typing it, and the
          // verdict — including *why* it was not delivered — is the shared
          // mapping, not a copy of it made for the test.
          handleIncoming: (msg) => router.handleIncoming(msg),
          messageFor: async (row) => {
            injected.push(row);
            return makeMsg({ text: row.command, userId: row.userId, username: row.username, wasMentioned: true, origin: "schedule" });
          },
          log: (line) => logs.push(line)
        }),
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

  it("a fire whose command the bridge runs itself is charged and leaves nothing in flight", async () => {
    // 评审 #387:`/schedule list` 这类命令被 slashCommands 阶段接走,过去既不记运行,
    // 又落盘「创建者未受信任」—— 命令类周期任务因此永远 runs=0,`times:1` 也每次
    // 照常触发。房间拿到了效果,这一轮就该记;而没有 agent 回合,就不该留下一个
    // 谁来清的 in-flight 标记。
    const task = seed({ command: "/schedule list", nextDueAt: BASE + MIN, schedule: { kind: "interval", every: "1m", everyMs: MIN } });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    await vi.advanceTimersByTimeAsync(1);
    let row = store.byId(task.id)!;
    expect(row.runs).toBe(1);
    expect(row.lastError).toBeUndefined();
    // 桥自己答的,pi 一次也没见过这条命令:一条触发通知 + 一条命令回话。
    expect(prompt).not.toHaveBeenCalled();
    expect(replies.length).toBe(2);

    // 第二次还能跑 —— 记账没有留下一个没人清理的运行中标记。
    await vi.advanceTimersByTimeAsync(MIN + 1);
    await vi.advanceTimersByTimeAsync(1);
    row = store.byId(task.id)!;
    expect(row.runs).toBe(2);
    expect(row.lastError).toBeUndefined();
  });

  it("does not announce a run that did not start", async () => {
    // 评审 #387:`runNow` 回 false 时过去照样回「已立即运行」。
    const task = seed();
    expect(await clock.runNow(task.id)).toBe(true);
    replies.length = 0;
    await router.handleIncoming(makeMsg({ text: `/schedule run ${task.id}` }));
    expect(lastReply()).toContain("已经在运行中");
    expect(lastReply()).not.toContain("已立即运行");
  });

  it("a fire its room will not authorize charges no run and stays armed", async () => {
    // 真机回归(2026-12-02, lab):注入曾恒报成功,于是一个本房间不认的创建者
    // 把触发一次次烧完,任务显示已完成而房间里一句也没出现过。
    const task = seed({ userId: "matrix:@stranger:server", username: "stranger", nextDueAt: BASE + MIN });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    // 被拒的那次要等入站链路自己走完(挑战流程里还有 await),再让时钟走 1ms
    // 才看得到它落盘的结果 —— 否则断言读到的是半程状态。
    await vi.advanceTimersByTimeAsync(1);
    expect(prompt).not.toHaveBeenCalled();
    const row = store.byId(task.id)!;
    expect(row.runs).toBe(0);
    expect(row.done).toBe(false);
    // 落盘的必须是那句「本房间管道拒绝了这次触发」:这是唯一一种该指向权限的原因。
    expect(row.lastError).toContain("该房间的管道拒绝了这次触发");
    // Still armed: the next occurrence can work once the room trusts its creator.
    expect(row.nextDueAt).toBe(BASE + MIN + HOUR);
  });

  it("a fire whose send to pi fails charges no run and stays armed", async () => {
    // 评审 #387 P1：prompt 阶段傅了向房间发「❌ 无法发送给 pi」后仍返回「本条
    // 我处理了」，注入侧把它当成送达：runs=1、times=1 的立即 done，还附一句
    // 「已跑完」。房间收到的是失败回执，那一次运行根本没发生过。
    // The send failing is the one thing the pipeline may not report as delivered.
    prompt.mockRejectedValueOnce(new Error("child died"));
    const task = seed({ nextDueAt: BASE + MIN, times: 1 });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(prompt).toHaveBeenCalledWith("summarise the CI failures");
    const row = store.byId(task.id)!;
    expect(row.runs).toBe(0);
    expect(row.done).toBe(false);
    // `/schedule show` 里要写的是发送失败,不是权限 —— 两者要看的地方相反。
    expect(row.lastError).toContain("发给 pi 失败");
    expect(row.lastError).toContain("prompt");
    expect(row.lastError).not.toContain("未受信任");
    expect(logs.some((line) => line.includes('failed to send to pi in stage "prompt"'))).toBe(true);
    // The room was told once, with the failure — and never with a completion.
    expect(replies.some((reply) => reply.text.includes("无法发送给 pi"))).toBe(true);
    expect(replies.some((reply) => reply.text.includes("已跑完"))).toBe(false);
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
