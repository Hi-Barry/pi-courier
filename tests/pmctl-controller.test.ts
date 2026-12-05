import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Mock } from "vitest";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { homedir as osHomedir, tmpdir } from "node:os";
import { promisify } from "node:util";
import { ConfigStore } from "../src/config";
import { makeMemoryStore, pinTempLayout } from "./helpers";
import { PmctlController } from "../src/rpc/pmctl-controller";
import { readAvatarBundled } from "../src/space-identity";
import type { ProjectEntry, ProjectManager } from "../src/rpc/project-manager";
import type { RoomOps } from "../src/transports/interface";

/** Direct table tests for the /pmctl controller — the rm confirmation window
 *  and the gate order were historical bug territory and are pinned here
 *  without going through the router. */
/** A spy whose signature is left open on purpose: this table calls these as plain
 * functions and asserts on the arguments, and `ReturnType<typeof vi.fn>` alone is not
 * callable at all. */
type Spy = Mock<(...args: any[]) => any>;

describe("PmctlController", () => {
  let tmpDir: string;
  let pm: Record<string, Spy> & { isMultiProject: boolean };
  let roomOps: Record<string, Spy>;
  let store: ConfigStore;
  let controller: PmctlController;
  let replies: string[];
  let notices: Array<{ roomId: string; text: string }>;
  let suspendedRooms: Set<string>;
  const reply = async (text: string) => {
    replies.push(text);
  };
  const call = { chatId: "!mgmt:server", senderMxid: "@barry:server", isManagementRoom: true, isAdmin: true };
  const handle = (text: string, overrides: Record<string, unknown> = {}) =>
    controller.handle(text, { ...call, ...overrides }, reply);

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-courier-pmctl-"));
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    replies = [];
    notices = [];
    suspendedRooms = new Set();
    const projects = new Map<string, ProjectEntry>();
    pm = {
      isMultiProject: true,
      getRpcForRoom: vi.fn(),
      isProjectRoom: vi.fn().mockReturnValue(false),
      registerProject: vi.fn(),
      listProjects: vi.fn().mockImplementation(() => Array.from(projects.entries())),
      isRunning: vi.fn().mockReturnValue(false),
      removeProject: vi.fn(),
      updateProjectWorkdir: vi.fn(),
      setProjectGuard: vi.fn().mockImplementation((roomId: string, guard: boolean) => {
        const e = projects.get(roomId);
        if (!e) return;
        if (guard) e.guard = true;
        else delete e.guard;
      }),
      renameProject: vi.fn(),
      stopAll: vi.fn(),
      isSuspended: vi.fn().mockReturnValue(false),
      suspendProject: vi.fn().mockImplementation((roomId: string) => {
        suspendedRooms.add(roomId);
      }),
      suspendProjectIfIdle: vi.fn().mockImplementation(async (roomId: string) => {
        suspendedRooms.add(roomId);
        return "suspended" as const;
      }),
      resumeProject: vi.fn().mockImplementation((roomId: string) => {
        suspendedRooms.delete(roomId);
      }),
      isRoomBusy: vi.fn().mockResolvedValue(undefined),
      sessionDirFor: vi.fn().mockImplementation((roomId: string) => {
        const e = projects.get(roomId);
        return e ? `${e.workdir}/.pi-session` : ".pi-session";
      }),
    } as unknown as typeof pm;
    // Seed one project (registerProject is stubbed, so write the map directly).
    (pm.registerProject as ReturnType<typeof vi.fn>).mockImplementation(
      (roomId: string, workdir: string, name?: string) => {
        projects.set(roomId, { name, workdir });
      }
    );
    (pm.removeProject as ReturnType<typeof vi.fn>).mockImplementation((roomId: string) => {
      projects.delete(roomId);
    });
    roomOps = {
      createRoom: vi.fn().mockResolvedValue("!newroom:server"),
      createProjectRoom: vi.fn().mockResolvedValue("!newroom:server"),
      createSpace: vi.fn().mockResolvedValue("!space:server"),
      addRoomToSpace: vi.fn().mockResolvedValue(undefined),
      removeRoomFromSpace: vi.fn().mockResolvedValue(undefined),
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
      // An operator pastes whatever the client shows them; binding stores the id
      // an incoming event actually carries.
      resolveRoomId: vi.fn(async (roomOrAlias: string) =>
        roomOrAlias.startsWith("#") ? "!resolved:server" : roomOrAlias
      ),
    };
    // instanceName is pinned so room-name assertions ("myapp(debian)") don't
    // depend on the machine's hostname (effectiveInstanceName falls back to
    // os.hostname() — runner hostnames differ everywhere).
    // 内存 store(不落盘):测试夹具绝不写真实用户配置。
    store = makeMemoryStore(ConfigStore, {
      managementRooms: [],
      projects: {},
      instanceName: "debian",
      workdir: "/home/you/Projects",
    });
    controller = new PmctlController({
      projectManager: pm as unknown as ProjectManager,
      roomOps: roomOps as unknown as RoomOps,
      store,
      notifyRoom: (roomId, text) => {
        notices.push({ roomId, text });
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  // ---- gates ---------------------------------------------------------------

  it("rejects in single-project mode before any other gate", async () => {
    pm.isMultiProject = false;
    await handle("/pmctl list");
    expect(replies.at(-1)).toContain("单工程模式");
  });

  it("rejects outside the management room", async () => {
    await handle("/pmctl list", { isManagementRoom: false });
    expect(replies.at(-1)).toContain("仅可在管理房间");
  });

  // 工单 sec-pmctl-admin-gate:与 /login /mcp 对齐的 admin 门。space 模式下
  // 配对成功的非 admin trusted 用户被邀入管理房后,此前可 /pmctl rm/mv/rename。

  it("rejects a non-admin inside the management room (admin gate)", async () => {
    await handle("/pmctl list", { isAdmin: false });
    expect(replies.at(-1)).toContain("无权限");
    expect(replies.at(-1)).toContain("仅管理员");
  });

  it("admin gate sits behind the room gate (non-admin outside stays room-rejected)", async () => {
    await handle("/pmctl list", { isAdmin: false, isManagementRoom: false });
    expect(replies.at(-1)).toContain("仅可在管理房间");
  });

  it("non-admin cannot arm or confirm /pmctl rm", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl rm myapp", { isAdmin: false }); // 首发也不得武装确认链
    await handle("/pmctl rm myapp", { isAdmin: false }); // 重发(原确认词)更不得删
    expect(pm.removeProject).not.toHaveBeenCalled();
    expect(roomOps.leaveRoom).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("仅管理员");
  });

  it("reports Matrix-only availability without roomOps", async () => {
    controller = new PmctlController({
      projectManager: pm as unknown as ProjectManager,
      store,
    });
    await handle("/pmctl list");
    expect(replies.at(-1)).toContain("仅 Matrix 部署支持");
  });

  it("/projects is an alias for list, and bare /pmctl defaults to list", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/projects");
    expect(replies.at(-1)).toContain("项目列表");
    await handle("/pmctl");
    expect(replies.at(-1)).toContain("项目列表");
  });

  it("unknown /pmctl operations list the available ones", async () => {
    await handle("/pmctl frobnicate");
    expect(replies.at(-1)).toContain("未知操作: frobnicate");
    expect(replies.at(-1)).toContain("new / list / show / rm / mv / rename");
  });

  it("returns false for non-pmctl commands (caller falls through)", async () => {
    expect(await handle("/new")).toBe(false);
    expect(await handle("/skill:rust review")).toBe(false);
    expect(replies.length).toBe(0);
  });

  // ---- new -------------------------------------------------------------------

  it("creates a project with the pre-resolved invite target and registers it", async () => {
    await handle("/pmctl new myapp");
    expect(roomOps.createProjectRoom).toHaveBeenCalledWith("myapp(debian)", "@barry:server");
    // The invite target is passed as-is — no prefix stripping in the controller.
    expect(String((roomOps.createProjectRoom as ReturnType<typeof vi.fn>).mock.calls[0][1])).not.toContain("matrix:");
    expect(pm.registerProject).toHaveBeenCalledWith("!newroom:server", resolve("/home/you/Projects", "myapp"), "myapp");
    expect(replies.at(-1)).toContain("创建完成");
  });

  it("surfaces room-creation failures and registers nothing", async () => {
    roomOps.createProjectRoom.mockRejectedValue(new Error("Matrix 未连接"));
    await handle("/pmctl new myapp");
    expect(replies.at(-1)).toContain("创建项目失败");
    expect(replies.at(-1)).toContain("Matrix 未连接");
    expect(pm.registerProject).not.toHaveBeenCalled();
  });

  it("brands the brand-new project room with its candy avatar immediately", async () => {
    await handle("/pmctl new myapp");
    // The startup heal only reaches mid-session rooms on the next restart —
    // creation applies the avatar itself (只补缺: no pre-existing avatar here).
    expect(roomOps.getRoomAvatar).toHaveBeenCalledWith("!newroom:server");
    expect(roomOps.uploadMedia).toHaveBeenCalledWith(expect.any(Buffer), "image/png");
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith(
      "!newroom:server",
      "mxc://server/avatar",
      expect.objectContaining({ mimetype: "image/png", w: 256, h: 256 })
    );
    expect(replies.at(-1)).toContain("创建完成");
    expect(replies.at(-1)).not.toContain("头像设置失败");
  });

  it("an avatar failure is cosmetic: the project still completes, note promises self-heal", async () => {
    roomOps.setRoomAvatar.mockRejectedValue(new Error("M_LIMIT_EXCEEDED"));
    await handle("/pmctl new myapp");
    expect(pm.registerProject).toHaveBeenCalledWith("!newroom:server", resolve("/home/you/Projects", "myapp"), "myapp");
    expect(replies.at(-1)).toContain("创建完成");
    expect(replies.at(-1)).toContain("头像设置失败");
    expect(replies.at(-1)).toContain("下次启动自动补");
  });

  it("starts the project pi process eagerly, after the project is registered (票 #209)", async () => {
    await handle("/pmctl new myapp");
    expect(pm.getRpcForRoom).toHaveBeenCalledWith("!newroom:server");
    const registered = (pm.registerProject as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const started = (pm.getRpcForRoom as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(started).toBeGreaterThan(registered);
  });

  it("an eager-start failure keeps the project and lands as a receipt note (票 #209)", async () => {
    (pm.getRpcForRoom as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("spawn pi ENOENT"));
    await handle("/pmctl new myapp");
    expect(pm.registerProject).toHaveBeenCalledWith("!newroom:server", resolve("/home/you/Projects", "myapp"), "myapp");
    expect(replies.at(-1)).toContain("创建完成");
    expect(replies.at(-1)).toContain("项目进程启动失败");
    expect(replies.at(-1)).toContain("spawn pi ENOENT");
  });

  // ---- new: welcome card (spec #208 票2 / #210) --------------------------------

  /** A stub rpc whose session state is `state` — enough for readSessionModelRef. */
  const startWithState = (state: unknown) => {
    const rpc = { requireClient: () => ({ getState: () => state }) };
    (pm.getRpcForRoom as ReturnType<typeof vi.fn>).mockResolvedValue(rpc);
  };

  it("welcomes the new project room with the real session model (票 #210)", async () => {
    startWithState({ model: { provider: "opencode-go", id: "deepseek-v4.1-flash" } });
    await handle("/pmctl new myapp");
    expect(notices).toHaveLength(1);
    expect(notices[0].roomId).toBe("!newroom:server");
    expect(notices[0].text).toContain("myapp 已上线");
    expect(notices[0].text).toContain("`opencode-go/deepseek-v4.1-flash`");
    expect(notices[0].text).toContain("/help");
    expect(replies.at(-1)).toContain("创建完成");
    expect(replies.at(-1)).not.toContain("欢迎消息发送失败");
  });

  it("omits the model line when the session state has none (票 #210)", async () => {
    startWithState({});
    await handle("/pmctl new myapp");
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain("myapp 已上线");
    expect(notices[0].text).not.toContain("当前模型");
  });

  it("a welcome send failure is a note; the project still completes (票 #210)", async () => {
    startWithState({ model: { provider: "p", id: "m" } });
    controller = new PmctlController({
      projectManager: pm as unknown as ProjectManager,
      roomOps: roomOps as unknown as RoomOps,
      store,
      notifyRoom: () => Promise.reject(new Error("M_FORBIDDEN")),
    });
    await handle("/pmctl new myapp");
    expect(pm.registerProject).toHaveBeenCalled();
    expect(replies.at(-1)).toContain("创建完成");
    expect(replies.at(-1)).toContain("欢迎消息发送失败");
    expect(replies.at(-1)).toContain("M_FORBIDDEN");
  });

  it("a start failure skips the welcome card entirely (票 #209×#210)", async () => {
    (pm.getRpcForRoom as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("boom"));
    await handle("/pmctl new myapp");
    expect(notices).toHaveLength(0);
    expect(replies.at(-1)).toContain("项目进程启动失败");
  });

  // ---- label validation (spec #34 票2) ----------------------------------------

  it("rejects new-project names that would break the log label format", async () => {
    await handle("/pmctl new a]b");
    expect(replies.at(-1)).toContain("方括号");
    await handle(`/pmctl new ${"x".repeat(31)}`);
    expect(replies.at(-1)).toContain("30");
    expect(roomOps.createProjectRoom).not.toHaveBeenCalled();
    expect(pm.registerProject).not.toHaveBeenCalled();
  });

  it("rejects a new name colliding case-insensitively with an existing label", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "MyApp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl new myapp");
    expect(replies.at(-1)).toContain("MyApp");
    expect(roomOps.createProjectRoom).not.toHaveBeenCalled();
  });

  it("rejects rename to a name colliding with another project (case-insensitive)", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!a:server", { name: "alpha", workdir: "/w/a" }],
      ["!b:server", { name: "beta", workdir: "/w/b" }],
    ]);
    await handle("/pmctl rename alpha BETA");
    expect(replies.at(-1)).toContain("大小写");
    expect(pm.renameProject).not.toHaveBeenCalled();
  });

  it("renaming a project to its own name is not a self-collision", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!a:server", { name: "alpha", workdir: "/w/a" }],
      ["!b:server", { name: "beta", workdir: "/w/b" }],
    ]);
    await handle("/pmctl rename alpha alpha");
    expect(pm.renameProject).toHaveBeenCalledWith("!a:server", "alpha");
  });

  // ---- v5 rename avatar re-pick ---------------------------------------------

  function seedProject(roomId: string, name: string, extra: Record<string, unknown> = {}) {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([[roomId, { name, workdir: `/w/${name}` }]]);
    store.update({ projects: { ...(store.get().projects ?? {}), [roomId]: { name, workdir: `/w/${name}`, ...extra } } });
  }
  function renameProjectUpdatesStore() {
    (pm.renameProject as ReturnType<typeof vi.fn>).mockImplementation((roomId: string, name: string) => {
      const projects = { ...(store.get().projects ?? {}) };
      if (projects[roomId]) projects[roomId] = { ...projects[roomId], name };
      store.update({ projects });
    });
  }

  it("v5 rename re-picks the pool avatar when the bucket changes", async () => {
    renameProjectUpdatesStore();
    seedProject("!a:server", "alpha"); // slot 3 → room-04
    await handle("/pmctl rename alpha beta"); // slot 9 → room-10
    const upload = roomOps.uploadMedia as ReturnType<typeof vi.fn>;
    expect(upload.mock.calls.length).toBe(1);
    expect((upload.mock.calls[0]?.[0] as Buffer).equals(readAvatarBundled("room-10.png"))).toBe(true);
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!a:server", "mxc://server/avatar", expect.anything());
    expect(replies.at(-1)).toContain("beta");
  });

  it("v5 rename within the same bucket skips the re-upload", async () => {
    renameProjectUpdatesStore();
    seedProject("!a:server", "alpha"); // slot 3
    await handle("/pmctl rename alpha theta"); // also slot 3 → same image
    expect(roomOps.uploadMedia).not.toHaveBeenCalled();
    expect(roomOps.setRoomAvatar).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("theta");
  });

  it("v5 rename keeps a custom-avatar room on its desired state", async () => {
    renameProjectUpdatesStore();
    const face = join(tmpDir, "face.png");
    writeFileSync(face, readAvatarBundled("room-24.png"));
    seedProject("!a:server", "alpha", { avatar: face });
    await handle("/pmctl rename alpha beta");
    const upload = roomOps.uploadMedia as ReturnType<typeof vi.fn>;
    expect(upload.mock.calls.some((c) => c[1] === "image/png" && (c[0] as Buffer).equals(readAvatarBundled("room-24.png")))).toBe(true);
    expect(store.get().roomAvatarRefs?.["!a:server"]?.sha256).toBe(
      createHash("sha256").update(readAvatarBundled("room-24.png")).digest("hex")
    );
  });

  it("v5 rename avatar failure is a non-fatal note on the reply", async () => {
    renameProjectUpdatesStore();
    seedProject("!a:server", "alpha");
    (roomOps.setRoomAvatar as ReturnType<typeof vi.fn>).mockRejectedValue(new Error("M_LIMITED"));
    await handle("/pmctl rename alpha beta");
    expect(replies.at(-1)).toContain("头像更新失败");
    expect(replies.at(-1)).toContain("beta");
    expect(pm.renameProject).toHaveBeenCalled();
  });

  it("rejects rename with brackets", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!a:server", { name: "alpha", workdir: "/w/a" }],
    ]);
    await handle("/pmctl rename alpha [oops]");
    expect(replies.at(-1)).toContain("方括号");
    expect(pm.renameProject).not.toHaveBeenCalled();
  });

  // ---- labels resolve via projectLabelOf (name ?? workdir basename) -----------

  it("lists unnamed projects by workdir basename, findable by it", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!legacy:server", { workdir: "/w/legacy-app" }],
    ]);
    await handle("/pmctl list");
    expect(replies.at(-1)).toContain("legacy-app");
    expect(replies.at(-1)).not.toContain("!legacy:server —");
    await handle("/pmctl show legacy-app");
    expect(replies.at(-1)).toContain("📁 项目: legacy-app");
  });

  it("NFKC 变体拼写能按名解析到存量标签(工单 fix-label-nfkc-two-side-normalization)", async () => {
    // 存量标签是全角 Ａpp:旧实现只有输入侧做 NFKC,存量侧只折叠 →
    // 半角变体 targetKey="app" 与存量 "ａ" 永远失配,notFound
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "Ａpp", workdir: "/w/app" }],
    ]);
    await handle("/pmctl show App");
    expect(replies.at(-1)).toContain("📁 项目: Ａpp");
  });

  // ---- rm: the 60-second confirmation window ---------------------------------

  it("arms on first rm, confirms on the second within the window", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);

    await handle("/pmctl rm myapp");
    expect(pm.removeProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("确认删除");

    await handle("/pmctl rm myapp");
    expect(pm.removeProject).toHaveBeenCalledWith("!proj:server");
    expect(roomOps.leaveRoom).toHaveBeenCalledWith("!proj:server", "项目已删除");
    expect(replies.at(-1)).toContain("已删除");
  });

  it("the room-death purge hook fires once on confirmed rm — never on arm/cancel/expiry", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    const onRoomRemoved = vi.fn();
    controller.onRoomRemoved = onRoomRemoved;

    await handle("/pmctl rm myapp"); // arm only
    expect(onRoomRemoved).not.toHaveBeenCalled();
    await handle("/pmctl rm cancel"); // cancel clears
    expect(onRoomRemoved).not.toHaveBeenCalled();

    await handle("/pmctl rm myapp"); // arm again
    vi.setSystemTime(1_000_000 + 61_000); // expiry → re-arm, no delete
    await handle("/pmctl rm myapp");
    expect(onRoomRemoved).not.toHaveBeenCalled();

    vi.setSystemTime(1_000_000 + 62_000);
    await handle("/pmctl rm myapp"); // arm
    await handle("/pmctl rm myapp"); // confirm
    expect(onRoomRemoved).toHaveBeenCalledTimes(1);
    expect(onRoomRemoved).toHaveBeenCalledWith("!proj:server");
  });

  it("a throwing purge hook never breaks the rm flow (best-effort by contract)", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    controller.onRoomRemoved = vi.fn().mockRejectedValue(new Error("ledger unreadable"));

    await handle("/pmctl rm myapp");
    await handle("/pmctl rm myapp");
    expect(pm.removeProject).toHaveBeenCalledWith("!proj:server");
    expect(roomOps.leaveRoom).toHaveBeenCalled();
    expect(replies.at(-1)).toContain("已删除");
  });

  it("cancel clears the armed confirmation both ways", async () => {
    await handle("/pmctl rm cancel");
    expect(replies.at(-1)).toContain("当前没有待确认的删除操作");

    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl rm myapp"); // arm
    await handle("/pmctl rm cancel"); // clear
    expect(replies.at(-1)).toContain("已取消删除");

    // After cancel the confirmation is re-armed, not immediately executed.
    await handle("/pmctl rm myapp");
    expect(pm.removeProject).not.toHaveBeenCalled();
  });

  it("an expired confirmation times out and re-arms — nothing is deleted", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);

    await handle("/pmctl rm myapp"); // arm at t=1_000_000
    vi.setSystemTime(1_000_000 + 61_000); // window expired
    await handle("/pmctl rm myapp");
    expect(replies.at(-2)).toContain("上次确认已超时");
    expect(replies.at(-1)).toContain("确认删除");
    expect(pm.removeProject).not.toHaveBeenCalled();
  });

  it("a stale confirmation for room A never deletes room B", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!projA:server", { name: "alpha", workdir: "/w/a" }],
      ["!projB:server", { name: "beta", workdir: "/w/b" }],
    ]);

    await handle("/pmctl rm alpha"); // arm A
    vi.setSystemTime(1_000_000 + 61_000); // expire A's confirmation
    await handle("/pmctl rm beta"); // different target: timeout notice + arm B
    expect(replies.at(-2)).toContain("上次确认已超时");
    expect(pm.removeProject).not.toHaveBeenCalled(); // neither project touched

    await handle("/pmctl rm beta"); // confirm B within its fresh window
    expect(pm.removeProject).toHaveBeenCalledTimes(1);
    expect(pm.removeProject).toHaveBeenCalledWith("!projB:server");
    expect(pm.removeProject).not.toHaveBeenCalledWith("!projA:server");
  });

  // ---- mv / rename ------------------------------------------------------------

  it("mv resolves the new workdir against the project root", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl mv myapp myapp-v2");
    // resolve() 镜像产品的 root+name 解析:POSIX 下与原字面量等价,
    // win32 下夹具的 POSIX 根会被解析出盘符前缀,期望值必须同源。
    expect(pm.updateProjectWorkdir).toHaveBeenCalledWith("!proj:server", resolve("/home/you/Projects", "myapp-v2"));
    expect(replies.at(-1)).toContain("已迁移");
  });

  it("mv rejects a relative path that escapes the project root (audit batch 1 票9)", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl mv myapp ../../etc");
    expect(pm.updateProjectWorkdir).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("逃出工程根");
    expect(replies.at(-1)).toContain("../../etc");
  });

  it("path guard keeps ~/ expansion and absolute paths first-class (audit batch 1 票9)", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl mv myapp ~/elsewhere");
    expect(pm.updateProjectWorkdir).toHaveBeenCalledWith("!proj:server", join(osHomedir(), "elsewhere"));

    await handle("/pmctl mv myapp /opt/elsewhere");
    expect(pm.updateProjectWorkdir).toHaveBeenCalledWith("!proj:server", "/opt/elsewhere");
  });

  it("new rejects a root-escaping workdir before any side effect (audit batch 1 票9)", async () => {
    await handle("/pmctl new evil ../../elsewhere");
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(roomOps.createRoom).not.toHaveBeenCalled();
    expect(roomOps.createProjectRoom).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("逃出工程根");
  });

  // ---- win32 path guards (issue #190) --------------------------------------

  /** Rebuild the controller with a pinned platform (the guard seam). */
  const withPlatform = (platform: NodeJS.Platform) =>
    new PmctlController({
      projectManager: pm as unknown as ProjectManager,
      roomOps: roomOps as unknown as RoomOps,
      store,
      platform,
    });

  // The path guard is declared POSIX-only, so arming it on Windows is refused
  // rather than silently reporting protection the platform cannot give. Off has
  // to keep working: a binding made on Linux is cleaned up where it is found.
  it("guard on is refused on win32, guard off is not", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    controller = withPlatform("win32");
    await handle("/pmctl guard !room:server on");
    expect(pm.setProjectGuard).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("Windows");
    await handle("/pmctl guard !room:server off");
    expect(pm.setProjectGuard).toHaveBeenCalledWith("!room:server", false);
  });

  it("new on win32: DOS reserved workdir refused before any side effect", async () => {
    controller = withPlatform("win32");
    await handle("/pmctl new myapp con");
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(roomOps.createRoom).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("系统保留名");
    expect(replies.at(-1)).toContain("con");
  });

  it("new on win32: NTFS-illegal characters in the workdir refused", async () => {
    controller = withPlatform("win32");
    await handle("/pmctl new myapp a?b");
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("非法字符");
  });

  it("new on win32: over-long workdir refused with the measured length", async () => {
    controller = withPlatform("win32");
    const long = "name-" + "x".repeat(300);
    await handle(`/pmctl new myapp ${long}`);
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("过长");
  });

  it("new on POSIX: reserved-looking names stay untouched (control case)", async () => {
    // Platform pinned to linux: on a Windows CI runner the default controller
    // correctly applies the win32 guard — the control case must pin the POSIX
    // path it asserts, not inherit the host platform (first CI run on
    // windows-latest failed on exactly this assumption).
    controller = withPlatform("linux");
    await handle("/pmctl new myapp con");
    expect(pm.registerProject).toHaveBeenCalled();
  });

  it("new on win32: a workdir colliding case-insensitively with another project is refused", async () => {
    controller = withPlatform("win32");
    // 绝对路径直通 resolveProjectPath(Linux 测试机上 POSIX 语义也原样保留),
    // 让大小写冲突检查成为唯一命中的守卫。
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "Foo", workdir: "/Projects/Foo" }],
    ]);
    await handle("/pmctl new bar /projects/foo");
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("指向同一处");
    expect(replies.at(-1)).toContain("Foo");
  });

  it("mv on win32: moving onto another project's dir (case variant) refused; own dir is not a self-clash", async () => {
    controller = withPlatform("win32");
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!a:server", { name: "Alpha", workdir: "/Projects/Alpha" }],
      ["!b:server", { name: "Beta", workdir: "/Projects/Beta" }],
    ]);
    // onto Alpha from Beta — refused
    await handle("/pmctl mv Beta /projects/alpha");
    expect(pm.updateProjectWorkdir).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("指向同一处");
    // onto its own path (case variant) — allowed, self is excluded
    await handle("/pmctl mv Beta /projects/BETA");
    expect(pm.updateProjectWorkdir).toHaveBeenCalledWith("!b:server", "/projects/BETA");
  });

  it("rename syncs the room name and surfaces roomOps failures", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    await handle("/pmctl rename myapp newname");
    expect(pm.renameProject).toHaveBeenCalledWith("!proj:server", "newname");
    expect(roomOps.setRoomName).toHaveBeenCalledWith("!proj:server", "newname");
    expect(replies.at(-1)).toContain("✏️");

    roomOps.setRoomName.mockRejectedValue(new Error("没有权限"));
    await handle("/pmctl rename myapp newer");
    expect(replies.at(-1)).toContain("房间改名失败");
    expect(replies.at(-1)).toContain("没有权限");
  });

  // ---- space hooks (spec #16 ticket 3) ----------------------------------------
  // Space-active controllers get a fresh store via the constructor (no
  // store.update — the ConfigStore would persist to the real home dir).

  function spaceController(spaceActive = true) {
    const spaceStore = makeMemoryStore(ConfigStore, {
      managementRooms: [],
      projects: {},
      workdir: "/home/you/Projects",
      multiProject: true,
      ...(spaceActive ? { space: { enabled: true, roomId: "!space:server" } } : {}),
    });
    return new PmctlController({
      projectManager: pm as unknown as ProjectManager,
      roomOps: roomOps as unknown as RoomOps,
      store: spaceStore,
    });
  }

  it("new files the project room under the active space", async () => {
    await spaceController().handle("/pmctl new myapp", call, reply);
    expect(roomOps.addRoomToSpace).toHaveBeenCalledWith("!space:server", "!newroom:server");
    expect(replies.at(-1)).toContain("创建完成");
  });

  it("new link failure never fails the project (warn note appended)", async () => {
    roomOps.addRoomToSpace.mockRejectedValue(new Error("M_FORBIDDEN"));
    await spaceController().handle("/pmctl new myapp", call, reply);
    expect(pm.registerProject).toHaveBeenCalledWith("!newroom:server", resolve("/home/you/Projects", "myapp"), "myapp");
    expect(replies.at(-1)).toContain("创建完成");
    expect(replies.at(-1)).toContain("挂入空间失败");
  });

  it("new without the space (off or not yet created) links nothing", async () => {
    await spaceController(false).handle("/pmctl new myapp", call, reply);
    expect(roomOps.addRoomToSpace).not.toHaveBeenCalled();
    // The default beforeEach store (no space fields at all) behaves the same.
    await handle("/pmctl new other");
    expect(roomOps.addRoomToSpace).not.toHaveBeenCalled();
  });

  it("rm unlinks from the space BEFORE leaving (no ghost entry)", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    const c = spaceController(); // one instance — the rm window is instance state
    await c.handle("/pmctl rm myapp", call, reply); // arm
    await c.handle("/pmctl rm myapp", call, reply); // confirm
    expect(roomOps.removeRoomFromSpace).toHaveBeenCalledWith("!space:server", "!proj:server");
    expect(roomOps.leaveRoom).toHaveBeenCalledWith("!proj:server", "项目已删除");
    const unlink = (roomOps.removeRoomFromSpace as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    const leave = (roomOps.leaveRoom as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0];
    expect(unlink).toBeLessThan(leave);
  });

  it("rm unlink failure warns but still leaves the room", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    roomOps.removeRoomFromSpace.mockRejectedValue(new Error("M_FORBIDDEN"));
    const c = spaceController();
    await c.handle("/pmctl rm myapp", call, reply); // arm
    await c.handle("/pmctl rm myapp", call, reply); // confirm
    expect(roomOps.leaveRoom).toHaveBeenCalledWith("!proj:server", "项目已删除");
    expect(replies.some((r) => r.includes("从空间移除失败"))).toBe(true);
  });

  it("rm without the space unlinks nothing", async () => {
    (pm.listProjects as ReturnType<typeof vi.fn>).mockReturnValue([
      ["!proj:server", { name: "myapp", workdir: "/w/myapp" }],
    ]);
    const c = spaceController(false);
    await c.handle("/pmctl rm myapp", call, reply); // arm
    await c.handle("/pmctl rm myapp", call, reply); // confirm
    expect(roomOps.removeRoomFromSpace).not.toHaveBeenCalled();
    expect(roomOps.leaveRoom).toHaveBeenCalledWith("!proj:server", "项目已删除");
  });

  // ---- new: unified trusted-user elevation (issue #42) -------------------------
  // /pmctl new elevates EVERY trusted user in the new room via the shared
  // space.ts path. Elevation writes config (powerElevatedUsers bookkeeping)
  // through store.update(), so these tests isolate os.homedir() into a tmpDir
  // (same doMock pattern as tests/space.test.ts) — the real ~/.pi config must
  // never be touched.

  function makeIsolatedPmMock() {
    const projects = new Map<string, ProjectEntry>();
    return {
      isMultiProject: true,
      isProjectRoom: vi.fn().mockReturnValue(false),
      registerProject: vi.fn((roomId: string, workdir: string, name?: string) => {
        projects.set(roomId, { name, workdir });
      }),
      listProjects: vi.fn(() => Array.from(projects.entries())),
      isRunning: vi.fn().mockReturnValue(false),
      // 票 #209 急启动:成功路径的桩(缺了它,急启动会在这些用例里假性失败,
      // 回执混进"启动失败"附注 —— 评审修正)。
      getRpcForRoom: vi.fn().mockResolvedValue(undefined),
      renameProject: vi.fn(),
      updateProjectWorkdir: vi.fn(),
      stopAll: vi.fn(),
      // 票01(spec #299):mv 回执的会话目录名走本单点(假件按固定路径回)。
      sessionDirFor: vi.fn().mockImplementation((roomId: string) => {
        const e = projects.get(roomId);
        return e ? `${e.workdir}/.pi-session` : ".pi-session";
      }),
    };
  }

  function makeIsolatedRoomOps(overrides: Record<string, unknown> = {}): Record<string, ReturnType<typeof vi.fn>> {
    return {
      createProjectRoom: vi.fn().mockResolvedValue("!newroom:server"),
      setUserPowerLevel: vi.fn().mockResolvedValue(undefined),
      getPowerLevels: vi.fn().mockResolvedValue(undefined),
      addRoomToSpace: vi.fn().mockResolvedValue(undefined),
      removeRoomFromSpace: vi.fn().mockResolvedValue(undefined),
      setRoomName: vi.fn().mockResolvedValue(undefined),
      leaveRoom: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  async function isolatedController(
    configOverrides: Record<string, unknown> = {},
    roomOpsOverrides: Record<string, unknown> = {},
    controllerOverrides: Record<string, unknown> = {}
  ) {
    vi.resetModules();
    const homedirMock = async () => {
      const actual = await vi.importActual<typeof import("os")>("os");
      return { ...actual, homedir: () => tmpDir };
    };
    vi.doMock("os", homedirMock);
    vi.doMock("node:os", homedirMock);
    const config = await import("../src/config");
    const { ConfigStore: IsolatedStore } = config;
    // CI 上 vi.doMock("os") 对 src/config 内部 import 不生效(见 src/config.ts
    // 布局缝注释),显式钉布局才能保证 update() 只写临时目录(issue #383)。
    pinTempLayout(config, tmpDir);
    const { PmctlController: IsolatedPmctlController } = await import("../src/rpc/pmctl-controller");
    // resetModules 重建了 i18n 模块图 —— 全局 setup 的 zh 锚要重新落上。
    const i18n = await import("../src/i18n/index");
    i18n.setLocale("zh");
    const store = makeMemoryStore(IsolatedStore, {
      managementRooms: [],
      projects: {},
      workdir: "/home/you/Projects",
      ...configOverrides,
    });
    const pmMock = makeIsolatedPmMock();
    const ops = makeIsolatedRoomOps(roomOpsOverrides);
    const isolatedReplies: string[] = [];
    const isolatedReply = async (text: string) => {
      isolatedReplies.push(text);
    };
    const ctl = new IsolatedPmctlController({
      projectManager: pmMock as unknown as ProjectManager,
      roomOps: ops as unknown as RoomOps,
      store,
      ...controllerOverrides,
    });
    const handleIsolated = (text: string) =>
      ctl.handle(text, { chatId: "!mgmt:server", senderMxid: "@barry:server", isManagementRoom: true, isAdmin: true }, isolatedReply);
    return { store, ops, pmMock, replies: isolatedReplies, handle: handleIsolated };
  }

  it("/pmctl new elevates every trusted user in the new room and books the elevation", async () => {
    const { handle, ops, store, replies } = await isolatedController({
      auth: { trustedUsers: ["matrix:@barry:server", "matrix:@carol:server"] },
    });
    await handle("/pmctl new myapp");
    // All trusted users (sender or not), in native MXID form, at PL 100.
    expect(ops.setUserPowerLevel).toHaveBeenCalledWith("!newroom:server", "@barry:server", 100);
    expect(ops.setUserPowerLevel).toHaveBeenCalledWith("!newroom:server", "@carol:server", 100);
    // Both were actually elevated from below 100 — both are booked (namespaced).
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
    expect(replies.at(-1)).toContain("创建完成");
  });

  it("/pmctl new elevation failure warns but the project is still created", async () => {
    const { handle, ops, pmMock, replies } = await isolatedController(
      { auth: { trustedUsers: ["matrix:@barry:server"] } },
      { setUserPowerLevel: vi.fn().mockRejectedValue(new Error("没有权限")) }
    );
    await handle("/pmctl new myapp");
    expect(ops.setUserPowerLevel).toHaveBeenCalledWith("!newroom:server", "@barry:server", 100);
    expect(pmMock.registerProject).toHaveBeenCalledWith("!newroom:server", resolve("/home/you/Projects", "myapp"), "myapp");
    expect(replies.some((r) => r.includes("信任用户补权失败"))).toBe(true);
    expect(replies.at(-1)).toContain("创建完成");
  });

  // ---- 票03(spec #299):项目房元数据 --------------------------------------

  it("/pmctl new writes project-room metadata (name + git facts) from the probe seam", async () => {
    const { handle, ops, replies } = await isolatedController(
      {},
      { setProjectMeta: vi.fn().mockResolvedValue(undefined) },
      { probeGit: async () => ({ gitUrl: "https://github.com/x/y.git", defaultBranch: "main" }) }
    );
    await handle("/pmctl new myapp");
    expect((ops["setProjectMeta"] as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith("!newroom:server", {
      name: "myapp",
      gitUrl: "https://github.com/x/y.git",
      defaultBranch: "main",
    });
    expect(replies.at(-1)).toContain("创建完成");
  });

  it("/pmctl new without a git repo still writes name-only metadata (URL 可后补)", async () => {
    const { handle, ops } = await isolatedController(
      {},
      { setProjectMeta: vi.fn().mockResolvedValue(undefined) },
      { probeGit: async () => undefined }
    );
    await handle("/pmctl new myapp");
    expect((ops["setProjectMeta"] as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith("!newroom:server", { name: "myapp" });
  });

  it("/pmctl new metadata write failure only appends a note — the project is still created", async () => {
    const { handle, pmMock, replies } = await isolatedController(
      {},
      { setProjectMeta: vi.fn().mockRejectedValue(new Error("权限不足")) }
    );
    await handle("/pmctl new myapp");
    expect(pmMock.registerProject).toHaveBeenCalled();
    expect(replies.some((r) => r.includes("元数据写入失败"))).toBe(true);
    expect(replies.at(-1)).toContain("创建完成");
  });

  it("/pmctl rename syncs the metadata name (best-effort)", async () => {
    const { handle, ops, pmMock } = await isolatedController(
      {},
      {
        getProjectMeta: vi.fn().mockResolvedValue({ name: "old", gitUrl: "https://x/y.git" }),
        setProjectMeta: vi.fn().mockResolvedValue(undefined),
      }
    );
    pmMock.registerProject("!a:server", "/w", "old");
    await handle("/pmctl rename old newname");
    expect((ops["setProjectMeta"] as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith("!a:server", {
      name: "newname",
      gitUrl: "https://x/y.git",
    });
  });

  it("/pmctl rename keeps metadata untouched when the name is unchanged (no redundant write)", async () => {
    const { handle, ops, pmMock } = await isolatedController(
      {},
      {
        getProjectMeta: vi.fn().mockResolvedValue({ name: "same", gitUrl: "https://x/y.git" }),
        setProjectMeta: vi.fn().mockResolvedValue(undefined),
      }
    );
    pmMock.registerProject("!a:server", "/w", "same");
    await handle("/pmctl rename same same");
    expect((ops["setProjectMeta"] as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
  });

  it("/pmctl mv re-probes git facts and rewrites metadata (URL 后补/防陈旧,评审整改)", async () => {
    const { handle, ops, pmMock } = await isolatedController(
      {},
      {
        getProjectMeta: vi.fn().mockResolvedValue({ name: "old", gitUrl: "https://old.git" }),
        setProjectMeta: vi.fn().mockResolvedValue(undefined),
      },
      { probeGit: async () => ({ gitUrl: "https://github.com/x/y.git", defaultBranch: "main" }) }
    );
    pmMock.registerProject("!a:server", "/w/old", "old");
    await handle("/pmctl mv old newdir");
    expect((ops["setProjectMeta"] as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith("!a:server", {
      name: "old",
      gitUrl: "https://github.com/x/y.git",
      defaultBranch: "main",
    });
  });

  // ---- 票04(spec #299):客座认领流 /pmctl claim ---------------------------

  // 工厂而非共享常量:reject 路径的 splice 会原地改数组,共享常量会跨用例污染。
  const pendingSeed = () => ({
    collab: {
      pendingClaims: [{ roomId: "!g:server", url: "https://github.com/x/y.git", projectName: "y", at: 1 }],
    },
  });
  const execFileP = promisify(execFile);

  it("/pmctl claim with no pending invites answers empty", async () => {
    const { handle, replies } = await isolatedController();
    await handle("/pmctl claim");
    expect(replies.at(-1)).toContain("没有待认领");
  });

  it("/pmctl claim <n> clones, binds as guest, self-registers the bot, notifies the room, clears the invite", async () => {
    const cloneRepo = vi.fn().mockResolvedValue(undefined);
    const notifyRoom = vi.fn().mockResolvedValue(undefined);
    const { handle, ops, pmMock, store, replies } = await isolatedController(
      pendingSeed(),
      { getBotUserId: vi.fn().mockReturnValue("@bot:server"), registerRoomBot: vi.fn().mockResolvedValue(undefined) },
      { cloneRepo, notifyRoom }
    );
    await handle("/pmctl claim 1");
    const dest = resolve("/home/you/Projects", "y");
    expect(cloneRepo).toHaveBeenCalledWith("https://github.com/x/y.git", dest);
    expect(pmMock.registerProject).toHaveBeenCalledWith("!g:server", dest, "y", "guest");
    expect(store.get().collab?.pendingClaims ?? []).toEqual([]);
    expect(ops["registerRoomBot"]).toHaveBeenCalledWith("!g:server", "@bot:server");
    expect(notifyRoom).toHaveBeenCalledWith("!g:server", expect.stringContaining("协作模式"));
    expect(replies.at(-1)).toContain("已认领");
  });

  it("/pmctl claim into an occupied non-repo dir asks for another dir and keeps the invite", async () => {
    mkdirSync(join(tmpDir, "occ"), { recursive: true });
    const cloneRepo = vi.fn();
    const { handle, store, replies } = await isolatedController(
      pendingSeed(),
      { getBotUserId: vi.fn().mockReturnValue("@bot:server") },
      { cloneRepo }
    );
    await handle("/pmctl claim 1 ~/occ");
    expect(replies.at(-1)).toContain("已存在且不是该仓库的克隆");
    expect(cloneRepo).not.toHaveBeenCalled();
    expect(store.get().collab?.pendingClaims).toHaveLength(1);
  });

  it("/pmctl claim binds an existing clone when the remote matches (no re-clone)", async () => {
    const occ = join(tmpDir, "occ2");
    mkdirSync(occ, { recursive: true });
    await execFileP("git", ["-C", occ, "init"]);
    await execFileP("git", ["-C", occ, "remote", "add", "origin", "https://github.com/x/y.git"]);
    const cloneRepo = vi.fn();
    const { handle, pmMock, replies } = await isolatedController(
      pendingSeed(),
      { getBotUserId: vi.fn().mockReturnValue("@bot:server") },
      { cloneRepo }
    );
    await handle("/pmctl claim 1 ~/occ2");
    expect(cloneRepo).not.toHaveBeenCalled();
    expect(pmMock.registerProject).toHaveBeenCalledWith("!g:server", occ, "y", "guest");
    expect(replies.at(-1)).toContain("已有克隆");
  });

  it("/pmctl claim reject removes the invite without binding", async () => {
    const cloneRepo = vi.fn();
    const { handle, store, replies } = await isolatedController(
      pendingSeed(),
      { getBotUserId: vi.fn().mockReturnValue("@bot:server") },
      { cloneRepo }
    );
    await handle("/pmctl claim reject 1");
    expect(replies.at(-1)).toContain("已拒绝");
    expect(store.get().collab?.pendingClaims ?? []).toEqual([]);
  });

  it("/pmctl claim rejects out-of-range indexes", async () => {
    const { handle, replies } = await isolatedController(pendingSeed());
    await handle("/pmctl claim 5");
    expect(replies.at(-1)).toContain("序号无效");
  });

  it("/pmctl claim keeps the invite when clone fails (retryable)", async () => {
    const cloneRepo = vi.fn().mockRejectedValue(new Error("网络不通"));
    const { handle, store, replies } = await isolatedController(
      pendingSeed(),
      { getBotUserId: vi.fn().mockReturnValue("@bot:server") },
      { cloneRepo }
    );
    await handle("/pmctl claim 1");
    expect(replies.at(-1)).toContain("clone 失败");
    expect(store.get().collab?.pendingClaims).toHaveLength(1);
  });


  // ---- 票09(spec #299):拉客 + worktree 建房 --------------------------------
describe("PmctlController share & wt (spec #299 票09)", () => {
  it("/pmctl share invites the peer bot into the project room", async () => {
    const { handle, ops, pmMock, replies } = await isolatedController(
      {},
      { inviteUser: vi.fn().mockResolvedValue(undefined) }
    );
    pmMock.registerProject("!proj:server", "/w/p", "proj");
    await handle("/pmctl share proj @peerbot:server");
    expect(ops["inviteUser"]).toHaveBeenCalledWith("!proj:server", "@peerbot:server");
    expect(replies.at(-1)).toContain("已邀请");
  });

  it("/pmctl share usage on missing/invalid mxid; invite failure surfaces the error", async () => {
    const { handle, replies } = await isolatedController(
      {},
      { inviteUser: vi.fn().mockRejectedValue(new Error("没有权限")) }
    );
    await handle("/pmctl share");
    expect(replies.at(-1)).toContain("用法");
    const { handle: h2, replies: r2, pmMock: pm2 } = await isolatedController(
      {},
      { inviteUser: vi.fn().mockRejectedValue(new Error("没有权限")) }
    );
    pm2.registerProject("!p:server", "/w/p", "p");
    await h2("/pmctl share p @peerbot:server");
    expect(r2.at(-1)).toContain("邀请失败");
  });

  it("/pmctl wt creates a worktree via the seam and runs the full new-project flow", async () => {
    const worktreeAdd = vi.fn().mockResolvedValue(undefined);
    const { handle, pmMock, replies } = await isolatedController(
      {},
      {},
      { worktreeAdd }
    );
    pmMock.registerProject("!p:server", "/w/src", "proj");
    await handle("/pmctl wt proj feature-x");
    expect(worktreeAdd).toHaveBeenCalledWith("/w/src", resolve("/home/you/Projects", "proj-feature-x"), "feature-x");
    // 复用 newProject 全流程:登记落榜(项目名 proj-feature-x)
    expect(pmMock.registerProject).toHaveBeenCalledWith("!newroom:server", resolve("/home/you/Projects", "proj-feature-x"), "proj-feature-x");
    expect(replies.at(-1)).toContain("创建完成");
  });

  it("/pmctl wt pre-validates the derived label BEFORE touching git (no orphan worktree)", async () => {
    const worktreeAdd = vi.fn();
    const { handle, pmMock, replies } = await isolatedController(
      {},
      {},
      { worktreeAdd }
    );
    pmMock.registerProject("!p:server", "/w/src", "proj");
    pmMock.registerProject("!q:server", "/w/q", "proj-feature-x");
    await handle("/pmctl wt proj feature-x"); // 派生标签与存量撞名 → git 不落地
    expect(worktreeAdd).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("❌");
  });

  it("/pmctl wt refuses an existing dir and surfaces worktree failures", async () => {
    // 目录撞名:派生目标 <项目根>/proj-feat 已存在 → 拒绝,不碰 worktree
    // (isolated 夹具 homedir 指向 tmpDir,workdir 也指过去,避免越出沙箱建目录)
    mkdirSync(join(tmpDir, "proj-feat"), { recursive: true });
    const worktreeAdd = vi.fn();
    const { handle, replies, pmMock } = await isolatedController(
      { workdir: tmpDir },
      {},
      { worktreeAdd }
    );
    pmMock.registerProject("!p:server", "/w/src", "proj");
    await handle("/pmctl wt proj feat");
    expect(replies.at(-1)).toContain("已存在");
    expect(worktreeAdd).not.toHaveBeenCalled();
    const { handle: h2, replies: r2, pmMock: pm3 } = await isolatedController(
      {},
      {},
      { worktreeAdd: vi.fn().mockRejectedValue(new Error("分支冲突")) }
    );
    pm3.registerProject("!p:server", "/w/src", "proj");
    await h2("/pmctl wt proj feature-y");
    expect(r2.at(-1)).toContain("worktree 创建失败");
  });
});


  // ---- binding a channel to a directory (docs/specs/path-guard.md) --------

  // The headline rule: guarding one channel must not ask the operator to switch
  // the whole bridge into multi-project mode, so the binding verbs survive
  // single-project mode — from the admin's DM, which is the admin room there.
  it("binds a channel in single-project mode from the admin DM", async () => {
    pm.isMultiProject = false;
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    await handle("/pmctl bind !room:server " + guardDir, { isManagementRoom: false, adminRoom: true });
    expect(pm.registerProject).toHaveBeenCalledWith("!room:server", resolve(guardDir), expect.any(String));
    expect(replies.at(-1)).toContain("路径护栏: 未开");
    // Single-project mode: an unguarded binding moves a working directory and
    // nothing else, so the reply says the room shares one process instead of
    // promising one it did not get.
    expect(replies.at(-1)).toContain("共用同一个 pi 进程");
  });

  // Same command from a room nobody owns is still refused: the gate moved, it
  // did not widen.
  it("refuses to bind outside the admin room", async () => {
    await handle("/pmctl bind !room:server /tmp", { isManagementRoom: false, adminRoom: false });
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("仅可在管理房间");
  });

  // Non-admins are refused by the same gate the rest of /pmctl has — binding a
  // directory belongs to whoever owns the bridge, never to a channel member.
  it("refuses to bind for a non-admin in the admin room", async () => {
    await handle("/pmctl bind !room:server /tmp", { adminRoom: true, isAdmin: false });
    expect(pm.registerProject).not.toHaveBeenCalled();
  });

  it("stores the resolved room id, never the alias that was typed", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    await handle(`/pmctl bind #smaltino:server ${guardDir}`);
    expect(roomOps.resolveRoomId).toHaveBeenCalledWith("#smaltino:server");
    expect(pm.registerProject).toHaveBeenCalledWith("!resolved:server", resolve(guardDir), expect.any(String));
  });

  it("guards a room named by alias, not only by the id Element could have copied", async () => {
    // A directory that exists, because the guard-path rules run before anything
    // is written and would (rightly) refuse an invented one first.
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!resolved:server", resolve(guardDir), "proj");
    // Platform pinned: on a Windows runner arming a guard is correctly refused,
    // and this test is about which name the room was found under.
    controller = withPlatform("linux");
    await handle("/pmctl guard #smaltino:server on");
    expect(roomOps.resolveRoomId).toHaveBeenCalledWith("#smaltino:server");
    expect(pm.setProjectGuard).toHaveBeenCalledWith("!resolved:server", true);
  });

  it("unbinds by alias for the same reason", async () => {
    pm.registerProject("!resolved:server", "/srv/guard/room", "proj");
    await handle("/pmctl unbind #smaltino:server");
    expect(pm.removeProject).toHaveBeenCalledWith("!resolved:server");
  });

  it("names the alias it could not resolve instead of guarding nothing", async () => {
    (roomOps.resolveRoomId as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    controller = withPlatform("linux");
    await handle("/pmctl guard #ghost:server on");
    expect(pm.setProjectGuard).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("找不到房间");
  });

  // An alias nobody can resolve would be stored as a key no event ever carries
  // — the silent-injury bug /enable has with aliases today.
  it("refuses an alias that does not resolve and stores nothing", async () => {
    (roomOps.resolveRoomId as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null);
    await handle("/pmctl bind #ghost:server " + tmpDir);
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("找不到房间");
  });

  it("refuses a directory that does not exist", async () => {
    await handle("/pmctl bind !room:server " + join(tmpDir, "not-here"));
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("该目录还不存在");
  });

  it("refuses a regular file, not only a missing directory", async () => {
    const file = join(tmpDir, "not-a-directory.txt");
    writeFileSync(file, "x");
    await handle("/pmctl bind !room:server " + file);
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("不是一个目录");
  });

  // A guard containing the bridge is the bridge guarded inside itself: from there
  // a session can edit the bridge, its config and its access token.
  it("refuses a root that contains the bridge itself", async () => {
    // The bridge's own tree is the store's workdir, so the case is built by
    // moving that root into the sandbox: guard root = tmpDir, bridge = tmpDir/proj.
    mkdirSync(join(tmpDir, "proj"), { recursive: true });
    store.update({ workdir: join(tmpDir, "proj") });
    await handle(`/pmctl bind !room:server ${tmpDir}`);
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("包含了桥自身");
  });

  it("refuses the home folder as a root", async () => {
    await handle(`/pmctl bind !room:server ${osHomedir()}`);
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("范围大到");
  });

  it("resolves a relative path against the project root, like the rest of /pmctl", async () => {
    mkdirSync(join(tmpDir, "somewhere"), { recursive: true });
    store.update({ workdir: tmpDir });
    await handle("/pmctl bind !room:server ./somewhere");
    expect(pm.registerProject).toHaveBeenCalledWith("!room:server", join(tmpDir, "somewhere"), expect.any(String));
  });

  // One directory, one guarded room. Sharing stays allowed while nobody is
  // guarded — that is what sibling rooms and worktrees are for.
  it("refuses a second guarded room over one directory, allows sharing when unguarded", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!other:server", resolve(guardDir), "shared");
    await handle(`/pmctl bind !room:server ${guardDir}`);
    expect(pm.registerProject).toHaveBeenCalledTimes(2);

    pm.setProjectGuard("!other:server", true);
    await handle(`/pmctl bind !second:server ${guardDir}`);
    expect(pm.registerProject).toHaveBeenCalledTimes(2);
    expect(replies.at(-1)).toContain("已被护栏占用");
  });

  it("guard on flips the flag and writes a starting AGENTS.md", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    controller = withPlatform("linux");
    await handle("/pmctl guard !room:server on");
    expect(pm.setProjectGuard).toHaveBeenCalledWith("!room:server", true);
    expect(replies.at(-1)).toContain("已开启护栏");
    expect(replies.at(-1)).toContain("路径护栏");
    // pi reads context files from parent directories without project trust, so a
    // a guarded room without its own AGENTS.md inherits whatever owns /srv.
    expect(existsSync(join(resolve(guardDir), "AGENTS.md"))).toBe(true);
  });

  it("guard on never overwrites an AGENTS.md someone already wrote", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    writeFileSync(join(resolve(guardDir), "AGENTS.md"), "mine\n", "utf8");
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    await handle("/pmctl guard !room:server on");
    expect(readFileSync(join(resolve(guardDir), "AGENTS.md"), "utf8")).toBe("mine\n");
  });

  it("guard off is always allowed and keeps the instance", async () => {
    pm.registerProject("!room:server", "/somewhere/outside/any/rules", "proj");
    await handle("/pmctl guard !room:server off");
    expect(pm.setProjectGuard).toHaveBeenCalledWith("!room:server", false);
    expect(replies.at(-1)).toContain("已关闭护栏");
  });

  it("unbind releases the room and names the directory it left alone", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    await handle("/pmctl unbind !room:server");
    expect(pm.removeProject).toHaveBeenCalledWith("!room:server");
    expect(replies.at(-1)).toContain(resolve(guardDir));
  });


  // Dropping a guarded binding's record would leave the directory on disk with
  // no guard configured anywhere — a directory that looks guarded and
  // is not, which is worse than an ordinary binding:
  // it looks like one.
  it("refuses /pmctl rm on a guarded project and points at unbind", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    pm.setProjectGuard("!room:server", true);
    await handle("/pmctl rm proj");
    expect(pm.removeProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("guard");
  });

  // Unbinding deletes the record the guard is written on. One mistyped room
  // address must not be able to take the fence away from a running session, so
  // it takes the two steps: guard off, then unbind.
  it("refuses to unbind a guarded room and asks for the guard off first", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    pm.setProjectGuard("!room:server", true);
    await handle("/pmctl unbind !room:server");
    expect(pm.removeProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("已开启守护");
    expect(replies.at(-1)).toContain("/pmctl guard !room:server off");
  });

  // bind refusing /srv while mv accepts it is a rule with a door in it: the same
  // directory rules apply when a guarded room is moved.
  it("refuses to move a guarded room onto a directory the rules refuse", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    pm.setProjectGuard("!room:server", true);
    await handle(`/pmctl mv proj ${osHomedir()}`);
    expect(pm.updateProjectWorkdir).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("范围大到");
  });

  // Nested guards are one area with two fences: the outer session writes the
  // inner root, its AGENTS.md, anything.
  it("refuses to move a guarded room inside another guarded directory", async () => {
    const outer = mkdtempSync(join(tmpDir, "outer-"));
    const inner = mkdtempSync(join(outer, "inner"));
    mkdirSync(inner, { recursive: true });
    pm.registerProject("!other:server", resolve(outer), "outer");
    pm.setProjectGuard("!other:server", true);
    pm.registerProject("!room:server", resolve(mkdtempSync(join(tmpDir, "free-"))), "proj");
    pm.setProjectGuard("!room:server", true);
    await handle(`/pmctl mv proj ${inner}`);
    expect(pm.updateProjectWorkdir).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("嵌套");
    // Moving it out of the outer root is allowed.
    await handle(`/pmctl mv proj ${join(tmpDir, "free-2")}`);
    expect(replies.at(-1)).toContain("该目录还不存在");
  });

  // A guard root that is a symlink is a directory two callers disagree about.
  it("refuses a symlink as a guard root and names the real path", async () => {
    const real = mkdtempSync(join(tmpDir, "real-"));
    const link = join(tmpDir, "link");
    symlinkSync(real, link);
    await handle(`/pmctl bind !room:server ${link}`);
    expect(pm.registerProject).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("它是指向");
    expect(replies.at(-1)).toContain(resolve(real));
  });

  // The same bind in multi-project mode does get a process of its own, so it
  // keeps the plain wording; single-project mode must not promise one.
  it("keeps the plain guard-off wording where the room really gets its own process", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    await handle("/pmctl bind !room:server " + guardDir);
    expect(replies.at(-1)).toContain("独立 cwd 本身不是隔离");
    expect(replies.at(-1)).not.toContain("共用同一个 pi 进程");
  });

  it("marks a guarded project in /pmctl list", async () => {
    const guardDir = mkdtempSync(join(tmpDir, "guard-"));
    pm.registerProject("!room:server", resolve(guardDir), "proj");
    pm.setProjectGuard("!room:server", true);
    await handle("/pmctl list");
    expect(replies.at(-1)).toContain("已开护栏");
    expect(replies.at(-1)).toContain(resolve(guardDir));
  });

  // ---- /pmctl suspend + resume (issue #388, manual suspend) -----------------

  it("suspends a project by name: process stopped via the manager, binding kept", async () => {
    const dir = mkdtempSync(join(tmpDir, "proj-"));
    pm.registerProject("!room:server", resolve(dir), "proj");
    await handle("/pmctl suspend proj");
    expect(pm.suspendProjectIfIdle).toHaveBeenCalledWith("!room:server");
    // The reply names the project and its kept workdir.
    expect(replies.at(-1)).toContain("proj");
    expect(replies.at(-1)).toContain(resolve(dir));
    // The binding survives — removeProject must never have been called.
    expect(pm.removeProject).not.toHaveBeenCalled();
  });

  it("suspends a project by room ID too", async () => {
    const dir = mkdtempSync(join(tmpDir, "proj-"));
    pm.registerProject("!room:server", resolve(dir), "proj");
    await handle("/pmctl suspend !room:server");
    expect(pm.suspendProjectIfIdle).toHaveBeenCalledWith("!room:server");
  });

  it("refuses to suspend while a turn is in flight or messages are queued", async () => {
    const dir = mkdtempSync(join(tmpDir, "proj-"));
    pm.registerProject("!room:server", resolve(dir), "proj");
    (pm.suspendProjectIfIdle as ReturnType<typeof vi.fn>).mockResolvedValueOnce("busy");
    await handle("/pmctl suspend proj");
    // The atomic seam was consulted (not the separate isRoomBusy+stop pair).
    expect(pm.suspendProjectIfIdle).toHaveBeenCalledWith("!room:server");
    // The refusal tells the operator what to do instead of killing silently.
    expect(replies.at(-1)).toContain("proj");
    expect(replies.at(-1)).toMatch(/\/stop|等待|先 \/stop/);
  });

  it("an unreadable busy state is the safe refusal (suspend does not proceed)", async () => {
    const dir = mkdtempSync(join(tmpDir, "proj-"));
    pm.registerProject("!room:server", resolve(dir), "proj");
    // suspendProjectIfIdle never rejects (isRoomBusy catches internally and
    // reports busy), but the controller must not depend on that: a throwing
    // seam surfaces as a rejected handle() promise, and the suspend never
    // proceeds to the ok receipt.
    (pm.suspendProjectIfIdle as ReturnType<typeof vi.fn>).mockImplementationOnce(() => {
      throw new Error("rpc gone");
    });
    await expect(handle("/pmctl suspend proj")).rejects.toThrow("rpc gone");
    expect(replies.at(-1)?.match(/suspended|已挂起/)).toBeFalsy();
  });

  it("suspend of an unknown project is reported, not a crash", async () => {
    await handle("/pmctl suspend nope");
    expect(replies.at(-1)).toContain("nope");
    expect(pm.suspendProject).not.toHaveBeenCalled();
  });

  it("bare /pmctl suspend shows usage", async () => {
    await handle("/pmctl suspend");
    expect(replies.at(-1)).toContain("/pmctl suspend");
  });

  it("resume clears the suspension marker without spawning", async () => {
    const dir = mkdtempSync(join(tmpDir, "proj-"));
    pm.registerProject("!room:server", resolve(dir), "proj");
    await handle("/pmctl suspend proj");
    await handle("/pmctl resume proj");
    expect(pm.resumeProject).toHaveBeenCalledWith("!room:server");
    expect(pm.getRpcForRoom).not.toHaveBeenCalled();
    expect(replies.at(-1)).toContain("proj");
  });

  it("/pmctl list shows the suspended state for suspended rooms", async () => {
    const dir = mkdtempSync(join(tmpDir, "proj-"));
    pm.registerProject("!room:server", resolve(dir), "proj");
    (pm.isSuspended as ReturnType<typeof vi.fn>).mockImplementation((roomId: string) =>
      suspendedRooms.has(roomId)
    );
    await handle("/pmctl suspend proj");
    replies.length = 0;
    await handle("/pmctl list");
    expect(replies.at(-1)).toContain("已挂起");
    // After resume the state is gone from the list.
    await handle("/pmctl resume proj");
    replies.length = 0;
    await handle("/pmctl list");
    expect(replies.at(-1)).not.toContain("已挂起");
  });

  it("suspend is not a binding verb: single-project mode rejects it", async () => {
    pm.isMultiProject = false;
    await handle("/pmctl suspend proj");
    // Gate wording (single-project mode), not a suspend — and the manager was
    // never asked to stop anything.
    expect(replies.at(-1)).toContain("单工程模式");
    expect(pm.suspendProjectIfIdle).not.toHaveBeenCalled();
  });
});
