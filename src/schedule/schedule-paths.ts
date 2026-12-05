/**
 * File layout and child environment for the scheduler (spec #401).
 *
 * One place names every path the scheduler owns, because three modules read them
 * (the composition root, the project spawner, and the extension inside a pi
 * child) and a mismatch between them is a silent "the tool did nothing".
 *
 * `schedulerChildEnv` is the whole contract with the child: the bridge tells a
 * process which inbox file is its own and where answers appear, and the child
 * never chooses either. That is what makes the file name — not the payload —
 * authoritative about which room a request came from.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

export interface SchedulePaths {
  /** One directory, one jsonl per pi instance: the file name is the identity. */
  inboxDir: string;
  ackFile: string;
  rejectFile: string;
  /** The room a shared instance is serving; written by the bridge on a switch. */
  servingFile: string;
  /** Persisted request uuids (duplicate guard). */
  seenFile: string;
  /** The task registry — written by the bridge alone. */
  storeFile: string;
}

export function schedulePaths(stateDir: string): SchedulePaths {
  return {
    inboxDir: path.join(stateDir, "schedule-inbox"),
    ackFile: path.join(stateDir, "schedule-acks.jsonl"),
    rejectFile: path.join(stateDir, "schedule-rejected.log"),
    servingFile: path.join(stateDir, "schedule-serving.json"),
    seenFile: path.join(stateDir, "schedule-seen.json"),
    storeFile: path.join(stateDir, "schedule.json")
  };
}

/** The instance key of the shared default process. A dedicated room's key is its
 *  room id, so the two can never collide in the inbox directory. */
export const DEFAULT_INSTANCE_KEY = "default";

/** Keys that survive a file name on every platform we run on. */
const SAFE_INSTANCE_KEY = /^[A-Za-z0-9._-]+$/;

/** Inbox file name for one instance.
 *
 *  The file name IS the identity, and a Matrix room id is `!base64:server` —
 *  `:` cannot appear in a Windows file name at all, so the raw key is only usable
 *  when it happens to be safe (`default`). An unsafe key gets a readable prefix
 *  plus the hex of the key: reversible, collision-free and legal on both
 *  platforms. Found by CI: on windows-latest every dedicated-room inbox file
 *  silently failed to land, so each scheduler request from that room vanished
 *  without ever being read. */
export function instanceFileName(instanceKey: string): string {
  if (SAFE_INSTANCE_KEY.test(instanceKey)) return instanceKey;
  const readable = instanceKey.replace(/[^A-Za-z0-9._-]/g, "_").slice(0, 24);
  return `${readable}-${Buffer.from(instanceKey, "utf8").toString("hex")}`;
}

/** The key behind an inbox file name. Names written before the escaping (or made
 *  by hand) are their own key, so `default.jsonl` keeps meaning `default`. */
export function instanceKeyOfFileName(fileName: string): string {
  const base = path.basename(fileName, ".jsonl");
  const [, prefix, hex] = /^(.*)-([0-9a-f]+)$/.exec(base) ?? [];
  if (prefix && hex && hex.length % 2 === 0) {
    const decoded = Buffer.from(hex, "hex").toString("utf8");
    if (decoded && !SAFE_INSTANCE_KEY.test(decoded) && instanceFileName(decoded) === base) return decoded;
  }
  return base;
}

/** Inbox file for one instance. */
export function instanceInboxFile(paths: SchedulePaths, instanceKey: string): string {
  return path.join(paths.inboxDir, `${instanceFileName(instanceKey)}.jsonl`);
}

/** The package root, from either spelling of this module (compiled `dist/` or
 *  straight from `src/` under the test runner) — same trick as `guardExtensionPath`. */
function packageRoot(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(here, "..", "..");
}

/** The scheduler extension, as a path pi can load. The source form is preferred
 *  because it is what ships (`files` carries `extensions/` and `skills/` beside
 *  it), and pi's jiti loader runs TypeScript directly. */
export function schedulerExtensionPath(): string {
  const root = packageRoot();
  const candidates = [path.join(root, "extensions", "scheduler.ts"), path.join(root, "dist", "extensions", "scheduler.js")];
  return candidates.find((candidate) => fs.existsSync(candidate)) ?? candidates[0]!;
}

/** The bundled skills directory, contributed to every session through the
 *  extension's `resources_discover`. A guarded room can only read it when the
 *  guard allow list carries it — see `guardSpawnOptions` at the spawn site. */
export function schedulerSkillsDir(): string {
  return path.join(packageRoot(), "skills");
}

/** What a pi child needs to reach the scheduler. Values are computed by the
 *  bridge per spawn, so a child inherits a name rather than a permission. */
export function schedulerChildEnv(paths: SchedulePaths, instanceKey: string): Record<string, string> {
  return {
    PI_COURIER_SCHEDULE_INBOX: instanceInboxFile(paths, instanceKey),
    PI_COURIER_SCHEDULE_ACKS: paths.ackFile,
    PI_COURIER_SERVING_ROOM: paths.servingFile,
    PI_COURIER_INSTANCE_KEY: instanceKey,
    PI_COURIER_SKILLS_DIR: schedulerSkillsDir()
  };
}

/** The args every instance starts with: the scheduler extension. Composed with a
 *  guarded room's own `-e <guard>` and `--no-approve`. */
export function schedulerSpawnArgs(): string[] {
  return ["-e", schedulerExtensionPath()];
}
