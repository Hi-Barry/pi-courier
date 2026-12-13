import * as path from "node:path";
import { mkdtempSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigStore, attachmentsDirectory } from "../src/config";
import { logger } from "../src/logger";
import { PiRpc } from "../src/rpc/pi-rpc";
import { ProjectManager, PROJECT_SESSION_DIR, projectSessionDirFor } from "../src/rpc/project-manager";
import { sanitizeRoomKey } from "../src/transports/attachments";
import type { ProjectConfig } from "../src/types";
import { captureConsole } from "./helpers";

function fakeRpc() {
  return {
    label: undefined as string | undefined,
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    onEvent: vi.fn(),
    onRestarted: vi.fn(),
    requireClient: vi.fn(),
  };
}

/** Preset-capable fake: requireClient() 的 setModel/thinking 面可观察,
 *  mocks 由外部注入以便断言(所有实例共享同一组)。 */
function fakePresetRpc(
  face: { setModel: ReturnType<typeof vi.fn>; setThinkingLevel: ReturnType<typeof vi.fn>; models: Array<{ provider: string; id: string }> }
) {
  const rpc = fakeRpc();
  rpc.requireClient.mockReturnValue({
    setModel: face.setModel,
    setThinkingLevel: face.setThinkingLevel,
    getAvailableModels: vi.fn().mockResolvedValue(face.models),
  });
  return rpc;
}

function makePM(
  projects: Record<string, ProjectConfig>,
  multiProject = true,
  presetFace?: { setModel: ReturnType<typeof vi.fn>; setThinkingLevel: ReturnType<typeof vi.fn>; models: Array<{ provider: string; id: string }> },
  platform: NodeJS.Platform = "linux",
  onProjectRemoved?: (roomId: string) => void
) {
  const rpcs: ReturnType<typeof fakeRpc>[] = [];
  const spawnOpts: Array<{ cwd?: string; args?: string[]; label?: string }> = [];
  const defaultRpc = fakeRpc() as unknown as PiRpc;
  const store = new ConfigStore({ projects, managementRooms: [], workdir: "/home/u/Projects", ...(multiProject ? { multiProject: true } : {}) }, () => {});
  const notices: Array<{ roomId: string; text: string }> = [];
  const pm = new ProjectManager({
    defaultRpc,
    baseOptions: { args: ["--continue"] },
    onRoomEvent: () => {},
    multiProject,
    store,
    rpcFactory: ((opts: { label?: string }) => {
      const r = presetFace ? fakePresetRpc(presetFace) : fakeRpc();
      r.label = opts.label;
      rpcs.push(r);
      spawnOpts.push(opts);
      return r as unknown as PiRpc;
    }) as unknown as NonNullable<ConstructorParameters<typeof ProjectManager>[0]["rpcFactory"]>,
    notifyRoom: (roomId, text) => notices.push({ roomId, text }),
    // The path guard is POSIX-only, so the guard tests have to pin the platform
    // they describe: inheriting the host would make the same file assert two
    // different things on the two CI legs.
    platform,
    onProjectRemoved,
  });
  return { pm, rpcs, defaultRpc, store, notices, spawnOpts };
}

describe("ProjectManager.labelForRoom", () => {
  it("returns the resolved label for mapped rooms (multi-project)", () => {
    const { pm } = makePM({
      "!a:s": { name: "ai-api", workdir: "/w/x" },
      "!b:s": { workdir: "/w/beta" },
    });
    expect(pm.labelForRoom("!a:s")).toBe("ai-api");
    expect(pm.labelForRoom("!b:s")).toBe("beta"); // name absent → workdir basename
    expect(pm.labelForRoom("!c:s")).toBeUndefined(); // unmapped
  });

  it("is undefined in single-project mode — except for a guarded room", () => {
    // A guard is per process, so a guarded room is never the shared instance,
    // not even in single-project mode: the label follows the same rule as the
    // routing below, or the logs would attribute its work to the default.
    const { pm } = makePM({ "!a:s": { name: "ai-api", workdir: "/w/x" } }, false);
    expect(pm.labelForRoom("!a:s")).toBeUndefined();
    const guarded = makePM({ "!a:s": { name: "ai-api", workdir: "/w/x", guard: true } }, false);
    expect(guarded.pm.labelForRoom("!a:s")).toBe("ai-api");
  });
});

describe("ProjectManager.getRpcForRoom and the path guard", () => {
  // docs/specs/path-guard.md: the guard is an extension plus an environment
  // variable on the child process, so a guarded room sharing an instance with
  // anybody else would run its tools under the wrong root.
  it("keeps an unguarded room on the shared instance in single-project mode", async () => {
    const { pm, defaultRpc, rpcs } = makePM({ "!a:s": { workdir: "/w/a" } }, false);
    expect(await pm.getRpcForRoom("!a:s")).toBe(defaultRpc);
    expect(rpcs).toHaveLength(0);
  });

  it("gives a guarded room its own process in single-project mode, rooted at its directory", async () => {
    // A real directory: the spawn re-validates the guard root, and a binding
    // whose directory is gone must not start at all (see the test below).
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pm-guard-")));
    const { pm, defaultRpc, rpcs, spawnOpts, store } = makePM({ "!a:s": { name: "guard", workdir: root } }, false);
    // The flag is set the way the product sets it (a write through the store),
    // so the assertion covers the config layer too: a guard flag that does not
    // survive the round-trip is a guard that quietly stops existing.
    store.update({ projects: { "!a:s": { name: "guard", workdir: root, guard: true } } });
    expect(pm.projectMap()["!a:s"]!.guard).toBe(true);
    const rpc = await pm.getRpcForRoom("!a:s");
    expect(rpc).not.toBe(defaultRpc);
    expect(rpcs).toHaveLength(1);
    expect(spawnOpts[0]?.cwd).toBe(root);
    // Read-only allowance is this room's attachment subdirectory, never the
    // whole attachments root (other rooms' and DMs' files must stay invisible).
    const guard = (spawnOpts[0] as unknown as { guard?: { allow: string[] } }).guard;
    const attachmentsRoot = attachmentsDirectory(store.get());
    expect(guard?.allow).toContain(path.join(attachmentsRoot, sanitizeRoomKey("!a:s")));
    expect(guard?.allow).not.toContain(attachmentsRoot);
    // Other rooms keep the shared instance.
    expect(await pm.getRpcForRoom("!other:s")).toBe(defaultRpc);
  });

  it("usesDedicatedProcess: dedicated rooms are the project rooms and any guarded binding", () => {
    const single = makePM(
      {
        "!guarded:s": { name: "guarded", workdir: "/w/g", guard: true },
        "!shared:s": { name: "shared", workdir: "/w/s" },
      },
      false
    ).pm;
    expect(single.usesDedicatedProcess("!guarded:s")).toBe(true);
    expect(single.usesDedicatedProcess("!shared:s")).toBe(false);
    expect(single.usesDedicatedProcess("!unmapped:s")).toBe(false);

    const multi = makePM({ "!project:s": { name: "project", workdir: "/w/p" } }, true).pm;
    expect(multi.usesDedicatedProcess("!project:s")).toBe(true);
    expect(multi.usesDedicatedProcess("!dm:s")).toBe(false);
  });

  it("removeProject 通知绑定消失（rm 与 unbind 共用这条清理缝）", async () => {
    const removed: string[] = [];
    const { pm } = makePM({ "!a:s": { name: "a", workdir: "/w/a" } }, true, undefined, "linux", (roomId) =>
      removed.push(roomId)
    );

    await pm.removeProject("!a:s");

    expect(removed).toEqual(["!a:s"]);
  });

  it("refuses to start a guarded room whose directory stopped being usable", async () => {
    // The binding can rot after it was saved — hand-edited config, a moved
    // checkout, a directory that is now a symlink. Starting anyway would run the
    // session with the fence silently gone, which is the failure the guard exists
    // to prevent, so the spawn has to fail loudly instead.
    const gone = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "pm-guard-"))), "moved-away");
    const { pm, rpcs, store } = makePM({ "!a:s": { name: "guard", workdir: gone } }, false);
    store.update({ projects: { "!a:s": { name: "guard", workdir: gone, guard: true } } });
    await expect(pm.getRpcForRoom("!a:s")).rejects.toThrow(/guard|守护/);
    expect(rpcs).toHaveLength(0);
  });

  // The refusal to arm a guard on Windows is half the POSIX-only declaration, and
  // until the platform was injectable it was the one rule in this file that no
  // test could reach from a Linux runner.
  it("refuses to start a guarded room on win32 instead of running it unguarded", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pm-guard-")));
    const { pm, rpcs, store } = makePM({ "!a:s": { name: "guard", workdir: root } }, false, undefined, "win32");
    store.update({ projects: { "!a:s": { name: "guard", workdir: root, guard: true } } });
    await expect(pm.getRpcForRoom("!a:s")).rejects.toThrow(/Windows|POSIX/);
    expect(rpcs).toHaveLength(0);
  });

  it("an unguarded room still starts on win32 (the guard is opt-in)", async () => {
    const root = realpathSync(mkdtempSync(path.join(tmpdir(), "pm-guard-")));
    const { pm, defaultRpc, store } = makePM({ "!a:s": { name: "plain", workdir: root } }, false, undefined, "win32");
    expect(await pm.getRpcForRoom("!a:s")).toBe(defaultRpc);
  });

  it("starts the same room unguarded once the guard is switched off", async () => {
    // The refusal is about the guard, not a ban on the directory: with the flag
    // off the room is an ordinary binding and must start.
    const gone = path.join(realpathSync(mkdtempSync(path.join(tmpdir(), "pm-guard-"))), "moved-away");
    const { pm, defaultRpc, rpcs, store } = makePM({ "!a:s": { name: "guard", workdir: gone, guard: true } }, false);
    store.update({ projects: { "!a:s": { name: "guard", workdir: gone } } });
    expect(pm.projectMap()["!a:s"]!.guard).toBeUndefined();
    // Single-project mode with no guard: the shared instance, and no refusal.
    expect(await pm.getRpcForRoom("!a:s")).toBe(defaultRpc);
    expect(rpcs).toHaveLength(0);
  });
});

describe("ProjectManager project-process labels + lifecycle logs", () => {
  let lines: string[];
  beforeEach(() => {
    lines = captureConsole();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stamps the label on the spawned rpc and logs lifecycle with it", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "ai-api", workdir: "/w/ai" } });
    await pm.getRpcForRoom("!a:s");
    expect(rpcs).toHaveLength(1);
    expect(rpcs[0].label).toBe("ai-api");
    const spawned = lines.find((l) => l.includes("project pi process"));
    expect(spawned).toBeDefined();
    expect(spawned).toContain("[INFO] [ai-api]");
  });

  it("the default rpc carries no label and its room path logs none", async () => {
    const { pm, defaultRpc } = makePM({ "!a:s": { name: "ai-api", workdir: "/w/ai" } });
    const rpc = await pm.getRpcForRoom("!unmapped:s");
    expect(rpc).toBe(defaultRpc);
    expect(defaultRpc.label).toBeUndefined();
    expect(lines.join("\n")).not.toContain("[ai-api]");
  });

  it("rename re-labels the running rpc — subsequent lines use the new label", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "old", workdir: "/w/ai" } });
    await pm.getRpcForRoom("!a:s");
    pm.renameProject("!a:s", "new");
    expect(rpcs[0].label).toBe("new");
    // A log emitted via the manager's current view shows the new label:
    pm.labelForRoom("!a:s") === "new";
    expect(pm.labelForRoom("!a:s")).toBe("new");
  });

  it("mv updates the running rpc label (basename fallback) and logs the stop", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { workdir: "/w/old-name" } });
    await pm.getRpcForRoom("!a:s");
    expect(rpcs[0].label).toBe("old-name");
    await pm.updateProjectWorkdir("!a:s", "/w/new-name");
    expect(rpcs[0].stop).toHaveBeenCalled();
    const stopped = lines.find((l) => l.includes("stopped"));
    expect(stopped).toBeDefined();
    expect(stopped).toContain("[old-name]"); // label at stop time = pre-move label
    // The mapping itself now resolves to the new basename for future spawns.
    expect(pm.labelForRoom("!a:s")).toBe("new-name");
  });

  it("removeProject logs the stop with the project label", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "ai-api", workdir: "/w/ai" } });
    await pm.getRpcForRoom("!a:s");
    await pm.removeProject("!a:s");
    const stopped = lines.find((l) => l.includes("stopped"));
    expect(stopped).toContain("[ai-api]");
  });
});

describe("ProjectManager.roomForRpc (issue #115 stage 2)", () => {
  it("resolves the owning project room; the shared default never maps", async () => {
    const { pm, defaultRpc } = makePM({ "!a:s": { name: "ai-api", workdir: "/w/ai" } });
    expect(pm.roomForRpc(defaultRpc)).toBeUndefined(); // 默认进程:不落盘
    const rpc = await pm.getRpcForRoom("!a:s");
    expect(pm.roomForRpc(rpc)).toBe("!a:s");
    expect(pm.roomForRpc(fakeRpc() as unknown as PiRpc)).toBeUndefined(); // 陌生进程
  });

  it("single-project mode never maps (conservative route falls out of the lookup)", async () => {
    const { pm, defaultRpc } = makePM({ "!a:s": { workdir: "/w/ai" } }, false);
    const rpc = await pm.getRpcForRoom("!a:s");
    expect(rpc).toBe(defaultRpc); // 单工程一切皆默认进程
    expect(pm.roomForRpc(rpc)).toBeUndefined();
  });

  it("drops the mapping on rm — the removed process stops persisting", async () => {
    const { pm } = makePM({ "!a:s": { workdir: "/w/ai" } });
    const rpc = await pm.getRpcForRoom("!a:s");
    expect(pm.roomForRpc(rpc)).toBe("!a:s");
    await pm.removeProject("!a:s");
    expect(pm.roomForRpc(rpc)).toBeUndefined();
  });
});

describe("ProjectManager project presets (issue #119)", () => {
  /** 共享观察面:所有 fake 实例用同一组 setModel/setThinkingLevel mock。 */
  function presetFace(models: Array<{ provider: string; id: string }> = []) {
    return {
      setModel: vi.fn().mockResolvedValue({ id: "set" }),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined),
      models,
    };
  }

  it("applies model + thinking presets after the handshake, in order, with a room notice", async () => {
    const face = presetFace();
    const { pm, notices } = makePM(
      { "!a:s": { workdir: "/w/ai", model: "deepseek/deepseek-v4-flash", thinkingLevel: "high" } },
      true,
      face
    );
    await pm.getRpcForRoom("!a:s");
    expect(face.setModel).toHaveBeenCalledTimes(1);
    expect(face.setModel).toHaveBeenCalledWith("deepseek", "deepseek-v4-flash");
    expect(face.setThinkingLevel).toHaveBeenCalledTimes(1);
    expect(face.setThinkingLevel).toHaveBeenCalledWith("high");
    expect(face.setModel.mock.invocationCallOrder[0]).toBeLessThan(face.setThinkingLevel.mock.invocationCallOrder[0]);
    expect(notices).toHaveLength(1);
    expect(notices[0].roomId).toBe("!a:s");
    expect(notices[0].text).toContain("deepseek/deepseek-v4-flash");
    expect(notices[0].text).toContain("high");
  });

  it("applies nothing when no preset fields are set (zero calls — current behaviour)", async () => {
    const face = presetFace();
    const { pm } = makePM({ "!a:s": { workdir: "/w/ai" } }, true, face);
    await pm.getRpcForRoom("!a:s");
    expect(face.setModel).not.toHaveBeenCalled();
    expect(face.setThinkingLevel).not.toHaveBeenCalled();
  });

  it("a failing preset never blocks readiness: process is returned, the room gets one failure line", async () => {
    const face = presetFace(); // 空模型列表 → 裸 id 解析必失败
    const { pm, notices } = makePM({ "!a:s": { workdir: "/w/ai", model: "no-such-model" } }, true, face);
    const rpc = await pm.getRpcForRoom("!a:s");
    expect(rpc).toBeDefined();
    expect(notices).toHaveLength(1);
    expect(notices[0].text).toContain("no-such-model");
  });

  it("restart re-applies presets from the CURRENT config — manual switches only live until a restart", async () => {
    const face = presetFace();
    const { pm, rpcs, store } = makePM({ "!a:s": { workdir: "/w/ai", model: "deepseek/d1" } }, true, face);
    await pm.getRpcForRoom("!a:s");
    expect(face.setModel).toHaveBeenCalledTimes(1);

    // 用户手动切走(setModel 直呼模拟),随后手编配置换了预设并重启。
    // 只改内存态:store.update 会真实写盘(测试绝不触碰 ~/.pi)。
    const restartListener = rpcs[0].onRestarted.mock.calls[0][0] as (rpc: PiRpc) => void;
    store.get().projects = { "!a:s": { workdir: "/w/ai", model: "zai/glm-5.3" } };
    restartListener(rpcs[0] as unknown as PiRpc);
    await vi.waitFor(() => expect(face.setModel).toHaveBeenCalledTimes(2));
    expect(face.setModel).toHaveBeenLastCalledWith("zai", "glm-5.3");
  });

  it("projectFallbacks normalizes the entry; absent → undefined (global chain applies)", () => {
    const { pm } = makePM({
      "!a:s": { workdir: "/w/ai", fallbacks: [" zai/glm-5.3 ", "zai/glm-5.3", "deepseek/d1"] },
      "!b:s": { workdir: "/w/beta" },
    });
    expect(pm.projectFallbacks("!a:s")).toEqual(["zai/glm-5.3", "deepseek/d1"]);
    expect(pm.projectFallbacks("!b:s")).toBeUndefined();
    expect(pm.projectFallbacks("!unmapped:s")).toBeUndefined();
  });
});

/** 期望路径统一经 path.join 构造 —— Windows CI 上分隔符是反斜杠,
 *  写死 POSIX 字面量会在 windows-latest 上误报。 */
function fixedSessionDir(workdir: string): string {
  return path.join(workdir, PROJECT_SESSION_DIR);
}

function expectDerivedSessionDir(dir: string | undefined, workdir: string): void {
  const prefix = path.join(workdir, `${PROJECT_SESSION_DIR}-room-`);
  expect(dir?.startsWith(prefix)).toBe(true);
  expect(dir?.slice(prefix.length)).toMatch(/^[0-9a-f]{8}$/);
}

describe("ProjectManager per-room session dirs (spec #299 票01)", () => {
  it("single room on a workdir keeps the fixed .pi-session path (zero migration)", async () => {
    const { pm, spawnOpts } = makePM({ "!a:s": { name: "ai", workdir: "/w/ai" } });
    await pm.getRpcForRoom("!a:s");
    expect(spawnOpts[0].args).toEqual(expect.arrayContaining(["--session-dir", fixedSessionDir("/w/ai")]));
  });

  it("second room on the SAME workdir spawns with a per-room derived dir; the first keeps the fixed path", async () => {
    const { pm, spawnOpts } = makePM({
      "!a:s": { name: "one", workdir: "/w/shared" },
      "!b:s": { name: "two", workdir: "/w/shared" },
    });
    await pm.getRpcForRoom("!a:s");
    await pm.getRpcForRoom("!b:s");
    expect(spawnOpts[0].args).toEqual(expect.arrayContaining(["--session-dir", fixedSessionDir("/w/shared")]));
    const argsB = spawnOpts[1].args ?? [];
    const dirB = argsB[argsB.indexOf("--session-dir") + 1];
    expectDerivedSessionDir(dirB, "/w/shared");
  });

  it("derived dir depends only on the roomId — stable across repeated resolution and map reshuffles", () => {
    const entry: ProjectConfig = { name: "p", workdir: "/w/shared" };
    const derived = projectSessionDirFor("!b:s", entry, { "!a:s": entry, "!b:s": entry });
    expect(derived).toBe(projectSessionDirFor("!b:s", entry, { "!a:s": entry, "!b:s": entry }));
    expectDerivedSessionDir(derived, "/w/shared");
    // 不同房间 → 不同派生目录
    const other = projectSessionDirFor("!c:s", entry, { "!a:s": entry, "!b:s": entry, "!c:s": entry });
    expect(other).not.toBe(derived);
    // 更早兄弟换了 workdir(不同目录)→ 不再触发派生,回固定路径
    const reshuffled = projectSessionDirFor("!b:s", entry, { "!a:s": { name: "z", workdir: "/w/other" }, "!b:s": entry });
    expect(reshuffled).toBe(fixedSessionDir("/w/shared"));
  });

  it("insertion order decides who derives: reversing registration swaps the derived room", () => {
    const entry: ProjectConfig = { name: "p", workdir: "/w/shared" };
    const first = projectSessionDirFor("!a:s", entry, { "!a:s": entry, "!b:s": entry });
    const second = projectSessionDirFor("!b:s", entry, { "!a:s": entry, "!b:s": entry });
    expect(first).toBe(fixedSessionDir("/w/shared"));
    expectDerivedSessionDir(second, "/w/shared");
    // 反转登记顺序:原先派生的房间回固定路径,原先固定的改派生
    const flippedFixed = projectSessionDirFor("!b:s", entry, { "!b:s": entry, "!a:s": entry });
    const flippedDerived = projectSessionDirFor("!a:s", entry, { "!b:s": entry, "!a:s": entry });
    expect(flippedFixed).toBe(fixedSessionDir("/w/shared"));
    expectDerivedSessionDir(flippedDerived, "/w/shared");
  });
});

describe("ProjectManager binding-event session dirs (spec #299 票01 评审整改)", () => {
  it("registerProject into an OCCUPIED workdir persists a derived dir for the newcomer; the resident keeps its fixed path", async () => {
    const { pm, spawnOpts, store } = makePM({ "!b:s": { name: "resident", workdir: "/w/shared" } });
    pm.registerProject("!a:s", "/w/shared", "newcomer");
    const entries = store.get().projects!;
    expect(entries["!b:s"].sessionDir).toBeUndefined(); // 在住者不被改写
    expectDerivedSessionDir(entries["!a:s"].sessionDir, "/w/shared");
    await pm.getRpcForRoom("!a:s");
    expect(spawnOpts[0].args).toEqual(expect.arrayContaining(["--session-dir", entries["!a:s"].sessionDir!]));
  });

  it("mv into an OCCUPIED workdir derives the MOVER — the resident's history is never touched", async () => {
    const { pm, store } = makePM({
      "!b:s": { name: "resident", workdir: "/w/shared" },
      "!a:s": { name: "mover", workdir: "/w/other" },
    });
    await pm.updateProjectWorkdir("!a:s", "/w/shared");
    const entries = store.get().projects!;
    expect(entries["!b:s"].workdir).toBe("/w/shared");
    expect(entries["!b:s"].sessionDir).toBeUndefined(); // 在住者原路径不变
    expectDerivedSessionDir(entries["!a:s"].sessionDir, "/w/shared");
    // 会话目录单点访问:搬入者派生、在住者固定 —— /pmctl show 与 spawn 同源
    expectDerivedSessionDir(pm.sessionDirFor("!a:s"), "/w/shared");
    expect(pm.sessionDirFor("!b:s")).toBe(fixedSessionDir("/w/shared"));
  });

  it("spawn prefers the persisted sessionDir; legacy entries fall back to the fixed path", async () => {
    const { pm, spawnOpts } = makePM({
      "!a:s": { name: "persisted", workdir: "/w/ai", sessionDir: "/w/ai/.pi-session-room-deadbeef" },
      "!b:s": { name: "legacy", workdir: "/w/legacy" },
    });
    await pm.getRpcForRoom("!a:s");
    await pm.getRpcForRoom("!b:s");
    expect(spawnOpts[0].args).toEqual(expect.arrayContaining(["--session-dir", "/w/ai/.pi-session-room-deadbeef"]));
    expect(spawnOpts[1].args).toEqual(expect.arrayContaining(["--session-dir", fixedSessionDir("/w/legacy")]));
  });

  it("registerProject into an unoccupied workdir persists the fixed path (zero migration for fresh binds)", async () => {
    const { pm, store } = makePM({});
    pm.registerProject("!a:s", "/w/solo", "solo");
    expect(store.get().projects!["!a:s"].sessionDir).toBe(fixedSessionDir("/w/solo"));
  });

  it("registerProject persists guest mode alongside the session dir (票04 认领绑定)", async () => {
    const { pm, store } = makePM({});
    pm.registerProject("!g:s", "/w/g", "collab", "guest");
    const entry = store.get().projects!["!g:s"];
    expect(entry.mode).toBe("guest");
    expect(entry.sessionDir).toBe(fixedSessionDir("/w/g"));
    // 不带 mode 的注册(普通 /pmctl new)不落 mode 键 —— 缺省 owner 语义
    pm.registerProject("!o:s", "/w/o", "own");
    expect(store.get().projects!["!o:s"].mode).toBeUndefined();
  });
});

// ---- /pmctl suspend (issue #388, manual suspend) ---------------------------
// Single stop path (review, PR #392): suspendProjectIfIdle is THE suspend —
// busy check and stop share one per-room gate whose promise carries the
// owner's outcome to overlapping callers.

/** Idle face for a running fake rpc: not streaming, nothing queued. */
function idleFace() {
  return {
    getState: vi.fn().mockResolvedValue({ isStreaming: false, pendingMessageCount: 0 }),
  };
}

describe("ProjectManager.suspendProjectIfIdle", () => {
  it("stops the process, drops it from the map, keeps the binding", async () => {
    const { pm, rpcs, store } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    expect(rpcs).toHaveLength(1);
    await expect(pm.suspendProjectIfIdle("!a:s")).resolves.toBe("suspended");
    expect(rpcs[0].stop).toHaveBeenCalled();
    expect(pm.isRunning("!a:s")).toBe(false);
    expect(pm.isSuspended("!a:s")).toBe(true);
    // The binding survives: the projects map still has the room.
    expect(store.get().projects!["!a:s"]).toBeDefined();
  });

  it("the next message spawns a FRESH instance and clears the suspension", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    const first = rpcs[0];
    await pm.suspendProjectIfIdle("!a:s");
    const after = await pm.getRpcForRoom("!a:s");
    // A stopped PiRpc has cleared its listeners — reusing it would silently
    // lose the room's event binding. The respawn must be a new instance.
    expect(after).not.toBe(first);
    expect(rpcs).toHaveLength(2);
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(pm.isRunning("!a:s")).toBe(true);
  });

  it("respawn after suspend re-binds the room event listener and re-applies presets", async () => {
    const face = {
      setModel: vi.fn().mockResolvedValue(undefined),
      setThinkingLevel: vi.fn().mockResolvedValue(undefined),
      models: [{ provider: "p", id: "m" }],
    };
    const { pm, rpcs, notices } = makePM(
      { "!a:s": { name: "alpha", workdir: "/w/alpha", model: "p/m" } },
      true,
      face
    );
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    await pm.suspendProjectIfIdle("!a:s");
    const fresh = await pm.getRpcForRoom("!a:s");
    // The fresh instance got the listener attached (onEvent called on it).
    expect((fresh as unknown as { onEvent: ReturnType<typeof vi.fn> }).onEvent).toHaveBeenCalled();
    // Presets replay on the fresh instance (issue #119 semantics hold).
    expect(face.setModel).toHaveBeenCalledTimes(2);
    expect(notices.length).toBeGreaterThan(0);
  });

  it("suspends an unstarted room idempotently (marks suspended, spawns nothing)", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await expect(pm.suspendProjectIfIdle("!a:s")).resolves.toBe("suspended");
    expect(rpcs).toHaveLength(0);
    expect(pm.isSuspended("!a:s")).toBe(true);
    expect(pm.isRunning("!a:s")).toBe(false);
  });

  it("suspension does not trigger L4 respawn for the stopped process", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    await pm.suspendProjectIfIdle("!a:s");
    // The stop went through PiRpc.stop() (expectedExit), so no respawn timer
    // may be armed and the map is empty — the guard/mv pattern, applied here.
    // NOTE (review, non-blocking): this asserts the FAKE stop was called once
    // and the manager-state invariants — the real expectedExit/no-respawn
    // guarantee is pinned at the PiRpc level in tests/pi-rpc-respawn.test.ts
    // ("主动 stop() 置位预期标志 → exit 不触发自动拉起"); a fake cannot
    // exercise PiRpc's respawn path.
    expect(rpcs[0].stop).toHaveBeenCalledTimes(1);
    expect(pm.isSuspending("!a:s")).toBe(false);
    // A getRpcForRoom during a bridge restart (fresh ProjectManager) sees a
    // clean, empty suspension set — the state is in-memory only by design.
    expect(pm.isSuspended("!a:s")).toBe(true); // still marked until next message
  });

  it("serialize: a message arriving mid-suspension waits, never double-spawns", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    // A stop that hangs until we release it — the race window is open.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementationOnce(() => gate);
    const suspending = pm.suspendProjectIfIdle("!a:s");
    // Message arrives while the stop is still in flight.
    const message = pm.getRpcForRoom("!a:s");
    await Promise.resolve(); // let the suspension enter the stop
    expect(pm.isSuspending("!a:s")).toBe(true);
    release();
    expect(await suspending).toBe("suspended");
    const after = await message;
    // Exactly one fresh instance after the gate — never two on the session dir.
    expect(rpcs).toHaveLength(2);
    expect(pm.isRunning("!a:s")).toBe(true);
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(after).toBe(rpcs[1]);
  });

  it("resume clears the marker without spawning; list semantics follow", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.suspendProjectIfIdle("!a:s");
    pm.resumeProject("!a:s");
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(rpcs).toHaveLength(0); // no eager spawn — lazy path unchanged
  });

  it("rm clears the suspension marker along with the binding", async () => {
    const { pm } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.suspendProjectIfIdle("!a:s");
    await pm.removeProject("!a:s");
    expect(pm.isSuspended("!a:s")).toBe(false);
  });

  it("stopAll clears every suspension marker (bridge restart collapses the state)", async () => {
    const { pm } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.suspendProjectIfIdle("!a:s");
    await pm.stopAll();
    expect(pm.isSuspended("!a:s")).toBe(false);
  });

  it("runningRpcForRoom returns only an already-running process", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    expect(pm.runningRpcForRoom("!a:s")).toBeUndefined();
    await pm.getRpcForRoom("!a:s");
    expect(pm.runningRpcForRoom("!a:s")).toBe(rpcs[0]);
  });

  it("isRoomBusy: streaming, queued, and unreadable states", async () => {    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    // Not running → undefined (caller decides; the controller treats it as "proceed").
    expect(await pm.isRoomBusy("!a:s")).toBeUndefined();
    await pm.getRpcForRoom("!a:s");
    const rpc = rpcs[0] as unknown as {
      requireClient: ReturnType<typeof vi.fn>;
    };
    rpc.requireClient.mockReturnValue({
      getState: vi.fn().mockResolvedValue({ isStreaming: true, pendingMessageCount: 0 }),
    });
    expect(await pm.isRoomBusy("!a:s")).toBe(true);
    rpc.requireClient.mockReturnValue({
      getState: vi.fn().mockResolvedValue({ isStreaming: false, pendingMessageCount: 2 }),
    });
    expect(await pm.isRoomBusy("!a:s")).toBe(true);
    rpc.requireClient.mockReturnValue({
      getState: vi.fn().mockResolvedValue({ isStreaming: false, pendingMessageCount: 0 }),
    });
    expect(await pm.isRoomBusy("!a:s")).toBe(false);
    // Unreadable state → busy (safe refusal).
    rpc.requireClient.mockImplementation(() => {
      throw new Error("no client");
    });
    expect(await pm.isRoomBusy("!a:s")).toBe(true);
  });

  // Review follow-up (PR #392): the busy probe is bounded; a wedged child
  // must not hold the gate (and a waiting /pmctl rm) forever.
  it("suspendProjectIfIdle: a state read that never settles becomes busy after the timeout, gate released", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc.requireClient.mockReturnValue({ getState: vi.fn(() => new Promise(() => {})) });
    vi.useFakeTimers();
    try {
      const outcome = pm.suspendProjectIfIdle("!a:s");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(await outcome).toBe("busy");
      expect(pm.isSuspended("!a:s")).toBe(false);
      expect(pm.isSuspending("!a:s")).toBe(false); // gate released, no leak
      expect(rpcs[0].stop).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  // ---- review follow-ups (PR #392 round 2) --------------------------------

  // Blocking item 1: the gate must carry the OWNER's outcome — a rider never
  // reports "suspended" over an owner's "busy", and never sets the marker.
  it("overlapping suspend on a BUSY first call: the rider returns busy too, nothing stops, no marker", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    // The busy check hangs until we release it — the rider must wait on the
    // very same decision, not invent its own.
    let releaseState!: () => void;
    const stateGate = new Promise<void>((r) => (releaseState = r));
    rpc0.requireClient.mockImplementation(
      () => ({
        getState: vi.fn().mockImplementation(() =>
          stateGate.then(() => ({ isStreaming: true, pendingMessageCount: 0 }))
        ),
      })
    );
    const first = pm.suspendProjectIfIdle("!a:s");
    const second = pm.suspendProjectIfIdle("!a:s"); // overlaps the first
    await Promise.resolve();
    expect(pm.isSuspending("!a:s")).toBe(true); // one gate, still open
    releaseState();
    expect(await Promise.all([first, second])).toEqual(["busy", "busy"]);
    expect(rpcs[0].stop).not.toHaveBeenCalled(); // nothing was stopped
    expect(pm.isRunning("!a:s")).toBe(true);
    expect(pm.isSuspended("!a:s")).toBe(false); // no marker from either call
    expect(pm.isSuspending("!a:s")).toBe(false); // gate released once
  });

  it("overlapping suspends reuse the in-flight gate: exactly one stop, no early gate release", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    // A stop that hangs until we release it — the race window is open.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const first = pm.suspendProjectIfIdle("!a:s");
    const second = pm.suspendProjectIfIdle("!a:s"); // overlaps the first
    await Promise.resolve();
    // A message waits on the SAME gate — the second call must not have
    // overwritten it (the old bug released the gate early).
    const message = pm.getRpcForRoom("!a:s");
    await Promise.resolve();
    expect(pm.isSuspending("!a:s")).toBe(true);
    release();
    expect(await Promise.all([first, second])).toEqual(["suspended", "suspended"]);
    const after = await message;
    // Exactly one stop, one fresh instance after the gate — never two on the
    // session dir, and never a still-running instance dropped from the map.
    expect(rpcs[0].stop).toHaveBeenCalledTimes(1);
    expect(rpcs).toHaveLength(2);
    expect(after).toBe(rpcs[1]);
    expect(pm.isRunning("!a:s")).toBe(true);
    expect(pm.isSuspended("!a:s")).toBe(false);
  });

  it("overlapping suspends never delete a fresh instance the race let spawn", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    // First stop hangs; the second call rides along on the same suspension.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const first = pm.suspendProjectIfIdle("!a:s");
    const second = pm.suspendProjectIfIdle("!a:s");
    await Promise.resolve();
    release();
    await first;
    // The second call resolves after the first; a message may have spawned a
    // fresh instance in between — the second call's cleanup must not delete
    // an entry it does not own (the old bug dropped the fresh instance).
    const fresh = await pm.getRpcForRoom("!a:s");
    await second;
    expect(pm.isRunning("!a:s")).toBe(true); // public API only (CI typecheck)
    expect(fresh).toBe(rpcs[1]);
    expect(rpcs).toHaveLength(2); // still exactly one spawn
  });

  // Blocking item 2: rm / stopAll / stale-entry races against the gate.
  it("rm during an in-flight suspend: no suspended marker resurfaces for the removed room", async () => {
    const { pm, rpcs, store } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const suspending = pm.suspendProjectIfIdle("!a:s");
    await Promise.resolve();
    // rm lands while the suspension's stop is still unwinding. Its binding
    // delete + marker delete happen synchronously at ENTRY (before joining
    // the gate), so every post-gate continuation — the suspension's late
    // marker-add included — sees the removal; nothing can re-add the marker.
    const rm = pm.removeProject("!a:s");
    await Promise.resolve();
    release();
    expect(await suspending).toBe("suspended");
    await rm;
    expect(store.get().projects!["!a:s"]).toBeUndefined(); // binding gone
    expect(pm.isSuspended("!a:s")).toBe(false); // no zombie marker
    expect(pm.isRunning("!a:s")).toBe(false);
  });

  it("rm while a message waits on the gate: the message spawns NOTHING for the removed room", async () => {
    const { pm, rpcs, store, defaultRpc } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const suspending = pm.suspendProjectIfIdle("!a:s");
    // A message arrives and waits on the gate ...
    const message = pm.getRpcForRoom("!a:s");
    await Promise.resolve();
    expect(pm.isSuspending("!a:s")).toBe(true);
    // ... and rm removes the binding while the message still waits.
    const rm = pm.removeProject("!a:s");
    await Promise.resolve();
    release();
    expect(await suspending).toBe("suspended");
    await rm;
    // The waiting message re-read the binding AFTER the gate: the room is
    // gone, so it falls back to the shared default — no orphan process for a
    // room /pmctl list cannot even see.
    expect(await message).toBe(defaultRpc);
    expect(store.get().projects!["!a:s"]).toBeUndefined();
    expect(rpcs).toHaveLength(1); // only the original instance, never a spawn
  });

  it("mv while a message waits on the gate: the respawn uses the NEW workdir entry", async () => {
    const { pm, rpcs, spawnOpts, store } = makePM({
      "!a:s": { name: "alpha", workdir: "/w/old" },
      "!b:s": { name: "beta", workdir: "/w/beta" },
    });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const suspending = pm.suspendProjectIfIdle("!a:s");
    const message = pm.getRpcForRoom("!a:s"); // waits on the gate
    await Promise.resolve();
    // mv rewrites the binding while the message still waits on the gate.
    const mv = pm.updateProjectWorkdir("!a:s", "/w/new");
    await Promise.resolve();
    release();
    expect(await suspending).toBe("suspended");
    await mv;
    const after = await message;
    // The respawn ran with the FRESH entry (re-read after the gate), not the
    // entry captured before the wait: new workdir, new session-dir decision.
    expect(after).toBe(rpcs[1]);
    expect(spawnOpts[1].cwd).toBe("/w/new");
    expect(store.get().projects!["!a:s"].workdir).toBe("/w/new");
    // Review round 3, blocking item 2: mv's late entry-delete must not have
    // dropped the fresh instance the released gate let spawn (ownership
    // guard) — the map still holds it, so no double-spawn on the next message.
    expect(pm.isRunning("!a:s")).toBe(true);
    expect(pm.isSuspended("!a:s")).toBe(false);
  });

  // Review round 3, blocking item 1: resume joins the gate — it must never
  // lose to an in-flight suspension still writing its marker.
  it("resume during an in-flight suspend: the marker stays deleted once resume resolves", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    // The suspension's stop hangs — the race window is open.
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const suspending = pm.suspendProjectIfIdle("!a:s");
    await Promise.resolve();
    // Resume arrives while the stop is still unwinding — it waits on the
    // same gate instead of deleting a marker that does not exist yet.
    const resume = pm.resumeProject("!a:s");
    await Promise.resolve();
    expect(pm.isSuspending("!a:s")).toBe(true);
    release();
    expect(await suspending).toBe("suspended"); // the owner decided "suspended"
    await resume;
    // Resume resolved AFTER the suspension's marker write: the room is NOT
    // suspended — the operator's "resumed" receipt matches the world.
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(pm.isRunning("!a:s")).toBe(false); // stopped by the suspension
  });

  it("stopAll during an in-flight suspend: the wipe wins, no marker re-added", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const suspending = pm.suspendProjectIfIdle("!a:s");
    await Promise.resolve();
    // stopAll bumps the generation and joins the same stop that is hanging:
    // it awaits the suspension's stop promise, so ordering is total.
    const wipe = pm.stopAll();
    await Promise.resolve();
    release();
    expect(await suspending).toBe("suspended"); // the owner still decided so
    await wipe;
    // The suspension's marker-add was voided by the generation bump — the
    // bridge restart semantics ("not started") win over the late decision.
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(pm.isRunning("!a:s")).toBe(false);
  });

  // Review follow-up (PR #392): the first generation bump only voids
  // suspensions that started BEFORE stopAll. One that starts DURING the stop
  // loop captures the already-bumped value, so the wipe must bump again after
  // clearing — otherwise the late marker survives the restart.
  it("a suspension that begins during stopAll's wipe does not re-add its marker", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    // stopAll bumps the generation, then hangs on the same stop.
    const wipe = pm.stopAll();
    await Promise.resolve();
    // A suspension starts DURING the wipe: it captures the already-bumped
    // generation, so only the post-clear bump can void its marker.
    const suspending = pm.suspendProjectIfIdle("!a:s");
    await Promise.resolve();
    release();
    expect(await suspending).toBe("suspended");
    await wipe;
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(pm.isRunning("!a:s")).toBe(false); // the wipe stopped it
  });
  it("suspendProjectIfIdle: idle room suspends under the gate; a concurrent message waits", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    // A state read that hangs — the check→stop window is open.
    let releaseState!: () => void;
    const stateGate = new Promise<void>((r) => (releaseState = r));
    rpc.requireClient.mockImplementation(() => ({
      getState: vi.fn().mockImplementation(() => stateGate.then(() => ({ isStreaming: false, pendingMessageCount: 0 }))),
    }));
    const outcome = pm.suspendProjectIfIdle("!a:s");
    const message = pm.getRpcForRoom("!a:s"); // arrives inside the window
    await Promise.resolve();
    expect(pm.isSuspending("!a:s")).toBe(true);
    releaseState();
    expect(await outcome).toBe("suspended");
    const after = await message;
    // The message waited for the WHOLE window (no turn started inside it) and
    // then spawned exactly one fresh instance.
    expect(rpcs).toHaveLength(2);
    expect(after).toBe(rpcs[1]);
    // The fresh instance cleared the suspension marker by design (a running
    // process is the end of any suspension — same as the serialize test above).
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(pm.isRunning("!a:s")).toBe(true);
    expect(rpcs[0].stop).toHaveBeenCalledTimes(1);
  });

  it("suspendProjectIfIdle: busy room releases the gate WITHOUT stopping", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc.requireClient.mockReturnValue({
      getState: vi.fn().mockResolvedValue({ isStreaming: true, pendingMessageCount: 0 }),
    });
    expect(await pm.suspendProjectIfIdle("!a:s")).toBe("busy");
    expect(rpcs[0].stop).not.toHaveBeenCalled();
    expect(pm.isRunning("!a:s")).toBe(true); // untouched
    expect(pm.isSuspended("!a:s")).toBe(false);
    expect(pm.isSuspending("!a:s")).toBe(false); // gate released
    // A message behind the busy release proceeds normally on the SAME instance.
    expect(await pm.getRpcForRoom("!a:s")).toBe(rpcs[0]);
  });

  it("suspendProjectIfIdle: unreadable state is the safe busy refusal, gate released", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc.requireClient.mockImplementation(() => {
      throw new Error("no client");
    });
    expect(await pm.suspendProjectIfIdle("!a:s")).toBe("busy");
    expect(rpcs[0].stop).not.toHaveBeenCalled();
    expect(pm.isSuspending("!a:s")).toBe(false);
  });

  it("suspendProjectIfIdle: an unstarted room suspends idempotently (no process, marker set)", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    expect(await pm.suspendProjectIfIdle("!a:s")).toBe("suspended");
    expect(rpcs).toHaveLength(0);
    expect(pm.isSuspended("!a:s")).toBe(true);
  });

  it("suspendProjectIfIdle: overlapping calls ride the in-flight gate (single stop, owner's outcome)", async () => {
    const { pm, rpcs } = makePM({ "!a:s": { name: "alpha", workdir: "/w/alpha" } });
    await pm.getRpcForRoom("!a:s");
    const rpc0 = rpcs[0] as unknown as { requireClient: ReturnType<typeof vi.fn> };
    rpc0.requireClient.mockReturnValue(idleFace());
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    (rpcs[0].stop as ReturnType<typeof vi.fn>).mockImplementation(() => gate);
    const first = pm.suspendProjectIfIdle("!a:s");
    const second = pm.suspendProjectIfIdle("!a:s"); // overlaps: rides along
    await Promise.resolve();
    release();
    const [a, b] = await Promise.all([first, second]);
    expect([a, b]).toEqual(["suspended", "suspended"]);
    expect(rpcs[0].stop).toHaveBeenCalledTimes(1);
    expect(pm.isSuspended("!a:s")).toBe(true);
  });
});
