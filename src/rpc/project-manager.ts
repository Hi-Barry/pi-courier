/**
 * ProjectManager — multi-project isolation.
 *
 * Each mapped Matrix room gets its own pi child process (own cwd, own
 * session, own bash environment). Rooms are lazily started on first
 * message; the default PiRpc (management room / default workdir) is shared.
 *
 * Agent events are bound to the room that owns the process, so replies
 * always go back to the right chat even with concurrent turns.
 */

import * as crypto from "node:crypto";
import * as path from "node:path";
import type { RpcClient, RpcEventListener } from "@earendil-works/pi-coding-agent";
import { attachmentsDirectory, type ConfigStore, effectiveWorkdir, projectFallbackChain } from "../config.js";
import { errorMessage } from "../errors.js";
import { guardExtensionPath, guardRootProblem, guardSpawnOptions } from "../guard/spawn.js";
import { t } from "../i18n/index.js";
import { logger } from "../logger.js";
import { projectLabelOf } from "../project-labels.js";
import { schedulerSkillsDir } from "../schedule/schedule-paths.js";
import { sanitizeRoomKey } from "../transports/attachments.js";
import type { ProjectConfig } from "../types.js";
import { setModelByRef } from "./model-switch.js";
import { PiRpc, type PiRpcOptions } from "./pi-rpc.js";

/** 项目条目(issue #119):形状与校验单一来源于 types.ProjectConfig ——
 *  配置层与本模块永不漂移。 */
export type ProjectEntry = ProjectConfig;

export interface ProjectManagerOptions {
  /** Shared default PiRpc (management room / default workdir). */
  defaultRpc: PiRpc;
  /** Base options for project processes (cliPath, common args, ...). */
  baseOptions: PiRpcOptions;
  /** Subscribe a per-room agent event listener: (roomId, event, rpc). */
  onRoomEvent: (roomId: string, event: unknown, rpc: PiRpc) => void;
  /** Multi-project mode. false = single-project: every room uses defaultRpc. */
  multiProject?: boolean;
  /** Injected config store (single read/write path for the projects map). */
  store: ConfigStore;
  /** PiRpc constructor seam (tests inject fakes; production uses `new PiRpc`). */
  rpcFactory?: (options: PiRpcOptions) => PiRpc;
  /** 项目房单行提示(issue #119:预设应用/失败回执)。组合根接线到
   *  sendReply;缺省 = 静默(测试与无传输部署)。 */
  notifyRoom?: (roomId: string, text: string) => void;
  /** Platform seam for the guard's POSIX-only rule (tests pin it; production
   *  leaves it undefined and gets `process.platform`). Without it the rule that
   *  exists for Windows could only ever be executed on Windows. */
  platform?: NodeJS.Platform;
  /** spec #401: the scheduler's per-instance environment for a project room (the
   *  bridge computes it; the child never chooses it). Absent = the scheduler
   *  extension loads and finds no inbox, which it reports instead of guessing. */
  scheduleEnvFor?: (roomId: string) => Record<string, string>;
  /** spec #393: the control-channel environment for a project room. The bridge
   *  mints/owns the token; a project process gets exactly one session identity
   *  (`roomId` + `workdir`), so the outbound file policy can pin the root. */
  controlEnvForRoom?: (roomId: string, workdir: string) => Record<string, string>;
  /** A binding is gone (`/pmctl rm` or `/pmctl unbind`): narrow cleanup that
   *  must not purge room-level state (the room may still exist). */
  onProjectRemoved?: (roomId: string) => void;
}

/** 项目会话目录的固定缺省名(单一持有:派生名与回退路径都从它拼 —— 审计工程批 票19)。 */
export const PROJECT_SESSION_DIR = ".pi-session";

/** Upper bound on the busy-state probe used by /pmctl suspend and /pmctl rm
 *  (review follow-up, PR #392): a wedged child must not hold the per-room
 *  suspension gate — and a waiting rm — open forever. A timeout counts as
 *  busy (the safe side: refuse to kill a turn we could not inspect). */
const BUSY_STATE_TIMEOUT_MS = 5_000;

/** 按 roomId 稳定派生的会话目录名(sha1 前 8 位,重启/重排后不变)。 */
function deriveSessionDirName(roomId: string): string {
  const hash = crypto.createHash("sha1").update(roomId).digest("hex").slice(0, 8);
  return `${PROJECT_SESSION_DIR}-room-${hash}`;
}

/**
 * 绑定事件时的会话目录解析(spec #299 票01):目标 workdir 已被其他房间
 * 占用时,本房(新搬入者)用按 roomId 派生的兄弟目录,在住者不受干扰;
 * 独占则用固定路径。由 registerProject / updateProjectWorkdir 在事件当下
 * 调用并把结果持久化进条目 —— 判定看"绑入事件",不看配置键序。
 */
export function resolveProjectSessionDir(
  roomId: string,
  workdir: string,
  projects: Record<string, ProjectEntry>
): string {
  const occupied = Object.entries(projects).some(([room, e]) => room !== roomId && e.workdir === workdir);
  return path.join(workdir, occupied ? deriveSessionDirName(roomId) : PROJECT_SESSION_DIR);
}

/**
 * 键序启发式回退(spec #299 票01):仅用于没有持久化 sessionDir 的旧条目
 * 与手工配置 —— 同 workdir 存在更早登记的兄弟房间时按 roomId 派生,否则
 * 固定路径。绑定事件路径请用 resolveProjectSessionDir。
 */
export function projectSessionDirFor(
  roomId: string,
  entry: ProjectEntry,
  projects: Record<string, ProjectEntry>
): string {
  const keys = Object.keys(projects);
  const myIndex = keys.indexOf(roomId);
  const hasEarlierSibling =
    myIndex > 0 && keys.slice(0, myIndex).some((k) => projects[k]?.workdir === entry.workdir);
  if (!hasEarlierSibling) {
    return path.join(entry.workdir, PROJECT_SESSION_DIR);
  }
  return path.join(entry.workdir, deriveSessionDirName(roomId));
}

/** Why a saved guard root stopped being usable, in the operator's words. */
const SPAWN_GUARD_PROBLEMS: Record<string, string> = {
  missing: "it does not exist",
  notDirectory: "it is not a directory",
  symlink: "it is a symlink, so the guard cannot say which directory it owns",
  tooBroad: "it is too broad to confine anything",
  credentials: "it covers a credential directory",
  bridge: "it contains the bridge itself",
  state: "it covers the bridge's own config, state or credentials"
};

export class ProjectManager {
  private defaultRpc: PiRpc;
  private baseOptions: PiRpcOptions;
  private onRoomEvent: (roomId: string, event: unknown, rpc: PiRpc) => void;
  private multiProject: boolean;
  private store: ConfigStore;
  private newRpc: (options: PiRpcOptions) => PiRpc;
  private notifyRoom: (roomId: string, text: string) => void;
  private platform: NodeJS.Platform;
  private scheduleEnvFor: ((roomId: string) => Record<string, string>) | undefined;
  private controlEnvForRoom: ((roomId: string, workdir: string) => Record<string, string>) | undefined;
  private onProjectRemoved: ((roomId: string) => void) | undefined;
  /** roomId -> PiRpc for project rooms (lazily started). */
  private projectRpcs = new Map<string, PiRpc>();
  /** Per-room in-flight suspension (issue #388): a message arriving while a
   *  room's process is being suspended must not spawn a second process on the
   *  same session dir. `getRpcForRoom` awaits this before creating a new
   *  instance, so suspend and spawn are strictly serialized per room.
   *  The promise resolves to the OWNER's outcome (review blocking item 1,
   *  PR #392): overlapping callers ride the in-flight decision instead of
   *  inventing their own — a waiter that returns "suspended" while the owner
   *  decided "busy" would tell the operator a running process was stopped
   *  when it never was. */
  private suspending = new Map<string, Promise<"suspended" | "busy">>();
  /** Rooms currently suspended via /pmctl suspend (issue #388): binding and
   *  bot stay; the process is dropped and only restarted by the next message.
   *  In-memory only — after a bridge restart no project process exists anyway,
   *  so the state naturally collapses to "not started". */
  private suspended = new Set<string>();

  constructor(opts: ProjectManagerOptions) {
    this.defaultRpc = opts.defaultRpc;
    this.baseOptions = opts.baseOptions;
    this.onRoomEvent = opts.onRoomEvent;
    this.multiProject = opts.multiProject === true;
    this.store = opts.store;
    this.newRpc = opts.rpcFactory ?? ((options) => new PiRpc(options));
    this.notifyRoom = opts.notifyRoom ?? (() => {});
    this.platform = opts.platform ?? process.platform;
    this.scheduleEnvFor = opts.scheduleEnvFor;
    this.controlEnvForRoom = opts.controlEnvForRoom;
    this.onProjectRemoved = opts.onProjectRemoved;
  }

  /** Current projects mapping (roomId -> entry) — in-memory, no disk read. */
  projectMap(): Record<string, ProjectEntry> {
    return this.store.get().projects ?? {};
  }

  /** All configured projects as [roomId, entry] pairs. */
  listProjects(): Array<[string, ProjectEntry]> {
    return Object.entries(this.projectMap());
  }

  /**
   * Resolve the PiRpc for a room (starting it on first use).
   * - Single-project mode: every room uses the shared default Rpc.
   * - Multi-project: mapped project room -> project process; else default.
   */
  async getRpcForRoom(roomId: string): Promise<PiRpc> {
    // Gate + fresh re-read happen for EVERY caller (review blocking item 2,
    // PR #392): the routing decision itself must also be made on the CURRENT
    // binding — a room that was un-bound, moved or re-guarded while a message
    // waited on a suspension gate must resolve against the post-gate truth,
    // never the entry captured before the wait.
    // Defensive re-read (review follow-up, PR #392): the current owner
    // deletes its gate before any waiter resumes, so a single await is
    // sufficient today. The loop keeps the gate contract safe if a future
    // writer ever REPLACES a gate instead of only installing one when none is
    // pending (the PR2 idle timer is the expected future caller).
    let suspending = this.suspending.get(roomId);
    while (suspending) {
      await suspending;
      suspending = this.suspending.get(roomId);
    }
    const entry = this.projectMap()[roomId];
    // A guarded binding is authoritative in every mode. The path guard lives in
    // the child process, so a guarded room sharing an instance with anybody else
    // would run that room's tools under the wrong root — the one combination
    // that looks configured and is not confined (docs/specs/path-guard.md).
    if (entry && (this.multiProject || entry.guard)) {
      return this.spawnProjectRpc(roomId, entry);
    }
    return this.defaultRpc;
  }

  /** The log label for a room's project (name ?? workdir basename), or
   *  undefined when the room is not a mapped project / single-project mode.
   *  The same projectLabelOf rule the CLI filter matches against (spec #34). */
  labelForRoom(roomId: string): string | undefined {
    const entry = this.projectMap()[roomId];
    if (!entry) return undefined;
    return this.multiProject || entry.guard ? projectLabelOf(entry) : undefined;
  }

  /** Whether this room is a mapped project room (only meaningful in multi-project). */
  isProjectRoom(roomId: string): boolean {
    if (!this.multiProject) return false;
    return Boolean(this.projectMap()[roomId]);
  }

  /** Whether multi-project mode is enabled. */
  get isMultiProject(): boolean {
    return this.multiProject;
  }

  /** Whether a project process is currently running for this room. */
  isRunning(roomId: string): boolean {
    return this.projectRpcs.has(roomId);
  }

  /** The rpc already serving this room, or undefined when it is not running.
   *  Unlike getRpcForRoom, this NEVER spawns: reactions must not start a
   *  suspended/unstarted project just to find no pending question. */
  runningRpcForRoom(roomId: string): PiRpc | undefined {
    const entry = this.projectMap()[roomId];
    if (entry && (this.multiProject || entry.guard)) return this.projectRpcs.get(roomId);
    return this.defaultRpc;
  }

  /** Whether this room's process is suspended via /pmctl suspend (issue #388).   *  In-memory only — never persisted, and a bridge restart clears it (after a
   *  restart no project process exists, so the state collapses to "not
   *  started" everywhere the operator can see it). */
  isSuspended(roomId: string): boolean {
    return this.suspended.has(roomId);
  }

  /** Every rpc of this instance: the shared default first, then all started
   *  project rpcs (issue #55: login success + /reload all restart the idle
   *  ones so pi subprocesses re-read the credential file). Not-yet-started
   *  projects are absent by design — their first start reads the fresh file. */
  allRpcs(): PiRpc[] {
    return [this.defaultRpc, ...this.projectRpcs.values()];
  }

  /** Reverse lookup: the project room that owns this rpc (undefined = shared
   *  default process or not started here). Drives the queue-snapshot sink
   *  (issue #115 stage 2): persistence follows the stable room↔process map,
   *  which single-project mode never populates — the conservative route
   *  falls out of this lookup instead of a separate flag check. */
  roomForRpc(rpc: PiRpc): string | undefined {
    for (const [roomId, projectRpc] of this.projectRpcs) {
      if (projectRpc === rpc) return roomId;
    }
    return undefined;
  }

  /** 停止并给失败留痕:停不下来 = 可能残留孤儿进程(审计稳定性批 票12)。 */
  private async stopWithWarn(rpc: PiRpc): Promise<void> {
    await rpc.stop().catch((err: unknown) => {
      logger.withLabel(rpc.label).warn(`⚠️ project pi process stop failed (child processes may linger): ${errorMessage(err)}`);
    });
  }

  private async spawnProjectRpc(roomId: string, entry: ProjectEntry): Promise<PiRpc> {
    const existing = this.projectRpcs.get(roomId);
    if (existing) {
      // Wait for (or reuse) the in-flight connection so a fast second message
      // never grabs a process that isn't ready yet. 复用失败照旧往下走(后续
      // 发送会再报错),但连接失败本身必须留痕(审计稳定性批 票13)。
      await existing.start().catch((err: unknown) => {
        logger.withLabel(existing.label).warn(`⚠️ project pi process connect failed (continuing with the existing instance): ${errorMessage(err)}`);
      });
      return existing;
    }

    // Per-project session dir: each project's conversation state lives in
    // its own workdir/.pi-session — isolated and resumable (--continue).
    // 票01(spec #299):持久化的绑定事件决策优先;旧条目回退键序启发式。
    const args = [...(this.baseOptions.args ?? [])];
    const projectSessionDir = entry.sessionDir ?? projectSessionDirFor(roomId, entry, this.projectMap());
    args.push("--session-dir", projectSessionDir);

    const label = projectLabelOf(entry);

    // A guarded binding gets the path guard and a guard of its own
    // (docs/specs/path-guard.md). Three parts, all of them load-bearing:
    //   -e <guard>      the extension that refuses tool calls reaching outside
    //   --no-approve    never load project resources from inside the guard: a
    //                   session that can author `.pi/extensions/evil.ts` in the
    //                   directory it controls gets it executed at the next spawn
    //   guard env        $HOME, the agent-directory exception, and the roots
    // Re-validate the guard here, not only when it was configured. A binding can
    // rot — config edited by hand, directory moved, workdir symlinked elsewhere —
    // and a room whose entry still says `guard: true` must fail loudly rather
    // than run with the fence silently gone. The router already turns a throw
    // from here into a reply in that room.
    if (entry.guard) {
      if (this.platform === "win32") {
        // Declared POSIX-only, so a guarded binding that arrives here (armed on
        // Linux, config copied over) must not start unconstrained on a platform
        // where none of the rules describe the filesystem.
        logger.withLabel(label).error("⛔ the path guard is POSIX-only; refusing to start a guarded room on win32");
        throw new Error(t("pmctl.guard.win32"));
      }
      const problem = guardRootProblem(entry.workdir);
      if (problem) {
        const why = SPAWN_GUARD_PROBLEMS[problem];
        logger.withLabel(label).error(`⛔ guard root unusable (${problem}): ${entry.workdir} — refusing to start unguarded`);
        throw new Error(t("pmctl.guard.rootGone", { path: entry.workdir, why }));
      }
    }
    const guardOptions = entry.guard
      ? guardSpawnOptions(
          entry.workdir,
          roomId,
          // The bundled scheduler skill has to stay readable inside a guarded
          // room: the tool is announced to the model, and an instruction file it
          // cannot open is a tool nobody can use correctly.
          // Only this room's attachment subdirectory: the whole attachments
          // root would hand a guarded session every other room's files
          // (including DMs). The path may not exist yet; the guard's allow list
          // is a path, and it starts matching when the first file lands.
          [this.attachmentReadRoot(roomId), schedulerSkillsDir()].filter((x): x is string => x !== undefined)
        )
      : undefined;
    const rpc = this.newRpc({
      ...this.baseOptions,
      cwd: entry.workdir,
      // Per-room scheduler identity: the inbox file name is what tells the bridge
      // which room a request came from, so it is set here and nowhere else.
      // The control-channel env rides beside it (spec #393): the project process
      // gets a token pinned to this room and workdir, never a choice of either.
      env: {
        ...(this.baseOptions.env ?? {}),
        ...(this.scheduleEnvFor?.(roomId) ?? {}),
        ...(this.controlEnvForRoom?.(roomId, entry.workdir) ?? {}),
      },
      args: entry.guard ? [...args, "-e", guardExtensionPath(), "--no-approve"] : args,
      label,
      ...(guardOptions ? { guard: guardOptions } : {})
    });

    const listener: RpcEventListener = (event) => {
      this.onRoomEvent(roomId, event, rpc);
    };
    rpc.onEvent(listener);

    // 项目预设(issue #119):/reload、登录重启等 restart() 路径握手完成后
    // 重新应用 —— 预设是"开机默认",重启即回到预设(手动切换只活到重启)。
    rpc.onRestarted?.((restarted) => {
      void this.applyPresets(roomId, restarted);
    });

    this.projectRpcs.set(roomId, rpc);
    // A running process is the end of any suspension (issue #388): the next
    // message after /pmctl suspend spawns here, and /pmctl list must show the
    // room as running again, not stuck on ⏸️ suspended.
    this.suspended.delete(roomId);
    // Lazy start: spawn the pi process and wait for the handshake. PiRpc.start
    // is idempotent, so subsequent calls reuse the running process.
    logger.withLabel(label).info(`🚀 project pi process started: ${entry.workdir}`);
    await rpc.start();
    await this.applyPresets(roomId, rpc);
    return rpc;
  }

  /** This room's attachment subdirectory, which a guarded session must still
   *  be able to read: an image sent to the room is the thing the session is
   *  being asked about, and refusing it would make attachments silently
   *  unusable in guarded rooms. Read-only, added through the guard's allow
   *  list. Scoped per room on purpose — the whole root would expose every
   *  other room's (and DM's) attachments to the confined session. */
  private attachmentReadRoot(roomId: string): string | undefined {
    try {
      return path.join(attachmentsDirectory(this.store.get()), sanitizeRoomKey(roomId));
    } catch {
      return undefined;
    }
  }

  /** Whether this room is served by its own pi process: a multi-project
   *  project room, or a guarded binding in any mode. The shared default process
   *  must not treat these rooms as "the room I am serving" — its serving marker
   *  and turn-scoped `current` belong to the rooms it actually answers. */
  usesDedicatedProcess(roomId: string): boolean {
    const entry = this.projectMap()[roomId];
    return Boolean(entry) && (this.multiProject || entry!.guard === true);
  }

  /** 项目房覆盖的降级链(issue #121,已归一):undefined = 未配置,用全局链。 */
  projectFallbacks(roomId: string): string[] | undefined {
    return projectFallbackChain(this.projectMap()[roomId]);
  }

  /** 应用项目预设(issue #119):进程(懒)启动/重启握手完成后各一次。
   *  失败绝不阻塞进程就绪 —— warn 加房间一行提示,用户 /model 手动兜底;
   *  成功也回执一行,让"重启后预设还在"看得见。条目在应用时现读现用:
   *  重启回调里的 entry 引用可能是旧的,配置以 store 当前值为准。 */
  private async applyPresets(roomId: string, rpc: PiRpc): Promise<void> {
    const entry = this.projectMap()[roomId];
    if (!entry) return;
    const label = projectLabelOf(entry);
    const model = entry.model?.trim();
    const level = entry.thinkingLevel?.trim();
    if (!model && !level) return;
    const applied: string[] = [];
    try {
      if (model) {
        const resolved = await setModelByRef(rpc, model);
        applied.push(`model ${resolved.provider}/${resolved.id}`);
      }
      if (level) {
        await rpc.requireClient().setThinkingLevel(level as Parameters<RpcClient["setThinkingLevel"]>[0]);
        applied.push(`thinking ${level}`);
      }
    } catch (err) {
      logger.withLabel(label).warn(`⚠️ project preset apply failed: ${errorMessage(err)}`);
      this.notifyRoom(roomId, t("router.preset.failed", { message: errorMessage(err) }));
      return;
    }
    logger.withLabel(label).info(`📋 project preset applied: ${applied.join(", ")}`);
    this.notifyRoom(roomId, t("router.preset.applied", { items: applied.join(", ") }));
  }

  /** Single write path for the projects map: copy, mutate, persist. */
  private updateProjects(mutate: (projects: Record<string, ProjectEntry>) => void): void {
    const projects = { ...(this.store.get().projects ?? {}) };
    mutate(projects);
    this.store.update({ projects });
  }

  /** Register a new project room at runtime (used by /pmctl new and the
   *  ticket-04 claim flow; mode="guest" marks a claimed collaboration room). */
  registerProject(roomId: string, workdir: string, name?: string, mode?: "owner" | "guest"): void {
    this.updateProjects((projects) => {
      // 绑定事件当下解析会话目录并持久化(spec #299 票01):此时映射尚无
      // 本房,"已被占用"即指其他在住房间 —— 新搬入者派生,在住者不动。
      projects[roomId] = {
        name: name ?? roomId,
        workdir,
        sessionDir: resolveProjectSessionDir(roomId, workdir, projects),
        ...(mode ? { mode } : {}),
      };
    });
  }

  /** 本房间的会话目录:持久化决策优先,缺省(旧/手工条目)回退键序启发式。
   *  spawn 与 /pmctl show、mv 共用此单点(spec #299 票01)。未知房间回落
   *  项目根(任务2 审计整改:不再返回随进程 cwd 漂移的相对路径)。 */
  sessionDirFor(roomId: string): string {
    const entry = this.projectMap()[roomId];
    if (!entry) return path.join(effectiveWorkdir(this.store.get()), PROJECT_SESSION_DIR);
    return entry.sessionDir ?? projectSessionDirFor(roomId, entry, this.projectMap());
  }

  /** 房间级工具流设置的读侧意图方法(#356):router 停止 projectMap() 直读
   *  —— 消费面收窄到意图方法,返回形状不再外泄。 */
  showToolCallsForRoom(roomId: string): "auto" | "on" | "off" {
    return this.projectMap()[roomId]?.showToolCalls ?? "auto";
  }

  /** 房间是否为 guest 绑定(直读条目,**不带 multiProject 门**):协作房
   *  工具流判定用 —— 与原 roomToolCallsMode 的 projectMap 直读逐字节同
   *  语义(#356 评审:modeForRoom 的单项目门会让「单项目 + 残留 guest 条目」
   *  的工具流判定漂移,不可用)。 */
  isGuestRoom(roomId: string): boolean {
    return this.projectMap()[roomId]?.mode === "guest";
  }

  /** 房间绑定模式(spec #299 票05):guest = 认领绑定的协作房(仅 @触发);
   *  undefined/owner = 自建房,行为与 1.6.x 一致。单项目模式恒 undefined。 */
  modeForRoom(roomId: string): "owner" | "guest" | undefined {
    if (!this.multiProject) return undefined;
    return this.projectMap()[roomId]?.mode;
  }

  /** 房间级工具流三态(spec #299 票06):auto 落盘为删键(回落缺省语义)。 */
  setRoomShowToolCalls(roomId: string, value: "auto" | "on" | "off"): void {
    const entry = this.projectMap()[roomId];
    if (!entry) return;
    this.updateProjects((projects) => {
      const next = { ...projects[roomId]! };
      if (value === "auto") {
        delete next.showToolCalls;
      } else {
        next.showToolCalls = value;
      }
      projects[roomId] = next;
    });
  }

  /** Suspend a project room's process (issue #388, `/pmctl suspend`): stop it
   *  if it is idle and drop it from projectRpcs — the binding and the bot in
   *  the room stay. The next message spawns a fresh PiRpc that re-binds
   *  listeners and presets; a stopped PiRpc must never be reused in the map
   *  (its listeners are already cleared, so the room's event binding would be
   *  silently lost).
   *
   *  THE single stop path (review, PR #392): busy check and stop share one
   *  per-room gate, stored in `suspending` BEFORE the first await, so a
   *  message arriving during the check→stop window waits on the gate in
   *  getRpcForRoom and no turn can start inside it. Busy → the gate is
   *  released WITHOUT stopping and the room stays exactly as it was; an
   *  unreadable state counts as busy (the safe refusal).
   *
   *  The gate promise RESOLVES TO the owner's outcome (blocking item 1):
   *  overlapping calls (two /pmctl suspend commands, or the future PR2
   *  idle-suspend timer racing a manual one) ride the in-flight decision and
   *  return what the owner decided — never an invented "suspended" over a
   *  "busy". Every cleanup deletes only the entry it owns: an overwritten
   *  gate would let the first call's finally remove the second call's
   *  still-pending promise — the getRpcForRoom gate would open mid-stop and
   *  the second call's delete would drop the fresh instance it just let
   *  spawn.
   *
   *  Idempotent on unstarted rooms: no process → "suspended" without
   *  spawning anything (the operator asked; /pmctl list should say so).
   *
   *  rm/stopAll win over an in-flight suspension (blocking item 2): the
   *  marker is only set while the binding still exists, and the decision is
   *  taken inside the gate where a concurrent rm has to wait — see
   *  removeProject/stopAll. A room removed mid-flight never gains a
   *  marker for a binding that no longer exists. */
  async suspendProjectIfIdle(roomId: string): Promise<"suspended" | "busy"> {
    const inFlight = this.suspending.get(roomId);
    if (inFlight) {
      // Another suspension is already deciding; ride the owner's outcome —
      // the busy check cannot be trusted across two stops anyway.
      return inFlight;
    }
    const run = this.decideAndSuspend(roomId);
    this.suspending.set(roomId, run);
    try {
      return await run;
    } finally {
      // Ownership guard: a concurrent suspension that replaced this entry
      // must keep its own gate — never delete a promise you do not own.
      if (this.suspending.get(roomId) === run) this.suspending.delete(roomId);
    }
  }

  /** The gated decision itself — only ever called through the gate. The
   *  marker is set HERE, at decision time inside the gate (blocking item 2):
   *  if /pmctl rm or /pmctl resume lands while the stop is still unwinding,
   *  their marker deletes are ordered AFTER this one by the same gate in
   *  getRpcForRoom/removeProject/resumeProject, so "removed" and "resumed"
   *  always win over an in-flight suspension. */
  private async decideAndSuspend(roomId: string): Promise<"suspended" | "busy"> {
    // Generation captured at GATE ENTRY (blocking item 2): a stopAll() that
    // lands while this decision unwinds bumps the generation synchronously,
    // so the marker-add below is voided — the wipe wins over the late marker.
    const generation = this.suspendGeneration;
    const busy = await this.isRoomBusy(roomId);
    if (busy) return "busy";
    const rpc = this.projectRpcs.get(roomId);
    if (rpc) {
      logger.withLabel(rpc.label).info(`🛑 project pi process suspended (/pmctl suspend; next message starts a fresh instance)`);
      await this.stopWithWarn(rpc);
      // Ownership guard (blocking item 1): delete only the instance this stop
      // captured — never a respawn a lost race let slip in.
      if (this.projectRpcs.get(roomId) === rpc) this.projectRpcs.delete(roomId);
    }
    // Only mark while the binding still exists and no stopAll wiped the
    // in-memory state since gate entry (blocking item 2): a room that
    // /pmctl rm removed while this decision was unwinding gains no
    // suspended marker to resurface later on rebind, and a bridge restart
    // (stopAll) collapses the state to "not started" over any late decision.
    if (this.projectMap()[roomId] && generation === this.suspendGeneration) this.suspended.add(roomId);
    return "suspended";
  }

  /** Clear a room's suspension marker (issue #388, `/pmctl resume`). Does
   *  not spawn anything: a resumed room without a process is simply back on
   *  the lazy "next message starts it" path, exactly like a project that was
   *  never suspended.
   *
   *  Async (review round 3, blocking item 1): resume JOINS the suspension
   *  gate before deleting the marker — a synchronous delete could land
   *  before an in-flight suspension has decided, deleting a marker that
   *  does not exist yet, and the late decision would then re-add it: the
   *  room would stay suspended after resume already said "resumed". */
  async resumeProject(roomId: string): Promise<void> {
    const suspending = this.suspending.get(roomId);
    if (suspending) {
      try {
        await suspending;
      } catch {
        // A failed suspension still gets its marker cleaned below — resume
        // never loses to a crashed stop.
      }
    }
    this.suspended.delete(roomId);
  }

  /** Whether the room's pi process currently has a turn in flight or queued
   *  messages (issue #388 detail 2): manual suspend refuses with a clear reply
   *  instead of killing a running answer and its queued messages. Returns
   *  undefined when the state cannot be read (process not running) — the
   *  caller decides what that means for its gate. */
  async isRoomBusy(roomId: string): Promise<boolean | undefined> {
    const rpc = this.projectRpcs.get(roomId);
    if (!rpc) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Bounded probe (review follow-up, PR #392): a wedged child must not
      // hold the suspension gate (and a waiting /pmctl rm) open forever.
      const state = await Promise.race([
        rpc.requireClient().getState(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("getState timed out")), BUSY_STATE_TIMEOUT_MS);
        }),
      ]);
      if (state.isStreaming) return true;
      if (typeof state.pendingMessageCount === "number" && state.pendingMessageCount > 0) return true;
      return false;
    } catch {
      // State unreadable or the probe timed out — treat as busy so the
      // refusal path is the safe one.
      return true;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
  /** Whether this room is mid-suspension right now (issue #388): the queue
   *  snapshot sink and tests can observe the race window. */
  isSuspending(roomId: string): boolean {
    return this.suspending.has(roomId);
  }
  /** Update a project's workdir (used by /pmctl mv). */
  /** Turn the path guard on or off for a bound room (docs/specs/path-guard.md).
   *
   *  The guard is decided at spawn — an extension plus an environment variable on
   *  the child process — so switching it always costs the running instance: it is
   *  stopped here and takes the new shape on the next message, exactly like
   *  /pmctl mv changing the workdir. */
  async setProjectGuard(roomId: string, guard: boolean): Promise<void> {
    const entry = this.projectMap()[roomId];
    if (!entry) return;
    this.updateProjects((projects) => {
      const next = { ...projects[roomId] };
      if (guard) next.guard = true;
      else delete next.guard;
      projects[roomId] = next;
    });
    const running = this.projectRpcs.get(roomId);
    if (running) {
      logger
        .withLabel(running.label)
        .info(
          `🛑 project pi process stopped (/pmctl guard ${guard ? "on" : "off"}; next message starts ${
            guard ? "guarded in" : "unguarded in"
          } ${entry.workdir})`
        );
      await this.stopWithWarn(running);
      // Ownership guard (review round 3, blocking item 2): delete only the
      // instance this stop captured — a released gate can let a fresh spawn
      // slip in before this continuation runs; never drop what you do not own.
      if (this.projectRpcs.get(roomId) === running) this.projectRpcs.delete(roomId);
    }
  }

  async updateProjectWorkdir(roomId: string, workdir: string): Promise<void> {
    const entry = this.projectMap()[roomId];
    if (!entry) return;
    this.updateProjects((projects) => {
      // 换目录 = 重新绑定(spec #299 票01):搬入已被占用的 workdir 时,
      // 搬入者(本房)派生,在住者保持原路径、历史不受扰。
      projects[roomId] = {
        ...entry,
        workdir,
        sessionDir: resolveProjectSessionDir(roomId, workdir, projects),
      };
    });
    // Stop and drop the running process so the next message starts fresh in
    // the new dir (prevents an orphaned pi process from a stale cwd). The
    // stop is logged under the project's CURRENT label (the new one is only
    // taken up by the next spawn).
    const old = this.projectRpcs.get(roomId);
    if (old) {
      logger.withLabel(old.label).info(`🛑 project pi process stopped (/pmctl mv changed workdir; next message starts in the new directory)`);
      await this.stopWithWarn(old);
      // Ownership guard (review round 3, blocking item 2): same as rm/guard —
      // never delete an instance a released-gate respawn replaced.
      if (this.projectRpcs.get(roomId) === old) this.projectRpcs.delete(roomId);
    }
  }

  /** Rename a project (used by /pmctl rename). */
  renameProject(roomId: string, name: string): void {
    const entry = this.projectMap()[roomId];
    if (!entry) return;
    this.updateProjects((projects) => {
      projects[roomId] = { ...entry, name };
    });
    // Re-label the running process so its log lines carry the new name from
    // here on (spec #34: 改名只影响之后的新日志) — via the SAME resolution
    // rule every other consumer uses, never the raw string.
    const rpc = this.projectRpcs.get(roomId);
    if (rpc) rpc.label = projectLabelOf({ name, workdir: entry.workdir });
  }

  /** Remove a project (used by /pmctl rm): stop its process, drop the mapping.
   *  rm wins over an in-flight suspension (review blocking item 2, PR #392):
   *  the binding and marker deletes happen SYNCHRONOUSLY at entry — before
   *  awaiting the gate — so they are visible to every message whose post-gate
   *  continuation re-reads the binding, no matter which waiter resumes first.
   *  The suspension finishing later then finds no binding to mark (its
   *  marker-add is a no-op) and an entry it no longer owns (ownership guard).
   *  A message that waited on the gate re-reads the (deleted) binding and
   *  spawns nothing for the removed room (see getRpcForRoom). */
  async removeProject(roomId: string): Promise<void> {
    this.updateProjects((projects) => {
      delete projects[roomId];
    });
    this.suspended.delete(roomId);
    this.onProjectRemoved?.(roomId);
    const suspending = this.suspending.get(roomId);
    if (suspending) await suspending;
    const rpc = this.projectRpcs.get(roomId);
    if (rpc) {
      logger.withLabel(rpc.label).info(`🛑 project pi process stopped (/pmctl rm)`);
      await this.stopWithWarn(rpc);
      // Ownership guard (review, #388): an overlapping suspension may have
      // already deleted this entry (or let a respawn replace it) — deleting
      // unconditionally could drop an instance this stop does not own.
      if (this.projectRpcs.get(roomId) === rpc) this.projectRpcs.delete(roomId);
    }
  }

  /** Monotonic generation of stopAll() invocations (review blocking item 2,
   *  PR #392): a suspension that started before a stopAll must not re-add
   *  its marker after the wipe — the generation is captured at gate-entry and
   *  checked before the marker write, so a mid-stopAll suspension collapses
   *  to "not suspended" exactly like every other in-memory state. */
  private suspendGeneration = 0;

  async stopAll(): Promise<void> {
    // stopAll wins over in-flight suspensions: bump the generation first so
    // any suspension still unwinding sees the wipe and skips its marker-add.
    this.suspendGeneration++;
    for (const rpc of this.projectRpcs.values()) {
      await this.stopWithWarn(rpc);
    }
    this.projectRpcs.clear();
    // In-flight suspensions (if any survive this loop) must not re-add their
    // markers after the restart wiped the state: rm/stopAll win over a
    // suspension still unwinding (a stopped process, a cleared binding —
    // nothing left for the marker to describe).
    this.suspended.clear();
    // Close the symmetric window (review follow-up, PR #392): the first bump
    // only voids suspensions that started BEFORE stopAll. One that starts
    // DURING the stop loop above captures the already-bumped generation, so
    // its late marker-add would pass the check and survive this wipe. Bump
    // again after the clear — there is no await between the clear and this
    // line, so every continuation that checks afterwards sees the new value.
    this.suspendGeneration++;
  }
}
