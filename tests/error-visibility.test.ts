import { describe, expect, it, vi } from "vitest";
import { ConfigStore } from "../src/config";
import { buildTurnReply } from "../src/rpc/message-router";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { PiRpc } from "../src/rpc/pi-rpc";
import type { ProjectManager } from "../src/rpc/project-manager";
import { makeMemoryStore, makeMsg, makeProjectManagerStub, makeRouterFixture } from "./helpers";

/**
 * Error visibility (issue #52, spec #51 票1): failed turns and auto-retry
 * progress must reach the bound room instead of disappearing silently, while
 * aborted turns (/stop) must never look like errors. Fixture construction
 * runs through the shared router factory (real ChallengeAuth + mock PiRpc +
 * a replies collector). managementRooms is pre-seeded so the management-room
 * adoption path never runs — these tests go through store.update() nowhere,
 * hence never touch the real ~/.pi config.
 */

/** Assistant-shaped message with the stop-reason fields pi actually sends. */
function assistantMessage(
  opts: { text?: string; stopReason?: string; errorMessage?: string; thinkingOnly?: boolean; toolOnly?: boolean } = {}
): AssistantMessage {
  const content: Array<{
    type: string;
    text?: string;
    thinking?: string;
    name?: string;
    arguments?: Record<string, unknown>;
    id?: string;
  }> = [];
  if (opts.text !== undefined) content.push({ type: "text", text: opts.text });
  // The shape a real model produces when it reasons and never writes: a thinking
  // block and nothing else.
  if (opts.thinkingOnly) content.push({ type: "thinking", thinking: "I will summarise the findings now." });
  if (opts.toolOnly) content.push({ type: "toolCall", name: "bash", arguments: { command: "ls" }, id: "t1" });
  return {
    role: "assistant",
    content,
    stopReason: opts.stopReason,
    errorMessage: opts.errorMessage,
  } as unknown as AssistantMessage;
}

function makeFixtures(opts: { projectRoom?: boolean; notifyEmptyTurn?: boolean } = {}) {
  const replies: Array<{ chatId: string; transport: string; text: string }> = [];
  const rpc = {
    prompt: vi.fn().mockResolvedValue(undefined),
    onEvent: vi.fn(),
  } as unknown as PiRpc;
  const projectManager = makeProjectManagerStub(rpc, {
    isProjectRoom: vi.fn().mockReturnValue(opts.projectRoom ?? false),
    isMultiProject: true,
  });
  // Pre-seeded managementRooms keep adoption (and its store.update disk write) off.
  const { router } = makeRouterFixture({
    rpc,
    projectManager,
    // 内存 store(不落盘):即便将来这条路径触发 update,也绝不写真实配置
    // (issue #383 的同类漏缝;当前用例本身不走 update)。
    store: makeMemoryStore(ConfigStore, {
      managementRooms: ["!dm:server"],
      projects: {},
      multiProject: true,
      ...(opts.notifyEmptyTurn === undefined ? {} : { notifyEmptyTurn: opts.notifyEmptyTurn }),
    }),
    sendReply: async (chatId: string, transport: string, text: string) => {
      replies.push({ chatId, transport, text });
    },
  });
  return { replies, rpc, projectManager, router };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("buildTurnReply error turns (issue #52)", () => {
  it("an error turn without content produces the failure line (no longer silent)", () => {
    const msg = assistantMessage({ stopReason: "error", errorMessage: "usage limit reached" });
    const line = "❌ 本轮失败: usage limit reached";
    expect(buildTurnReply(msg)).toEqual({ text: line, toolsText: null, fullText: line, pendingTools: false });
  });

  it("an error turn without an upstream message reports 未知错误", () => {
    const msg = assistantMessage({ stopReason: "error" });
    const line = "❌ 本轮失败: 未知错误";
    expect(buildTurnReply(msg)).toEqual({ text: line, toolsText: null, fullText: line, pendingTools: false });
  });

  it("an error turn keeps its partial text and appends the failure line", () => {
    const msg = assistantMessage({ text: "partial answer", stopReason: "error", errorMessage: "rate limited" });
    const turn = buildTurnReply(msg);
    expect(turn.pendingTools).toBe(false);
    expect(turn.text).toContain("partial answer");
    expect(turn.text).toContain("❌ 本轮失败: rate limited");
  });

  it("an aborted turn (no content) still yields null text — never an error notice", () => {
    const msg = assistantMessage({ stopReason: "aborted", errorMessage: "user cancelled" });
    expect(buildTurnReply(msg)).toEqual({ text: null, toolsText: null, fullText: null, pendingTools: false });
  });
});

describe("error visibility routing (issue #52)", () => {
  it("an error turn with no text notifies the bound room and keeps the default binding", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      { type: "turn_end", message: assistantMessage({ stopReason: "error", errorMessage: "usage limit reached" }) },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toMatchObject({ chatId: "!dm:server", transport: "matrix" });
    expect(fx.replies[0].text).toContain("❌ 本轮失败: usage limit reached");

    // 错误轮保留 unpinned 绑定(spec #335):重试回执与恢复后的终答还要回到
    // 原房间,迟到事件不再"无处可去"。
    fx.router.handleEvent({ type: "extension_error", error: "late boom" }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(2);
    expect(fx.replies[1]).toMatchObject({ chatId: "!dm:server" });
    expect(fx.replies[1].text).toContain("late boom");
  });

  // The 11:40 silence: a turn whose last message carried only thinking produced
  // nothing, and the room saw no reply at all — indistinguishable from being ignored.
  it("a content-less turn tells the room instead of staying silent", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent({ type: "turn_end", message: assistantMessage({ thinkingOnly: true }) }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toMatchObject({ chatId: "!dm:server", transport: "matrix" });
    expect(fx.replies[0].text).toContain("本回合没有回答");
  });

  // The spam this notice created: a model emitting thinking-only turns produced
  // one notice per tool call, 25 lines in 3 minutes.
  it("a content-less turn still holding tool calls is mid-loop, not silent", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent({ type: "turn_end", message: assistantMessage({ toolOnly: true }) }, fx.rpc);
    await flush();
    // The tool line is this room's own card and is expected; the point is that the
    // mid-loop turn never produces the empty-turn notice.
    for (const r of fx.replies) expect(r.text).not.toContain("没有回答");
  });

  it("notifyEmptyTurn: false restores the silence", async () => {
    const fx = makeFixtures({ notifyEmptyTurn: false });
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent({ type: "turn_end", message: assistantMessage({ thinkingOnly: true }) }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(0);
  });

    it("an aborted turn stays silent — you stopped it on purpose", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      { type: "turn_end", message: assistantMessage({ stopReason: "aborted", errorMessage: "user cancelled" }) },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(0);
  });

  it("an error turn keeps the binding so the post-retry final answer reaches the room (spec #335)", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    // 429 错误轮:pi 自动重试开始前先到的就是它(上游时序)。
    fx.router.handleEvent(
      { type: "turn_end", message: assistantMessage({ stopReason: "error", errorMessage: "429 too many requests" }) },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0].text).toContain("❌ 本轮失败: 429 too many requests");

    // 重试恢复后的终答:同一进程、没有新的入站消息 —— 绑定必须还在。
    fx.router.handleEvent({ type: "turn_end", message: assistantMessage({ text: "recovered answer" }) }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(2);
    expect(fx.replies[1]).toMatchObject({ chatId: "!dm:server", transport: "matrix" });
    expect(fx.replies[1].text).toContain("recovered answer");
  });

  it("error turn keeps the binding for retry progress and the exhausted receipt (spec #335)", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      { type: "turn_end", message: assistantMessage({ stopReason: "error", errorMessage: "429" }) },
      fx.rpc
    );
    fx.router.handleEvent({ type: "auto_retry_start", attempt: 1, maxAttempts: 15, errorMessage: "429" }, fx.rpc);
    fx.router.handleEvent({ type: "auto_retry_end", success: false, finalError: "429 gone" }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(3);
    // 失败回复带异步状态脚注,与即时回执的出站先后不保证 —— 按内容断言。
    const texts = fx.replies.map((reply) => reply.text);
    expect(texts.some((text) => text.includes("❌ 本轮失败: 429"))).toBe(true);
    expect(texts.some((text) => text.includes("正在重试 1/15"))).toBe(true);
    expect(texts.some((text) => text.includes("❌ 自动重试耗尽: 429 gone"))).toBe(true);
    expect(fx.replies.every((reply) => reply.chatId === "!dm:server")).toBe(true);
  });

  it("a successful turn still releases the default binding — a stray second turn is dropped", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent({ type: "turn_end", message: assistantMessage({ text: "first answer" }) }, fx.rpc);
    await vi.waitFor(() => expect(fx.replies).toHaveLength(1));
    expect(fx.replies[0].text).toContain("first answer");

    // 成功轮释放绑定(回归钉):没有新入站消息的第二个 turn 不再有 target。
    fx.router.handleEvent({ type: "turn_end", message: assistantMessage({ text: "stray answer" }) }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(1);
  });

  it("an error turn with partial text replies once, content plus failure line", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      {
        type: "turn_end",
        message: assistantMessage({ text: "partial answer", stopReason: "error", errorMessage: "rate limited" }),
      },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0].text).toContain("partial answer");
    expect(fx.replies[0].text).toContain("❌ 本轮失败: rate limited");
  });

  it("an aborted turn never produces an error notification", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      { type: "turn_end", message: assistantMessage({ stopReason: "aborted", errorMessage: "user cancelled" }) },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(0);
  });

  it("auto_retry_start notifies the room with n/N and the failure summary", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      { type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "429 too many requests" },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toMatchObject({ chatId: "!dm:server" });
    expect(fx.replies[0].text).toContain("⚠️ 调用失败,正在重试 1/3: 429 too many requests");
  });

  it("auto_retry_start truncates a long upstream error", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    const long = "x".repeat(600);
    fx.router.handleEvent({ type: "auto_retry_start", attempt: 2, maxAttempts: 3, errorMessage: long }, fx.rpc);
    await flush();
    expect(fx.replies[0].text).toContain("正在重试 2/3");
    expect(fx.replies[0].text.length).toBeLessThan(300);
    expect(fx.replies[0].text.endsWith("…")).toBe(true);
  });

  it("auto_retry_start without a bound room is a silent no-op (no crash)", async () => {
    const fx = makeFixtures();
    fx.router.handleEvent({ type: "auto_retry_start", attempt: 1, maxAttempts: 3, errorMessage: "boom" }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(0);
  });

  it("auto_retry_end failure notifies with the final error", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent(
      { type: "auto_retry_end", success: false, finalError: "provider unreachable" },
      fx.rpc
    );
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0].text).toContain("❌ 自动重试耗尽: provider unreachable");
  });

  it("a successful retry notifies nothing", async () => {
    const fx = makeFixtures();
    await fx.router.handleIncoming(makeMsg({ text: "do work" }));

    fx.router.handleEvent({ type: "auto_retry_end", success: true }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(0);
  });

  it("retry notifications follow the project room's pinned binding", async () => {
    const fx = makeFixtures({ projectRoom: true });
    await fx.router.handleIncoming(makeMsg({ chatId: "!proj:server", text: "do work" }));

    fx.router.handleEvent({ type: "auto_retry_start", attempt: 3, maxAttempts: 5, errorMessage: "timeout" }, fx.rpc);
    fx.router.handleEvent({ type: "auto_retry_end", success: false, finalError: "gone for good" }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(2);
    expect(fx.replies[0]).toMatchObject({ chatId: "!proj:server" });
    expect(fx.replies[0].text).toContain("正在重试 3/5");
    expect(fx.replies[1]).toMatchObject({ chatId: "!proj:server" });
    expect(fx.replies[1].text).toContain("❌ 自动重试耗尽: gone for good");
  });
});
