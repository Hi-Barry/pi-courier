/**
 * Shared test helpers — deliberately not *.test.ts so vitest ignores it.
 *
 * Router fixture factory (架构候选2): the single home for the router test
 * assembly — makeMsg, the full fake rpc, the six-field fake ProjectManager,
 * real auth/pmctl wiring, the audit recorder. Slices mirror the production
 * deps optionality: an absent slice = the feature is off, byte-for-byte the
 * "Absent = …" contract on MessageRouterDeps. Escape hatches (rpc,
 * projectManager, extra) keep file-specific fakes local instead of growing
 * the factory's interface for one-off cases.
 */
import { vi } from "vitest";
import { type AuditEntry } from "../src/audit/audit-log";
import { ChallengeAuth } from "../src/auth/challenge-auth";
import { ConfigStore } from "../src/config";
import { type Layout, resolveLayout } from "../src/paths";
import { type MessageRouter, type MessageRouterDeps, createMessageRouter } from "../src/rpc/message-router";
import { PmctlController } from "../src/rpc/pmctl-controller";
import type { PiRpc } from "../src/rpc/pi-rpc";
import type { ProjectManager } from "../src/rpc/project-manager";
import type { RoomOps } from "../src/transports/interface";
import type { ExternalMessage, MsgBridgeConfig } from "../src/types";

/** Capture every console line (log + error) into one ordered buffer. */
export function captureConsole(): string[] {
  const lines: string[] = [];
  const push = (...args: unknown[]) => {
    lines.push(args.map(String).join(" "));
  };
  vi.spyOn(console, "log").mockImplementation(push);
  vi.spyOn(console, "error").mockImplementation(push);
  return lines;
}

/** One inbound Matrix-shaped message; overrides win, ids are unique by default.
 *  `quoted` is the text-payload shorthand from the ExternalMessage type.
 *  注意:默认用户是 barry(信任+admin);像 guest-tier 那样默认身份不同的文件,
 *  每个调用点必须显式传 userId/username,无参调用会静默落到 barry 的权限档。 */
export function makeMsg(
  overrides: Partial<ExternalMessage> & { text?: string; quoted?: { username: string; excerpt: string } } = {}
): ExternalMessage {
  const { text = "hi", quoted, ...rest } = overrides;
  return {
    chatId: "!dm:server",
    transport: "matrix",
    userId: "@barry:server",
    username: "barry",
    payload: { kind: "text", text, ...(quoted && { quoted }) },
    isGroupChat: false,
    wasMentioned: false,
    messageId: `m-${Math.random().toString(36).slice(2)}`,
    timestamp: new Date(),
    ...rest,
  };
}

/** The full fake rpc most router tests need: streaming idle, restart hook sink,
 *  bash, and a requireClient carrying the queue-clear COMPAT surface. Files
 *  with a bespoke rpc (stateful models, bash mocks, restart dispatch) pass
 *  their own and never touch this one. */
export function makeFakeRpc(): PiRpc {
  const idleState = { isStreaming: false, model: { id: "m" }, pendingMessageCount: 0 };
  return {
    prompt: vi.fn().mockResolvedValue(undefined),
    getState: vi.fn().mockResolvedValue(idleState),
    label: undefined,
    onEvent: vi.fn(),
    onRestarted: vi.fn().mockReturnValue(() => {}),
    bash: vi.fn().mockResolvedValue({ ok: true, text: "done" }),
    compact: vi
      .fn()
      .mockResolvedValue({ kind: "ok", result: { tokensBefore: 1234, summary: "压缩摘要" } }),
    requireClient: vi.fn().mockReturnValue({
      abort: vi.fn().mockResolvedValue(undefined),
      waitForIdle: vi.fn().mockResolvedValue(undefined),
      send: vi.fn().mockResolvedValue({ success: true, data: { steering: ["排队一", "排队二"], followUp: [] } }),
      newSession: vi.fn().mockResolvedValue({ cancelled: false }),
      getState: vi.fn().mockResolvedValue(idleState),
    }),
  } as unknown as PiRpc;
}

export interface RouterFixtureOptions {
  /** 缺省空配置;要预置配置(fallback 链、inbox 模式等)时传入。 */
  store?: ConfigStore;
  /** 信任名单,缺省只有 barry;channels 缺省全关。 */
  trusted?: string[];
  channels?: Record<string, { enabled: boolean; mode: "all" | "mentions" | "trusted-only" }>;
  /** 逃生舱:整体替换默认完整 fake rpc(状态化模型、bash mock、restart 分派等)。 */
  rpc?: PiRpc;
  /** 逃生舱:整体替换默认 fake ProjectManager(per-room 分派、多进程场景)。 */
  projectManager?: ProjectManager;
  /** 逃生舱:整体替换默认 auth(三档名单/自定义 admin 等场景);缺省 = barry 单信任。 */
  auth?: ChallengeAuth;
  /** 逃生舱:整体替换最小 roomOps stub(全量 18 字段等场景)。 */
  roomOps?: RoomOps;
  /** 缺省 vi.fn;传自定义实现时被包成 vi.fn(闭包捕获照常工作)。 */
  sendReply?: (chatId: string, transport: string, text: string) => Promise<void>;
  /** true → 注入 auditLines 记录器;缺省不注入 = 零审计(生产 Absent 语义)。 */
  audit?: boolean;
  /** 缺省不注入 = login 特性关;要 /login 家族语义时传 mock runtime 形态。 */
  login?: MessageRouterDeps["login"];
  /** 逃生舱:其余可选 deps(reminders/queueSnapshots/attachmentsLedger/…)原样透传。 */
  extra?: Partial<MessageRouterDeps>;
}

export interface RouterFixture {
  router: MessageRouter;
  /** 工厂装配的完整 deps——要在同一批 fake 上开第二个 router 实例时复用。 */
  deps: MessageRouterDeps;
  rpc: PiRpc;
  projectManager: ProjectManager;
  store: ConfigStore;
  auth: ChallengeAuth;
  roomOps: RoomOps;
  pmctl: PmctlController;
  sendReply: ReturnType<typeof vi.fn>;
  /** audit: true 时是注入 router 的那一只;否则恒空、不注入。 */
  auditLines: AuditEntry[];
}

/** ProjectManager 全形状假件(#356):router 消费面 10 方法 + isMultiProject
 *  + pmctl 面注册方法的全集 —— 测试不再手搓局部假件(漏方法 = 运行时
 *  undefined is not a function 或静默走错分支)。`as unknown as` 收敛到本单点;
 *  新测试禁止手搓局部假件,按需行为经 overrides 覆写。 */
export function makeProjectManagerStub(
  rpc: ReturnType<typeof makeFakeRpc>,
  overrides: Record<string, unknown> = {},
): ProjectManager {
  const base: Record<string, unknown> = {
    getRpcForRoom: vi.fn().mockReturnValue(rpc),
    runningRpcForRoom: vi.fn().mockReturnValue(rpc),
    isProjectRoom: vi.fn().mockReturnValue(false),
    labelForRoom: vi.fn().mockReturnValue(undefined),
    isMultiProject: false,
    allRpcs: vi.fn().mockReturnValue([rpc]),
    roomForRpc: vi.fn().mockReturnValue(undefined),
    projectFallbacks: vi.fn().mockReturnValue(undefined),
    projectMap: vi.fn().mockReturnValue({}),
    listProjects: vi.fn().mockReturnValue([]),
    isRunning: vi.fn().mockReturnValue(false),
    registerProject: vi.fn(),
    sessionDirFor: vi.fn().mockReturnValue("/w/.pi-session"),
    modeForRoom: vi.fn().mockReturnValue(undefined),
    showToolCallsForRoom: vi.fn().mockReturnValue("auto"),
    isGuestRoom: vi.fn().mockReturnValue(false),
    setRoomShowToolCalls: vi.fn(),
    renameProject: vi.fn(),
    updateProjectWorkdir: vi.fn().mockResolvedValue(undefined),
    removeProject: vi.fn().mockResolvedValue(undefined),
    stopAll: vi.fn().mockResolvedValue(undefined),
  };
  return { ...base, ...overrides } as unknown as ProjectManager;
}

/** 内存 store:update() 只改内存,绝不写真实配置(issue #383)。
 *  动态 import 的 config 模块可把它的 ConfigStore 传进来。 */
export function makeMemoryStore(
  Ctor: new (initial?: MsgBridgeConfig, persist?: (config: MsgBridgeConfig) => void) => ConfigStore = ConfigStore,
  initial: MsgBridgeConfig = {}
): ConfigStore {
  return new Ctor(initial, () => {});
}

/** 把 config 模块的布局钉到 tmpDir。CI 上 vi.doMock('os') 对 src/config
 *  内部 import 不生效,需要落盘的测试必须走这里(issue #383)。 */
export function pinTempLayout(
  configModule: { setRuntimeLayoutForTests: (layout: Layout | undefined, homedir?: string) => void },
  tmpDir: string
): void {
  configModule.setRuntimeLayoutForTests(
    resolveLayout({ platform: process.platform, homedir: tmpDir, env: {} }),
    tmpDir
  );
}

/** Assemble a router over fakes — the one place router test wiring lives. */
export function makeRouterFixture(options: RouterFixtureOptions = {}): RouterFixture {
  const rpc = options.rpc ?? makeFakeRpc();
  const projectManager = options.projectManager ?? makeProjectManagerStub(rpc);
  // 夹具默认内存 store:update() 不落盘 —— 测试绝不写真实用户配置
  // (saveConfig 的持久化路径只由安装/向导与显式注入的 store 触达)。
  const store = options.store ?? makeMemoryStore();
  const auth = options.auth ?? new ChallengeAuth(() => {}, () => {});
  if (!options.auth) {
    auth.loadFromConfig({
      trustedUsers: options.trusted ?? ["matrix:@barry:server"],
      adminUserId: "matrix:@barry:server",
      channels: options.channels ?? {},
    });
  }
  const roomOps = options.roomOps ?? ({ getBotUserId: vi.fn().mockReturnValue("@bot:server") } as unknown as RoomOps);
  const pmctl = new PmctlController({ projectManager, roomOps, store });
  const sendReply = vi.fn(options.sendReply ?? (async () => {}));
  const auditLines: AuditEntry[] = [];
  const deps: MessageRouterDeps = {
    projectManager,
    auth,
    sendReply,
    sendTyping: vi.fn(),
    roomOps,
    store,
    pmctl,
    ...(options.login ? { login: options.login } : {}),
    ...(options.audit
      ? {
          audit: {
            append: (event: string, actor: string, chatId: string, detail?: string) =>
              auditLines.push({ ts: Date.now(), event, actor, chatId, detail }),
          } as never,
        }
      : {}),
    ...options.extra,
  };
  return { router: createMessageRouter(deps), deps, rpc, projectManager, store, auth, roomOps, pmctl, sendReply, auditLines };
}
