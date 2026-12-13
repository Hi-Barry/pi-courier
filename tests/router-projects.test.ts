import { afterEach, describe, expect, it, vi, beforeEach } from "vitest";
import { mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { resolveLayout } from "../src/paths.js";
import { ConfigStore } from "../src/config";
import { ChallengeAuth } from "../src/auth/challenge-auth";
import { handleAdminCommand } from "../src/auth/admin-commands";
import { logger } from "../src/logger";
import { buildTurnReply, createMessageRouter } from "../src/rpc/message-router";
import { clearedQueuesView } from "../src/rpc/command-map";
import { PmctlController } from "../src/rpc/pmctl-controller";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { captureConsole, makeMsg, makeProjectManagerStub, makeRouterFixture } from "./helpers";
import type { PiRpc } from "../src/rpc/pi-rpc";
import type { ProjectManager } from "../src/rpc/project-manager";
import type { RoomOps } from "../src/transports/interface";
import type { ExternalMessage, SendOptions } from "../src/types";

/** Minimal assistant-shaped message for turn_end events. */
function textMessage(text: string): AssistantMessage {
  return { content: [{ type: "text", text }] } as unknown as AssistantMessage;
}

/**
 * Shared fixtures for router tests. Real ChallengeAuth in both suites —
 * the router pipeline's authorization semantics (trusted users, challenges,
 * channel modes) are under test. barry = admin + trusted; carol = trusted
 * non-admin; rooms pre-listed in `channels` are enabled.
 */
function makeFixtures(opts: { multiProject?: boolean; managementRoomAdoptionAllowed?: () => boolean; space?: { enabled?: boolean; roomId?: string; invitedUsers?: string[] }; channels?: Record<string, { enabled: boolean; mode: "all" | "mentions" | "trusted-only" }>; hideStatusFooter?: boolean; mentionAsker?: boolean; mentionHandles?: boolean; roomMembers?: string[]; readReceipts?: boolean } = {}) {
  const codeBox: { current: string | null } = { current: null };
  // 已读回执走单独一条缝(spec:read-receipts.md),记在单独一张表里。
  const marks: Array<{ chatId: string; messageId: string }> = [];
  const markRead = async (chatId: string, messageId: string) => {
    marks.push({ chatId, messageId });
  };
  // 点名是出站选项而非正文的一部分,所以这里把它单独记一笔 —— 断言才能
  // 分开钉「正文里有没有 @」和「这一条带不带 m.mentions」。
  const replies: Array<{ chatId: string; transport: string; text: string; mentionUserIds?: string[] }> = [];
  const sendReply = async (chatId: string, transport: string, text: string, sendOpts?: SendOptions) => {
    replies.push({ chatId, transport, text, ...(sendOpts?.mentionUserIds ? { mentionUserIds: sendOpts.mentionUserIds } : {}) });
  };
  const rpc: PiRpc = {
    prompt: vi.fn().mockResolvedValue(undefined),
    promptQueued: vi.fn().mockResolvedValue(undefined),
    abort: vi.fn().mockResolvedValue(undefined),
    waitForIdle: vi.fn().mockResolvedValue(undefined),
    restart: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn().mockResolvedValue({ model: { id: "m" }, isStreaming: false, pendingMessageCount: 0 }),
    getSessionStats: vi.fn().mockResolvedValue({
      contextUsage: { tokens: 123_000, contextWindow: 1_000_000, percent: 12.3 },
    }),
    newSession: vi.fn().mockResolvedValue({ cancelled: false }),
    requireClient: () => rpc,
    onEvent: vi.fn(),
    // 重启钩子的登记缝:测试要能自己点火(restartHooks.once 经此登记)。
    onRestarted: vi.fn().mockReturnValue(() => {}),
    // Small-command batch (issue #56 票5) — defaults overridden per test.
    getLastAssistantText: vi.fn().mockResolvedValue(null),
    cycleModel: vi.fn().mockResolvedValue(null),
    cycleThinkingLevel: vi.fn().mockResolvedValue(null),
    setAutoCompaction: vi.fn().mockResolvedValue(undefined),
    setAutoRetry: vi.fn().mockResolvedValue(undefined),
    switchSession: vi.fn().mockResolvedValue({ cancelled: false }),
    sessionDir: undefined as string | undefined,
    cwd: "/tmp/w",
  } as unknown as PiRpc;
  const projectManager = makeProjectManagerStub(rpc, {
    isMultiProject: opts.multiProject ?? true,
  });
  // 内存 store(不落盘):夹具的 store.update 绝不写真实用户配置;
  // 需要断言落盘的用例(票2/票3)各自用 mocked 路径下的 IsoConfigStore。
  const store = new ConfigStore({
    managementRooms: [],
    projects: {},
    ...(opts.multiProject === false ? {} : { multiProject: true }),
    ...(opts.space ? { space: opts.space } : {}),
    ...(opts.hideStatusFooter ? { hideStatusFooter: true } : {}),
    ...(opts.mentionAsker ? { mentionAsker: true } : {}),
    ...(opts.mentionHandles ? { mentionHandles: true } : {}),
    ...(opts.readReceipts === undefined ? {} : { readReceipts: opts.readReceipts }),
  }, () => {});
  const auth = new ChallengeAuth(
    (code) => {
      codeBox.current = code;
    },
    () => {}
  );
  auth.loadFromConfig({
    trustedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
    adminUserId: "matrix:@barry:server",
    channels: opts.channels ?? {},
  });
  // Router sees message I/O as two functions; room ops as one stubbed capability.
  const sendTyping = vi.fn(
    async (_chatId: string, _transport: string): Promise<void> => {}
  );
  const roomOps = {
    // Aliases reach the bridge whenever Element copies a room link; the fake has
    // to answer like the transport does or the alias tests below assert nothing.
    // A transport method reads `this`, so the fake does too. It used to be a bare
    // arrow, which is why the router passing it unbound — losing the receiver,
    // swallowing the TypeError, storing the alias verbatim — passed CI.
    resolveRoomPrefix: "!",
    resolveRoomId: vi.fn(async function (this: { resolveRoomPrefix: string }, idOrAlias: string) {
      return idOrAlias.startsWith("#") ? `${this.resolveRoomPrefix}group:server` : idOrAlias;
    }),
    createRoom: vi.fn().mockResolvedValue("!newroom:server"),
    createProjectRoom: vi.fn().mockResolvedValue("!newproj:server"),
    createSpace: vi.fn().mockResolvedValue("!space:server"),
    addRoomToSpace: vi.fn().mockResolvedValue(undefined),
    removeRoomFromSpace: vi.fn().mockResolvedValue(undefined),
    inviteUser: vi.fn().mockResolvedValue(undefined),
    setRoomName: vi.fn().mockResolvedValue(undefined),
    getRoomName: vi.fn().mockResolvedValue(null),
    getRoomAvatar: vi.fn().mockResolvedValue(null),
    setRoomAvatar: vi.fn().mockResolvedValue(undefined),
    getProfileAvatarUrl: vi.fn().mockResolvedValue(null),
    setProfileAvatar: vi.fn().mockResolvedValue(undefined),
    uploadMedia: vi.fn().mockResolvedValue("mxc://server/avatar"),
    setUserPowerLevel: vi.fn().mockResolvedValue(undefined),
    getPowerLevels: vi.fn().mockResolvedValue(undefined),
    leaveRoom: vi.fn().mockResolvedValue(undefined),
    getBotUserId: vi.fn().mockReturnValue("@bot:server"),
    // Hand-written handles are matched against who is really in the room, so
    // the fixture decides membership; unset means "the transport cannot say".
    ...(opts.roomMembers
      ? { listRoomMembers: vi.fn(async (): Promise<string[]> => opts.roomMembers!) }
      : {}),
    encryptionAvailable: true,
  };
  const fixture = makeRouterFixture({
    rpc,
    projectManager,
    store,
    auth,
    roomOps: roomOps as unknown as RoomOps,
    sendReply,
    extra: {
      sendTyping,
      markRead,
      ...(opts.managementRoomAdoptionAllowed ? { managementRoomAdoptionAllowed: opts.managementRoomAdoptionAllowed } : {}),
    },
  });
  // 同一批 fake 上开全新 router 实例(管道内状态互不串台),装配单点在工厂。
  const makeRouter = () => createMessageRouter(fixture.deps);
  return {
    codeBox,
    replies,
    marks,
    sendReply,
    sendTyping,
    rpc,
    projectManager,
    auth,
    roomOps,
    store,
    pmctl: fixture.pmctl,
    makeRouter,
  };
}

describe("buildTurnReply", () => {
  const textPart = (text: string) => ({ type: "text", text });
  const toolPart = { type: "toolCall", name: "bash", arguments: {} };

  it("joins text parts into replyable text", () => {
    const msg = { content: [textPart("hello"), textPart("world")] } as unknown as AssistantMessage;
    expect(buildTurnReply(msg)).toEqual({ text: "hello\nworld", toolsText: null, fullText: "hello\nworld", pendingTools: false });
  });

  it("reports pendingTools for tool-call turns", () => {
    const msg = { content: [toolPart] } as unknown as AssistantMessage;
    expect(buildTurnReply(msg, true)).toEqual({ text: null, toolsText: null, fullText: null, pendingTools: true });
  });

  it("splits narration and tool-call summaries into separate outlets (spec #248)", () => {
    const msg = { content: [textPart("ran it"), toolPart] } as unknown as AssistantMessage;
    // 隐藏工具行:toolsText 随之消失,旁白不受影响
    expect(buildTurnReply(msg, true)).toEqual({ text: "ran it", toolsText: null, fullText: "ran it", pendingTools: true });
    // 显示工具行:text 只装旁白,工具行独立出口、互不混装;fullText 供
    // 非聚合派发与 log 预览(拼装契约单一住处)
    const shown = buildTurnReply(msg, false);
    expect(shown.text).toBe("ran it");
    expect(shown.toolsText).toContain("`bash`");
    expect(shown.toolsText).not.toContain("ran it");
    expect(shown.fullText).toBe(`${shown.text}\n\n${shown.toolsText}`);
  });

  it("passes a custom tool-argument limit through to the tool line", () => {
    const msg = {
      content: [{ type: "toolCall", name: "bash", arguments: { command: "z".repeat(80) } }],
    } as unknown as AssistantMessage;
    const shown = buildTurnReply(msg, false, 20);
    // spec #248 新契约:工具行住 toolsText 独立出口,限长在出口内生效
    expect(shown.toolsText).toContain("command=" + "z".repeat(17) + "...");
    expect(shown.toolsText).not.toContain("z".repeat(18));
  });

  it("returns null text for a content-free turn (binding must be kept)", () => {
    const msg = { content: [] } as unknown as AssistantMessage;
    expect(buildTurnReply(msg)).toEqual({ text: null, toolsText: null, fullText: null, pendingTools: false });
  });
});

describe("message-router multi-project routing", () => {
  let rpc: PiRpc;
  let projectManager: ProjectManager;
  let auth: ChallengeAuth;
  let roomOps: Record<string, ReturnType<typeof vi.fn>>;
  let sendTyping: ReturnType<typeof makeFixtures>["sendTyping"];
  let store: ConfigStore;
  let pmctl: PmctlController;
  let replies: Array<{ chatId: string; transport: string; text: string }>;
  let makeRouter: () => ReturnType<typeof createMessageRouter>;

  beforeEach(() => {
    const fx = makeFixtures();
    rpc = fx.rpc;
    projectManager = fx.projectManager;
    auth = fx.auth;
    roomOps = fx.roomOps as unknown as Record<string, ReturnType<typeof vi.fn>>;
    sendTyping = fx.sendTyping;
    store = fx.store;
    pmctl = fx.pmctl;
    replies = fx.replies;
    makeRouter = fx.makeRouter;
  });

  const enableRoom = (chatId: string, mode: "all" | "mentions" | "trusted-only" = "all") => {
    auth.enableChannel(chatId, mode);
  };

  it("routes plain DM messages to the room's rpc via projectManager", async () => {
    const router = makeRouter();
    const msg = makeMsg({ text: "hello pi" });
    await router.handleIncoming(msg);
    expect(projectManager.getRpcForRoom).toHaveBeenCalledWith("!dm:server");
    expect(rpc.prompt).toHaveBeenCalledWith("hello pi");
  });

  it("routes project-room messages to the project rpc (different instance)", async () => {
    const projectRpc = { prompt: vi.fn().mockResolvedValue(undefined) } as unknown as PiRpc;
    (projectManager.getRpcForRoom as ReturnType<typeof vi.fn>).mockReturnValue(projectRpc);
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ chatId: "!proj:server", text: "do work" }));
    expect(rpc.prompt).not.toHaveBeenCalled();
    expect(projectRpc.prompt).toHaveBeenCalledWith("do work");
  });

  it("/newproject creates a room, registers the project and replies", async () => {
    // Management commands require the management-room flag in config.
    store.update({ managementRooms: ["!dm:server"] });
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/newproject myapp /tmp/myapp" }));
    await new Promise((r) => setTimeout(r, 20)); // let fire-and-forget branding settle
    expect(roomOps.createProjectRoom).toHaveBeenCalledWith(expect.stringContaining("myapp("), "@barry:server");
    expect(projectManager.registerProject).toHaveBeenCalledWith("!newproj:server", "/tmp/myapp", "myapp");
    const reply = replies.at(-1)!;
    expect(reply.text).toContain("myapp");
    expect(reply.text).toContain("!newproj:server");
  });

  it("resolves a relative path in /pmctl new against the project root", async () => {
    store.update({ managementRooms: ["!dm:server"], workdir: "/home/you/Projects" });
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/newproject myapp myapp" }));
    await new Promise((r) => setTimeout(r, 20));
    // resolve() 镜像产品的 root+name 解析(POSIX 下即原字面量;win32 会带盘符)。
    expect(projectManager.registerProject).toHaveBeenCalledWith(
      "!newproj:server",
      resolve("/home/you/Projects", "myapp"),
      "myapp"
    );
  });

  it("uses an absolute path as-is in /pmctl new", async () => {
    store.update({ managementRooms: ["!dm:server"], workdir: "/home/you/Projects" });
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/newproject myapp /srv/custom/myapp" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(projectManager.registerProject).toHaveBeenCalledWith(
      "!newproj:server",
      "/srv/custom/myapp",
      "myapp"
    );
  });

  it("defaults the path to <project root>/<name> when omitted", async () => {
    store.update({ managementRooms: ["!dm:server"], workdir: "/home/you/Projects" });
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/pmctl new newapp" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(projectManager.registerProject).toHaveBeenCalledWith(
      "!newproj:server",
      resolve("/home/you/Projects", "newapp"),
      "newapp"
    );
  });

  it("allows /pmctl from a trusted DM even before the branding flag is persisted", async () => {
    // No managementRooms flag in config (first-ever message) — the trusted
    // user's DM must still count as the management room.
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/pmctl new myapp /tmp/myapp" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(projectManager.registerProject).toHaveBeenCalledWith("!newproj:server", "/tmp/myapp", "myapp");
    expect(replies.at(-1)!.text).toContain("创建完成");
  });

  it("rejects /pmctl from a project room", async () => {
    enableRoom("!projroom:server");
    // 票02(spec #299)陌生房闸门:该项目房必须被标记为已映射,否则按陌生群拦截。
    (projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => roomId === "!projroom:server"
    );
    const router = makeRouter();
    await router.handleIncoming(
      makeMsg({ chatId: "!projroom:server", isGroupChat: true, text: "/pmctl list" })
    );
    expect(replies.at(-1)!.text).toContain("仅可在管理房间");
  });

  it("rejects /pmctl from a second room once a management room already exists", async () => {
    store.update({ managementRooms: ["!dm:server"] });
    const router = makeRouter();
    // A different private room is not the management room.
    await router.handleIncoming(
      makeMsg({ chatId: "!alice:server", text: "/pmctl list" })
    );
    expect(replies.at(-1)!.text).toContain("仅可在管理房间");
  });

  it("brands an unnamed DM room on first message (idempotent)", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    // maybeInitManagementRoom runs — let it complete
    await new Promise((r) => setTimeout(r, 20));
    expect(roomOps.setRoomName).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("项目管理")
    );
    expect(replies.some((r) => r.text.includes("项目管理房间"))).toBe(true);
    // The pairing is persisted through the injected store (single write path).
    expect(store.get().managementRooms).toEqual(["!dm:server"]);
  });

  it("space mode: adoption is gated off while the space ensure owns the management room", async () => {
    const fx = makeFixtures({ managementRoomAdoptionAllowed: () => false });
    await fx.makeRouter().handleIncoming(makeMsg({ text: "hi" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(fx.roomOps.setRoomName).not.toHaveBeenCalled();
    expect(fx.store.get().managementRooms).toEqual([]);
    // Gating adoption must not block the message itself.
    expect(fx.rpc.prompt).toHaveBeenCalledWith("hi");
  });

  it("space mode: degraded fallback (gate back on) restores adoption", async () => {
    let allowed = false;
    const fx = makeFixtures({ managementRoomAdoptionAllowed: () => allowed });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(fx.roomOps.setRoomName).not.toHaveBeenCalled();
    // Space ensure failed this run → the legacy DM adoption takes over.
    allowed = true;
    await router.handleIncoming(makeMsg({ text: "hello" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(fx.roomOps.setRoomName).toHaveBeenCalledWith(
      expect.any(String),
      expect.stringContaining("项目管理")
    );
    expect(fx.store.get().managementRooms).toEqual(["!dm:server"]);
  });

  it("does not brand a project room (2-person room with a mapping)", async () => {
    (projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockReturnValue(true);
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ chatId: "!projroom:server", text: "hello" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(roomOps.setRoomName).not.toHaveBeenCalled();
  });

  it("in single-project mode /pmctl reports it is unavailable", async () => {
    (projectManager as { isMultiProject: boolean }).isMultiProject = false;
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/pmctl list" }));
    expect(replies.at(-1)!.text).toContain("单工程模式");
  });

  it("in single-project mode every room uses the default rpc (no branding)", async () => {
    (projectManager as { isMultiProject: boolean }).isMultiProject = false;
    (projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockReturnValue(false);
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hello" }));
    await new Promise((r) => setTimeout(r, 20));
    expect(roomOps.setRoomName).not.toHaveBeenCalled();
    expect(rpc.prompt).toHaveBeenCalledWith("hello");
  });

  it("a trusted user can toggle multi-project mode via /multiproject (restart effect)", async () => {
    (projectManager as { isMultiProject: boolean }).isMultiProject = true;
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/multiproject off" }));
    expect(store.get().multiProject).toBe(false);
    expect(replies.at(-1)!.text).toContain("重启生效");
  });

  it("agent turn_start triggers a typing indicator for the prompting room", async () => {
    const router = makeRouter();
    // A prompt binds the room to the default rpc; the typing follows that binding.
    await router.handleIncoming(makeMsg({ text: "hi" }));
    router.handleEvent({ type: "turn_start" }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(sendTyping).toHaveBeenCalledWith("!dm:server", "matrix", true);
  });

  it("requesterForRoom keeps the turn starter when another user speaks mid-turn", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    router.handleEvent({ type: "turn_start" }, rpc);
    expect(router.requesterForRoom("!dm:server")).toEqual({ userId: "@barry:server", username: "barry" });

    await router.handleIncoming(makeMsg({ text: "interrupt", userId: "@carol:server", username: "carol" }));
    expect(router.requesterForRoom("!dm:server")).toEqual({ userId: "@barry:server", username: "barry" });
  });

  // The heartbeat is a promise that someone is still working. Dropping the
  // timer without the matching typing=false leaves the client holding the
  // indicator up until the server's own TTL expires — and after a restart the
  // session may never speak again.
  it("a restart sends typing=false for the room it was beating for", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    router.handleEvent({ type: "turn_start" }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    (sendTyping as ReturnType<typeof vi.fn>).mockClear();

    // Fire every restart hook the router registered on this process.
    for (const [handler] of (rpc.onRestarted as ReturnType<typeof vi.fn>).mock.calls) {
      if (typeof handler === "function") (handler as () => void)();
    }
    await new Promise((r) => setTimeout(r, 0));
    expect(sendTyping).toHaveBeenCalledWith("!dm:server", "matrix", false);
  });

  it("a project-room prompt cannot misroute a DM reply (per-process bindings)", async () => {
    const projectRpc = { prompt: vi.fn().mockResolvedValue(undefined) } as unknown as PiRpc;
    (projectManager.getRpcForRoom as ReturnType<typeof vi.fn>).mockImplementation(
      async (roomId: string) => (roomId === "!proj:server" ? projectRpc : rpc)
    );
    (projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => roomId === "!proj:server"
    );
    const router = makeRouter();

    // A prompts in the DM, then B prompts in a project room.
    await router.handleIncoming(makeMsg({ text: "hi from A" }));
    await router.handleIncoming(makeMsg({ chatId: "!proj:server", text: "hi from B" }));

    // A's turn completes — its reply MUST go to A despite B's prompt in between.
    // Replies now dispatch asynchronously (status-footer fetch): flush so the
    // reply lands before it is asserted / the next turn is fired.
    router.handleEvent({ type: "turn_end", message: textMessage("reply to A") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    expect(replies.at(-1)).toMatchObject({ chatId: "!dm:server", transport: "matrix", text: expect.stringContaining("reply to A") });

    // B's own turn completes — pinned to the project room.
    router.handleEvent({ type: "turn_end", message: textMessage("reply to B") }, projectRpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies.at(-1)).toMatchObject({ chatId: "!proj:server", text: expect.stringContaining("reply to B") });
  });

  it("a second DM prompt retargets the shared default process (protocol limit, documented)", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi from A" }));
    await router.handleIncoming(
      makeMsg({ chatId: "!carol:server", userId: "@carol:server", username: "carol", text: "hi from carol" })
    );
    // pi's RPC carries no chat concept: one shared process serves both DMs,
    // so the binding follows the most recent prompter. (Per-DM processes
    // would fix this at ~300MB each — deliberately out of scope, spec #3.)
    router.handleEvent({ type: "turn_end", message: textMessage("late reply") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies.at(-1)).toMatchObject({ chatId: "!carol:server", text: expect.stringContaining("late reply") });
  });

  it("a completed conversational turn releases the default binding; project bindings stay pinned", async () => {
    const projectRpc = { prompt: vi.fn().mockResolvedValue(undefined) } as unknown as PiRpc;
    (projectManager.getRpcForRoom as ReturnType<typeof vi.fn>).mockImplementation(
      async (roomId: string) => (roomId === "!proj:server" ? projectRpc : rpc)
    );
    (projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => roomId === "!proj:server"
    );
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    await router.handleIncoming(makeMsg({ chatId: "!proj:server", text: "hello" }));

    router.handleEvent({ type: "turn_end", message: textMessage("done") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0)); // footer fetch is async — let the reply land before counting
    const repliesAfterDm = replies.length;
    // Late default-rpc event: binding released — nothing replies anywhere.
    router.handleEvent({ type: "extension_error", error: "boom" }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies.length).toBe(repliesAfterDm);

    // Project binding survives its own completed turn (pinned parity).
    router.handleEvent({ type: "turn_end", message: textMessage("proj done") }, projectRpc);
    await new Promise((r) => setTimeout(r, 0)); // let the footer-carrying reply land first…
    router.handleEvent({ type: "extension_error", error: "late boom" }, projectRpc);
    await new Promise((r) => setTimeout(r, 0)); // …so at(-1) below stays the extension error
    expect(replies.at(-1)).toMatchObject({ chatId: "!proj:server", text: "⚠️ 扩展错误 (unknown): late boom" });
  });

  it("steering/followUp 队列未清空时不释放默认绑定(折叠消息的回复在后续 turn 才到)", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "task" }));
    // 运行中插话被折叠:queue_update 报告 steering 1 条(2026-10-11 真机:
    // 原任务 turn 完成即释放绑定,折叠消息的回复系统性丢成 no replyTarget)
    router.handleEvent({ type: "queue_update", steering: ["运行中插话"], followUp: [] }, rpc);
    router.handleEvent({ type: "turn_end", message: textMessage("task done") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    // 折叠消息的回复 turn 到达 —— 必须照常送达原聊天
    router.handleEvent({ type: "turn_end", message: textMessage("插话的回复") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0)); // footer fetch async
    expect(replies.at(-1)).toMatchObject({ chatId: "!dm:server", text: expect.stringContaining("插话的回复") });

    // 队列见空后,迟事件保护恢复:下一个完成 turn 释放绑定,迟到事件不再回复
    router.handleEvent({ type: "queue_update", steering: [], followUp: [] }, rpc);
    router.handleEvent({ type: "turn_end", message: textMessage("again") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));
    const afterRelease = replies.length;
    router.handleEvent({ type: "extension_error", error: "late boom" }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies.length).toBe(afterRelease);
  });

  it("命令兜底报错把命令名写进日志(F5 顺手):「谁遭殃」可查", async () => {
    const router = makeRouter();
    const errSpy = vi.spyOn(logger, "error").mockImplementation(() => {});
    try {
      (rpc.requireClient().getState as ReturnType<typeof vi.fn>).mockRejectedValueOnce(new Error("boom-state"));
      await router.handleIncoming(makeMsg({ text: "/status" }));
      const logged = errSpy.mock.calls.map((c) => String(c[0])).join("\n");
      expect(logged).toContain("[/status]");
      expect(logged).toContain("boom-state");
      // 房间回执维持原样(笼统文案不带命令名,不改变用户可见行为)
      expect(replies.at(-1)!.text).toContain("命令执行失败");
    } finally {
      errSpy.mockRestore();
    }
  });

  it("muting agent logging (log level) does not affect reply routing", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    logger.setLogLevel("error"); // all [agent] replay logs go silent
    try {
      router.handleEvent({ type: "turn_end", message: textMessage("still routed") }, rpc);
      await new Promise((r) => setTimeout(r, 0));
      expect(replies.at(-1)).toMatchObject({ chatId: "!dm:server", text: expect.stringContaining("still routed") });
    } finally {
      logger.setLogLevel("info");
    }
  });

  it("final answers carry a status footer; tool-loop intermediates do not", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    // Tool-loop intermediate (pendingTools=true): plain text, never a footer —
    // a 10-step task must not pin 10 status lines into the chat.
    const toolMsg = {
      content: [
        { type: "text", text: "running bash" },
        { type: "toolCall", name: "bash", arguments: {} },
      ],
    } as unknown as AssistantMessage;
    router.handleEvent({ type: "turn_end", message: toolMsg }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(replies.at(-1)!.text).toContain("running bash");
    expect(replies.at(-1)!.text).not.toContain("---");

    // Converged final answer (pendingTools=false): cwd/context/model ride the
    // text after a blank line + --- (renders as <hr> in Matrix).
    router.handleEvent({ type: "turn_end", message: textMessage("all done") }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    const finalText = replies.at(-1)!.text;
    expect(finalText).toContain("all done");
    expect(finalText).toContain("📂 /tmp/w");
    expect(finalText.endsWith("📂 /tmp/w · 📜 12.3%/1.0M · 🤖 m")).toBe(true);
  });

  // /togglefooter 的背板:配置里 hideStatusFooter = true 时,终答不再取数也
  // 不再拼接 —— 与「从未启用脚注」逐字节一致(上方用例钉住开启形状)。
  it("a hidden status footer leaves the final answer plain (hideStatusFooter)", async () => {
    const fx = makeFixtures({ hideStatusFooter: true });
    const hiddenRouter = fx.makeRouter();
    await hiddenRouter.handleIncoming(makeMsg({ text: "hi" }));

    hiddenRouter.handleEvent({ type: "turn_end", message: textMessage("all done") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));

    const finalText = fx.replies.at(-1)!.text;
    expect(finalText).toBe("all done");
    expect(finalText).not.toContain("📂");
    expect(finalText).not.toContain("---");
  });

  // 终答点名(spec #364):开时首片行首是提问者的 MXID,且 m.mentions 只随
  // 那一条 —— 通知按事件计,分片长文因此恰好点一次而不是 N 次。
  it("mentionAsker tags the asker once: MXID and m.mentions on the first chunk only", async () => {
    const fx = makeFixtures({ mentionAsker: true });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    const before = fx.replies.length;
    // 无空白换行的长文 → splitMessage 硬切成两片。
    router.handleEvent({ type: "turn_end", message: textMessage("x".repeat(4500)) }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const chunks = fx.replies.slice(before);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.text.startsWith("@barry:server\n")).toBe(true);
    expect(chunks[0]!.mentionUserIds).toEqual(["@barry:server"]);
    expect(chunks[1]!.text.startsWith("x")).toBe(true);
    expect(chunks[1]!.mentionUserIds).toBeUndefined();
  });

  // The tag belongs to whoever the answer is *for*. `bindings` follows the
  // latest prompter because that is what routing a reply needs, so a message
  // that landed mid-turn used to move the mention to the person who interrupted
  // — the answer then thanked the wrong name in front of the whole room.
  it("mentionAsker keeps the tag on who started the turn, not who interrupted", async () => {
    const fx = makeFixtures({
      multiProject: false,
      mentionAsker: true,
      channels: { "!group:server": { enabled: true, mode: "all" } }
    });
    const router = fx.makeRouter();
    const inGroup = (overrides: Parameters<typeof makeMsg>[0] = {}) =>
      makeMsg({ chatId: "!group:server", isGroupChat: true, ...overrides });

    await router.handleIncoming(inGroup({ text: "what landed yesterday?" }));
    router.handleEvent({ type: "agent_start" }, fx.rpc);
    router.handleEvent({ type: "turn_start" }, fx.rpc);

    // carol cuts in while the turn is still running.
    await router.handleIncoming(inGroup({ userId: "@carol:server", username: "carol", text: "also: and today?" }));

    router.handleEvent({ type: "turn_end", message: textMessage("the answer") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const finalMessage = fx.replies.at(-1)!;
    expect(finalMessage.text.startsWith("@barry:server\n")).toBe(true);
    expect(finalMessage.mentionUserIds).toEqual(["@barry:server"]);
  });

  it("mentionAsker starts a fresh asker with each new agent run", async () => {
    const fx = makeFixtures({
      multiProject: false,
      mentionAsker: true,
      channels: { "!group:server": { enabled: true, mode: "all" } }
    });
    const router = fx.makeRouter();
    const inGroup = (overrides: Parameters<typeof makeMsg>[0] = {}) =>
      makeMsg({ chatId: "!group:server", isGroupChat: true, ...overrides });

    await router.handleIncoming(inGroup({ userId: "@carol:server", username: "carol", text: "first" }));
    router.handleEvent({ type: "agent_start" }, fx.rpc);
    router.handleEvent({ type: "turn_start" }, fx.rpc);
    router.handleEvent({ type: "turn_end", message: textMessage("answer one") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(fx.replies.at(-1)!.mentionUserIds).toEqual(["@carol:server"]);

    await router.handleIncoming(inGroup({ text: "second" }));
    router.handleEvent({ type: "agent_start" }, fx.rpc);
    router.handleEvent({ type: "turn_start" }, fx.rpc);
    router.handleEvent({ type: "turn_end", message: textMessage("answer two") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));
    expect(fx.replies.at(-1)!.mentionUserIds).toEqual(["@barry:server"]);
  });

  // Hand-written handles in the answer join the same first-chunk line
  // (docs/specs/mention-handles.md): asker first, then everyone the room
  // recognises, in one event with one notification list.
  it("mentionTags adds the people the answer names to the first chunk", async () => {
    const fx = makeFixtures({
      mentionAsker: true,
      mentionHandles: true,
      roomMembers: ["@barry:server", "@claude:cluephone.org", "@bot:server"]
    });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "who reviewed it?" }));

    router.handleEvent(
      { type: "turn_end", message: textMessage("claude signed off, see @claude:cluephone.org; @nobody was absent") },
      fx.rpc
    );
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const finalMessage = fx.replies.at(-1)!;
    expect(finalMessage.text.startsWith("@barry:server\n@claude:cluephone.org\n")).toBe(true);
    expect(finalMessage.mentionUserIds).toEqual(["@barry:server", "@claude:cluephone.org"]);
  });

  // The asker alone is the old shape, byte for byte: with the handle feature
  // off nothing is looked up, so a room whose membership cannot be read is
  // indistinguishable from a bridge that never had it.
  it("mentionTags off leaves an answer that names people exactly as it was", async () => {
    const fx = makeFixtures({ mentionAsker: true, hideStatusFooter: true, roomMembers: ["@claude:cluephone.org"] });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    router.handleEvent({ type: "turn_end", message: textMessage("ask @claude:cluephone.org") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));

    const finalMessage = fx.replies.at(-1)!;
    expect(finalMessage.text).toBe("@barry:server\nask @claude:cluephone.org");
    expect(finalMessage.mentionUserIds).toEqual(["@barry:server"]);
  });

  // Handles alone, asker mention off: the asker is not tagged, the person the
  // answer names is, and the bridge never tags itself.
  it("mentionTags works with the asker mention off and skips the bridge", async () => {
    const fx = makeFixtures({ mentionHandles: true, roomMembers: ["@barry:server", "@bot:server"] });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    router.handleEvent({ type: "turn_end", message: textMessage("@bot agrees, and @barry too") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const finalMessage = fx.replies.at(-1)!;
    expect(finalMessage.text.startsWith("@barry:server\n")).toBe(true);
    expect(finalMessage.mentionUserIds).toEqual(["@barry:server"]);
  });

  // 缺省不开:终答逐字节回到点名功能之前(hideStatusFooter 只是把脚注拿掉,
  // 让断言能钉住整个终答;此处钉的是「不递点名选项」)。
  it("a disabled mention leaves both the text and the send options untouched", async () => {
    const fx = makeFixtures({ hideStatusFooter: true });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    router.handleEvent({ type: "turn_end", message: textMessage("all done") }, fx.rpc);
    await new Promise((r) => setTimeout(r, 0));

    const finalMessage = fx.replies.at(-1)!;
    expect(finalMessage.text).toBe("all done");
    expect(finalMessage.mentionUserIds).toBeUndefined();
  });

  // 已读回执(spec:docs/specs/read-receipts.md):授权过了才标 —— 回执说的
  // 是「桥看到了这一条」,被模式门挡下的消息井不读它。
  it("an accepted message is marked read (readReceipts defaults on)", async () => {
    const fx = makeFixtures();
    const router = fx.makeRouter();
    const msg = makeMsg({ text: "hi" });
    await router.handleIncoming(msg);

    expect(fx.marks).toEqual([{ chatId: "!dm:server", messageId: msg.messageId }]);
  });

  it("a mode-blocked group message gets no read receipt", async () => {
    // Any room mode that says "not this sender" serves the point: the message is
    // answered by the gate with a refusal, so nothing was accepted and there is
    // nothing to mark read.
    const fx = makeFixtures({ channels: { "!group:server": { enabled: true, mode: "trusted-only" } } });
    const router = fx.makeRouter();
    await router.handleIncoming(
      makeMsg({
        chatId: "!group:server",
        isGroupChat: true,
        wasMentioned: true,
        userId: "@stranger:server",
        username: "stranger",
        text: "@bot hi",
      })
    );

    expect(fx.marks).toEqual([]);
  });

  it("readReceipts: false never marks anything read", async () => {
    const fx = makeFixtures({ readReceipts: false });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    expect(fx.marks).toEqual([]);
  });

  it("a >4000-char final answer splits and only the last chunk carries the footer", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));

    // No \n / space anywhere → splitMessage hard-cuts at 4000: two chunks.
    const before = replies.length;
    router.handleEvent({ type: "turn_end", message: textMessage("x".repeat(4500)) }, rpc);
    await new Promise((r) => setTimeout(r, 0));
    await new Promise((r) => setTimeout(r, 0));

    const chunks = replies.slice(before);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.text).not.toContain("---");
    expect(chunks[0]!.text).not.toContain("📂");
    expect(chunks[1]!.text.startsWith("x")).toBe(true);
    expect(chunks[1]!.text.endsWith("📂 /tmp/w · 📜 12.3%/1.0M · 🤖 m")).toBe(true);
  });

  it("room-creation failure surfaces the thrown message (no null-branch)", async () => {
    store.update({ managementRooms: ["!dm:server"] });
    roomOps.createProjectRoom.mockRejectedValue(new Error("Matrix 未连接"));
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/pmctl new myapp" }));
    expect(replies.at(-1)!.text).toContain("创建项目失败");
    expect(replies.at(-1)!.text).toContain("Matrix 未连接");
    expect(projectManager.registerProject).not.toHaveBeenCalled();
  });

  it("trusted-user elevation failure warns but the project is still registered (issue #42)", async () => {
    // The fixtures store has no trustedUsers; seed one so the unified
    // elevation path runs — its failure must not fail the project.
    store.update({ managementRooms: ["!dm:server"], auth: { trustedUsers: ["matrix:@barry:server"] } });
    roomOps.setUserPowerLevel.mockRejectedValue(new Error("power level too low"));
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/pmctl new myapp" }));
    expect(projectManager.registerProject).toHaveBeenCalledWith("!newproj:server", expect.any(String), "myapp");
    expect(replies.some((r) => r.text.includes("创建完成"))).toBe(true);
    expect(replies.some((r) => r.text.includes("补权失败"))).toBe(true);
  });

  it("room-rename failure is surfaced while the project rename stands", async () => {
    store.update({ managementRooms: ["!dm:server"] });
    (projectManager.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    roomOps.setRoomName.mockRejectedValue(new Error("没有权限"));
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/pmctl rename myapp newname" }));
    expect(projectManager.renameProject).toHaveBeenCalledWith("!proj:server", "newname");
    expect(replies.at(-1)!.text).toContain("房间改名失败");
    expect(replies.at(-1)!.text).toContain("没有权限");
  });

  it("without roomOps /pmctl reports Matrix-only availability", async () => {
    store.update({ managementRooms: ["!dm:server"] });
    const sendReply = async (chatId: string, transport: string, text: string) => {
      replies.push({ chatId, transport, text });
    };
    const pmctlNoOps = new PmctlController({ projectManager, store });
    const router = createMessageRouter({ projectManager, auth, sendReply, sendTyping, store, pmctl: pmctlNoOps });
    await router.handleIncoming(makeMsg({ text: "/pmctl list" }));
    expect(replies.at(-1)!.text).toContain("仅 Matrix 部署支持");
  });
});

describe("message-router authorization pipeline (real ChallengeAuth)", () => {
  let rpc: PiRpc;
  let auth: ChallengeAuth;
  let replies: Array<{ chatId: string; transport: string; text: string }>;
  let codeBox: { current: string | null };
  let makeRouter: () => ReturnType<typeof createMessageRouter>;
  let roomOps: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(() => {
    const fx = makeFixtures({ multiProject: false });
    rpc = fx.rpc;
    auth = fx.auth;
    replies = fx.replies;
    codeBox = fx.codeBox;
    makeRouter = fx.makeRouter;
    roomOps = fx.roomOps as unknown as Record<string, ReturnType<typeof vi.fn>>;
  });

  const eveMsg = (content: string, overrides: Partial<ExternalMessage> & { text?: string; quoted?: { username: string; excerpt: string } } = {}): ExternalMessage =>
    makeMsg({ userId: "@eve:server", username: "eve", text: content, ...overrides });

  // Element Web swallows `/help` in its composer, so the listing must be
  // reachable by a name the client does not own.
  // Element Web swallows `/help` in its composer, so the listing must be
  // reachable by names the client does not own.
  it.each(["/help", "/commands", "/pi-help"])("%s answers with the command listing", async (name) => {
    const fx = makeFixtures();
    await fx
      .makeRouter()
      .handleIncoming(makeMsg({ chatId: "!dm:server", text: name }));
    const last = fx.replies.at(-1);
    expect(last?.text).toContain("/reload");
    expect(last?.text).toContain("/commands");
    // A listing is not a prompt: the command text must never reach the model.
    expect(fx.rpc.prompt).not.toHaveBeenCalled();
  });

  it("does not treat the listing names as admin commands in a DM", async () => {
    const fx = makeFixtures();
    await fx
      .makeRouter()
      .handleIncoming(makeMsg({ chatId: "!dm:server", text: "/commands" }));
    // Locale-independent: the listing always carries these command names.
    expect(fx.replies.at(-1)?.text).toContain("/reload");
    expect(fx.replies.at(-1)?.text).toContain("/commands");
  });

  // The key written must be the one events carry: an alias key never matches an
  // exact room-id lookup, so enabling by alias used to look like success and do
  // nothing.
  it("DM /enable #alias stores the room id, not the alias", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ chatId: "!dm:server", isGroupChat: false, text: "/enable #alias:server mentions" }));
    expect(roomOps.resolveRoomId).toHaveBeenCalledWith("#alias:server");
    // The room is governed by the id now: a member's mention is served.
    (rpc.prompt as ReturnType<typeof vi.fn>).mockClear();
    await router.handleIncoming(
      makeMsg({ chatId: "!group:server", isGroupChat: true, wasMentioned: true, userId: "@eve:server", username: "eve", text: "@bot hi" })
    );
    expect(rpc.prompt).toHaveBeenCalledWith("@bot hi");
  });

  it("group /enable in an unenabled room works end-to-end (trusted user, mentions mode)", async () => {
    const router = makeRouter();
    const room = "!group:server";
    // Before enabling: members' messages are dropped silently (existing behavior).
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, wasMentioned: true, userId: "@eve:server", username: "eve", text: "@bot hi" })
    );
    expect(rpc.prompt).not.toHaveBeenCalled();

    // Trusted user enables the room from inside it — this ran BEFORE the
    // authorization gate, so the room was never authorized until now.
    await router.handleIncoming(makeMsg({ chatId: room, isGroupChat: true, text: "/enable mentions" }));
    expect(replies.at(-1)!.text).toContain("本房间已启用");
    expect(replies.at(-1)!.text).toContain("mentions");

    // After enabling (mentions mode): a mentioned member is served...
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, wasMentioned: true, userId: "@eve:server", username: "eve", text: "@bot what is up" })
    );
    expect(rpc.prompt).toHaveBeenCalledWith("@bot what is up");
    // ...a non-mention still is not.
    (rpc.prompt as ReturnType<typeof vi.fn>).mockClear();
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, wasMentioned: false, userId: "@eve:server", username: "eve", text: "no mention" })
    );
    expect(rpc.prompt).not.toHaveBeenCalled();
  });

  it("group /enable mentions-trusted: 只接受信成员的点名", async () => {
    const router = makeRouter();
    const room = "!group:server";
    await router.handleIncoming(makeMsg({ chatId: room, isGroupChat: true, text: "/enable mentions-trusted" }));
    expect(replies.at(-1)!.text).toContain("本房间已启用");
    expect(replies.at(-1)!.text).toContain("mentions-trusted");

    // 受信成员 + 点名 → 接活
    await router.handleIncoming(
      makeMsg({
        chatId: room,
        isGroupChat: true,
        wasMentioned: true,
        userId: "@carol:server",
        username: "carol",
        text: "@bot hello",
      })
    );
    expect(rpc.prompt).toHaveBeenCalledWith("@bot hello");
    (rpc.prompt as ReturnType<typeof vi.fn>).mockClear();

    // 受信成员但没点名 → 静默
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, userId: "@carol:server", username: "carol", text: "no mention" })
    );
    expect(rpc.prompt).not.toHaveBeenCalled();

    // 陌生成员点名 → 静默
    await router.handleIncoming(
      makeMsg({
        chatId: room,
        isGroupChat: true,
        wasMentioned: true,
        userId: "@eve:server",
        username: "eve",
        text: "@bot ping",
      })
    );
    expect(rpc.prompt).not.toHaveBeenCalled();
  });

  it("group /enable all is admin-only: a trusted non-admin is rejected, the admin succeeds", async () => {
    const router = makeRouter();
    const room = "!group:server";
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, userId: "@carol:server", username: "carol", text: "/enable all" })
    );
    expect(replies.at(-1)!.text).toContain("仅管理员");
    expect(auth.isChannelEnabled(room)).toBe(false);

    await router.handleIncoming(makeMsg({ chatId: room, isGroupChat: true, text: "/enable all" }));
    expect(replies.at(-1)!.text).toContain("本房间已启用");
    expect(auth.isChannelEnabled(room)).toBe(true);
    // mode "all": even an untrusted member is now served.
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, userId: "@eve:server", username: "eve", text: "hello room" })
    );
    expect(rpc.prompt).toHaveBeenCalledWith("hello room");
  });

  it("an untrusted member cannot enable a group room (silent drop)", async () => {
    const router = makeRouter();
    const room = "!group:server";
    await router.handleIncoming(
      makeMsg({ chatId: room, isGroupChat: true, userId: "@eve:server", username: "eve", text: "/enable all" })
    );
    expect(auth.isChannelEnabled(room)).toBe(false);
    expect(rpc.prompt).not.toHaveBeenCalled();
    expect(replies.length).toBe(0);
  });

  it("unknown DM user gets a challenge; a repeat message does not re-issue the code", async () => {
    const router = makeRouter();
    // First message: challenge issued, nothing reaches pi.
    await router.handleIncoming(eveMsg("hello"));
    expect(rpc.prompt).not.toHaveBeenCalled();
    expect(codeBox.current).not.toBeNull();
    expect(replies.length).toBe(1); // the challenge prompt

    // While the challenge is active, a repeat message neither re-issues a
    // code nor sends a second challenge reply.
    codeBox.current = null;
    await router.handleIncoming(eveMsg("hello again"));
    expect(codeBox.current).toBeNull();
    expect(replies.length).toBe(1);
  });

  it("the correct challenge code authenticates and unlocks prompting", async () => {
    const router = makeRouter();
    await router.handleIncoming(eveMsg("hello"));
    expect(codeBox.current).not.toBeNull();

    await router.handleIncoming(eveMsg(codeBox.current!));
    expect(replies.at(-1)!.text).toContain("配对成功");

    // Now trusted: the next plain message reaches pi.
    await router.handleIncoming(eveMsg("hi pi"));
    expect(rpc.prompt).toHaveBeenCalledWith("hi pi");
  });

  it("three wrong challenge codes block the user (silent afterwards)", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ userId: "@mallory:server", username: "mallory", text: "hello" }));
    const code = codeBox.current!;
    const wrongCode = code === "000000" ? "111111" : "000000";
    const mallory = (content: string) => makeMsg({ userId: "@mallory:server", username: "mallory", text: content });

    for (let i = 0; i < 3; i++) {
      await router.handleIncoming(mallory(wrongCode));
    }
    expect(replies.at(-1)!.text).toContain("已锁定");

    // Blocked: no challenge re-issue, no reply, nothing reaches pi.
    const repliesBefore = replies.length;
    await router.handleIncoming(mallory("let me in"));
    expect(replies.length).toBe(repliesBefore);
    expect(rpc.prompt).not.toHaveBeenCalled();
  });

  it("DM /help shows the bridge/pi help (not hijacked by the auth engine)", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/help" }));
    const help = replies.find((r) => r.text.includes("/new"));
    expect(help).toBeDefined();
    expect(help!.text).toContain("【多工程与项目】");
    expect(rpc.prompt).not.toHaveBeenCalled();
  });

  it("an unknown user's DM /help initiates a challenge instead (auth runs first)", async () => {
    const router = makeRouter();
    await router.handleIncoming(eveMsg("/help"));
    expect(rpc.prompt).not.toHaveBeenCalled();
    expect(codeBox.current).not.toBeNull();
    expect(replies.at(-1)!.text).toContain("6 位");
  });
});

describe("space invite on trust transition (spec #16 ticket 4)", () => {
  const eveMsg = (content: string): ExternalMessage =>
    makeMsg({ userId: "@eve:server", username: "eve", text: content });

  async function passChallenge(fx: ReturnType<typeof makeFixtures>): Promise<void> {
    const router = fx.makeRouter();
    await router.handleIncoming(eveMsg("hello"));
    expect(fx.codeBox.current).not.toBeNull();
    await router.handleIncoming(eveMsg(fx.codeBox.current!));
  }

  it("a passed challenge invites the new trusted user into the space once", async () => {
    const fx = makeFixtures({ space: { enabled: true, roomId: "!space:server" } });
    await passChallenge(fx);
    expect(fx.roomOps.inviteUser).toHaveBeenCalledWith("!space:server", "@eve:server");
    expect(fx.roomOps.inviteUser).toHaveBeenCalledTimes(1);
    expect(fx.store.get().space?.invitedUsers).toEqual(["matrix:@eve:server"]);
  });

  it("no invite without the space (off entirely, or degraded before creation)", async () => {
    for (const space of [undefined, { enabled: true }, { enabled: false, roomId: "!space:server" }]) {
      const fx = makeFixtures({ space });
      await passChallenge(fx);
      expect(fx.roomOps.inviteUser).not.toHaveBeenCalled();
    }
  });

  it("an already-invited user (decliner) is never re-invited, but still authenticates", async () => {
    const fx = makeFixtures({ space: { enabled: true, roomId: "!space:server", invitedUsers: ["matrix:@eve:server"] } });
    await passChallenge(fx);
    expect(fx.roomOps.inviteUser).not.toHaveBeenCalled();
    expect(fx.replies.some((r) => r.text.includes("配对成功"))).toBe(true);
  });

  it("an invite failure is non-fatal: authentication still succeeds", async () => {
    const fx = makeFixtures({ space: { enabled: true, roomId: "!space:server" } });
    (fx.roomOps.inviteUser as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("M_LIMIT_EXCEEDED"));
    await passChallenge(fx);
    expect(fx.roomOps.inviteUser).toHaveBeenCalledTimes(1);
    expect(fx.replies.some((r) => r.text.includes("配对成功"))).toBe(true);
    // Not recorded — the startup ensure self-heals it on the next run.
    expect(fx.store.get().space?.invitedUsers ?? []).not.toContain("matrix:@eve:server");
  });
});

describe("multi-project log tagging (spec #34 票3)", () => {
  let lines: string[];
  let fx: ReturnType<typeof makeFixtures>;

  const capture = () => {
    lines = captureConsole();
  };

  beforeEach(() => {
    capture();
    fx = makeFixtures();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const projectRpc = () => ({ label: "ai-api", prompt: vi.fn().mockResolvedValue(undefined) }) as unknown as PiRpc;

  it("📥 line for a mapped room carries the project label", async () => {
    (fx.projectManager.labelForRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => (roomId === "!proj:server" ? "ai-api" : undefined)
    );
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ chatId: "!proj:server", text: "do work" }));
    const inbound = lines.find((l) => l.includes("📥"));
    expect(inbound).toContain("[INFO] [ai-api]");
  });

  it("📥 line for an unmapped room (DM) carries no label", async () => {
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hello" }));
    const inbound = lines.find((l) => l.includes("📥"));
    expect(inbound).toMatch(/\[INFO\] 📥/);
  });

  it("[agent] event lines carry the emitting rpc's label", async () => {
    const prj = projectRpc();
    (fx.projectManager.getRpcForRoom as ReturnType<typeof vi.fn>).mockImplementation(
      async (roomId: string) => (roomId === "!proj:server" ? prj : fx.rpc)
    );
    (fx.projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => roomId === "!proj:server"
    );
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ chatId: "!proj:server", text: "go" }));
    router.handleEvent({ type: "tool_execution_start", toolName: "bash", args: { command: "ls" } }, prj);
    const toolLine = lines.find((l) => l.includes("🔧 tool call"));
    expect(toolLine).toContain("[INFO] [ai-api]");
    // The reply line rides the same label:
    router.handleEvent({ type: "turn_end", message: textMessage("done") }, prj);
    const replyLine = lines.find((l) => l.includes("[agent] reply"));
    expect(replyLine).toContain("[ai-api]");
  });

  it("default-rpc events log untagged", async () => {
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ text: "hi" }));
    router.handleEvent({ type: "tool_execution_start", toolName: "bash", args: {} }, fx.rpc);
    const toolLine = lines.find((l) => l.includes("🔧 tool call"));
    expect(toolLine).toMatch(/\[INFO\] \[agent\]/);
    expect(toolLine).not.toMatch(/ai-api/);
  });

  it("auth lines stay untagged even inside a project room", async () => {
    (fx.projectManager.labelForRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => (roomId === "!proj:server" ? "ai-api" : undefined)
    );
    // 票02(spec #299)陌生房闸门:该项目房必须被标记为已映射,否则按陌生群拦截。
    (fx.projectManager.isProjectRoom as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string) => roomId === "!proj:server"
    );
    fx.auth.loadFromConfig({ trustedUsers: ["matrix:@barry:server"], adminUserId: "matrix:@barry:server", channels: {} });
    const router = fx.makeRouter();
    await router.handleIncoming(makeMsg({ chatId: "!proj:server", isGroupChat: true, text: "/enable all" }));
    const authLine = lines.find((l) => l.includes("[auth]"));
    expect(authLine).toBeDefined();
    expect(authLine).not.toContain("ai-api");
  });
});

/**
 * Management-room reachability on trust transition (issue #43 票2): a passed
 * challenge must invite the new trusted user into the management room (the
 * /pmctl home) as well as the space. The ConfigStore here is isolated to a
 * temp home (same vi.doMock("node:os") pattern as tests/space.test.ts) —
 * persistAuth goes through store.update(), which must never touch the real
 * ~/.pi/pi-courier.json.
 */
describe("management room invite on trust transition (issue #43 票2)", () => {
  let tmpDir: string;
  let IsoConfigStore: typeof ConfigStore;

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-courier-router-mgmt-"));
    vi.resetModules();
    // 布局显式注入(测试缝):不依赖 builtin mock(CI 上 doMock 会失效)。
    const config = await import("../src/config");
    config.setRuntimeLayoutForTests(
      resolveLayout({ platform: process.platform, homedir: tmpDir, env: {} }),
      tmpDir
    );
    IsoConfigStore = config.ConfigStore;
  });

  afterEach(() => {
    vi.doUnmock("os");
    vi.doUnmock("node:os");
    vi.resetModules();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  const eveMsg = (content: string): ExternalMessage =>
    makeMsg({ userId: "@eve:server", username: "eve", text: content });

  /** Fixtures mirroring makeFixtures, but on the tmp-dir-isolated store class. */
  function makeIsoFixtures(opts: { space?: { enabled?: boolean; roomId?: string; invitedUsers?: string[] } } = {}) {
    const codeBox: { current: string | null } = { current: null };
    const replies: Array<{ chatId: string; transport: string; text: string }> = [];
    const sendReply = async (chatId: string, transport: string, text: string) => {
      replies.push({ chatId, transport, text });
    };
    const rpc = {
      prompt: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(),
    } as unknown as PiRpc;
    const projectManager = {
      getRpcForRoom: vi.fn().mockReturnValue(rpc),
      isProjectRoom: vi.fn().mockReturnValue(false),
      labelForRoom: vi.fn().mockReturnValue(undefined),
      isMultiProject: true,
      registerProject: vi.fn(),
      listProjects: vi.fn().mockReturnValue([] as Array<[string, { name?: string; workdir: string }]>),
      renameProject: vi.fn(),
      stopAll: vi.fn(),
    } as unknown as ProjectManager;
    const store = new IsoConfigStore({
      managementRooms: [],
      projects: {},
      multiProject: true,
      ...(opts.space ? { space: opts.space } : {}),
    });
    const auth = new ChallengeAuth(
      (code) => {
        codeBox.current = code;
      },
      () => {}
    );
    auth.loadFromConfig({
      trustedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
      adminUserId: "matrix:@barry:server",
      channels: {},
    });
    const sendTyping = vi.fn(async (_chatId: string, _transport: string): Promise<void> => {});
    const roomOps = {
      createRoom: vi.fn().mockResolvedValue("!newroom:server"),
      createProjectRoom: vi.fn().mockResolvedValue("!newproj:server"),
      createSpace: vi.fn().mockResolvedValue("!space:server"),
      addRoomToSpace: vi.fn().mockResolvedValue(undefined),
      removeRoomFromSpace: vi.fn().mockResolvedValue(undefined),
      inviteUser: vi.fn().mockResolvedValue(undefined),
      setRoomName: vi.fn().mockResolvedValue(undefined),
      getRoomName: vi.fn().mockResolvedValue(null),
      getRoomAvatar: vi.fn().mockResolvedValue(null),
      setRoomAvatar: vi.fn().mockResolvedValue(undefined),
      getProfileAvatarUrl: vi.fn().mockResolvedValue(null),
      setProfileAvatar: vi.fn().mockResolvedValue(undefined),
      uploadMedia: vi.fn().mockResolvedValue("mxc://server/avatar"),
      setUserPowerLevel: vi.fn().mockResolvedValue(undefined),
      getPowerLevels: vi.fn().mockResolvedValue({ users: {} }),
      leaveRoom: vi.fn().mockResolvedValue(undefined),
      getBotUserId: vi.fn().mockReturnValue("@bot:server"),
      encryptionAvailable: true,
    };
    const pmctl = new PmctlController({ projectManager, roomOps, store });
    const makeRouter = () =>
      createMessageRouter({ projectManager, auth, sendReply, sendTyping, roomOps, store, pmctl });
    return { codeBox, replies, projectManager, auth, roomOps, store, makeRouter };
  }

  async function passChallenge(fx: ReturnType<typeof makeIsoFixtures>): Promise<void> {
    const router = fx.makeRouter();
    await router.handleIncoming(eveMsg("hello"));
    if (!fx.codeBox.current) throw new Error("no challenge was issued");
    await router.handleIncoming(eveMsg(fx.codeBox.current));
  }

  it("a passed challenge emits persistAuth, spaceInvite AND managementRoomInvite (space mode)", async () => {
    const fx = makeIsoFixtures({ space: { enabled: true, roomId: "!space:server" } });
    const router = fx.makeRouter();
    await router.handleIncoming(eveMsg("hello")); // issues the challenge
    // The effects are produced by the admin command layer; nothing consumed yet.
    const result = handleAdminCommand(fx.auth, {
      text: fx.codeBox.current!,
      userId: "@eve:server",
      transport: "matrix",
    });
    expect(result.handled).toBe(true);
    expect(result.effects).toEqual([
      { kind: "persistAuth" },
      { kind: "spaceInvite", userId: "@eve:server", transport: "matrix" },
      { kind: "managementRoomInvite", userId: "@eve:server", transport: "matrix" },
    ]);
  });

  it("effect consumption invites the user into BOTH the space and the management room", async () => {
    const fx = makeIsoFixtures({ space: { enabled: true, roomId: "!space:server" } });
    fx.store.update({ managementRooms: ["!mgmt:server"] });
    await passChallenge(fx);
    expect(fx.roomOps.inviteUser).toHaveBeenCalledWith("!space:server", "@eve:server");
    expect(fx.roomOps.inviteUser).toHaveBeenCalledWith("!mgmt:server", "@eve:server");
    expect(fx.roomOps.inviteUser).toHaveBeenCalledTimes(2);
    // Fire-once bookkeeping for both rooms, in the namespaced form.
    expect(fx.store.get().space?.invitedUsers).toEqual(["matrix:@eve:server"]);
    expect(fx.store.get().space?.managementInvitedUsers).toEqual(["matrix:@eve:server"]);
    // The authentication itself is untouched by the invite side effects.
    expect(fx.replies.some((r) => r.text.includes("配对成功"))).toBe(true);
  });

  it("no roomOps (degraded): consuming the effects neither throws nor invites anyone", async () => {
    const fx = makeIsoFixtures({ space: { enabled: true, roomId: "!space:server" } });
    const pmctlNoOps = new PmctlController({ projectManager: fx.projectManager, store: fx.store });
    const router = createMessageRouter({
      projectManager: fx.projectManager,
      auth: fx.auth,
      sendReply: async (chatId, transport, text) => {
        fx.replies.push({ chatId, transport, text });
      },
      sendTyping: vi.fn(async () => {}),
      store: fx.store,
      pmctl: pmctlNoOps,
    });
    await router.handleIncoming(eveMsg("hello"));
    await router.handleIncoming(eveMsg(fx.codeBox.current!));
    expect(fx.replies.some((r) => r.text.includes("配对成功"))).toBe(true);
    expect(fx.roomOps.inviteUser).not.toHaveBeenCalled();
    // persistAuth still applied — trust survives without Matrix room ops.
    expect(fx.store.get().auth?.trustedUsers).toContain("matrix:@eve:server");
  });
});

/**
 * Send-semantics command family (issue #53, spec #51 ticket 2): plain text is
 * always a steer-carrying prompt (asserted at the PiRpc level in
 * pi-rpc-send.test.ts — the router only sees PiRpc.prompt), /queue routes to
 * the followUp queue or renders the mirror, /interrupt composes
 * clear → abort → waitForIdle → prompt while streaming, and /stop //interrupt
 * follow the TUI Esc semantics (issue #112): clear_queue first and report the
 * dropped messages, falling back to the surviving-queue warning on old
 * upstreams (<0.84.4).
 */
describe("send semantics command family (issue #53 ticket 2)", () => {
  let rpc: PiRpc;
  let replies: Array<{ chatId: string; transport: string; text: string }>;
  let makeRouter: () => ReturnType<typeof createMessageRouter>;

  beforeEach(() => {
    // Single-project mode keeps the reply stream free of branding noise.
    const fx = makeFixtures({ multiProject: false });
    rpc = fx.rpc;
    replies = fx.replies;
    makeRouter = fx.makeRouter;
  });

  const getState = (overrides: { isStreaming?: boolean; pendingMessageCount?: number }) => {
    (rpc.requireClient().getState as ReturnType<typeof vi.fn>).mockResolvedValue({
      model: { id: "m" },
      isStreaming: false,
      pendingMessageCount: 0,
      ...overrides,
    });
  };

  it("/queue <text> goes to promptQueued (followUp) and never to prompt", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "/queue run the tests" }));
    expect(rpc.promptQueued).toHaveBeenCalledWith("run the tests");
    expect(rpc.prompt).not.toHaveBeenCalled();
    expect(replies.at(-1)!.text).toContain("已排队");
  });

  it("/queue without args reports an empty queue when nothing was seen", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "/queue" }));
    expect(rpc.promptQueued).not.toHaveBeenCalled();
    expect(replies.at(-1)!.text).toContain("队列为空");
  });

  it("/queue empty mirror still cross-checks upstream pendingMessageCount (missed events)", async () => {
    // No queue_update ever seen — a bare "队列为空" would hide missed events.
    getState({ isStreaming: false, pendingMessageCount: 2 });
    await makeRouter().handleIncoming(makeMsg({ text: "/queue" }));
    expect(replies.at(-1)!.text).toContain("上游报告仍有 2 条待处理消息");
  });

  it("/queue without args renders the queue_update mirror and cross-checks pendingMessageCount", async () => {
    const router = makeRouter();
    router.handleEvent(
      { type: "queue_update", steering: ["inject this"], followUp: ["then that"] },
      rpc
    );
    getState({ isStreaming: true, pendingMessageCount: 3 }); // upstream disagrees with the mirror (2)
    await router.handleIncoming(makeMsg({ text: "/queue" }));
    const text = replies.at(-1)!.text;
    expect(text).toContain("steering(1 条");
    expect(text).toContain("followUp(1 条");
    expect(text).toContain("- inject this");
    expect(text).toContain("- then that");
    expect(text).toContain("上游报告待处理 3 条");
  });

  it("/interrupt on an idle session degrades to a plain prompt (no abort)", async () => {
    getState({ isStreaming: false, pendingMessageCount: 0 });
    await makeRouter().handleIncoming(makeMsg({ text: "/interrupt fix the lint" }));
    expect(rpc.requireClient().abort).not.toHaveBeenCalled();
    expect(rpc.requireClient().waitForIdle).not.toHaveBeenCalled();
    expect(rpc.prompt).toHaveBeenCalledWith("fix the lint");
    expect(replies.at(-1)!.text).toContain("没有运行中的任务");
    expect(replies.at(-1)!.text).not.toContain("⚠️");
  });

  it("/interrupt while streaming clears the queue first (TUI Esc order), then abort → 轮询空闲 → prompt", async () => {
    // 入口时在流式;abort 之后 agent 空闲(waitForAgentIdle 轮询 getState 的真实语义)
    getState({ isStreaming: true, pendingMessageCount: 1 });
    (rpc.requireClient().abort as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      (rpc.requireClient().getState as ReturnType<typeof vi.fn>).mockResolvedValue({
        model: { id: "m" }, isStreaming: false, pendingMessageCount: 0,
      });
    });
    // upstreamClearQueueSend casts the client to its private send channel.
    const send = vi.fn().mockResolvedValue({ success: true, data: { steering: ["old task"], followUp: [] } });
    (rpc as unknown as { send: unknown }).send = send;
    const router = makeRouter();
    router.handleEvent({ type: "queue_update", steering: ["old task"], followUp: [] }, rpc);
    await router.handleIncoming(makeMsg({ text: "/interrupt new order" }));
    expect(send).toHaveBeenCalledWith({ type: "clear_queue" });
    expect(rpc.requireClient().abort).toHaveBeenCalledTimes(1);
    expect(rpc.prompt).toHaveBeenCalledWith("new order");
    // The sequence is strict: clear_queue → abort → 轮询 getState → prompt.
    const order = (fn: unknown) => (fn as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!;
    expect(order(send)).toBeLessThan(order(rpc.requireClient().abort));
    expect(order(rpc.requireClient().abort)).toBeLessThan(order(rpc.prompt));
    const text = replies.at(-1)!.text;
    expect(text).toContain("已打断,新指令已发出");
    expect(text).toContain("已清掉 1 条排队消息");
    expect(text).toContain("- old task");
    expect(text).not.toContain("⚠️");
  });

  it("/interrupt falls back to abort + queue warning when the client has no private send channel", async () => {
    getState({ isStreaming: true, pendingMessageCount: 1 });
    (rpc.requireClient().abort as ReturnType<typeof vi.fn>).mockImplementation(async () => {
      (rpc.requireClient().getState as ReturnType<typeof vi.fn>).mockResolvedValue({
        model: { id: "m" }, isStreaming: false, pendingMessageCount: 0,
      });
    });
    // No `send` on the client mock: upstreamClearQueueSend throws a TypeError
    // — the degradation path that also covers a pre-0.84.4 client library.
    const router = makeRouter();
    router.handleEvent({ type: "queue_update", steering: ["old task"], followUp: [] }, rpc);
    await router.handleIncoming(makeMsg({ text: "/interrupt new order" }));
    expect(rpc.requireClient().abort).toHaveBeenCalledTimes(1);
    expect(rpc.prompt).toHaveBeenCalledWith("new order");
    const text = replies.at(-1)!.text;
    expect(text).toContain("已打断,新指令已发出");
    expect(text).toContain("版本过旧");
    expect(text).toContain("⚠️ 队列中仍有 1 条消息将在下一轮生效");
    expect(text).toContain("- old task");
  });

  it("/stop clears the queue and lists what was dropped (issue #112)", async () => {
    const send = vi.fn().mockResolvedValue({ success: true, data: { steering: ["queued A"], followUp: ["queued B"] } });
    (rpc as unknown as { send: unknown }).send = send;
    const router = makeRouter();
    router.handleEvent({ type: "queue_update", steering: ["queued A"], followUp: ["queued B"] }, rpc);
    await router.handleIncoming(makeMsg({ text: "/stop" }));
    expect(send).toHaveBeenCalledWith({ type: "clear_queue" });
    expect(rpc.requireClient().abort).toHaveBeenCalledTimes(1);
    const text = replies.at(-1)!.text;
    expect(text).toContain("已停止,并清掉 2 条排队消息");
    expect(text).toContain("- queued A");
    expect(text).toContain("- queued B");
    expect(text).not.toContain("队列中仍有");
  });

  it("/stop falls back to abort + queue warning when upstream rejects clear_queue (old pi)", async () => {
    const send = vi.fn().mockRejectedValue(new Error("Unknown command: clear_queue"));
    (rpc as unknown as { send: unknown }).send = send;
    const router = makeRouter();
    router.handleEvent({ type: "queue_update", steering: ["queued A"], followUp: ["queued B"] }, rpc);
    await router.handleIncoming(makeMsg({ text: "/stop" }));
    expect(rpc.requireClient().abort).toHaveBeenCalledTimes(1);
    const text = replies.at(-1)!.text;
    expect(text).toContain("已停止所有任务");
    expect(text).toContain("版本过旧");
    expect(text).toContain("⚠️ 队列中仍有 2 条消息将在下一轮生效");
    expect(text).toContain("- queued A");
    expect(text).toContain("- queued B");
  });

  it("/stop with a stale mirror (clear returns empty) trusts the upstream and stays quiet", async () => {
    const send = vi.fn().mockResolvedValue({ success: true, data: { steering: [], followUp: [] } });
    (rpc as unknown as { send: unknown }).send = send;
    const router = makeRouter();
    router.handleEvent({ type: "queue_update", steering: ["consumed"], followUp: [] }, rpc);
    await router.handleIncoming(makeMsg({ text: "/stop" }));
    expect(send).toHaveBeenCalledWith({ type: "clear_queue" });
    const text = replies.at(-1)!.text;
    expect(text).toContain("已停止所有任务");
    expect(text).not.toContain("⚠️");
  });

  it("/stop with an empty queue carries no warning and never attempts clear_queue", async () => {
    const send = vi.fn();
    (rpc as unknown as { send: unknown }).send = send;
    await makeRouter().handleIncoming(makeMsg({ text: "/stop" }));
    expect(send).not.toHaveBeenCalled();
    const text = replies.at(-1)!.text;
    expect(text).toContain("已停止所有任务");
    expect(text).not.toContain("⚠️");
  });

  it("/help lists the new send-semantics commands", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "/help" }));
    const help = replies.at(-1)!.text;
    expect(help).toContain("/queue");
    expect(help).toContain("/interrupt");
    expect(help).toContain("/stop");
  });
});

/**
 * clearedQueuesView (issue #112): pure rendering of one clear_queue answer —
 * count + bounded line list, same style as queueWarning.
 */
describe("clearedQueuesView (issue #112)", () => {
  it("joins steering + followUp into a counted list", () => {
    expect(clearedQueuesView({ steering: ["a"], followUp: ["b", "c"] })).toEqual({
      count: 3,
      lines: "- a\n- b\n- c",
    });
  });

  it("collapses whitespace and truncates long entries with an ellipsis", () => {
    const view = clearedQueuesView({ steering: ["x".repeat(300)], followUp: [] });
    expect(view!.count).toBe(1);
    expect(view!.lines).toBe(`- ${"x".repeat(120)}…`);
  });

  it("is null when the upstream had nothing left to clear", () => {
    expect(clearedQueuesView({ steering: [], followUp: [] })).toBeNull();
  });
});

/**
 * Small-command batch + reply quotes (issue #56, spec #51 ticket 5): the
 * pure-mapping commands (/last, /cyclemodel, /cyclethinking, /autocompact,
 * /autoretry, /sessions, /switch) and the quote prefix assembled onto plain
 * prompts when the transport resolved a Matrix reply reference.
 */
describe("small command batch + reply quotes (issue #56 ticket 5)", () => {
  let rpc: PiRpc;
  let replies: Array<{ chatId: string; transport: string; text: string }>;
  let makeRouter: () => ReturnType<typeof createMessageRouter>;

  beforeEach(() => {
    const fx = makeFixtures({ multiProject: false });
    rpc = fx.rpc;
    replies = fx.replies;
    makeRouter = fx.makeRouter;
  });

  const getState = (overrides: { isStreaming?: boolean; autoCompactionEnabled?: boolean }) => {
    (rpc.requireClient().getState as ReturnType<typeof vi.fn>).mockResolvedValue({
      model: { id: "m" },
      isStreaming: false,
      pendingMessageCount: 0,
      autoCompactionEnabled: true,
      ...overrides,
    });
  };

  // --- /last -----------------------------------------------------------------
  it("/last replays the agent's most recent reply", async () => {
    (rpc.requireClient().getLastAssistantText as ReturnType<typeof vi.fn>).mockResolvedValue("the previous answer");
    await makeRouter().handleIncoming(makeMsg({ text: "/last" }));
    expect(rpc.requireClient().getLastAssistantText).toHaveBeenCalledTimes(1);
    expect(replies.at(-1)!.text).toContain("the previous answer");
    expect(rpc.prompt).not.toHaveBeenCalled();
  });

  it("/last reports when there is no reply yet", async () => {
    (rpc.requireClient().getLastAssistantText as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await makeRouter().handleIncoming(makeMsg({ text: "/last" }));
    expect(replies.at(-1)!.text).toContain("没有可复述");
  });

  // --- /cyclemodel / /cyclethinking -------------------------------------------
  it("/cyclemodel reports the cycled provider/model", async () => {
    (rpc.requireClient().cycleModel as ReturnType<typeof vi.fn>).mockResolvedValue({
      model: { provider: "anthropic", id: "claude-next" },
      thinkingLevel: "high",
      isScoped: false,
    });
    await makeRouter().handleIncoming(makeMsg({ text: "/cyclemodel" }));
    expect(rpc.requireClient().cycleModel).toHaveBeenCalledTimes(1);
    expect(replies.at(-1)!.text).toContain("anthropic/claude-next");
  });

  it("/cyclemodel reports when there is nothing to cycle", async () => {
    (rpc.requireClient().cycleModel as ReturnType<typeof vi.fn>).mockResolvedValue(null);
    await makeRouter().handleIncoming(makeMsg({ text: "/cyclemodel" }));
    expect(replies.at(-1)!.text).toContain("没有可轮换");
  });

  it("/cyclethinking reports the new level", async () => {
    (rpc.requireClient().cycleThinkingLevel as ReturnType<typeof vi.fn>).mockResolvedValue({ level: "medium" });
    await makeRouter().handleIncoming(makeMsg({ text: "/cyclethinking" }));
    expect(rpc.requireClient().cycleThinkingLevel).toHaveBeenCalledTimes(1);
    expect(replies.at(-1)!.text).toContain("medium");
  });

  // --- /autocompact / /autoretry -----------------------------------------------
  it("/autocompact on|off maps to setAutoCompaction, no-args shows state and usage", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/autocompact on" }));
    expect(rpc.requireClient().setAutoCompaction).toHaveBeenCalledWith(true);
    await router.handleIncoming(makeMsg({ text: "/autocompact off" }));
    expect(rpc.requireClient().setAutoCompaction).toHaveBeenCalledWith(false);
    expect(replies.at(-1)!.text).toContain("已关闭");

    getState({ autoCompactionEnabled: false });
    await router.handleIncoming(makeMsg({ text: "/autocompact" }));
    expect(rpc.requireClient().setAutoCompaction).toHaveBeenCalledTimes(2); // unchanged by the query
    expect(replies.at(-1)!.text).toContain("当前自动压缩: 关");
    expect(replies.at(-1)!.text).toContain("实例级生效");
  });

  it("/autoretry on|off maps to setAutoRetry, no-args gives usage (upstream exposes no query)", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/autoretry off" }));
    expect(rpc.requireClient().setAutoRetry).toHaveBeenCalledWith(false);
    expect(replies.at(-1)!.text).toContain("已关闭");

    await router.handleIncoming(makeMsg({ text: "/autoretry" }));
    expect(rpc.requireClient().setAutoRetry).toHaveBeenCalledTimes(1); // no-args never toggles
    expect(replies.at(-1)!.text).toContain("/autoretry on|off");
    expect(replies.at(-1)!.text).toContain("实例级生效");
  });

  // --- /sessions / /switch -------------------------------------------------------
  let sessionDir: string;
  beforeEach(() => {
    sessionDir = mkdtempSync(join(tmpdir(), "pi-courier-sessions-"));
    // Three pi session files, deliberately non-chronological mtimes; the
    // newest carries a session_info display name (real jsonl header shape).
    writeFileSync(join(sessionDir, "old_1111.jsonl"), '{"type":"session","id":"1111"}\n');
    writeFileSync(
      join(sessionDir, "new_2222.jsonl"),
      '{"type":"session","id":"2222"}\n{"type":"session_info","id":"e1","parentId":null,"name":"named session"}\n'
    );
    writeFileSync(join(sessionDir, "mid_3333.jsonl"), '{"type":"session","id":"3333"}\n');
    const t = (file: string, sec: number) => utimesSync(join(sessionDir, file), sec * 1000, sec * 1000);
    t("old_1111.jsonl", 1_000_000);
    t("new_2222.jsonl", 3_000_000);
    t("mid_3333.jsonl", 2_000_000);
    (rpc as unknown as { sessionDir?: string }).sessionDir = sessionDir;
  });
  afterEach(() => {
    rmSync(sessionDir, { recursive: true, force: true });
  });

  it("/sessions lists jsonl files newest-first with the parsed session name", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "/sessions" }));
    const text = replies.at(-1)!.text;
    const order = [text.indexOf("new_2222.jsonl"), text.indexOf("mid_3333.jsonl"), text.indexOf("old_1111.jsonl")];
    expect(order.every((i) => i > 0)).toBe(true);
    expect(order[0]).toBeLessThan(order[1]);
    expect(order[1]).toBeLessThan(order[2]);
    expect(text).toContain("named session");
    expect(text).toContain("/switch");
  });

  it("/sessions reports a missing session directory", async () => {
    (rpc as unknown as { sessionDir?: string }).sessionDir = join(sessionDir, "does-not-exist");
    await makeRouter().handleIncoming(makeMsg({ text: "/sessions" }));
    expect(replies.at(-1)!.text).toContain("找不到会话目录");
  });

  it("/switch rejects while streaming (asked to /stop first)", async () => {
    getState({ isStreaming: true });
    await makeRouter().handleIncoming(makeMsg({ text: "/switch 1" }));
    expect(replies.at(-1)!.text).toContain("/stop");
    expect(rpc.requireClient().switchSession).not.toHaveBeenCalled();
  });

  it("/switch <n> switches to the nth newest session file", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "/switch 1" }));
    expect(rpc.requireClient().switchSession).toHaveBeenCalledWith(join(sessionDir, "new_2222.jsonl"));
    expect(replies.at(-1)!.text).toContain("已切换会话");

    (rpc.requireClient().switchSession as ReturnType<typeof vi.fn>).mockClear();
    await makeRouter().handleIncoming(makeMsg({ text: "/switch 3" }));
    expect(rpc.requireClient().switchSession).toHaveBeenCalledWith(join(sessionDir, "old_1111.jsonl"));
  });

  it("/switch without args shows usage; an out-of-range index is rejected", async () => {
    const router = makeRouter();
    await router.handleIncoming(makeMsg({ text: "/switch" }));
    expect(replies.at(-1)!.text).toContain("用法");
    expect(rpc.requireClient().switchSession).not.toHaveBeenCalled();

    await router.handleIncoming(makeMsg({ text: "/switch 9" }));
    expect(replies.at(-1)!.text).toContain("超出范围");
  });

  // --- /help -------------------------------------------------------------------
  it("/help lists the new commands with the instance-level scope note", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "/help" }));
    const help = replies.at(-1)!.text;
    for (const cmd of ["/last", "/cyclemodel", "/cyclethinking", "/autocompact", "/autoretry", "/sessions", "/switch"]) {
      expect(help).toContain(cmd);
    }
    expect(help).toContain("实例级生效");
  });

  // --- Reply-quote prefix -----------------------------------------------------
  it("a resolved quote prefixes the prompt sent to pi (raw text stays for commands)", async () => {
    await makeRouter().handleIncoming(
      makeMsg({ text: "这个是什么意思", quoted: { username: "carol", excerpt: "被引用的旧消息" } })
    );
    expect(rpc.prompt).toHaveBeenCalledWith("「引用自 @carol 的历史消息:被引用的旧消息」\n这个是什么意思");
  });

  it("without a quote the prompt is the raw text, unchanged", async () => {
    await makeRouter().handleIncoming(makeMsg({ text: "plain prompt" }));
    expect(rpc.prompt).toHaveBeenCalledWith("plain prompt");
  });
});

/**
 * Revoke demotion closed loop (issue #44 票3): revoking trust must strip the
 * admin power this instance once granted — every managed room, PL 0 — while
 * the powerElevatedUsers bookkeeping stays the sole authority and is cleared
 * only on full success. Same tmp-dir isolation as the 票2 block above:
 * persistAuth and the bookkeeping update go through store.update(), which
 * must never touch the real ~/.pi/pi-courier.json.
 */
describe("power demotion on revoke (issue #44 票3)", () => {
  let tmpDir: string;
  let IsoConfigStore: typeof ConfigStore;

  beforeEach(async () => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-courier-router-demote-"));
    vi.resetModules();
    // 布局显式注入(测试缝):不依赖 builtin mock(CI 上 doMock 会失效)。
    const config = await import("../src/config");
    config.setRuntimeLayoutForTests(
      resolveLayout({ platform: process.platform, homedir: tmpDir, env: {} }),
      tmpDir
    );
    IsoConfigStore = config.ConfigStore;
  });

  afterEach(() => {
    vi.doUnmock("os");
    vi.doUnmock("node:os");
    vi.resetModules();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  /** Fixtures for an admin (barry) revoking eve: eve is trusted so the revoke
   *  succeeds, and the store is pre-booked via powerElevatedUsers. */
  function makeRevokeFixtures(
    opts: {
      space?: { enabled?: boolean; roomId?: string };
      managementRooms?: string[];
      projects?: Record<string, { name?: string; workdir: string }>;
      powerElevatedUsers?: string[];
    } = {}
  ) {
    const replies: Array<{ chatId: string; transport: string; text: string }> = [];
    const sendReply = async (chatId: string, transport: string, text: string) => {
      replies.push({ chatId, transport, text });
    };
    const rpc = {
      prompt: vi.fn().mockResolvedValue(undefined),
      onEvent: vi.fn(),
    } as unknown as PiRpc;
    const projectManager = {
      getRpcForRoom: vi.fn().mockReturnValue(rpc),
      isProjectRoom: vi.fn().mockReturnValue(false),
      labelForRoom: vi.fn().mockReturnValue(undefined),
      isMultiProject: true,
      registerProject: vi.fn(),
      listProjects: vi.fn().mockReturnValue([] as Array<[string, { name?: string; workdir: string }]>),
      renameProject: vi.fn(),
      stopAll: vi.fn(),
    } as unknown as ProjectManager;
    const store = new IsoConfigStore({
      managementRooms: opts.managementRooms ?? [],
      projects: opts.projects ?? {},
      multiProject: true,
      ...(opts.space ? { space: opts.space } : {}),
      ...(opts.powerElevatedUsers ? { powerElevatedUsers: opts.powerElevatedUsers } : {}),
    });
    const auth = new ChallengeAuth(
      () => {},
      () => {}
    );
    auth.loadFromConfig({
      trustedUsers: ["matrix:@barry:server", "matrix:@carol:server", "matrix:@eve:server"],
      adminUserId: "matrix:@barry:server",
      channels: {},
    });
    const sendTyping = vi.fn(async (_chatId: string, _transport: string): Promise<void> => {});
    const roomOps = {
      createRoom: vi.fn().mockResolvedValue("!newroom:server"),
      createProjectRoom: vi.fn().mockResolvedValue("!newproj:server"),
      createSpace: vi.fn().mockResolvedValue("!space:server"),
      addRoomToSpace: vi.fn().mockResolvedValue(undefined),
      removeRoomFromSpace: vi.fn().mockResolvedValue(undefined),
      inviteUser: vi.fn().mockResolvedValue(undefined),
      setRoomName: vi.fn().mockResolvedValue(undefined),
      getRoomName: vi.fn().mockResolvedValue(null),
      getRoomAvatar: vi.fn().mockResolvedValue(null),
      setRoomAvatar: vi.fn().mockResolvedValue(undefined),
      getProfileAvatarUrl: vi.fn().mockResolvedValue(null),
      setProfileAvatar: vi.fn().mockResolvedValue(undefined),
      uploadMedia: vi.fn().mockResolvedValue("mxc://server/avatar"),
      setUserPowerLevel: vi.fn().mockResolvedValue(undefined),
      getPowerLevels: vi.fn().mockResolvedValue({ users: {} }),
      leaveRoom: vi.fn().mockResolvedValue(undefined),
      getBotUserId: vi.fn().mockReturnValue("@bot:server"),
      encryptionAvailable: true,
    };
    const pmctl = new PmctlController({ projectManager, roomOps, store });
    const makeRouter = () =>
      createMessageRouter({ projectManager, auth, sendReply, sendTyping, roomOps, store, pmctl });
    return { replies, auth, roomOps, store, makeRouter };
  }

  it("/revoke appends a powerDemote effect carrying the removed entry in stored (namespaced) form", () => {
    const fx = makeRevokeFixtures();
    const result = handleAdminCommand(fx.auth, {
      text: "/revoke @eve:server",
      userId: "@barry:server",
      transport: "matrix",
    });
    expect(result.handled).toBe(true);
    expect(result.effects).toEqual([
      { kind: "persistAuth" },
      { kind: "powerDemote", userId: "matrix:@eve:server" },
    ]);
    // A failed revoke (unknown user) stays effect-free.
    const miss = handleAdminCommand(fx.auth, {
      text: "/revoke nobody",
      userId: "@barry:server",
      transport: "matrix",
    });
    expect(miss.effects).toEqual([]);
  });

  it("consuming the effect strips the revoked user in every managed room and clears the book (persisted)", async () => {
    const fx = makeRevokeFixtures({
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: ["!mgmt:server"],
      projects: { "!proj:server": { workdir: "/w/p" } },
      powerElevatedUsers: ["matrix:@barry:server", "matrix:@eve:server"],
    });
    await fx.makeRouter().handleIncoming(makeMsg({ text: "/revoke @eve:server" }));
    for (const roomId of ["!space:server", "!mgmt:server", "!proj:server"]) {
      expect(fx.roomOps.setUserPowerLevel).toHaveBeenCalledWith(roomId, "@eve:server", 0);
    }
    expect(fx.roomOps.setUserPowerLevel).toHaveBeenCalledTimes(3);
    // The revoke confirmation is unchanged by the demotion side effect.
    expect(fx.replies.some((r) => r.text === "🔓 已撤销 @eve:server 的信任")).toBe(true);
    // Trust revocation persisted; exactly the revoked user left the books.
    expect(fx.store.get().auth?.trustedUsers).not.toContain("matrix:@eve:server");
    expect(fx.store.get().powerElevatedUsers).toEqual(["matrix:@barry:server"]);
    // 配置落布局解析的 configDir(spec #258 票03):win32 = ~/.pi,其余 = ~/.config/pi-courier。
    const persisted = JSON.parse(
      readFileSync(
        join(
          tmpDir,
          process.platform === "win32" ? ".pi" : ".config/pi-courier",
          "pi-courier.json"
        ),
        "utf-8"
      )
    ) as { powerElevatedUsers?: string[] };
    expect(persisted.powerElevatedUsers).toEqual(["matrix:@barry:server"]);
  });

  it("a demotion failure never un-revokes: the confirmation stands and the book keeps the entry for retry", async () => {
    const fx = makeRevokeFixtures({
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: ["!mgmt:server"],
      powerElevatedUsers: ["matrix:@eve:server"],
    });
    (fx.roomOps.setUserPowerLevel as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("M_FORBIDDEN"));
    await fx.makeRouter().handleIncoming(makeMsg({ text: "/revoke @eve:server" }));
    expect(fx.replies.some((r) => r.text === "🔓 已撤销 @eve:server 的信任")).toBe(true);
    // Trust revocation persisted even though the demotion failed...
    expect(fx.store.get().auth?.trustedUsers).not.toContain("matrix:@eve:server");
    // ...while the bookkeeping survives whole for the startup heal to retry.
    expect(fx.store.get().powerElevatedUsers).toEqual(["matrix:@eve:server"]);
  });
});
