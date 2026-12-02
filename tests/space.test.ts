import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { resolveLayout } from "../src/paths";
import { AVATAR_POOL_SIZE, AVATAR_SET_VERSION, nameHash, readAvatarBundled } from "../src/space-identity";
import { poolFilesForProjects } from "../src/room-branding";
import type { MsgBridgeConfig } from "../src/types";
import type { RoomOps } from "../src/transports/interface";

/**
 * Direct tests for the startup space ensure (issue #17). The Matrix transport
 * is faked at the RoomOps seam; the store is a real ConfigStore isolated to a
 * temp home via the config.test doMock(os) pattern — store.update() must
 * never touch the developer's real ~/.pi config.
 */
describe("space ensure", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-courier-space-"));
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function importModules() {
    vi.doMock("os", async () => {
      const actual = await vi.importActual<typeof import("os")>("os");
      return { ...actual, homedir: () => tmpDir };
    });
    vi.doMock("node:os", async () => {
      const actual = await vi.importActual<typeof import("node:os")>("node:os");
      return { ...actual, homedir: () => tmpDir };
    });
    const config = await import("../src/config");
    // CI 上 vi.doMock("os") 对 src/config 内部 import 不生效(见 src/config.ts
    // 布局缝注释),显式钉布局才能保证 update() 只写临时目录(issue #383)。
    config.setRuntimeLayoutForTests(resolveLayout({ platform: process.platform, homedir: tmpDir, env: {} }), tmpDir);
    const space = await import("../src/space-topology");
    // The dynamically imported graph holds its own logger instance — return
    // it so warn-spies observe the same object the space modules write through.
    const loggerModule = await import("../src/logger");
    // resetModules 重建了 i18n 模块图 —— 全局 setup 的 zh 锚要重新落上。
    const i18n = await import("../src/i18n/index");
    i18n.setLocale("zh");
    return { config, space, loggerModule };
  }

  function makeRoomOps(overrides: Record<string, unknown> = {}) {
    return {
      createRoom: vi.fn().mockResolvedValue("!mgmt:server"),
      createProjectRoom: vi.fn().mockResolvedValue("!proj:server"),
      createSpace: vi.fn().mockResolvedValue("!space:server"),
      addRoomToSpace: vi.fn().mockResolvedValue(undefined),
      inviteUser: vi.fn().mockResolvedValue(undefined),
      setRoomName: vi.fn().mockResolvedValue(undefined),
      getRoomName: vi.fn().mockResolvedValue(null),
      getRoomAvatar: vi.fn().mockResolvedValue(null),
      setRoomAvatar: vi.fn().mockResolvedValue(undefined),
      getProfileAvatarUrl: vi.fn().mockResolvedValue(null),
      setProfileAvatar: vi.fn().mockResolvedValue(undefined),
      uploadMedia: vi.fn().mockResolvedValue("mxc://server/avatar"),
      setUserPowerLevel: vi.fn().mockResolvedValue(undefined),
      getPowerLevels: vi.fn().mockResolvedValue(null),
      leaveRoom: vi.fn().mockResolvedValue(undefined),
      getBotUserId: vi.fn().mockReturnValue("@bot:server"),
      encryptionAvailable: true,
      ...overrides,
    };
  }

  function baseConfig() {
    return {
      multiProject: true,
      space: { enabled: true },
      matrix: { homeserverUrl: "https://matrix.example", accessToken: "tok" },
      auth: {
        trustedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
        adminUserId: "matrix:@barry:server",
      },
      instanceName: "box1",
      workdir: "/home/you/Projects",
      managementRooms: [] as string[],
    };
  }

  async function runEnsure(configOverrides: Record<string, unknown> = {}, roomOpsOverrides: Record<string, unknown> = {}) {
    const { config, space } = await importModules();
    const store = new config.ConfigStore({ ...baseConfig(), ...configOverrides });
    const sendReply = vi.fn().mockResolvedValue(undefined);
    const roomOps = makeRoomOps(roomOpsOverrides);
    const result = await space.ensureSpaceAndManagementRoom({
      roomOps: roomOps as unknown as RoomOps,
      store,
      sendReply,
    });
    return { store, sendReply, roomOps, result };
  }

  it("skips in single-project mode", async () => {
    const { roomOps, result } = await runEnsure({ multiProject: false });
    expect(result).toBe("skipped");
    expect(roomOps.createSpace).not.toHaveBeenCalled();
    expect(roomOps.createRoom).not.toHaveBeenCalled();
  });

  it("skips when space is not enabled (incl. legacy config without the field)", async () => {
    for (const spaceCfg of [undefined, { enabled: false }]) {
      const { roomOps, store, result } = await runEnsure({ space: spaceCfg });
      expect(result).toBe("skipped");
      expect(roomOps.createSpace).not.toHaveBeenCalled();
      expect(store.get().space?.roomId).toBeUndefined();
    }
  });

  it("creates the space and the management room end to end, persisting both", async () => {
    const { store, sendReply, roomOps, result } = await runEnsure();
    expect(result).toBe("ready");

    // Space: private, named with the instance, invites use native MXIDs
    // (the "matrix:" namespace prefix is a config-storage concern only).
    expect(roomOps.createSpace).toHaveBeenCalledTimes(1);
    expect(roomOps.createSpace).toHaveBeenCalledWith({
      name: "π box1",
      inviteUserIds: ["@barry:server", "@carol:server"],
    });
    expect(store.get().space?.roomId).toBe("!space:server");

    // Management room: E2EE per config switch, named like the router brands it.
    expect(roomOps.createRoom).toHaveBeenCalledTimes(1);
    expect(roomOps.createRoom).toHaveBeenCalledWith({
      name: "项目管理（box1）",
      inviteUserIds: ["@barry:server", "@carol:server"],
      encrypted: true,
    });
    expect(roomOps.addRoomToSpace).toHaveBeenCalledWith("!space:server", "!mgmt:server");

    // Usage guide is sent to the new room; the room is the management room.
    expect(sendReply).toHaveBeenCalledWith("!mgmt:server", "matrix", expect.stringContaining("项目管理房间"));
    expect(store.get().managementRooms).toEqual(["!mgmt:server"]);

    // Creation invited every trusted user — all recorded, no re-invite later.
    expect(store.get().space?.invitedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
    expect(roomOps.inviteUser).not.toHaveBeenCalled();
  });

  it("self-heal invites trusted users missing from invitedUsers (recorded on success)", async () => {
    const { store, roomOps, result } = await runEnsure({
      space: {
        enabled: true,
        roomId: "!space:server",
        invitedUsers: ["matrix:@barry:server"],
        // Management bookkeeping already complete — this test targets the space pass.
        managementInvitedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
      },
      managementRooms: ["!mgmt:server"],
    });
    expect(result).toBe("ready");
    expect(roomOps.inviteUser).toHaveBeenCalledTimes(1);
    expect(roomOps.inviteUser).toHaveBeenCalledWith("!space:server", "@carol:server");
    expect(store.get().space?.invitedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
  });

  it("self-heal invite failure stays unrecorded and retries next start", async () => {
    const overrides = { inviteUser: vi.fn().mockRejectedValue(new Error("M_LIMIT_EXCEEDED")) };
    const first = await runEnsure(
      { space: { enabled: true, roomId: "!space:server", invitedUsers: ["matrix:@barry:server"] }, managementRooms: ["!mgmt:server"] },
      overrides
    );
    expect(first.result).toBe("ready");
    expect(first.store.get().space?.invitedUsers).toEqual(["matrix:@barry:server"]);
    // Next start (default stub) — the missing user is retried.
    const second = await runEnsure({
      space: { enabled: true, roomId: "!space:server", invitedUsers: ["matrix:@barry:server"] },
      managementRooms: ["!mgmt:server"],
    });
    expect(second.roomOps.inviteUser).toHaveBeenCalledWith("!space:server", "@carol:server");
    expect(second.store.get().space?.invitedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
  });

  it("self-heal is a no-op when everyone is already invited", async () => {
    const { roomOps } = await runEnsure({
      space: {
        enabled: true,
        roomId: "!space:server",
        invitedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
        managementInvitedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
      },
      managementRooms: ["!mgmt:server"],
    });
    expect(roomOps.inviteUser).not.toHaveBeenCalled();
  });

  it("users trusted while degraded are caught up when the space is finally created", async () => {
    // Degraded run: space creation fails, eve's challenge pass meanwhile
    // records her as trusted (config-level, no invite possible).
    const degraded = await runEnsure(
      { auth: { trustedUsers: ["matrix:@barry:server", "matrix:@eve:server"], adminUserId: "matrix:@barry:server" } },
      { createSpace: vi.fn().mockRejectedValue(new Error("M_UNRECOGNIZED")) }
    );
    expect(degraded.result).toBe("degraded");
    expect(degraded.roomOps.inviteUser).not.toHaveBeenCalled();
    // Next start: the space is created and its creation invite covers ALL
    // current trusted users (barry + eve) — the catch-up path from #20's AC.
    const created = await runEnsure(
      { auth: { trustedUsers: ["matrix:@barry:server", "matrix:@eve:server"], adminUserId: "matrix:@barry:server" } }
    );
    expect(created.result).toBe("ready");
    expect(created.roomOps.createSpace).toHaveBeenCalledWith({
      name: "π box1",
      inviteUserIds: ["@barry:server", "@eve:server"],
    });
    expect(created.roomOps.inviteUser).not.toHaveBeenCalled(); // covered by creation
    expect(created.store.get().space?.invitedUsers).toEqual(["matrix:@barry:server", "matrix:@eve:server"]);
  });

  it("creates an unencrypted management room when the config switch is off", async () => {
    const { roomOps } = await runEnsure({
      matrix: { homeserverUrl: "https://matrix.example", accessToken: "tok", encryption: false },
    });
    expect(roomOps.createRoom).toHaveBeenCalledWith(expect.objectContaining({ encrypted: false }));
  });

  it("falls back to unencrypted when the crypto stack failed to load", async () => {
    const { roomOps } = await runEnsure({}, { encryptionAvailable: false });
    expect(roomOps.createRoom).toHaveBeenCalledWith(expect.objectContaining({ encrypted: false }));
  });

  it("is idempotent when both the space and the management room already exist", async () => {
    const { store, sendReply, roomOps, result } = await runEnsure({
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: ["!mgmt:server"],
    });
    expect(result).toBe("ready");
    expect(roomOps.createSpace).not.toHaveBeenCalled();
    expect(roomOps.createRoom).not.toHaveBeenCalled();
    expect(sendReply).not.toHaveBeenCalled();
    // The link is (re-)asserted — idempotent state, no re-invites.
    expect(roomOps.addRoomToSpace).toHaveBeenCalledTimes(1);
    expect(roomOps.addRoomToSpace).toHaveBeenCalledWith("!space:server", "!mgmt:server");
    expect(store.get().space?.roomId).toBe("!space:server");
  });

  it("re-link failure is best-effort: the run stays ready and self-heals next start", async () => {
    const { store, result } = await runEnsure(
      {
        space: { enabled: true, roomId: "!space:server" },
        managementRooms: ["!mgmt:server"],
      },
      { addRoomToSpace: vi.fn().mockRejectedValue(new Error("power too low")) }
    );
    expect(result).toBe("ready");
    expect(store.get().managementRooms).toEqual(["!mgmt:server"]);
    // Next start (default stub) asserts the link again — the retry path.
    const { roomOps, result: result2 } = await runEnsure({
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: ["!mgmt:server"],
    });
    expect(result2).toBe("ready");
    expect(roomOps.addRoomToSpace).toHaveBeenCalledWith("!space:server", "!mgmt:server");
  });

  it("self-heals the management room without recreating the space", async () => {
    const { store, roomOps, result } = await runEnsure({
      space: { enabled: true, roomId: "!space:server" },
    });
    expect(result).toBe("ready");
    expect(roomOps.createSpace).not.toHaveBeenCalled();
    expect(roomOps.createRoom).toHaveBeenCalledTimes(1);
    expect(roomOps.addRoomToSpace).toHaveBeenCalledWith("!space:server", "!mgmt:server");
    expect(store.get().managementRooms).toEqual(["!mgmt:server"]);
  });

  it("transition path: links an already-adopted management room into the new space instead of creating another", async () => {
    const { store, roomOps, result } = await runEnsure({
      managementRooms: ["!dm:server"],
    });
    expect(result).toBe("ready");
    expect(roomOps.createSpace).toHaveBeenCalledTimes(1);
    expect(roomOps.createRoom).not.toHaveBeenCalled();
    expect(roomOps.addRoomToSpace).toHaveBeenCalledWith("!space:server", "!dm:server");
    expect(store.get().managementRooms).toEqual(["!dm:server"]);
    expect(store.get().space?.roomId).toBe("!space:server");
  });

  it("degrades without persisting anything when space creation fails", async () => {
    const { store, roomOps, result } = await runEnsure(
      {},
      { createSpace: vi.fn().mockRejectedValue(new Error("M_UNSUPPORTED")) }
    );
    expect(result).toBe("degraded");
    expect(roomOps.createRoom).not.toHaveBeenCalled();
    expect(store.get().space?.roomId).toBeUndefined();
    expect(store.get().managementRooms).toEqual([]);
  });

  it("keeps the persisted space but degrades when management-room creation fails", async () => {
    const { store, result } = await runEnsure(
      {},
      { createRoom: vi.fn().mockRejectedValue(new Error("boom")) }
    );
    expect(result).toBe("degraded");
    expect(store.get().space?.roomId).toBe("!space:server");
    expect(store.get().managementRooms).toEqual([]);
  });

  it("treats space-linking failure as non-fatal: the management room still stands", async () => {
    const { store, sendReply, result } = await runEnsure(
      {},
      { addRoomToSpace: vi.fn().mockRejectedValue(new Error("power too low")) }
    );
    expect(result).toBe("ready");
    expect(sendReply).toHaveBeenCalled();
    expect(store.get().managementRooms).toEqual(["!mgmt:server"]);
    expect(store.get().space?.roomId).toBe("!space:server");
  });

  it("treats guide-delivery failure as non-fatal", async () => {
    const { config, space } = await importModules();
    const store = new config.ConfigStore(baseConfig());
    const roomOps = makeRoomOps();
    const result = await space.ensureSpaceAndManagementRoom({
      roomOps: roomOps as unknown as RoomOps,
      store,
      sendReply: vi.fn().mockRejectedValue(new Error("transport down")),
    });
    expect(result).toBe("ready");
    expect(store.get().managementRooms).toEqual(["!mgmt:server"]);
    expect(store.get().space?.roomId).toBe("!space:server");
  });

  // ---- trusted-user power self-heal (issue #42) ------------------------------
  // The unified elevation: every trusted user is admin (PL 100) in every
  // managed room, regardless of join state; a full sweep derives the room set
  // from config (space + management rooms + projects). RoomOps stays a pure
  // vi.fn() seam; the store writes into the tmpDir home.

  const fullRooms = {
    space: { enabled: true, roomId: "!space:server" },
    managementRooms: ["!mgmt:server"],
    projects: { "!proj:server": { workdir: "/w/p" } },
  };

  async function runHeal(configOverrides: Record<string, unknown> = {}, roomOpsOverrides: Record<string, unknown> = {}) {
    const { config, space } = await importModules();
    const store = new config.ConfigStore({ ...baseConfig(), ...configOverrides });
    const roomOps = makeRoomOps(roomOpsOverrides);
    await (await import("../src/power-heal")).healTrustedPowerLevels(roomOps as unknown as RoomOps, store);
    return { store, roomOps };
  }

  it("elevates below-target trusted users to 100 across space, management and project rooms", async () => {
    const { store, roomOps } = await runHeal(fullRooms, {
      // barry is a member at 0; carol is absent (non-member) — written anyway.
      getPowerLevels: vi.fn().mockResolvedValue({ users: { "@barry:server": 0 } }),
    });
    for (const roomId of ["!space:server", "!mgmt:server", "!proj:server"]) {
      expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith(roomId, "@barry:server", 100);
      expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith(roomId, "@carol:server", 100);
    }
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledTimes(6);
    // Both were actually elevated — both are booked (namespaced ids).
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
  });

  it("sweep covers residual managementRooms entries in a hand-edited legacy config", async () => {
    // 行为冻结钉点(spec #99 评审修复):公开语义是单管理房,但手编配置可能
    // 残留多条记录 —— 提权/降权扫描绝不静默跳过多余条目(master 全列表语义)。
    const legacy = { ...fullRooms, managementRooms: ["!mgmt:server", "!legacy:server"] };
    const { roomOps } = await runHeal(legacy, {
      getPowerLevels: vi.fn().mockResolvedValue({ users: { "@barry:server": 0 } }),
    });
    for (const roomId of ["!space:server", "!mgmt:server", "!legacy:server", "!proj:server"]) {
      expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith(roomId, "@barry:server", 100);
    }
    // 4 rooms × 2 trusted users (barry + carol, same fixture as above).
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledTimes(8);
  });

  it("is idempotent: users already at 100 produce no writes and no bookkeeping", async () => {
    const { store, roomOps } = await runHeal(fullRooms, {
      getPowerLevels: vi.fn().mockResolvedValue({ users: { "@barry:server": 100, "@carol:server": 100 } }),
    });
    expect(roomOps.setUserPowerLevel).not.toHaveBeenCalled();
    expect(store.get().powerElevatedUsers).toBeUndefined();
  });

  it("treats a missing power-level event (null) as an empty users map and writes everyone", async () => {
    const { roomOps } = await runHeal(
      { ...fullRooms, projects: {} },
      { getPowerLevels: vi.fn().mockResolvedValue(null) }
    );
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!space:server", "@barry:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!space:server", "@carol:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!mgmt:server", "@barry:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!mgmt:server", "@carol:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledTimes(4);
  });

  it("a single-room failure warns (with the roomId) and the sweep continues elsewhere", async () => {
    const { config, space, loggerModule } = await importModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const store = new config.ConfigStore({
      ...baseConfig(),
      ...fullRooms,
      projects: {},
    });
    const roomOps = makeRoomOps({
      getPowerLevels: vi.fn().mockImplementation((roomId: string) =>
        roomId === "!mgmt:server"
          ? Promise.reject(new Error("M_LIMIT_EXCEEDED"))
          : Promise.resolve({ users: {} })
      ),
    });
    await (await import("../src/power-heal")).healTrustedPowerLevels(roomOps as unknown as RoomOps, store);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("!mgmt:server"));
    // The other room in the sweep was still processed.
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!space:server", "@barry:server", 100);
    expect(roomOps.setUserPowerLevel).not.toHaveBeenCalledWith("!mgmt:server", expect.anything(), expect.anything());
  });

  it("bookkeeping records only actually-elevated users, deduped against prior entries", async () => {
    const { store } = await runHeal(
      { ...fullRooms, projects: {}, powerElevatedUsers: ["matrix:@carol:server"] },
      // carol already at 100 (must not be re-booked), barry gets elevated.
      { getPowerLevels: vi.fn().mockResolvedValue({ users: { "@carol:server": 100 } }) }
    );
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@carol:server", "matrix:@barry:server"]);
  });

  it("a mid-loop write failure still books the users elevated before it", async () => {
    const { config, space, loggerModule } = await importModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const store = new config.ConfigStore({ ...baseConfig(), ...fullRooms, projects: {} });
    const roomOps = makeRoomOps({
      getPowerLevels: vi.fn().mockResolvedValue({ users: {} }),
      // barry lands, carol throws — barry must still be booked.
      setUserPowerLevel: vi.fn().mockImplementation((roomId: string, userId: string) =>
        userId === "@carol:server" ? Promise.reject(new Error("M_LIMIT_EXCEEDED")) : Promise.resolve()
      ),
    });
    await (await import("../src/power-heal")).healTrustedPowerLevels(roomOps as unknown as RoomOps, store);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("!space:server"));
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@barry:server"]);
  });

  it("degraded mode (no space.roomId) still heals management rooms and projects", async () => {
    const { roomOps } = await runHeal(
      { space: undefined, managementRooms: ["!mgmt:server"], projects: { "!proj:server": { workdir: "/w/p" } } },
      { getPowerLevels: vi.fn().mockResolvedValue({ users: {} }) }
    );
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!mgmt:server", "@barry:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!mgmt:server", "@carol:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!proj:server", "@barry:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!proj:server", "@carol:server", 100);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledTimes(4);
  });

  // ---- room identity self-heal (short space name + bundled art sets) --------
  // The space is renamed ONLY when its name still exactly matches the legacy
  // `pi-courier · <instance>` template. Avatars: fill-only normally, but a
  // pending set-version migration re-brands that set's managed rooms once
  // (then the marker is booked and fill-only resumes) — each of the three
  // sets (agent/space/room) migrating independently.

  async function runIdentityHeal(configOverrides: Record<string, unknown> = {}, roomOpsOverrides: Record<string, unknown> = {}) {
    const { config, space, loggerModule } = await importModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const store = new config.ConfigStore({ ...baseConfig(), ...configOverrides });
    const roomOps = makeRoomOps(roomOpsOverrides);
    await (await import("../src/room-branding")).healRoomIdentities(roomOps as unknown as RoomOps, store);
    return { store, roomOps, loggerModule, warnSpy };
  }

  it("migrates the legacy space name to the short π form", async () => {
    const { roomOps } = await runIdentityHeal(fullRooms, {
      getRoomName: vi.fn().mockResolvedValue("pi-courier · box1"),
    });
    expect(roomOps.setRoomName).toHaveBeenCalledWith("!space:server", "π box1");
  });

  it("never renames a space the user named themselves (or already migrated)", async () => {
    for (const name of ["我的小窝", "π box1"]) {
      const { roomOps } = await runIdentityHeal(fullRooms, {
        getRoomName: vi.fn().mockResolvedValue(name),
      });
      expect(roomOps.setRoomName).not.toHaveBeenCalled();
    }
  });

  it("sets avatars on the space, management room and project rooms that lack one", async () => {
    const { roomOps } = await runIdentityHeal(fullRooms);
    // All three managed rooms get an upload + avatar state event.
    expect(roomOps.uploadMedia).toHaveBeenCalledTimes(3);
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith(
      "!space:server",
      "mxc://server/avatar",
      expect.objectContaining({ mimetype: "image/png", w: 256, h: 256 })
    );
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!mgmt:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!proj:server", "mxc://server/avatar", expect.anything());
  });

  it("re-brands every managed room once during a set version migration, then books each marker", async () => {
    // Pre-v4 deployments: rooms carry the old art (config has no per-set
    // version → that set's migration is pending). A full set restyle
    // re-brands ALL of its managed rooms — whoever set the current image.
    const { roomOps, store } = await runIdentityHeal(fullRooms, {
      getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/old-pixel"),
    });
    // All three rooms re-branded: upload + avatar state per room.
    expect(roomOps.uploadMedia).toHaveBeenCalledTimes(3);
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!space:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!mgmt:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!proj:server", "mxc://server/avatar", expect.anything());
    expect(store.get().spaceAvatarVersion).toBe(AVATAR_SET_VERSION.space);
    expect(store.get().roomAvatarVersion).toBe(AVATAR_SET_VERSION.room);
  });

  it("a user-set avatar is re-branded too while the migration is pending (0.1.47 sender-guard reverted)", async () => {
    // The sender guard shipped in 0.1.47 skipped rooms whose avatar a human
    // had set — the user's deployment hit exactly that (project room branded
    // by @barry never updated). The restyle window now covers those rooms;
    // fill-only resumes after the marker is booked (next case).
    const { roomOps, store } = await runIdentityHeal(fullRooms, {
      getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/custom"),
    });
    expect(roomOps.uploadMedia).toHaveBeenCalledTimes(3);
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!proj:server", "mxc://server/avatar", expect.anything());
    expect(store.get().roomAvatarVersion).toBe(AVATAR_SET_VERSION.room);
  });

  it("after a set's migration is booked, its existing avatars are kept again (fill-only resumes)", async () => {
    const { roomOps } = await runIdentityHeal(
      { ...fullRooms, spaceAvatarVersion: AVATAR_SET_VERSION.space, roomAvatarVersion: AVATAR_SET_VERSION.room },
      { getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/candy") }
    );
    expect(roomOps.uploadMedia).not.toHaveBeenCalled();
    expect(roomOps.setRoomAvatar).not.toHaveBeenCalled();
  });

  it("a failed room keeps only its own set pending: the room set's marker is not booked, the space set books normally", async () => {
    const { roomOps, store } = await runIdentityHeal(fullRooms, {
      getRoomAvatar: vi.fn().mockImplementation((roomId: string) =>
        roomId === "!mgmt:server" ? Promise.reject(new Error("M_LIMIT_EXCEEDED")) : Promise.resolve("mxc://server/old")
      ),
    });
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!space:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!proj:server", "mxc://server/avatar", expect.anything());
    expect(store.get().spaceAvatarVersion).toBe(AVATAR_SET_VERSION.space);
    expect(store.get().roomAvatarVersion).toBeUndefined();
  });

  it("sets migrate independently: a booked space set keeps its avatar while the room set is pending", async () => {
    const { roomOps, store } = await runIdentityHeal(
      { ...fullRooms, spaceAvatarVersion: AVATAR_SET_VERSION.space },
      { getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/old") },
    );
    // The space room is fill-only now (already booked), the room-set rooms
    // (management + project) re-brand, and only the room set books.
    expect(roomOps.uploadMedia).toHaveBeenCalledTimes(2);
    expect(roomOps.setRoomAvatar).not.toHaveBeenCalledWith("!space:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!mgmt:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!proj:server", "mxc://server/avatar", expect.anything());
    expect(store.get().spaceAvatarVersion).toBe(AVATAR_SET_VERSION.space);
    expect(store.get().roomAvatarVersion).toBe(AVATAR_SET_VERSION.room);
  });

  it("the retired single avatarPoolVersion marker is ignored: a v3 deployment migrates all sets", async () => {
    const { roomOps, store } = await runIdentityHeal(
      { ...fullRooms, avatarPoolVersion: 3 },
      { getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/candy") },
    );
    expect(roomOps.uploadMedia).toHaveBeenCalledTimes(3);
    expect(store.get().spaceAvatarVersion).toBe(AVATAR_SET_VERSION.space);
    expect(store.get().roomAvatarVersion).toBe(AVATAR_SET_VERSION.room);
  });

  it("a single-room avatar failure warns and the other rooms are still branded", async () => {
    const { roomOps, warnSpy } = await runIdentityHeal(fullRooms, {
      getRoomAvatar: vi.fn().mockImplementation((roomId: string) =>
        roomId === "!mgmt:server" ? Promise.reject(new Error("M_LIMIT_EXCEEDED")) : Promise.resolve(null)
      ),
    });
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("!mgmt:server"));
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!space:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).toHaveBeenCalledWith("!proj:server", "mxc://server/avatar", expect.anything());
    expect(roomOps.setRoomAvatar).not.toHaveBeenCalledWith("!mgmt:server", expect.anything(), expect.anything());
  });

  it("v5 dedup: two projects whose names land on the same bucket get different images", async () => {
    // "alpha" and "theta" hash into the same slot (djb2 % ${AVATAR_POOL_SIZE}) —
    // first-free-slot hands the second room the next image instead of a twin.
    expect(nameHash("alpha") % AVATAR_POOL_SIZE).toBe(nameHash("theta") % AVATAR_POOL_SIZE);
    const { roomOps } = await runIdentityHeal({
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: [],
      projects: { "!p1:server": { name: "alpha", workdir: "/w/a" }, "!p2:server": { name: "theta", workdir: "/w/t" } },
    });
    const uploads = (roomOps.uploadMedia as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0] as Buffer);
    // slot 3 = room-04 for alpha; theta steps into the next free slot = room-05.
    expect(uploads.some((b) => b.equals(readAvatarBundled("room-04.png")))).toBe(true);
    expect(uploads.some((b) => b.equals(readAvatarBundled("room-05.png")))).toBe(true);
  });

  it("v5 poolFilesForProjects: first-free-slot in config order, skipped rooms take no slot", () => {
    const cfg = {
      projects: {
        "!p1:server": { name: "alpha", workdir: "/w/a" },
        "!p2:server": { name: "theta", workdir: "/w/t" },
        "!p3:server": { name: "web", workdir: "/w/w" },
      },
    } as MsgBridgeConfig;
    // The heal passes the custom-ok rooms (their override succeeded) — they
    // take no pool slot and free it for the siblings that follow.
    const files = poolFilesForProjects(cfg, new Set(["!p3:server"]));
    expect(files.get("!p1:server")).toBe("room-04.png");
    expect(files.get("!p2:server")).toBe("room-05.png");
    expect(files.has("!p3:server")).toBe(false);
    // Without the skip the room gets its own bucket back.
    expect(poolFilesForProjects(cfg).get("!p3:server")).toBe("room-12.png");
    // A skipped room frees its slot for the sibling that follows it.
    const skipped = poolFilesForProjects(cfg, new Set(["!p1:server"]));
    expect(skipped.get("!p2:server")).toBe("room-04.png");
  });

  it("v5 custom avatar: a configured projects[].avatar is enforced as desired state", async () => {
    const face = join(tmpDir, "face.png");
    writeFileSync(face, readAvatarBundled("room-24.png"));
    const { store, roomOps } = await runIdentityHeal(
      {
        space: { enabled: true, roomId: "!space:server" },
        managementRooms: [],
        projects: { "!proj:server": { name: "alpha", workdir: "/w/a", avatar: face } },
      },
      { getRoomAvatar: vi.fn().mockResolvedValue(null) },
    );
    const uploads = (roomOps.uploadMedia as ReturnType<typeof vi.fn>).mock.calls;
    expect(uploads.some((c) => c[1] === "image/png" && (c[0] as Buffer).equals(readAvatarBundled("room-24.png")))).toBe(true);
    expect(store.get().roomAvatarRefs?.["!proj:server"]?.sha256).toBe(
      createHash("sha256").update(readAvatarBundled("room-24.png")).digest("hex")
    );
    // While the override covers every project room the bundled room-set
    // migration stays pending (zero pool targets — no booking).
    expect(store.get().roomAvatarVersion).toBeUndefined();
  });

  it("v5 custom avatar: kept (no upload) while the ref matches content and current URL", async () => {
    const face = join(tmpDir, "face.png");
    writeFileSync(face, readAvatarBundled("room-24.png"));
    const sha = createHash("sha256").update(readAvatarBundled("room-24.png")).digest("hex");
    const { roomOps } = await runIdentityHeal(
      {
        space: { enabled: true, roomId: "!space:server" },
        managementRooms: [],
        spaceAvatarVersion: AVATAR_SET_VERSION.space,
        projects: { "!proj:server": { name: "alpha", workdir: "/w/a", avatar: face } },
        roomAvatarRefs: { "!proj:server": { sha256: sha, mxc: "mxc://server/avatar" } },
      },
      { getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/avatar") },
    );
    expect(roomOps.uploadMedia).not.toHaveBeenCalled();
    expect(roomOps.setRoomAvatar).not.toHaveBeenCalled();
  });

  it("v5 custom avatar: a missing file warns and falls back to the bundled pool for this start", async () => {
    const { store, roomOps, warnSpy } = await runIdentityHeal(
      {
        space: { enabled: true, roomId: "!space:server" },
        managementRooms: [],
        spaceAvatarVersion: AVATAR_SET_VERSION.space,
        roomAvatarVersion: AVATAR_SET_VERSION.room,
        projects: { "!proj:server": { name: "alpha", workdir: "/w/a", avatar: join(tmpDir, "gone.png") } },
      },
      { getRoomAvatar: vi.fn().mockResolvedValue("mxc://server/existing") },
    );
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("custom avatar unavailable"));
    // Fill-only fallback: the room keeps its existing avatar, nothing uploaded.
    expect(roomOps.uploadMedia).not.toHaveBeenCalled();
    expect(store.get().roomAvatarRefs).toBeUndefined();
  });

  it("v5 custom avatar: spaceAvatar is enforced and keeps the space-set migration pending", async () => {
    const face = join(tmpDir, "space-face.png");
    writeFileSync(face, readAvatarBundled("room-23.png"));
    const { store, roomOps } = await runIdentityHeal(
      { ...fullRooms, spaceAvatar: face },
      { getRoomAvatar: vi.fn().mockResolvedValue(null) },
    );
    const uploads = (roomOps.uploadMedia as ReturnType<typeof vi.fn>).mock.calls;
    expect(uploads.some((c) => c[1] === "image/png" && (c[0] as Buffer).equals(readAvatarBundled("room-23.png")))).toBe(true);
    expect(store.get().spaceAvatarRef?.sha256).toBe(
      createHash("sha256").update(readAvatarBundled("room-23.png")).digest("hex")
    );
    expect(store.get().spaceAvatarVersion).toBeUndefined();
  });

  it("is a no-op without a materialized space (degraded runs touch no room)", async () => {
    const { roomOps } = await runIdentityHeal({
      space: { enabled: true },
      managementRooms: ["!mgmt:server"],
      projects: { "!proj:server": { workdir: "/w/p" } },
    });
    expect(roomOps.getRoomName).not.toHaveBeenCalled();
    expect(roomOps.getRoomAvatar).not.toHaveBeenCalled();
    expect(roomOps.setRoomAvatar).not.toHaveBeenCalled();
  });

  // ---- revoke demotion loop (issue #44) --------------------------------------
  // The symmetric closed loop: book-kept users who have since lost trust get
  // the granted power stripped (PL 0) in every managed room; the bookkeeping
  // is the sole authority — anyone outside it is never written a 0.

  it("demotes book-kept users who lost trust to 0 everywhere and clears the book", async () => {
    // eve was elevated once (booked) and has since been revoked; barry and
    // carol are still trusted and already at 100 (no elevation writes).
    const { store, roomOps } = await runHeal(
      {
        ...fullRooms,
        powerElevatedUsers: ["matrix:@barry:server", "matrix:@carol:server", "matrix:@eve:server"],
      },
      {
        getPowerLevels: vi.fn().mockResolvedValue({
          users: { "@barry:server": 100, "@carol:server": 100, "@eve:server": 100 },
        }),
      }
    );
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledTimes(3);
    for (const roomId of ["!space:server", "!mgmt:server", "!proj:server"]) {
      expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith(roomId, "@eve:server", 0);
    }
    // Only the revoked user left the books.
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
  });

  it("a partial demotion failure keeps the book entry, warns, and still strips the rooms that succeeded", async () => {
    const { config, space, loggerModule } = await importModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const store = new config.ConfigStore({
      ...baseConfig(),
      ...fullRooms,
      powerElevatedUsers: ["matrix:@eve:server"],
    });
    const roomOps = makeRoomOps({
      // Everyone already at target level — the only writes are eve's demotion.
      getPowerLevels: vi.fn().mockResolvedValue({
        users: { "@barry:server": 100, "@carol:server": 100, "@eve:server": 100 },
      }),
      // The management room refuses; the other two go through.
      setUserPowerLevel: vi.fn().mockImplementation((roomId: string) =>
        roomId === "!mgmt:server" ? Promise.reject(new Error("M_FORBIDDEN")) : Promise.resolve()
      ),
    });
    await (await import("../src/power-heal")).healTrustedPowerLevels(roomOps as unknown as RoomOps, store);
    // Successful rooms were stripped...
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!space:server", "@eve:server", 0);
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!proj:server", "@eve:server", 0);
    // ...the failed one warned with its roomId...
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("!mgmt:server"));
    // ...and the bookkeeping survives whole for the next-start retry (already-
    // demoted rooms are rewritten to 0 harmlessly — idempotent).
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@eve:server"]);
  });

  it("high-power users outside the books (external admins, the bot itself) are never written a 0", async () => {
    const { roomOps } = await runHeal(fullRooms, {
      getPowerLevels: vi.fn().mockResolvedValue({
        users: {
          "@barry:server": 0, // trusted — elevated as usual
          "@carol:server": 0, // trusted — elevated as usual
          "@owner:server": 100, // external room owner: not trusted, not booked
          "@bot:server": 100, // the bot itself (room creator)
        },
      }),
    });
    expect(roomOps.setUserPowerLevel).toHaveBeenCalledWith("!space:server", "@barry:server", 100);
    // Every write in the sweep is an elevation: the demotion loop's authority
    // is the books, and neither the owner nor the bot is in them.
    for (const call of (roomOps.setUserPowerLevel as ReturnType<typeof vi.fn>).mock.calls) {
      expect(call[2]).not.toBe(0);
      expect(call[1]).not.toBe("@owner:server");
      expect(call[1]).not.toBe("@bot:server");
    }
  });

  it("books consistent with the trust set produce no demotion writes at all", async () => {
    const { store, roomOps } = await runHeal(
      { ...fullRooms, powerElevatedUsers: ["matrix:@barry:server", "matrix:@carol:server"] },
      { getPowerLevels: vi.fn().mockResolvedValue({ users: { "@barry:server": 100, "@carol:server": 100 } }) }
    );
    expect(roomOps.setUserPowerLevel).not.toHaveBeenCalled();
    expect(store.get().powerElevatedUsers).toEqual(["matrix:@barry:server", "matrix:@carol:server"]);
  });

  it("management-room creation records every trusted user in the management bookkeeping (issue #43)", async () => {
    const { store, roomOps, result } = await runEnsure();
    expect(result).toBe("ready");
    // createRoom's invite list covered everyone — recorded (namespaced), so
    // the self-heal never re-pings them (Matrix rejects re-invites).
    expect(store.get().space?.managementInvitedUsers).toEqual([
      "matrix:@barry:server",
      "matrix:@carol:server",
    ]);
    expect(roomOps.inviteUser).not.toHaveBeenCalled();
  });

  it("self-heal catches up trusted users missing from the management-room bookkeeping (issue #43)", async () => {
    const { store, roomOps, result } = await runEnsure({
      space: {
        enabled: true,
        roomId: "!space:server",
        invitedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
        managementInvitedUsers: ["matrix:@barry:server"],
      },
      managementRooms: ["!mgmt:server"],
    });
    expect(result).toBe("ready");
    // Native MXID over the wire, namespaced form in the bookkeeping.
    expect(roomOps.inviteUser).toHaveBeenCalledTimes(1);
    expect(roomOps.inviteUser).toHaveBeenCalledWith("!mgmt:server", "@carol:server");
    expect(store.get().space?.managementInvitedUsers).toEqual([
      "matrix:@barry:server",
      "matrix:@carol:server",
    ]);
  });

  it("management-room invite failure stays unrecorded and retries next start", async () => {
    // Space bookkeeping is complete: the only invites attempted are the
    // management-room ones, and both fail.
    const overrides = { inviteUser: vi.fn().mockRejectedValue(new Error("M_LIMIT_EXCEEDED")) };
    const first = await runEnsure(
      {
        space: {
          enabled: true,
          roomId: "!space:server",
          invitedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
        },
        managementRooms: ["!mgmt:server"],
      },
      overrides
    );
    expect(first.result).toBe("ready"); // best-effort — the run stays ready
    expect(first.store.get().space?.managementInvitedUsers).toBeUndefined();
    // Next start (default stub): the missing invites are retried.
    const second = await runEnsure({
      space: {
        enabled: true,
        roomId: "!space:server",
        invitedUsers: ["matrix:@barry:server", "matrix:@carol:server"],
      },
      managementRooms: ["!mgmt:server"],
    });
    expect(second.roomOps.inviteUser).toHaveBeenCalledWith("!mgmt:server", "@barry:server");
    expect(second.roomOps.inviteUser).toHaveBeenCalledWith("!mgmt:server", "@carol:server");
    expect(second.store.get().space?.managementInvitedUsers).toEqual([
      "matrix:@barry:server",
      "matrix:@carol:server",
    ]);
  });

  it("management-room invite is a silent no-op in degraded mode (the adopted DM is never used to pull people in)", async () => {
    const { config, space } = await importModules();
    const store = new config.ConfigStore({
      multiProject: true,
      // Degraded: the space never materialized, but a DM was adopted as the
      // management room — trust spread must not reach into that DM.
      managementRooms: ["!dm:server"],
      auth: { trustedUsers: ["matrix:@carol:server"], adminUserId: "matrix:@carol:server" },
    });
    const roomOps = makeRoomOps();
    const invited = await space.inviteUserToManagementRoomOnce(
      roomOps as unknown as RoomOps,
      store,
      "matrix:@carol:server"
    );
    expect(invited).toBe(false);
    expect(roomOps.inviteUser).not.toHaveBeenCalled();
    expect(store.get().space?.managementInvitedUsers).toBeUndefined();
  });

  it("management-room invite is a no-op while the management room does not exist yet", async () => {
    const { config, space } = await importModules();
    const store = new config.ConfigStore({
      multiProject: true,
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: [],
    });
    const roomOps = makeRoomOps();
    const invited = await space.inviteUserToManagementRoomOnce(
      roomOps as unknown as RoomOps,
      store,
      "matrix:@carol:server"
    );
    expect(invited).toBe(false);
    expect(roomOps.inviteUser).not.toHaveBeenCalled();
  });
});

describe("invite-once idempotency (issue #62 — already in the room)", () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(join(tmpdir(), "pi-courier-space-invite-"));
    vi.resetModules();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    rmSync(tmpDir, { recursive: true, force: true });
  });

  async function importInviteModules() {
    vi.doMock("os", async () => {
      const actual = await vi.importActual<typeof import("os")>("os");
      return { ...actual, homedir: () => tmpDir };
    });
    vi.doMock("node:os", async () => {
      const actual = await vi.importActual<typeof import("os")>("os");
      return { ...actual, homedir: () => tmpDir };
    });
    const config = await import("../src/config");
    // CI 上 vi.doMock("os") 对 src/config 内部 import 不生效(见 src/config.ts
    // 布局缝注释),显式钉布局才能保证 update() 只写临时目录(issue #383)。
    config.setRuntimeLayoutForTests(resolveLayout({ platform: process.platform, homedir: tmpDir, env: {} }), tmpDir);
    const space = await import("../src/space-topology");
    const loggerModule = await import("../src/logger");
    return { config, space, loggerModule };
  }

  function makeRoomOps(overrides: Record<string, unknown> = {}) {
    return {
      inviteUser: vi.fn().mockResolvedValue(undefined),
      ...overrides,
    };
  }

  const ALREADY_IN_ROOM = new Error("M_FORBIDDEN: @barry:matrix.purplelin.com is already in the room.");
  const OTHER_FORBIDDEN = new Error("M_FORBIDDEN: You are not allowed to invite users.");

  it("space invite: already in the room records the user, logs info, returns true", async () => {
    const { config, space, loggerModule } = await importInviteModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const infoSpy = vi.spyOn(loggerModule.logger, "info");
    const store = new config.ConfigStore({
      multiProject: true,
      space: { enabled: true, roomId: "!space:server" },
    });
    const roomOps = makeRoomOps({ inviteUser: vi.fn().mockRejectedValue(ALREADY_IN_ROOM) });
    const invited = await space.inviteUserToSpaceOnce(roomOps as unknown as RoomOps, store, "matrix:@barry:server");
    expect(invited).toBe(true);
    expect(store.get().space?.invitedUsers).toEqual(["matrix:@barry:server"]);
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining("already in space"));
    expect(warnSpy).not.toHaveBeenCalled();
    // Fire-once holds: a second call is a no-op (no extra homeserver hit).
    const again = await space.inviteUserToSpaceOnce(roomOps as unknown as RoomOps, store, "matrix:@barry:server");
    expect(again).toBe(false);
    expect(roomOps.inviteUser).toHaveBeenCalledTimes(1);
  });

  it("space invite: other M_FORBIDDEN reasons still warn and stay unrecorded", async () => {
    const { config, space, loggerModule } = await importInviteModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const store = new config.ConfigStore({
      multiProject: true,
      space: { enabled: true, roomId: "!space:server" },
    });
    const roomOps = makeRoomOps({ inviteUser: vi.fn().mockRejectedValue(OTHER_FORBIDDEN) });
    const invited = await space.inviteUserToSpaceOnce(roomOps as unknown as RoomOps, store, "matrix:@barry:server");
    expect(invited).toBe(false);
    expect(store.get().space?.invitedUsers).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("self-heals on next startup"));
  });

  it("management-room invite: already in the room records the user and logs info", async () => {
    const { config, space, loggerModule } = await importInviteModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const infoSpy = vi.spyOn(loggerModule.logger, "info");
    const store = new config.ConfigStore({
      multiProject: true,
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: ["!mgmt:server"],
    });
    const roomOps = makeRoomOps({ inviteUser: vi.fn().mockRejectedValue(ALREADY_IN_ROOM) });
    const invited = await space.inviteUserToManagementRoomOnce(
      roomOps as unknown as RoomOps,
      store,
      "matrix:@barry:server"
    );
    expect(invited).toBe(true);
    expect(store.get().space?.managementInvitedUsers).toEqual(["matrix:@barry:server"]);
    expect(infoSpy).toHaveBeenCalledWith(expect.stringContaining("already in management room"));
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("management-room invite: other M_FORBIDDEN reasons still warn and stay unrecorded", async () => {
    const { config, space, loggerModule } = await importInviteModules();
    const warnSpy = vi.spyOn(loggerModule.logger, "warn");
    const store = new config.ConfigStore({
      multiProject: true,
      space: { enabled: true, roomId: "!space:server" },
      managementRooms: ["!mgmt:server"],
    });
    const roomOps = makeRoomOps({ inviteUser: vi.fn().mockRejectedValue(OTHER_FORBIDDEN) });
    const invited = await space.inviteUserToManagementRoomOnce(
      roomOps as unknown as RoomOps,
      store,
      "matrix:@barry:server"
    );
    expect(invited).toBe(false);
    expect(store.get().space?.managementInvitedUsers).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("self-heals on next startup"));
  });
});
