/**
 * The path guard: the extension a guarded pi instance is started with
 * (docs/specs/path-guard.md).
 *
 * Loaded through `-e <this file>` by the bridge, and only for instances whose
 * binding is guarded. It does one thing: it refuses tool calls that reach
 * outside the guard. Every judgement is in rules.ts; this file is the adapter
 * from pi's `tool_call` event to that decision.
 *
 * Deliberately no import of the pi package. The file is loaded by pi's own
 * extension loader at a path inside this package, and a runtime import would
 * make the guard depend on the shape of a dependency it is supposed to survive
 * unchanged; `tool_call` has been `toolName` + `input` and blocking has been
 * `{ block: true, reason }` since the API documented it.
 *
 * What it is not: an operating-system boundary. Commands it fails to recognise
 * still run with this process's permissions, which is why the same directory
 * rules also refuse roots that contain the bridge, `$HOME`, or the credential
 * directories, and why the container remains the answer to a hostile
 * participant.
 */
import * as fs from "node:fs";
import * as path from "node:path";
import { decideToolCall, type GuardPolicy, SYSTEM_READ_PATHS } from "./rules.js";

/** Resolve symlinks in the existing prefix; append the still-missing tail.
 *  The rules realpath every candidate, so a lazily-created attachment allow
 *  root must resolve its existing ancestors too or it never matches. */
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

/** The root this instance is confined to. The bridge passes it explicitly;
 *  falling back to the working directory keeps the guard correct when started
 *  by hand, and the value is captured now because it must not move later. */
const ROOT = realish(process.env.PI_COURIER_GUARD_ROOT || process.cwd());

/** The guard's own home. The bridge sets `$HOME` to it for this process, so a
 *  model asking for `~/.ssh/id_rsa` asks for a file inside the guard and finds
 *  nothing — which is the point: the real home is not reachable by accident. */
const HOME = realish(process.env.PI_COURIER_GUARD_HOME || process.env.HOME || ROOT);

/** Read-only exceptions: the resources pi loads for the user (skills, prompts,
 *  AGENTS.md) and any configured resource root. Deliberately not the agent
 *  directory: its `auth.json` is a credential read, `sessions/` are other rooms'
 *  transcripts, and `extensions/` is code the host pi runs. */
const ALLOW = (process.env.PI_COURIER_GUARD_ALLOW || "")
  .split(path.delimiter === ":" ? ":" : path.delimiter)
  .map((entry) => entry.trim())
  .filter((entry) => entry !== "")
  .map((entry) => realish(entry));

/** Variables the guard expands before judging, so a path named through a
 *  variable is judged against the file it reaches: without this,
 *  `cat $PI_CODING_AGENT_DIR/auth.json` is one unexpanded word. */
const VARS: Record<string, string> = {};
for (const key of ["HOME", "PI_CODING_AGENT_DIR", "PI_COURIER_GUARD_ROOT", "PI_COURIER_GUARD_HOME"]) {
  const value = process.env[key];
  if (value) VARS[key] = value;
}

const policy: GuardPolicy = {
  root: ROOT,
  home: HOME,
  allow: ALLOW,
  system: SYSTEM_READ_PATHS,
  vars: VARS
};

const CWD_AT_LOAD = path.resolve(process.cwd());

/** Where a call is judged as a writer: the built-in write/edit tools, plus every
 *  destination a shell command names (a redirect, `rm`, `cp`'s target) — see
 *  writeTargetsInCommand. Judging bash wholesale as a reader is what let
 *  `echo key >> <read-only>/x` through. */
const WRITING_TOOLS = new Set(["write", "edit"]);

/**stderr is the bridge's log: the RPC client forwards the child's stderr
 *  verbatim, so a refused call is visible where the operator can see it
 *  without the model having to repeat it. */
function note(line: string): void {
  process.stderr.write(`[pi-courier guard] ${line}\n`);
}

export default function pathGuard(pi: unknown): void {
  const on = (pi as { on?: (event: string, handler: (event: unknown) => unknown) => void }).on;
  if (typeof on !== "function") {
    note("this build of pi does not expose on(); the guard is NOT enforcing");
    return;
  }
  note(`guarding ${ROOT} (home ${HOME}${ALLOW.length > 0 ? `, read-only ${ALLOW.join(" ")}` : ""})`);

  on.call(pi, "tool_call", (event: unknown) => {
    const call = event as { toolName?: string; input?: Record<string, unknown> } | undefined;
    const toolName = call?.toolName ?? "";
    // `write` and `edit` must land somewhere writable. A bash command is judged
    // by decideToolCall itself, which separates what it reads from what it
    // writes, so `cat /etc/resolv.conf > ./out` stays possible while `> <read
    // only>/x` is refused. An unknown tool is judged as a writer too, and its
    // arguments are searched generically, so a plugin tool cannot dodge both.
    const decision = decideToolCall(toolName, call?.input, policy, CWD_AT_LOAD, WRITING_TOOLS.has(toolName));
    if (decision.block) {
      note(`blocked ${toolName || "tool"}: ${decision.block.reason}`);
      return { block: true, reason: `Path guard: ${decision.block.reason}. Work inside ${ROOT}.` };
    }
    return undefined;
  });
}
