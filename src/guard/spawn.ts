/**
 * How a guarded instance is spawned (docs/specs/path-guard.md).
 *
 * The bridge spawns pi itself, so it decides what a guarded session can see at
 * all. Three decisions live here, one function each, so the tests can pin them
 * without starting a process.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeHomedir, runtimeLayout } from "../config.js";
import { guardHomeFor } from "./rules.js";

/**
 * The guard extension, as a path pi can load.
 *
 * Both spellings are looked for because the same source runs two ways: compiled
 * (`dist/guard/extension.js`) in production, and straight from `src/` under the test
 * runner. Preferring the compiled file keeps production from depending on pi's
 * TypeScript loader.
 */
export function guardExtensionPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "extension.js"),
    path.join(here, "..", "..", "dist", "guard", "extension.js"),
    path.join(here, "extension.ts")
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]!;
}

/**
 * The guard home: a bridge-owned directory under the state root, never inside
 * the session's own writable root.
 *
 * Placing it inside the guard would let the session write its own `~/.ssh/config`
 * or `~/.gitconfig`, and every rule that resolves `~` would then be evaluated
 * against a home the confined party controls.
 */
export function guardHomeDir(roomId: string): string {
  return guardHomeFor(runtimeLayout().stateDir, roomId);
}

/** pi's own configuration directory — settings, skills, AGENTS.md, credentials. */
export function piAgentDir(): string {
  return process.env.PI_CODING_AGENT_DIR || path.join(runtimeLayout().piHome, "agent");
}

/**
 * What a guarded session may read outside its own directory.
 *
 * The resources pi loads on the user's behalf: skills, prompts, the shared
 * AGENTS.md, and the user-level resource root where some hosts keep skills.
 * That is the list, and it is deliberately not the agent directory.
 *
 * The agent directory also holds `auth.json` (provider keys), `mcp-auth.json`,
 * `sessions/` (the transcripts of every other room and project) and
 * `extensions/` (code the host pi executes). pi itself reads those through its
 * own filesystem access, which a tool-call guard neither can nor should mediate
 * — but a *tool* being handed the whole directory is a credential read and an
 * extension install, which is exactly what the read-only promise was for.
 */
export function guardReadOnlyPaths(agentDir: string): string[] {
  const home = runtimeHomedir();
  const wanted = [
    path.join(agentDir, "skills"),
    path.join(agentDir, "prompts"),
    path.join(agentDir, "AGENTS.md"),
    path.join(home, ".agents")
  ];
  return wanted.filter((entry) => fs.existsSync(entry));
}

/** Environment keys a guarded child keeps from the bridge.
 *
 * An allow list, not a deny list: the bridge's process environment is where its
 * Matrix access token would be if it were passed by environment instead of in
 * the config file, and "everything except what pi needs to start" is the only
 * rule that stays correct when a new secret is added upstream. Provider keys are
 * not here on purpose — pi reads them from `PI_CODING_AGENT_DIR/auth.json`, not
 * from the environment, so a guarded session has no reason to see them. */
export const GUARD_ENV_KEYS = [
  "PATH",
  "HOME",
  "TERM",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "USER",
  "LOGNAME",
  "SHELL",
  "TMPDIR",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "no_proxy"
];

/**
 * The environment for one guarded spawn.
 *
 * pi's `RpcClient` composes `{ ...process.env, ...options.env }`, so the bridge
 * cannot withhold a key by leaving it out — the child would inherit it from the
 * bridge either way. Every key the bridge holds that is not on the allow list is
 * therefore passed as the empty string, which is how "not present" is spelled
 * through a merge that cannot express absence.
 */
export function guardEnvironment(env: NodeJS.ProcessEnv, guard: GuardSpawnOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(env)) out[key] = "";
  for (const key of GUARD_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  out.HOME = guard.home;
  out.PI_CODING_AGENT_DIR = guard.agentDir;
  return out;
}

export interface GuardSpawnOptions {
  home: string;
  allow: string[];
  agentDir: string;
}

/** Why a directory cannot be a guard root, or null when it can.
 *
 * The command surface (`/pmctl bind`, `/pmctl guard`) checks this before saving,
 * and the spawn checks it again. The second check is the load-bearing one: a
 * binding can rot under the bridge — a config edited by hand, a directory moved,
 * a checkout symlinked onto something else — and a room whose entry still says
 * `guard: true` must then fail loudly rather than run with the fence quietly
 * gone. Codes, not messages, so the caller can localise. */
export function guardRootProblem(workdir: string): "missing" | "notDirectory" | "symlink" | "tooBroad" | "credentials" | "bridge" | "state" | null {
  const home = runtimeHomedir();
  const layout = runtimeLayout();
  if (!path.isAbsolute(workdir)) return "missing";
  let real: string;
  try {
    real = fs.realpathSync(workdir);
  } catch {
    return "missing";
  }
  if (!fs.statSync(real).isDirectory()) return "notDirectory";
  // A symlinked root is refused outright: the guard decides with the root it was
  // handed, so a root that is a link is a directory whose identity two callers
  // disagree about — and two rooms can then share one real directory while each
  // command surface sees its own spelling.
  if (real !== path.resolve(workdir)) return "symlink";
  if (real === path.parse(real).root || real === realish(home)) return "tooBroad";
  // A root that contains the bridge's own tree lets the guarded session edit the
  // bridge, its config and its token. The pmctl surface refuses it; this is the
  // load-bearing re-check at spawn time, for a binding that was armed before the
  // checkout moved or was edited by hand.
  const bridgeRoot = realish(path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", ".."));
  if (insidePath(bridgeRoot, real)) return "bridge";
  for (const sensitive of [path.join(home, ".ssh"), path.join(home, ".pi")]) {
    if (overlaps(real, realish(sensitive))) return "credentials";
  }
  for (const own of [layout.configDir, layout.stateDir, layout.dataDir, piAgentDir()]) {
    if (overlaps(real, realish(own))) return "state";
  }
  return null;
}

/** Resolve symlinks in the existing prefix; append the still-missing tail.
 *  `real` above is realpath'd, so every path it is compared against must be
 *  too — a lazily-created attachment/agent path under a symlinked ancestor
 *  otherwise slips past the checks. */
function realish(value: string): string {
  let current = path.resolve(value);
  const missing: string[] = [];
  for (;;) {
    try {
      return path.join(fs.realpathSync(current), ...missing.slice().reverse());
    } catch {
      const parent = path.dirname(current);
      if (parent === current) return path.resolve(value);
      missing.push(path.basename(current));
      current = parent;
    }
  }
}

/** True when either path contains the other (they are equal too). */
export function overlaps(a: string, b: string): boolean {
  return insidePath(a, b) || insidePath(b, a);
}

function insidePath(child: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** Everything the spawn needs to confine one room, given its bound directory.
 *  `extraAllow` is read-only: the room's own attachment directory belongs
 *  there, since a picture the room sent has to stay readable by the session
 *  that is being asked about it. Paths are NOT required to exist: a room's
 *  attachment subdirectory is created lazily when the first file lands, and a
 *  spawn-time existence filter would permanently hide it from that session. */
export function guardSpawnOptions(workdir: string, roomId: string, extraAllow: string[] = []): GuardSpawnOptions {
  const agentDir = piAgentDir();
  const home = guardHomeDir(roomId);
  // The home is bridge-owned and has to sit outside the directory the session
  // can write. Inside it, `~/.ssh/config` and `~/.gitconfig` are files the
  // confined party authors, and every rule that resolves `~` judges a home the
  // session controls. Reaching here means the state root was configured inside a
  // bound directory, so say which two are in each other's way.
  if (insidePath(home, path.resolve(workdir))) {
    throw new Error(`guard home ${home} would live inside the guarded directory ${path.resolve(workdir)}`);
  }
  const allow = [...guardReadOnlyPaths(agentDir), ...extraAllow.filter((entry) => entry !== "")];
  return { home, allow: [...new Set(allow)], agentDir };
}
