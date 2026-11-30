/**
 * How a jailed instance is spawned (docs/specs/channel-jail.md).
 *
 * The bridge spawns pi itself, so it decides what a jailed session can see at
 * all. Three decisions live here, one function each, so the tests can pin them
 * without starting a process.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { runtimeHomedir, runtimeLayout } from "../config.js";
import { jailHomeFor } from "./rules.js";

/**
 * The guard extension, as a path pi can load.
 *
 * Both spellings are looked for because the same source runs two ways: compiled
 * (`dist/jail/guard.js`) in production, and straight from `src/` under the test
 * runner. Preferring the compiled file keeps production from depending on pi's
 * TypeScript loader.
 */
export function guardExtensionPath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.join(here, "guard.js"),
    path.join(here, "..", "..", "dist", "jail", "guard.js"),
    path.join(here, "guard.ts")
  ];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]!;
}

/**
 * The jail home: a bridge-owned directory under the state root, never inside
 * the session's own writable root.
 *
 * Placing it inside the jail would let the session write its own `~/.ssh/config`
 * or `~/.gitconfig`, and every rule that resolves `~` would then be evaluated
 * against a home the confined party controls.
 */
export function jailHomeDir(roomId: string): string {
  return jailHomeFor(runtimeLayout().stateDir, roomId);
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

/** Environment keys a jailed child keeps from the bridge.
 *
 * An allow list, not a deny list: the bridge's process environment is where its
 * Matrix access token would be if it were passed by environment instead of in
 * the config file, and "everything except what pi needs to start" is the only
 * rule that stays correct when a new secret is added upstream. Provider keys are
 * not here on purpose — pi reads them from `PI_CODING_AGENT_DIR/auth.json`, not
 * from the environment, so a jailed session has no reason to see them. */
export const JAIL_ENV_KEYS = [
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
export function jailEnvironment(env: NodeJS.ProcessEnv, jail: JailSpawnOptions): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(env)) out[key] = "";
  for (const key of JAIL_ENV_KEYS) {
    const value = env[key];
    if (value !== undefined) out[key] = value;
  }
  out.HOME = jail.home;
  out.PI_CODING_AGENT_DIR = jail.agentDir;
  return out;
}

export interface JailSpawnOptions {
  home: string;
  allow: string[];
  agentDir: string;
}

/** Everything the spawn needs to confine one room, given its bound directory. */
export function jailSpawnOptions(_workdir: string, roomId: string): JailSpawnOptions {
  const agentDir = piAgentDir();
  return { home: jailHomeDir(roomId), allow: guardReadOnlyPaths(agentDir), agentDir };
}
