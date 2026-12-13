/**
 * PmctlController — multi-project management (the /pmctl command family).
 *
 * Gate decisions (multi-project switch, management-room check, Matrix-only
 * capability) and execution actions live in THIS module, injected with the
 * project manager, room ops and config store. The slash-command map stays a
 * pure pi-command mapping.
 *
 * The invite target arrives already resolved (transport-native MXID — the
 * bridge's runtime path never carries a transport prefix; the only prefix
 * strip in the codebase lives in the setup wizard, at the config-storage
 * boundary).
 */

import * as fs from "node:fs";
import { existsSync, realpathSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { ChallengeAuth } from "../auth/challenge-auth.js";
import { ClaimLedger } from "../collab/claim-ledger.js";
import {
  cloneRepository,
  gitWorktreeAdd,
  type ProjectGitInfo,
  probeProjectGit,
  repoNameFromUrl,
  sameRemoteUrl,
} from "../collab/git-info.js";
import {
  activeSpaceRoomId,
  type ConfigStore,
  effectiveInstanceName,
  effectiveWorkdir,
  projectAvatarPath,
  projectFallbackChain,
  runtimeLayout,
} from "../config.js";
import { errorMessage } from "../errors.js";
import { piAgentDir } from "../guard/spawn.js";
import { t } from "../i18n/index.js";
import { isCancelInput } from "../i18n/parse.js";
import { logger } from "../logger.js";
import { normalizeLabelKey, projectLabelOf, validateProjectLabel } from "../project-labels.js";
import { buildProjectWelcome, welcomeVersions } from "../project-welcome.js";
import { applyRoomCustomAvatar, ensureRoomAvatar, poolFilesForProjects } from "../room-branding.js";
import { pickPoolAvatarFile } from "../space-identity.js";
import { provisionManagedRoom } from "../space-topology.js";
import type { RoomOps } from "../transports/interface.js";
import { win32PathProblem, win32SamePath } from "../win32-path.js";
import type { PiRpc } from "./pi-rpc.js";
import type { ProjectEntry, ProjectManager } from "./project-manager.js";

export interface PmctlCall {
  /** Room the command came from (also the pending-rm confirmation key). */
  chatId: string;
  /** Resolved invite target for /pmctl new (transport-native MXID). */
  senderMxid: string;
  /** Whether this room is the management room. */
  isManagementRoom: boolean;
  /** Admin room in either mode: the management room in multi-project mode, the
   *  admin's DM in single-project mode (where there is no management room).
   *  Binding verbs accept it; the rest of /pmctl still wants isManagementRoom. */
  adminRoom?: boolean;
  /** 工单 sec-pmctl-admin-gate:发送者是否 admin(auth.isAdminUser 的判定
   *  结果,由调用方按消息算好传入 —— 控制器不持有 auth 依赖)。必填:
   *  漏传是类型错误而不是静默放行,与 /login /mcp 同一授权面。 */
  isAdmin: boolean;
}

export interface PmctlControllerOptions {
  projectManager: ProjectManager;
  /** Matrix room capability — absent outside Matrix deployments. */
  roomOps?: RoomOps;
  store: ConfigStore;
  /** 上线欢迎卡的发送缝(票 #210):向指定房间主动发一条。失败必须抛出
   *  (进管理房回执附注),不能吞 —— 与 sendReply 的静默约定不同。缺省 =
   *  静默跳过欢迎卡(测试与无传输部署),与 ProjectManager.notifyRoom
   *  的缺省约定同款。 */
  notifyRoom?: (roomId: string, text: string) => Promise<void> | void;
  /** Testing seam for the win32 path guards (issue #190); production default
   *  is the real process platform. */
  platform?: NodeJS.Platform;
  /** 票03(spec #299):项目工作目录的 git 事实探测缝(origin 地址 + 默认
   *  分支),供项目房元数据落盘。生产缺省 = 真实 git 探测(collab/git-info);
   *  测试注入假件,绝不 spawn 真 git。 */
  probeGit?: (workdir: string) => Promise<ProjectGitInfo | undefined>;
  /** 票04(spec #299):clone 缝(生产 = 真实 git clone;测试注入假件)。 */
  cloneRepo?: (url: string, destDir: string) => Promise<void>;
  /** 票09(spec #299):worktree 缝(生产 = 真实 git worktree add;测试注入假件)。 */
  worktreeAdd?: (sourceDir: string, destDir: string, branch: string) => Promise<void>;
  /** 任务2 审计整改(认领流闭环):认领成功后把 guest 房 enable 为 mentions
   *  频道 —— 否则群聊频道未 enable,连 @点名都过不了授权门。缺省(测试/旧
   *  装配)= 不启用,行为与本整改前一致。 */
  auth?: Pick<ChallengeAuth, "enableChannel" | "exportConfig">;
}

/** Pending /pmctl rm confirmation, keyed by the chat that issued it. A first
 *  `/pmctl rm <target>` only arms the delete; the same command re-sent within
 *  the 60-second window confirms it. */
type Reply = (text: string) => Promise<void>;

interface PendingRm {
  roomId: string;
  ts: number;
}

/** Split the leading word off an argument string ("op rest"). */
function splitFirst(s: string): [string, string] {
  const sp = s.indexOf(" ");
  return sp === -1 ? [s.trim(), ""] : [s.slice(0, sp).trim(), s.slice(sp + 1).trim()];
}

/** Whether two paths name the same directory on this host. Comparison follows
 *  the platform's case sensitivity (paths are case-sensitive on Linux, not on
 *  Windows), after resolving separators and trailing slashes. */
function sameWorkdir(a: string, b: string): boolean {
  const na = path.resolve(a).replace(/[/\\]+$/, "");
  const nb = path.resolve(b).replace(/[/\\]+$/, "");
  return process.platform === "win32" ? na.toLowerCase() === nb.toLowerCase() : na === nb;
}

/** Whether `child` is `root` itself or sits below it. */
function inside(child: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), path.resolve(child));
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** 票 #210:急启动后的会话状态里的当前模型 → `provider/id` 单引用。
 *  客户端未就绪(requireClient/getState 抛)或状态缺字段 → undefined,
 *  欢迎卡省模型行照发 —— 卡片不该被一行模型信息卡住。 */
async function readSessionModelRef(rpc: PiRpc): Promise<string | undefined> {
  try {
    const model = (await rpc.requireClient().getState()).model;
    if (model?.provider && model?.id) return `${model.provider}/${model.id}`;
  } catch {
    // fall through — omit the model line
  }
  return undefined;
}

/** /pmctl rm 确认窗(单一持有,i18n 文案插值引用 —— 审计工程批 票19)。 */
export const RM_CONFIRM_WINDOW_MS = 60_000;
const RM_CONFIRM_WINDOW_SECONDS = RM_CONFIRM_WINDOW_MS / 1000;

export class PmctlController {
  private pendingRm = new Map<string, PendingRm>();

  /** 房间消亡销账钩子(issue #114/#117 后续):/pmctl rm 确认成功后以被删
   *  房间 ID 调用一次 —— 挂在该房间的提醒与附件清单随删除同步清理。组合根
   *  在 router 装配完成后回填(构造期 router 尚不存在);best-effort,失败
   *  不阻断 rm,残留条目走 TTL 自然过期。 */
  onRoomRemoved?: (roomId: string) => Promise<void> | void;

  constructor(private opts: PmctlControllerOptions) {}

  /** Handle a /pmctl-family command. Returns false when `text` is not one —
   *  the caller then falls through to the regular command map. Rejected
   *  commands ARE handled (replied) and return true. */
  async handle(
    text: string,
    call: PmctlCall,
    reply: (text: string) => Promise<void>
  ): Promise<boolean> {
    const trimmed = text.trim();
    if (!/^\/(pmctl|newproject|projects)(\s|$)/.test(trimmed)) return false;

    const projectManager = this.opts.projectManager;

    // Which verb was asked for decides which gates apply, so parsing runs first:
    // the binding commands work in single-project mode too, because guarding one
    // channel does not ask the operator to switch the whole bridge into
    // multi-project mode just to own one room's directory.
    const spaceIndex = trimmed.indexOf(" ");
    const args = spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1).trim();

    let op: string;
    let rest: string;
    if (trimmed.startsWith("/newproject")) {
      op = "new";
      rest = args;
    } else if (trimmed.startsWith("/projects")) {
      op = "list";
      rest = args;
    } else {
      [op, rest] = splitFirst(args);
      if (!op) op = "list";
    }
    const binding = op === "bind" || op === "unbind" || op === "guard";

    // In single-project mode the rest of /pmctl is not available.
    if (projectManager.isMultiProject === false && !binding) {
      await reply(t("pmctl.singleProjectMode"));
      return true;
    }
    // Management commands are only available in the management room
    // (the first paired DM). Project rooms are for conversation only. For the
    // binding verbs the admin room of either mode counts, since a guard is set
    // from wherever the admin talks to the bridge — a DM in single-project mode
    // (the same reading /update uses).
    if (!call.isManagementRoom && !(binding && call.adminRoom)) {
      await reply(t("pmctl.managementRoomOnly"));
      return true;
    }
    // 工单 sec-pmctl-admin-gate：第四道门 —— 与同房间 /login /mcp 对齐的
    // admin 授权面。缺了它,space 模式下配对成功的非 admin trusted 用户被
    // 邀入管理房后即可 /pmctl rm（停进程/删映射/退房）/mv/rename。排在管理
    // 房门之后：管理房外的请求照旧回房间限制,不向非 admin 泄露授权状态。
    if (!call.isAdmin) {
      await reply(t("pmctl.adminOnly"));
      return true;
    }
    const { roomOps } = this.opts;
    if (!roomOps) {
      await reply(t("pmctl.matrixOnly"));
      return true;
    }

    switch (op) {
      case "new":
        await this.newProject(rest, call, reply, roomOps);
        return true;
      case "list":
        await reply(this.listText());
        return true;
      case "show":
        await this.show(rest, reply);
        return true;
      case "rm":
        await this.rm(rest, call, reply, roomOps);
        return true;
      case "mv":
        await this.mv(rest, reply);
        return true;
      case "rename":
        await this.rename(rest, reply, roomOps);
        return true;
      case "claim":
        await this.claim(rest, reply, roomOps);
        return true;
      case "share":
        await this.share(rest, reply, roomOps);
        return true;
      case "wt":
        await this.wt(rest, call, reply, roomOps);
        return true;
      case "bind":
        await this.bind(rest, reply, roomOps);
        return true;
      case "unbind":
        await this.unbind(rest, reply, roomOps);
        return true;
      case "guard":
        await this.guard(rest, reply, roomOps);
        return true;
      case "suspend":
        await this.suspend(rest, reply);
        return true;
      case "resume":
        await this.resume(rest, reply);
        return true;
      default:
        await reply(t("pmctl.unknownOp", { op }));
        return true;
    }
  }

  /** Resolve a project path: `~`/`~/` expands to the home directory;
   *  absolute as-is; relative against the project root (config.workdir) —
   *  `/pmctl new myapp myapp` lands in ~/Projects/myapp. A relative path
   *  that escapes the root after normalization returns null (guard-rail
   *  against typos registering a project anywhere; not a security boundary
   *  — /pmctl is management-room-only, and ~/ + absolute stay first-class). */
  private resolveProjectPath(p: string): string | null {
    if (p === "~") return os.homedir();
    if (p.startsWith("~/")) p = path.join(os.homedir(), p.slice(2));
    // isAbsolute, not startsWith("/"): on win32 the ~/ expansion above yields
    // a drive path (C:\…) that must stay first-class too; POSIX semantics are
    // identical (absolute ⟺ starts with "/").
    if (path.isAbsolute(p)) return p;
    const root = this.opts.store.get().workdir ?? path.join(os.homedir(), "Projects");
    const resolved = path.resolve(root, p);
    const rel = path.relative(root, resolved);
    if (rel.startsWith("..") || path.isAbsolute(rel)) return null;
    return resolved;
  }

  private instanceName(): string {
    return effectiveInstanceName(this.opts.store.get());
  }

  /**
   * Windows-only workdir guard (issue #190): refuse paths Windows cannot host
   * (DOS reserved names, NTFS-illegal characters, >259 chars) with a readable
   * message BEFORE any side effect, and refuse a workdir that collides
   * case-insensitively with another project (NTFS is case-insensitive, so
   * "Foo" and "foo" are one directory — two projects would share session
   * state). Returns an error message or null. POSIX hosts skip everything:
   * all three situations are legitimate there, or fail with clear system
   * errors anyway.
   */
  private win32WorkdirError(workdir: string, excludeRoomId?: string): string | null {
    if ((this.opts.platform ?? process.platform) !== "win32") return null;
    const problem = win32PathProblem(workdir);
    if (problem) {
      switch (problem.kind) {
        case "reserved":
          return t("path.win32.reserved", { component: problem.component });
        case "illegalChars":
          return t("path.win32.illegalChars", { component: problem.component });
        case "tooLong":
          return t("path.win32.tooLong", { length: problem.length });
      }
    }
    const clash = this.opts.projectManager
      .listProjects()
      .find(([roomId, p]) => roomId !== excludeRoomId && win32SamePath(p.workdir, workdir));
    if (clash) {
      return t("path.win32.dupWorkdir", { name: projectLabelOf(clash[1]), workdir: clash[1].workdir });
    }
    return null;
  }

  /** The organizational space this deployment files rooms under (shared
   *  predicate — undefined when the feature is off or the space not created). */
  private activeSpaceRoomId(): string | undefined {
    return activeSpaceRoomId(this.opts.store.get());
  }

  private async newProject(
    rest: string,
    call: PmctlCall,
    reply: Reply,
    roomOps: RoomOps
  ): Promise<void> {
    const pm = this.opts.projectManager;
    const [pname, workdirArg] = splitFirst(rest);
    if (!pname) {
      await reply(t("pmctl.new.usage"));
      return;
    }
    // Path is optional: default to <project root>/<name>.
    const resolvedWorkdir = workdirArg ? this.resolveProjectPath(workdirArg) : this.resolveProjectPath(pname);
    if (resolvedWorkdir === null) {
      await reply(t("pmctl.pathEscape", { path: workdirArg ?? pname }));
      return;
    }
    // win32-only: hostability + case-insensitive duplicate (issue #190) —
    // before the label check and before any side effect.
    const pathError = this.win32WorkdirError(resolvedWorkdir);
    if (pathError) {
      await reply(pathError);
      return;
    }
    // The project name becomes the log label (spec #34): validate before any
    // side effects — a rejected name must not create a room or register.
    const labelError = validateProjectLabel(pname, this.currentLabels());
    if (labelError) {
      await reply(`❌ ${labelError}`);
      return;
    }
    if (!call.senderMxid) {
      await reply(t("pmctl.noInviteTarget"));
      return;
    }
    try {
      // 置备深函数(票2,spec #99):建房 → 提权 → 挂链 → 品牌,与启动
      // ensure 同一条路径 —— 中途建的项目房与自愈后的房间长相/权限一致;
      // 按套选图规则(项目房=小屋套)也在深函数内部。项目注册走落簿钩子:
      // 建房成功即落盘,后续可选步骤失败不会丢失映射。
      const provision = await provisionManagedRoom(roomOps, this.opts.store, {
        kind: "project",
        name: `${pname}(${this.instanceName()})`,
        inviteUserId: call.senderMxid,
        projectName: pname,
        onCreated: ({ roomId }) => pm.registerProject(roomId, resolvedWorkdir, pname),
      });
      // #42: every trusted user gets admin in the new room via the unified
      // elevation — not just the sender. Failure must not fail the (already
      // created) project: surface it as its own warning reply.
      if (provision.elevationError) {
        await reply(t("pmctl.new.elevationFailed", { message: provision.elevationError.message }));
      }
      // 票03(spec #299):项目房元数据(项目名 + git origin + 默认分支)落盘
      // 到房间状态事件 —— 客座认领(clone)与任何读房者据此识别"这是哪个
      // 仓库"。best-effort:失败只附注,不影响已创建的项目(与挂链/品牌
      // 失败同款机制);URL 空缺(非 git 仓库)也照写,可后补。
      let metaNote = "";
      if (roomOps?.setProjectMeta) {
        try {
          const git = await (this.opts.probeGit ?? probeProjectGit)(resolvedWorkdir);
          await roomOps.setProjectMeta(provision.roomId, { name: pname, ...git });
        } catch (err) {
          logger.warn(`[pmctl] project room meta write failed (${provision.roomId}): ${errorMessage(err)}`);
          metaNote = t("pmctl.new.metaFailed", { message: errorMessage(err) });
        }
      }
      // 票04(spec #299):owner 侧把自己的 MXID 写进房间 bot 登记簿 ——
      // 客座认领后,其 botFilter/增量信箱靠登记簿识别"谁是 bot"(对称握手:
      // 客座认领时也会写自己)。best-effort。
      try {
        const me = roomOps.getBotUserId();
        if (me) await roomOps.registerRoomBot?.(provision.roomId, me);
      } catch (err) {
        logger.warn(`[pmctl] owner bot self-registration failed (${provision.roomId}): ${errorMessage(err)}`);
      }
      // 票 #209:new 出来的项目就是要开发的项目,进程即刻拉起(急启动),
      // 不等首条消息;预设应用照旧走 getRpcForRoom 内部路径。失败不回滚:
      // 房间与登记保留,首条消息的既有启动路径自然重试,原因以附注进回执
      // (与头像失败同款机制)。启动失败则跳过欢迎卡 —— 项目没起来,不发假卡。
      let startNote = "";
      let welcomeNote = "";
      let rpc: PiRpc | undefined;
      try {
        rpc = await pm.getRpcForRoom(provision.roomId);
      } catch (err) {
        logger.warn(`[pmctl] project process eager start failed (${provision.roomId}): ${errorMessage(err)}`);
        startNote = t("pmctl.new.startFailed", { message: errorMessage(err) });
      }
      // 票 #210:启动成功后读真实会话模型,向新项目房发上线欢迎卡。发送
      // 失败同样只是附注,创建流程不回滚。
      if (rpc && this.opts.notifyRoom) {
        try {
          const versions = await welcomeVersions();
          await this.opts.notifyRoom(
            provision.roomId,
            buildProjectWelcome({
              projectName: pname,
              model: await readSessionModelRef(rpc),
              ...versions,
            })
          );
        } catch (err) {
          logger.warn(`[pmctl] startup welcome card send failed (${provision.roomId}): ${errorMessage(err)}`);
          welcomeNote = t("pmctl.new.welcomeFailed", { message: errorMessage(err) });
        }
      }
      // 挂链/品牌失败:单点文案附注拼进成功回执(展示层 — 不影响项目)。
      const notes = provision.notes.map((note) => `\n⚠️ ${note}`).join("") + startNote + welcomeNote + metaNote;
      await reply(
        t("pmctl.new.ok", { name: pname, room: provision.roomId, workdir: resolvedWorkdir, notes })
      );
    } catch (err) {
      await reply(t("pmctl.new.failed", { message: errorMessage(err) }));
    }
  }

  /** All current project labels (name ?? workdir basename) — the collision
   *  set for label validation. */
  private currentLabels(): string[] {
    return this.opts.projectManager.listProjects().map(([, p]) => projectLabelOf(p));
  }

  private listText(): string {
    const pm = this.opts.projectManager;
    const suspended = new Set(
      this.opts.projectManager.listProjects().filter(([roomId]) => pm.isSuspended(roomId)).map(([roomId]) => roomId)
    );
    const projects = pm.listProjects();
    if (projects.length === 0) {
      return t("pmctl.empty");
    }
    const lines = projects.map(([roomId, p]) => {
      // Three visible states (issue #388): running, suspended (the process was
      //  stopped on purpose — binding and bot stay), not started. Suspended is
      //  in-memory only and collapses to "not started" after a bridge restart.
      const status = suspended.has(roomId)
        ? t("pmctl.statusSuspended")
        : pm.isRunning(roomId)
          ? t("pmctl.statusRunning")
          : t("pmctl.statusStopped");
      const marker = p.guard ? ` ${t("pmctl.listGuarded")}` : "";
      return `• ${projectLabelOf(p)} — ${status}${marker}\n  ${p.workdir} (${roomId})`;
    });
    return t("pmctl.list", { count: projects.length, lines: lines.join("\n") });
  }

  /** Resolve a user-supplied target ("name" or room ID) to a project,
   *  matching against the same labels the log filter uses (projectLabelOf). */
  private findProject(target: string): [string, ProjectEntry] | undefined {
    // 按名比较两侧同走 normalizeLabelKey(NFKC 归一 + 折叠):此前只有输入侧
    // 归一,存量标签是全角/组合重音等 NFKC 不稳定形式时永远失配(工单
    // fix-label-nfkc-two-side-normalization,与登记唯一性/日志过滤同口径)。
    const targetKey = normalizeLabelKey(target);
    return this.opts.projectManager
      .listProjects()
      .find(([roomId, p]) => normalizeLabelKey(projectLabelOf(p)) === targetKey || roomId === target);
  }

  private async show(rest: string, reply: Reply): Promise<void> {
    const target = rest.trim();
    if (!target) {
      await reply(t("pmctl.show.usage"));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId, entry] = found;
    const pm = this.opts.projectManager;
    // 项目预设(issue #119):有什么展示什么,key=value 一行;全空注明
    // 跟随全局默认 —— 预设是"开机默认",与 /model 手动切换互不干扰。
    const presets = [
      entry.model?.trim() ? `model=${entry.model.trim()}` : undefined,
      entry.thinkingLevel?.trim() ? `thinking=${entry.thinkingLevel.trim()}` : undefined,
      projectFallbackChain(entry)?.length ? `fallbacks=${projectFallbackChain(entry)!.join(" → ")}` : undefined,
    ].filter((p): p is string => !!p);
    await reply(
      t("pmctl.show.ok", {
        name: projectLabelOf(entry),
        room: roomId,
        workdir: entry.workdir,
        status: pm.isSuspended(roomId)
          ? t("pmctl.statusSuspended")
          : pm.isRunning(roomId)
            ? t("pmctl.statusRunning")
            : t("pmctl.statusLazy"),
        session: pm.sessionDirFor(roomId),
        presets: presets.join(" · ") || t("pmctl.show.noPresets"),
      })
    );
  }

  private async rm(rest: string, call: PmctlCall, reply: Reply, roomOps: RoomOps): Promise<void> {
    const pm = this.opts.projectManager;
    const target = rest.trim();
    if (!target) {
      await reply(t("pmctl.rm.usage"));
      return;
    }
    // cancel: clear the armed confirmation
    if (target === "no" || isCancelInput(target)) {
      const had = this.pendingRm.delete(call.chatId);
      await reply(had ? t("pmctl.rm.cancelled") : t("pmctl.rm.nothingPending"));
      return;
    }
    // A guarded binding's directory outlives the record: /pmctl rm would drop
    // the mapping, stop the instance and leave a guard nobody owns any more —
    // files still on disk, guard still configured nowhere. /pmctl unbind says
    // the same thing out loud and leaves the directory named in the reply.
    const guarded = this.findProject(target.trim());
    if (guarded?.[1].guard) {
      this.pendingRm.delete(call.chatId);
      await reply(t("pmctl.rm.guarded", { name: projectLabelOf(guarded[1]), workdir: guarded[1].workdir }));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      this.pendingRm.delete(call.chatId);
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId, entry] = found;
    const pending = this.pendingRm.get(call.chatId);
    if (pending && Date.now() - pending.ts > RM_CONFIRM_WINDOW_MS) {
      this.pendingRm.delete(call.chatId); // expired — treat as a fresh rm
      await reply(t("pmctl.rm.expired", { seconds: RM_CONFIRM_WINDOW_SECONDS }));
    }
    // Only the exact room armed for THIS chat confirms — a stale or
    // different-room pending entry can never delete the wrong project.
    if (this.pendingRm.get(call.chatId)?.roomId === roomId) {
      this.pendingRm.delete(call.chatId);
      await pm.removeProject(roomId);
      // 房间意图销账:删除确认后立即清掉挂在该房间的提醒与附件清单 ——
      // 意图已无人能兑现,不等 TTL。失败不阻断 rm 本身(工程已删)。
      if (this.onRoomRemoved) {
        try {
          await this.onRoomRemoved(roomId);
        } catch (err) {
          logger.warn(`room-death purge failed (entries expire via TTL): ${errorMessage(err)}`);
        }
      }
      await reply(t("pmctl.rm.done", { name: projectLabelOf(entry), workdir: entry.workdir }));
      // Unfile from the space first — once the bot leaves, it can no longer
      // clear the space-side child state (ghost entry). Best-effort: the
      // removal proceeds even if the unlink fails.
      const spaceRoomId = this.activeSpaceRoomId();
      if (spaceRoomId) {
        try {
          await roomOps.removeRoomFromSpace(spaceRoomId, roomId);
        } catch (err) {
          await reply(t("pmctl.rm.unlinkFailed", { message: errorMessage(err) }));
        }
      }
      try {
        await roomOps.leaveRoom(roomId, t("pmctl.leaveReason"));
      } catch (err) {
        await reply(t("pmctl.rm.leaveFailed", { message: errorMessage(err) }));
      }
      return;
    }
    // First send: arm the confirmation only, never delete.
    this.pendingRm.set(call.chatId, { roomId, ts: Date.now() });
    await reply(t("pmctl.rm.confirm", { name: projectLabelOf(entry) }));
  }

  /**
   * `/pmctl bind <chatId|#alias> <path>` — give a room the bridge did not create
   * its own pi instance, rooted at <path> (docs/specs/path-guard.md). The
   * address accepts what an operator can copy out of a client, including an
   * alias; what gets stored is always the room id, because that is the key every
   * incoming event carries.
   */
  private async bind(rest: string, reply: Reply, roomOps: RoomOps): Promise<void> {
    const [target, workdirArg] = splitFirst(rest);
    if (!target || !workdirArg) {
      await reply(t("pmctl.bind.usage"));
      return;
    }
    const roomId = await this.resolveTargetRoom(target, roomOps, reply);
    if (!roomId) return;

    const workdir = this.resolveProjectPath(workdirArg);
    if (workdir === null) {
      await reply(t("pmctl.pathEscape", { path: workdirArg }));
      return;
    }
    const problem = this.guardPathProblem(workdir);
    if (problem) {
      await reply(problem);
      return;
    }
    // One directory, one guarded room. Ordinary (unguarded) bindings may share
    // a checkout — that is what /pmctl wt and sibling rooms are for — but a
    // guard whose root is also somebody else's working directory confines
    // nothing, so it is refused instead.
    const bindings = this.opts.projectManager.listProjects();
    const existing = bindings.find(([id]) => id === roomId)?.[1];
    const clash = bindings.find(([id, p]) => id !== roomId && sameWorkdir(p.workdir, workdir))?.[1];
    // A room that is already guarded keeps its guard: re-binding it elsewhere
    // must not smuggle the guard root onto a directory that was never checked.
    if (clash?.guard || existing?.guard) {
      await reply(t("pmctl.bind.guarded", { name: clash ? projectLabelOf(clash) : "", workdir }));
      return;
    }

    const label = path.basename(workdir.replace(/[/\\]+$/, "")) || roomId;
    // The label becomes the operator's only handle for rm/guard/mv; validate it
    // like /pmctl new and /pmctl rename (a whitespace/duplicate basename would
    // make `findProject` resolve the wrong room).
    const existingLabel = existing ? projectLabelOf(existing) : undefined;
    const labelError = validateProjectLabel(
      label,
      this.currentLabels().filter((candidate) => candidate !== existingLabel)
    );
    if (labelError) {
      await reply(labelError);
      return;
    }
    if (existing) {
      await this.opts.projectManager.updateProjectWorkdir(roomId, workdir);
    } else {
      this.opts.projectManager.registerProject(roomId, workdir, label);
    }
    const nowGuarded = this.opts.projectManager.listProjects().find(([id]) => id === roomId)?.[1]?.guard;
    // Say what the room actually got. In single-project mode an unguarded
    // binding changes a working directory and nothing else — no process of its
    // own — and promising one here is how an operator ends up believing a room
    // is confined when it is only relocated.
    const guardText = nowGuarded
      ? t("pmctl.bind.guardOn")
      : this.opts.projectManager.isMultiProject
        ? t("pmctl.bind.guardOff")
        : t("pmctl.bind.sharedInstance");
    await reply(
      t(existing ? "pmctl.bind.moved" : "pmctl.bind.done", {
        roomId,
        workdir,
        guard: guardText
      })
    );
  }

  /** `/pmctl unbind <chatId|#alias>` — release a room's own instance. The
   *  directory survives: unbinding is about the binding, never about files. */
  private async unbind(rest: string, reply: Reply, roomOps: RoomOps): Promise<void> {
    const [target] = splitFirst(rest);
    if (!target) {
      await reply(t("pmctl.unbind.usage"));
      return;
    }
    const resolved = await this.resolveTargetRoom(target, roomOps, reply);
    if (!resolved) return;
    const found = this.findProject(resolved);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId, entry] = found;
    // A guard is a promise about where a session may reach. Unbinding deletes the
    // binding the promise is written on, so it must be a second, deliberate
    // step: one mistyped room address should not be able to take the fence away
    // from a session that is running right now.
    if (entry.guard) {
      await reply(t("pmctl.unbind.guarded", { name: projectLabelOf(entry), room: roomId }));
      return;
    }
    await this.opts.projectManager.removeProject(roomId);
    await reply(t("pmctl.unbind.done", { name: projectLabelOf(entry), workdir: entry.workdir }));
  }

  /** `/pmctl guard <chatId|#alias> <on|off>` — the guard switch on a binding.
   *  Off is always allowed; on requires the directory rules, because a guard
   *  rooted at a directory that contains the bridge, the home folder or a
   *  credential store is a guard with the door wired open. */
  private async guard(rest: string, reply: Reply, roomOps: RoomOps): Promise<void> {
    const [target, state] = splitFirst(rest);
    if (!target || (state !== "on" && state !== "off")) {
      await reply(t("pmctl.guard.usage"));
      return;
    }
    // The guard is declared POSIX-only. Its rules are POSIX path rules — the
    // read-only set is /usr, /etc, /bin; the walk follows POSIX symlinks; the
    // child is given a POSIX-looking $HOME — and on Windows those do not
    // describe the filesystem pi runs on, so arming it there would report
    // protection that is not there. Off always works, including to clean up a
    // binding made on another machine.
    if (state === "on" && (this.opts.platform ?? process.platform) === "win32") {
      await reply(t("pmctl.guard.win32"));
      return;
    }
    // Same address space as bind: Element copies a `#alias:server`, and a room
    // can only be guarded by naming it the way the client names it.
    const resolved = await this.resolveTargetRoom(target, roomOps, reply);
    if (!resolved) return;
    const found = this.findProject(resolved);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId, entry] = found;
    if (state === "on") {
      const problem = this.guardPathProblem(entry.workdir);
      if (problem) {
        await reply(problem);
        return;
      }
      const clash = this.opts.projectManager
        .listProjects()
        .find(([id, p]) => id !== roomId && p.guard && sameWorkdir(p.workdir, entry.workdir));
      if (clash) {
        await reply(t("pmctl.bind.guarded", { name: projectLabelOf(clash[1]), workdir: entry.workdir }));
        return;
      }
      const nested = this.nestedGuardProblem(roomId, entry.workdir);
      if (nested) {
        await reply(nested);
        return;
      }
    }
    await this.opts.projectManager.setProjectGuard(roomId, state === "on");
    // Arming a guard also gives it instructions of its own. pi reads context files
    // from the working directory *and its parents* without requiring project
    // trust, so a guard at /srv/guard/room inherits /srv/AGENTS.md, /AGENTS.md —
    // whoever's machine that is. Writing a starting file is what makes the
    // instructions in a shared channel's session ones you chose. Never
    // overwriting: an existing AGENTS.md is someone's decision.
    const instructions = state === "on" ? armGuardInstructions(entry.workdir) : "kept";
    await reply(
      t(state === "on" ? "pmctl.guard.on" : "pmctl.guard.off", {
        name: projectLabelOf(entry),
        workdir: entry.workdir,
        instructions
      })
    );
  }

  /** `/pmctl resume <name|roomId>` — clear a room's suspension (issue #388).
   *  Purely the state marker: a suspended room without a process already
   *  behaves like "not started" (the next message lazily spawns it); resume
   *  exists so /pmctl list stops showing ⏸️ suspended without needing a
   *  message in the room. Idempotent — resuming a room that is not suspended
   *  just confirms it. */
  private async resume(rest: string, reply: Reply): Promise<void> {
    const target = rest.trim();
    if (!target) {
      await reply(t("pmctl.suspend.usage", { op: "resume" }));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId] = found;
    await this.opts.projectManager.resumeProject(roomId);
    await reply(t("pmctl.resume.ok", { name: projectLabelOf(found[1]) }));
  }

  /** `/pmctl suspend <name|roomId>` — stop a project's process and drop it
   *  from the in-memory map, keeping the binding and the bot in the room
   *  (issue #388, manual suspend; the auto-suspend config lands in a separate
   *  PR). Refuses while a turn is in flight or messages are queued — a
   *  running answer must not be killed silently; the operator can /stop it
   *  first if that is what they want. */
  private async suspend(rest: string, reply: Reply): Promise<void> {
    const target = rest.trim();
    if (!target) {
      await reply(t("pmctl.suspend.usage", { op: "suspend" }));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId] = found;
    // Review blocking item 2 (issue #388): the busy check and the stop must be
    // atomic — with a separate isRoomBusy() + suspendProject() pair, a message
    // slipping between them starts a turn the stop then kills. The manager's
    // suspendProjectIfIdle() takes the suspension lock first and reads the
    // state inside it, so no turn can start in the check→stop window.
    const outcome = await this.opts.projectManager.suspendProjectIfIdle(roomId);
    if (outcome === "busy") {
      await reply(t("pmctl.suspend.busy", { name: projectLabelOf(found[1]) }));
      return;
    }
    await reply(t("pmctl.suspend.ok", { name: projectLabelOf(found[1]), workdir: found[1].workdir }));
  }

  /** Room id for a `#alias:server` / `!id:server` / project-label argument, or
   *  null after replying. An alias that cannot be resolved is reported, never
   *  stored: a binding keyed by an alias matches no incoming event, which is the
   *  same silent-injury bug /enable has today with aliases. */
  private async resolveTargetRoom(target: string, roomOps: RoomOps, reply: Reply): Promise<string | null> {
    const found = this.findProject(target);
    if (found) return found[0];
    if (target.startsWith("!") || target.startsWith("#")) {
      const resolved = roomOps.resolveRoomId ? await roomOps.resolveRoomId(target) : target.startsWith("!") ? target : null;
      if (!resolved) {
        await reply(t("pmctl.bind.unknownRoom", { target }));
        return null;
      }
      return resolved;
    }
    await reply(t("pmctl.bind.unknownRoom", { target }));
    return null;
  }

  /** Rules a directory must satisfy to be a guard root. Deliberately stricter
   *  than resolveProjectPath: a guard whose root is an ancestor of the bridge is
   *  the bridge guarded inside itself, and one over ~/.ssh or ~/.pi would protect
   *  nothing worth naming. */
  private guardPathProblem(workdir: string): string | null {
    const home = os.homedir();
    const bridgeRoot = path.resolve(this.opts.store.get().workdir ?? process.cwd());
    // Danger first, existence last: a root that would put the bridge inside itself or the
    // credential folders is refused whether or not it happens to exist, so the
    // answer never depends on what is on disk at the moment of typing.
    if (!path.isAbsolute(workdir)) return t("pmctl.bind.notAbsolute", { path: workdir });
    if (workdir === path.parse(workdir).root) return t("pmctl.bind.tooBroad", { path: workdir });
    if (path.resolve(workdir) === path.resolve(home)) return t("pmctl.bind.tooBroad", { path: workdir });
    for (const [sensitive, key] of [
      [path.join(home, ".ssh"), "ssh"],
      [path.join(home, ".pi"), "pi"]
    ] as const) {
      if (inside(workdir, sensitive) || inside(sensitive, workdir)) {
        return t("pmctl.bind.credentials", { path: workdir, what: key });
      }
    }
    // A root that *contains* the bridge's own directory lets the guarded session
    // edit the bridge, its config and its access token. The opposite direction —
    // a guard inside the bridge's tree — is fine and is where guards usually live.
    if (inside(bridgeRoot, workdir)) return t("pmctl.bind.containsBridge", { path: workdir, bridge: bridgeRoot });
    // The bridge's own config, state and credential directories, and pi's agent
    // directory: a guard rooted there is enforced from inside the area it
    // confines, and the session can rewrite the rules it is judged by.
    const layout = runtimeLayout();
    for (const own of [layout.configDir, layout.stateDir, layout.dataDir, piAgentDir()]) {
      if (inside(workdir, own) || inside(own, workdir)) {
        return t("pmctl.bind.bridgeState", { path: workdir });
      }
    }
    if (!existsSync(workdir)) return t("pmctl.bind.missing", { path: workdir });
    // A root that is a link is a directory two callers disagree about: the guard
    // decides with the path it was handed, the kernel walks somewhere else, and
    // two rooms can share one real directory behind two different spellings.
    const real = realpathSync(workdir);
    if (real !== path.resolve(workdir)) {
      return t("pmctl.bind.symlink", { path: workdir, real });
    }
    if (!fs.statSync(real).isDirectory()) return t("pmctl.bind.notDirectory", { path: workdir });
    return null;
  }

  /** One guarded directory, one room — including the nesting the exact-equality
   *  check cannot see. `/srv/guard` guarded and `/srv/guard/room` guarded is one
   *  area with two fences: the outer session writes the inner one's root, its
   *  AGENTS.md, anything. */
  private nestedGuardProblem(roomId: string, workdir: string): string | null {
    for (const [id, entry] of this.opts.projectManager.listProjects()) {
      if (id === roomId || !entry.guard) continue;
      if (inside(workdir, entry.workdir) || inside(entry.workdir, workdir)) {
        return t("pmctl.bind.nested", { workdir, name: projectLabelOf(entry) });
      }
    }
    return null;
  }

  private async mv(rest: string, reply: Reply): Promise<void> {
    const [target, newWorkdir] = splitFirst(rest);
    if (!target || !newWorkdir) {
      await reply(t("pmctl.mv.usage"));
      return;
    }
    const resolvedWorkdir = this.resolveProjectPath(newWorkdir);
    if (resolvedWorkdir === null) {
      await reply(t("pmctl.pathEscape", { path: newWorkdir }));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId, entry] = found;
    // A guarded binding carries a promise about its directory, so moving it is
    // the place the rules have to be re-checked: `bind` refusing /srv and `mv`
    // accepting it a minute later is a rule with a door in it.
    if (entry.guard) {
      const problem = this.guardPathProblem(resolvedWorkdir);
      if (problem) {
        await reply(problem);
        return;
      }
      const clash = this.opts.projectManager
        .listProjects()
        .find(([id, p]) => id !== roomId && p.guard && sameWorkdir(p.workdir, resolvedWorkdir));
      if (clash) {
        await reply(t("pmctl.bind.guarded", { name: projectLabelOf(clash[1]), workdir: resolvedWorkdir }));
        return;
      }
      const nested = this.nestedGuardProblem(roomId, resolvedWorkdir);
      if (nested) {
        await reply(nested);
        return;
      }
    }
    // win32-only: hostability + duplicate check against OTHER projects (the
    // project's own current workdir is not a clash) — issue #190.
    const pathError = this.win32WorkdirError(resolvedWorkdir, roomId);
    if (pathError) {
      await reply(pathError);
      return;
    }
    await this.opts.projectManager.updateProjectWorkdir(roomId, resolvedWorkdir);
    // 会话目录跟随绑定事件决策(spec #299 票01),与 spawn 同一解析源。
    const sessionDirName = path.basename(this.opts.projectManager.sessionDirFor(roomId));
    // 票03(spec #299 评审整改):换目录 = git 事实可能变化,元数据重新探测
    // 落盘,避免 gitUrl 陈旧误导认领方。best-effort:失败不影响 mv 本身。
    if (this.opts.roomOps?.setProjectMeta) {
      try {
        const git = (await (this.opts.probeGit ?? probeProjectGit)(resolvedWorkdir)) ?? {};
        const existing = (await this.opts.roomOps.getProjectMeta?.(roomId)) ?? null;
        await this.opts.roomOps.setProjectMeta(roomId, { name: existing?.name ?? projectLabelOf(entry), ...git });
      } catch (err) {
        logger.warn(`[pmctl] project room meta refresh failed (${roomId}): ${errorMessage(err)}`);
      }
    }
    await reply(t("pmctl.mv.done", { name: projectLabelOf(entry), workdir: resolvedWorkdir, sessionDir: sessionDirName }));
  }

  // ---- 票04(spec #299):客座认领流 -----------------------------------------

  /** /pmctl claim — 认领确认卡的指令面:空参列清单,`reject <n>` 拒绝,
   *  `<n> [子目录]` 确认(clone 落地 → guest 绑定 → 双向 bot 登记 → 上岗通报)。 */
  private async claim(rest: string, reply: Reply, roomOps: RoomOps): Promise<void> {
    // 认领簿记域入口(#352):读写纪律(并发重读/上限/身份过滤)内化在
    // ClaimLedger,collab 落盘形状不变。
    const ledger = new ClaimLedger(this.opts.store);
    const claims = ledger.claims();
    const [first, second] = splitFirst(rest);
    if (!first) {
      if (claims.length === 0) {
        await reply(t("collab.claim.none"));
        return;
      }
      const lines = claims.map((c, i) => {
        // 清单目录与落地同源:effectiveWorkdir = resolveProjectPath 的根。
        const dir = path.join(effectiveWorkdir(this.opts.store.get()), repoNameFromUrl(c.url));
        return t("collab.claim.listItem", { index: i + 1, room: c.roomId, name: c.projectName, url: c.url, dir });
      });
      await reply(t("collab.claim.listHeader", { count: claims.length }) + "\n" + lines.join("\n"));
      return;
    }
    if (first.toLowerCase() === "reject") {
      const n = Number.parseInt(second, 10);
      if (!Number.isInteger(n) || n < 1 || n > claims.length) {
        await reply(t("collab.claim.indexOOB", { max: claims.length }));
        return;
      }
      // 拒绝:按对象身份过滤(票04 评审整改)+ 拒绝键带 URL(任务3 场景
      // 测试:同房同 URL 不再发卡,URL 后补/变更后允许重新发卡)—— 纪律
      // 内化在 ledger(#352),此处单次写。
      const gone = ledger.rejectClaimAt(n);
      if (!gone) {
        await reply(t("collab.claim.indexOOB", { max: claims.length }));
        return;
      }
      await reply(t("collab.claim.rejected", { room: gone.roomId }));
      return;
    }
    const n = Number.parseInt(first, 10);
    if (!Number.isInteger(n) || n < 1 || n > claims.length) {
      await reply(t("collab.claim.indexOOB", { max: claims.length }));
      return;
    }
    const pending = claims[n - 1]!;
    const dirName = second.trim() || repoNameFromUrl(pending.url);
    const resolvedWorkdir = this.resolveProjectPath(dirName);
    if (resolvedWorkdir === null) {
      await reply(t("pmctl.pathEscape", { path: dirName }));
      return;
    }
    const cloneRepo = this.opts.cloneRepo ?? cloneRepository;
    try {
      // 目录已存在:remote 吻合 → 直接绑已有克隆(不重复 clone);否则追问换目录。
      let existed = false;
      if (existsSync(resolvedWorkdir)) {
        const remote = (await probeProjectGit(resolvedWorkdir))?.gitUrl;
        if (remote && sameRemoteUrl(remote, pending.url)) {
          existed = true;
        } else {
          await reply(t("collab.claim.occupied", { dir: resolvedWorkdir, index: n }));
          return;
        }
      } else {
        // clone 失败:邀请保留在簿记里,可换目录或修网后重试(错误归因到
        // clone,评审整改 —— probe/绑定错误不再误标为 clone 失败)。
        try {
          await cloneRepo(pending.url, resolvedWorkdir);
        } catch (err) {
          await reply(t("collab.claim.cloneFailed", { message: errorMessage(err) }));
          return;
        }
      }
      // 标签校验回落(任务2 审计整改):meta.name 不合格(超长/撞名/坏字符)
      // 时回落仓库名,不放弃认领。
      const labelError = validateProjectLabel(pending.projectName, this.currentLabels());
      const bindName = labelError ? repoNameFromUrl(pending.url) : pending.projectName;
      // win32 守卫(任务2 审计整改):与 new/mv 同口径 —— NTFS 大小写撞名
      // 会让两个项目共用同一真实目录,会话互踩。
      const pathError = this.win32WorkdirError(resolvedWorkdir);
      if (pathError) {
        await reply(pathError);
        return;
      }
      // A claim must not overwrite an existing binding: registerProject would
      // replace workdir/sessionDir/guard/presets and leave the old process
      // running in the old cwd. Refuse and let the owner unbind first.
      const bound = this.opts.projectManager.listProjects().find(([id]) => id === pending.roomId)?.[1];
      if (bound) {
        await reply(t("collab.claim.alreadyBound", { name: projectLabelOf(bound) }));
        return;
      }
      // guest 绑定:mode=guest 持久化(spec #299 决定2);会话目录按绑定事件解析(票01)。
      this.opts.projectManager.registerProject(pending.roomId, resolvedWorkdir, bindName, "guest");
      // 认领流闭环(任务2 审计整改):guest 房默认 mentions 频道 —— 不 enable
      // 则群聊消息过不了授权门,@点名也是哑的(真机 lab 复现)。
      if (this.opts.auth) {
        this.opts.auth.enableChannel(pending.roomId, "mentions");
        this.opts.store.update({ auth: this.opts.auth.exportConfig() });
      }
      // 从待认领簿记移除(并发重读内化在 ledger,#352)。
      ledger.removeClaimForRoom(pending.roomId);
      // 双向 bot 登记:guest 写自己的 MXID 进房间登记簿 —— owner 侧的
      // botFilter/信箱由此识别"谁是 bot"。失败不致命:只影响对端识别,本侧无碍。
      try {
        const me = roomOps.getBotUserId();
        if (me) await roomOps.registerRoomBot?.(pending.roomId, me);
      } catch (err) {
        logger.warn(`[pmctl] guest bot self-registration failed (${pending.roomId}): ${errorMessage(err)}`);
      }
      // 上岗通报:发进项目房,让房主可感知客座就绪。失败仅附注,不回滚绑定。
      let onboardNote = "";
      if (this.opts.notifyRoom) {
        try {
          await this.opts.notifyRoom(
            pending.roomId,
            t("collab.claim.onboarded", { dir: resolvedWorkdir, name: bindName })
          );
        } catch (err) {
          onboardNote = t("collab.claim.onboardFailed", { message: errorMessage(err) });
        }
      }
      await reply(
        t(existed ? "collab.claim.okExisting" : "collab.claim.ok", {
          room: pending.roomId,
          dir: resolvedWorkdir,
          name: bindName,
        }) + onboardNote
      );
    } catch (err) {
      // probe/绑定等非 clone 环节失败:邀请保留,可重试(与 clone 失败分开归因)。
      await reply(t("collab.claim.failed", { message: errorMessage(err) }));
    }
  }

  // ---- 票09(spec #299):拉客 + worktree 建房 -------------------------------

  /** /pmctl share <project> <botMxid> — 把对端 bot 拉进指定项目房;对端
   *  接受邀请后走它自己部署的认领流上岗(确认卡在它的管理房)。 */
  private async share(rest: string, reply: Reply, roomOps: RoomOps): Promise<void> {
    const [target, mxid] = splitFirst(rest);
    // mxid 形状校验(票09 评审整改):@前缀 + 恰一个冒号,防把真人或语法
    // 垃圾当 bot 邀进房;真正的存在性仍由 homeserver 回执兜底。
    if (!target || !mxid || !/^@[^:\s]+:[^:\s]+$/.test(mxid)) {
      await reply(t("pmctl.share.usage"));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId] = found;
    try {
      await roomOps.inviteUser(roomId, mxid);
    } catch (err) {
      await reply(t("pmctl.share.failed", { mxid, message: errorMessage(err) }));
      return;
    }
    await reply(t("pmctl.share.ok", { mxid, room: roomId }));
  }

  /** /pmctl wt <project> <branch> — 从项目仓库现开 git worktree(分支级
   *  隔离并行会话的工作区),落地项目根 `<名>-<分支>` 后走 /pmctl new 的
   *  既有建房全流程(建房→元数据→登记→急启动→欢迎卡)。 */
  private async wt(rest: string, call: PmctlCall, reply: Reply, roomOps: RoomOps): Promise<void> {
    const [target, branch] = splitFirst(rest);
    if (!target || !branch || branch.startsWith("-")) {
      await reply(t("pmctl.wt.usage"));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [, source] = found;
    const name = `${projectLabelOf(source)}-${branch}`;
    const dest = this.resolveProjectPath(name);
    if (dest === null) {
      await reply(t("pmctl.pathEscape", { path: name }));
      return;
    }
    if (existsSync(dest)) {
      await reply(t("pmctl.wt.exists", { dir: dest }));
      return;
    }
    // 前置校验(票09 评审整改):标签与 win32 宿主性在 worktree 落盘**之前**
    // 判定 —— 否则 newProject 后段拒绝时留下无主 worktree 目录(半途状态)。
    const labelError = validateProjectLabel(name, this.currentLabels());
    if (labelError) {
      await reply(`❌ ${labelError}`);
      return;
    }
    const pathError = this.win32WorkdirError(dest);
    if (pathError) {
      await reply(pathError);
      return;
    }
    try {
      await (this.opts.worktreeAdd ?? gitWorktreeAdd)(source.workdir, dest, branch);
    } catch (err) {
      await reply(t("pmctl.wt.fail", { message: errorMessage(err) }));
      return;
    }
    // 复用 newProject 的建房全流程:显式路径落榜,分支名作项目名的一部分。
    await this.newProject(`${name} ${dest}`, call, reply, roomOps);
  }

  private async rename(rest: string, reply: Reply, roomOps: RoomOps): Promise<void> {
    const [target, newName] = splitFirst(rest);
    if (!target || !newName) {
      await reply(t("pmctl.rename.usage"));
      return;
    }
    const found = this.findProject(target);
    if (!found) {
      await reply(t("pmctl.notFound", { target }));
      return;
    }
    const [roomId] = found;
    // The new name becomes the log label — same rules as `new`, but colliding
    // with the renamed project's own current label is a rename to the same
    // name (or a case variant), not a collision.
    const existing = this.opts.projectManager
      .listProjects()
      .filter(([id]) => id !== roomId)
      .map(([, p]) => projectLabelOf(p));
    const labelError = validateProjectLabel(newName, existing);
    if (labelError) {
      await reply(`❌ ${labelError}`);
      return;
    }
    // 头像重选基线:改名前的去重选图(新旧同图则免一次无谓上传)。
    const oldPoolFile = poolFilesForProjects(this.opts.store.get()).get(roomId);
    this.opts.projectManager.renameProject(roomId, newName);
    const renamed = t("pmctl.rename.ok", { name: newName });
    // 头像跟随(v5):自定义头像房按期望状态维护;图池房按新名重选(同空间
    // 去重)。失败附注到回复但不阻塞改名 —— 纯外观问题,下次改名或重启自愈可再刷。
    let avatarNote = "";
    try {
      const cfgNow = this.opts.store.get();
      const customPath = projectAvatarPath(cfgNow.projects?.[roomId]);
      if (customPath) {
        await applyRoomCustomAvatar(roomOps, this.opts.store, roomId, customPath);
      } else {
        const newFile = poolFilesForProjects(cfgNow).get(roomId) ?? pickPoolAvatarFile(newName, "room");
        if (newFile !== oldPoolFile) {
          await ensureRoomAvatar(roomOps, roomId, newFile, { rebrand: true });
        }
      }
    } catch (err) {
      avatarNote = t("pmctl.rename.avatarFailed", { message: errorMessage(err) });
      logger.warn(`[identity] /pmctl rename avatar re-pick failed (${roomId}): ${errorMessage(err)}`);
    }
    // 票03(spec #299):元数据里的项目名跟随改名(best-effort —— 读不到旧
    // 元数据或写失败都不致命,元数据本就可后补)。
    if (roomOps.getProjectMeta && roomOps.setProjectMeta) {
      try {
        const meta = await roomOps.getProjectMeta(roomId);
        if (meta && meta.name !== newName) {
          await roomOps.setProjectMeta(roomId, { ...meta, name: newName });
        }
      } catch (err) {
        logger.warn(`[pmctl] project room meta rename sync failed (${roomId}): ${errorMessage(err)}`);
      }
    }
    // The project mapping is already renamed; surface room-rename failures
    // instead of swallowing them.
    try {
      await roomOps.setRoomName(roomId, newName);
      await reply(`${renamed}${avatarNote}`);
    } catch (err) {
      await reply(`${renamed}${avatarNote}${t("pmctl.rename.roomFailed", { message: errorMessage(err) })}`);
    }
  }
}

/**
 * Drop a starting `AGENTS.md` into a directory being armed as a guard.
 *
 * Returns the word the reply reports: "written", "kept" (a file already stands
 * there, or this is a disarm), or "unwritable" when the directory refuses it —
 * worth saying out loud, because a guard whose instructions come from a parent
 * directory is sharing behaviour with whatever owns that parent.
 */
function armGuardInstructions(workdir: string): "written" | "kept" | "unwritable" {
  const target = path.join(workdir, "AGENTS.md");
  if (fs.existsSync(target)) return "kept";
  try {
    fs.writeFileSync(
      target,
      [
        "# Instructions for this workspace",
        "",
        "This directory is a guarded workspace: an assistant works in it on behalf of",
        "people in a chat room, from a process that is confined to it.",
        "",
        "Write the instructions for that room here. Anything in a parent directory",
        "would apply to every project on this machine, and this file applies here only.",
        ""
      ].join("\n"),
      "utf8"
    );
    return "written";
  } catch {
    return "unwritable";
  }
}
