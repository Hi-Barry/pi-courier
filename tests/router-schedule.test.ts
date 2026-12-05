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
  const dirs: string[] = [];
  let store: TaskStore;
  let clock: ScheduleClock;
  let router: MessageRouter;
  let rpc: PiRpc;
  let replies: Array<{ chatId: string; transport: string; text: string }>;
  let prompt: ReturnType<typeof vi.fn>;
  let injected: ScheduledTask[];
  let logs: string[];

  /** One bridge: a real router, a real clock, and the real fire mapping between
   *  them. `fixture` reaches the router (trusted list, the /login seams) so a test
   *  can put its creator on the side of a gate that has one. */
  const makeHarness = (fixture: Parameters<typeof makeRouterFixture>[0] = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "pi-courier-schedule-router-"));
    dirs.push(dir);
    replies = [];
    injected = [];
    logs = [];
    prompt = vi.fn().mockResolvedValue(undefined);

    rpc = {
      prompt,
      promptQueued: vi.fn().mockResolvedValue(undefined),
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
    router = makeRouterFixture({ rpc, sendReply, ...fixture, extra: { schedules: { store, clock }, ...fixture.extra } }).router;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    makeHarness();
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const one of dirs.splice(0)) rmSync(one, { recursive: true, force: true });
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

  it("releases a fire's in-flight mark when the room's run ends, so the next occurrence still fires", async () => {
    // Single-project mode is the case the release used to miss: the room's process is
    // never pinned, so the final `turn_end` deletes its binding and `agent_end` arrives
    // with no reply target — the hook never ran, the mark stayed, and every interval
    // under the stuck window was skipped as an overlap until 60 minutes had passed
    // (review #387, round 6).
    makeHarness({ extra: { onRunSettled: (chatId: string) => clock.markRunFinished(chatId) } });
    const task = seed({ schedule: { kind: "interval", every: "5m", everyMs: 5 * MIN }, nextDueAt: BASE + 5 * MIN });
    clock.resync();
    await vi.advanceTimersByTimeAsync(5 * MIN + 1);
    expect(prompt).toHaveBeenCalledTimes(1);
    expect(store.byId(task.id)!.runs).toBe(1);

    // The room's answer, in the order the bridge really sees it.
    router.handleEvent(
      { type: "turn_end", message: { role: "assistant", content: [{ type: "text", text: "done" }], stopReason: "stop" } } as never,
      rpc
    );
    router.handleEvent({ type: "agent_end", willRetry: false } as never, rpc);

    await vi.advanceTimersByTimeAsync(5 * MIN + 1);
    expect(prompt).toHaveBeenCalledTimes(2);
    expect(store.byId(task.id)!.runs).toBe(2);
  });

  it("re-enabling a task paused past its own interval starts from now, without a late run", async () => {
    const task = seed({ schedule: { kind: "interval", every: "1h", everyMs: HOUR }, nextDueAt: BASE + HOUR });
    clock.resync();
    await router.handleIncoming(makeMsg({ text: "/schedule off 1" }));
    await vi.advanceTimersByTimeAsync(3 * HOUR);

    await router.handleIncoming(makeMsg({ text: "/schedule on 1" }));
    await vi.advanceTimersByTimeAsync(MIN);

    // Missed fires are skipped, never delivered late (spec #401): the row restarts on
    // its own rhythm from this minute, instead of running the fire it slept through.
    expect(prompt).not.toHaveBeenCalled();
    expect(store.byId(task.id)!.nextDueAt!).toBeGreaterThan(BASE + 3 * HOUR);
  });

  it("names the served room only when the message actually starts a turn", async () => {
    // The marker is how a `schedule_task` issued mid-turn finds its room. A message
    // the bridge answers by itself, or stops at a gate, used to retitle it on
    // arrival; a command-plane turn (`/queue`) used to be missed entirely
    // (review #387, rounds 6-7).
    const served: string[] = [];
    makeHarness({ extra: { onRoomServed: (msg) => served.push(msg.chatId) } });
    await router.handleIncoming(makeMsg({ text: "/schedule list" }));
    expect(served).toEqual([]);
    await router.handleIncoming(makeMsg({ text: "/queue summarise the CI failures" }));
    expect(served).toEqual(["!dm:server"]);
    await router.handleIncoming(makeMsg({ text: "summarise the CI failures" }));
    expect(served).toEqual(["!dm:server", "!dm:server"]);
  });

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

  it("a fire whose command the bridge refused charges no run and says it was refused", async () => {
    // 评审 #387 第五轮:`executes` 是阶段级标记,命令面里的拒绝/用法回执一度被
    // 当成「桥执行了命令」记账 —— `/bash`(未带命令)只换来一句用法行,却烧掉
    // 一次运行:`times: 1` 的任务在一次「用法不对」之后静默退休,`/schedule show`
    // 里连拒绝的原因都查不到。
    const task = seed({ command: "/bash", times: 1, nextDueAt: BASE + MIN, schedule: { kind: "interval", every: "1m", everyMs: MIN } });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    await vi.advanceTimersByTimeAsync(1);
    const row = store.byId(task.id)!;
    expect(prompt).not.toHaveBeenCalled();
    expect(row.runs).toBe(0);
    expect(row.done).toBe(false);
    // 不是「创建者未受信任」,也不是「阶段抢走了触发」:那两句会把人带去查名单。
    expect(row.lastError).toContain("命令在执行前就被拒绝");
    expect(row.lastError).toContain("slashCommands");
    expect(row.lastError).not.toContain("未受信任");
    // 房间收到的是用法行,不是「跑完了」。
    expect(replies.some((reply) => reply.text.includes("/bash <shell 命令>"))).toBe(true);
    expect(replies.some((reply) => reply.text.includes("已跑完"))).toBe(false);
    expect(logs.some((line) => line.includes('was refused by stage "slashCommands"'))).toBe(true);
  });

  it("a /login the bridge ran is charged; a /login it refused is not", async () => {
    // 评审 #387 第五轮:`login` 阶段连 `executes` 都没标,跑成的 `/login` 因此
    // 落到「什体都没跑」那行;而 `handleLoginFamily` 对 forbidden / roomRestricted /
    // 用法回绝也一样回 true —— 两者在判决上长得分不开。现在分成两边:跑成的记
    // 一轮(房间拿到了效果,`times` 要管住它),被拒的不记,并写下拒绝原因。
    const login = {
      listProviders: vi.fn(async () => {}),
      startLogin: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
      authStatus: vi.fn(async () => {})
    };
    makeHarness({ trusted: ["matrix:@barry:server", "matrix:@rosa:server"], login: login as never });
    const one = (overrides: Partial<ScheduledTask>) =>
      seed({ nextDueAt: BASE + MIN, schedule: { kind: "interval", every: "1m", everyMs: MIN }, ...overrides });

    // 管理员的 `/auth` —— 桥自己跑了这条命令并回了房间。
    const ran = one({ command: "/auth" });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(login.authStatus).toHaveBeenCalledTimes(1);
    expect(store.byId(ran.id)!.runs).toBe(1);
    expect(store.byId(ran.id)!.lastError).toBeUndefined();

    // 同一条命令,换一个受信但非管理员的创建者 —— 房间只收到一句「不行」。
    // 先拆上一座时钟:它的定时器还上着弦,不然第二次推进会把 barry 那条再跑一遍。
    clock.stop();
    makeHarness({ trusted: ["matrix:@barry:server", "matrix:@rosa:server"], login: login as never });
    const refused = one({ command: "/auth", userId: "matrix:@rosa:server", username: "rosa" });
    clock.resync();
    await vi.advanceTimersByTimeAsync(MIN + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(login.authStatus).toHaveBeenCalledTimes(1); // 第二次根本没被执行
    const row = store.byId(refused.id)!;
    expect(row.runs).toBe(0);
    expect(row.done).toBe(false);
    expect(row.lastError).toContain("命令在执行前就被拒绝");
    expect(row.lastError).toContain("login");
  });
});
