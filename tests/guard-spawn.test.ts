/**
 * Guard wiring: what the bridge actually puts on the child process
 * (docs/specs/path-guard.md).
 *
 * The rules decide which paths are refused; this file pins that a guarded room
 * gets them enforced at all — extension loaded, project resources refused, home
 * rewritten — and, just as importantly, that an unguarded room's spawn is
 * byte-for-byte what it was before the feature existed.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ConfigStore } from "../src/config";
import { setRuntimeLayoutForTests } from "../src/config";
import type { Layout } from "../src/paths";
import { ProjectManager } from "../src/rpc/project-manager";
import { guardExtensionPath, guardEnvironment, guardHomeDir, guardRootProblem, piAgentDir } from "../src/guard/spawn";
import type { RpcEventListener } from "@earendil-works/pi-coding-agent";
import type { PiRpc, PiRpcOptions } from "../src/rpc/pi-rpc";

// The path guard is declared POSIX-only: its rules are POSIX path rules (the
// read-only set is /usr, /etc, /bin; the walk follows POSIX symlinks; the child
// gets a POSIX-looking $HOME), and /pmctl guard refuses to arm one on Windows.
// So these cases have no Windows meaning and are skipped there rather than
// weakened here into saying something false about Windows.
const posix = process.platform !== "win32";
const describePosix = describe.skipIf(!posix);

const LAYOUT = {
  stateDir: "/state",
  configDir: "/config",
  dataDir: "/data",
  piHome: "/home/you/.pi"
} as unknown as Layout;

interface Spawned {
  opts: PiRpcOptions;
  listeners: RpcEventListener[];
}

function makePM(projects: Record<string, { workdir: string; guard?: boolean }>) {
  const spawned: Spawned[] = [];
  const store = new ConfigStore({ projects, managementRooms: [], workdir: "/home/you/Projects", multiProject: true }, () => {});
  const pm = new ProjectManager({
    defaultRpc: { start: async () => {}, label: "default" } as unknown as PiRpc,
    baseOptions: { args: ["--continue"] },
    onRoomEvent: () => {},
    multiProject: true,
    store,
    rpcFactory: ((opts: PiRpcOptions) => {
      const record: Spawned = { opts, listeners: [] };
      spawned.push(record);
      return {
        start: async () => {},
        label: opts.label,
        onEvent: (l: RpcEventListener) => record.listeners.push(l)
      } as unknown as PiRpc;
    }) as unknown as NonNullable<ConstructorParameters<typeof ProjectManager>[0]["rpcFactory"]>
  });
  return { pm, spawned };
}

/** A guard root the spawn will accept: it re-validates the directory, so an
 *  invented path is refused the same way a moved or deleted one is. */
const roots: string[] = [];
function realRoot(name: string): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `pi-guard-${name}-`)));
  roots.push(dir);
  return dir;
}

beforeEach(() => {
  setRuntimeLayoutForTests(LAYOUT);
});

afterEach(() => {
  while (roots.length > 0) rmSync(roots.pop()!, { recursive: true, force: true });
});

describePosix("guarding a room at spawn", () => {
  it("refuses a root that contains the bridge's own tree", () => {
    const repoRoot = fileURLToPath(new URL("..", import.meta.url));
    expect(guardRootProblem(resolve(repoRoot))).toBe("bridge");
  });

  it("loads the guard, refuses project resources, and rewrites home", async () => {
    const root = realRoot("room");
    const { pm, spawned } = makePM({ "!guard:s": { workdir: root, guard: true } });
    await pm.getRpcForRoom("!guard:s");
    const opts = spawned[0]!.opts;
    const args = opts.args ?? [];
    expect(args).toContain("-e");
    expect(args[args.indexOf("-e") + 1]).toMatch(/guard\/extension\.(js|ts)$/);
    // Project resources inside a guard are the confined party's own code: an
    // extension it wrote in its own workdir would otherwise load at the next
    // spawn, outside the guard.
    expect(args).toContain("--no-approve");
    expect(opts.cwd).toBe(root);
    expect(opts.guard?.home.startsWith("/state/guards/")).toBe(true);
    expect(opts.guard?.home.endsWith("/home")).toBe(true);
    expect(opts.guard?.agentDir).toBe("/home/you/.pi/agent");
    // pi needs to start, but the agent directory also holds auth.json, sessions/
    // and extensions/. Only the resources pi loads may be read (review #9).
    const agent = mkdtempSync(join(tmpdir(), "pi-agent-"));
    try {
      mkdirSync(join(agent, "skills", "x"), { recursive: true });
      mkdirSync(join(agent, "prompts"), { recursive: true });
      writeFileSync(join(agent, "AGENTS.md"), "# global rules");
      writeFileSync(join(agent, "auth.json"), "{}");
      const withAgent = makePM({ "!guard:s": { workdir: realRoot("agent"), guard: true } });
      process.env.PI_CODING_AGENT_DIR = agent;
      try {
        await withAgent.pm.getRpcForRoom("!guard:s");
        const allow = withAgent.spawned[0]!.opts.guard?.allow ?? [];
        expect(allow).toEqual(expect.arrayContaining([join(agent, "skills"), join(agent, "prompts"), join(agent, "AGENTS.md")]));
        expect(allow).not.toContain(agent);
        expect(allow.some((entry) => entry.includes("auth.json"))).toBe(false);
        expect(allow.some((entry) => entry.includes(join(agent, "sessions")))).toBe(false);
        expect(allow.some((entry) => entry.includes(join(agent, "extensions")))).toBe(false);
      } finally {
        delete process.env.PI_CODING_AGENT_DIR;
      }
    } finally {
      rmSync(agent, { recursive: true, force: true });
    }
  });

  it("leaves an unguarded room exactly as it was", async () => {
    const { pm, spawned } = makePM({ "!plain:s": { workdir: "/home/you/Projects/plain" } });
    await pm.getRpcForRoom("!plain:s");
    const opts = spawned[0]!.opts;
    expect(opts.args).toEqual(["--continue", "--session-dir", "/home/you/Projects/plain/.pi-session"]);
    expect(opts.guard).toBeUndefined();
  });

  it("gives each guarded room its own home", async () => {
    const { pm, spawned } = makePM({
      "!a:s": { workdir: realRoot("a"), guard: true },
      "!b:s": { workdir: realRoot("b"), guard: true }
    });
    await pm.getRpcForRoom("!a:s");
    await pm.getRpcForRoom("!b:s");
    const [homes, roots] = [spawned.map((s) => s.opts.guard?.home), spawned.map((s) => s.opts.guard?.allow)];
    expect(new Set(homes).size).toBe(2);
    expect(roots[0]).toEqual(roots[1]);
  });
});

describePosix("guard extension path", () => {
  it("resolves to a file the loader can read", () => {
    const p = guardExtensionPath();
    expect(existsSync(p)).toBe(true);
    expect(p).toContain("extension.");
  });

  it("puts the guard home under the bridge's own state root, never in the room", () => {
    const home = guardHomeDir("!room:server");
    expect(home.startsWith("/state/guards/")).toBe(true);
    expect(home).not.toContain("/srv");
  });

  it("points pi at the agent directory it must keep reading", () => {
    expect(piAgentDir()).toBe("/home/you/.pi/agent");
  });
});

describePosix("the environment of a guarded instance", () => {
  const home = "/state/guards/abc/home";

  it("blanks the bridge's own secrets instead of inheriting them", () => {
    const out = guardEnvironment(
      {
        PATH: "/usr/bin",
        HOME: "/home/you",
        PI_MATRIX_ACCESS_TOKEN: "syt_secret",
        MATRIX_ACCESS_TOKEN: "syt_secret",
        PI_MATRIX_BOT_ACCESS_TOKEN: "syt_secret",
        OPENAI_API_KEY: "sk-secret",
        ANTHROPIC_API_KEY: "sk-ant-secret",
        PI_BRIDGE_CONFIG: "/home/you/.config/pi-courier.json",
        PI_COURIER_GUARD_ROOT: "/somewhere/else"
      },
      { home, allow: [], agentDir: "/home/you/.pi/agent" }
    );
    for (const key of ["PI_MATRIX_ACCESS_TOKEN", "MATRIX_ACCESS_TOKEN", "PI_MATRIX_BOT_ACCESS_TOKEN", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "PI_BRIDGE_CONFIG"]) {
      expect(out[key], `${key} must not reach a guarded instance`).toBe("");
    }
    expect(out.PATH).toBe("/usr/bin");
    expect(out.HOME).toBe(home);
    expect(out.PI_CODING_AGENT_DIR).toBe("/home/you/.pi/agent");
    // An inherited root is dropped here; the spawner re-adds the real one, so the
    // guard can never be pointed at a directory the bridge did not choose.
    expect(out.PI_COURIER_GUARD_ROOT).toBe("");
  });

  it("keeps the locale, terminal and proxy settings a tool needs", () => {
    const out = guardEnvironment(
      { PATH: "/usr/bin", LANG: "en_US.UTF-8", LC_ALL: "C", TERM: "xterm-256color", TZ: "UTC", HTTPS_PROXY: "http://proxy:3128", TMPDIR: "/tmp/x" },
      { home, allow: [], agentDir: "/a" }
    );
    expect(out.LANG).toBe("en_US.UTF-8");
    expect(out.LC_ALL).toBe("C");
    expect(out.TERM).toBe("xterm-256color");
    expect(out.TZ).toBe("UTC");
    expect(out.HTTPS_PROXY).toBe("http://proxy:3128");
    expect(out.TMPDIR).toBe("/tmp/x");
  });
});
