/**
 * Slash command map — turns `/command args` messages from messengers into RPC calls.
 *
 * Layer ordering (matches previous extension behaviour, minus the conflicts):
 *  1. The auth pipeline handles challenge codes and admin commands
 *     (handleAdminCommand: /trusted, /revoke, /channels, /enable, /disable,
 *     /toggletools) in the router pipeline before this module
 *  2. /pmctl-family commands are dispatched by PmctlController in the router
 *     pipeline before this module
 *  3. Builtin pi commands that have a dedicated RPC command are mapped here
 *  4. Everything else starting with "/" is forwarded via prompt: extension commands,
 *     skill commands (/skill:name) and prompt templates (/template) are expanded by pi itself
 *  5. Unknown commands get a helpful error listing what is available
 *  /help is unified HERE (pi commands + bridge admin commands) — the single
 *  help surface; ChallengeAuth no longer has its own help text.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import type { RpcClient } from "@earendil-works/pi-coding-agent";
import { AUDIT_EVENTS } from "../audit/audit-log.js";
import { adminCommandHelpText } from "../auth/admin-commands.js";
import { BANG_COMMAND } from "../command-registry.js";
import { BASH_OUTPUT_LIMIT_DEFAULT, parseModelRef, runtimeLayout } from "../config.js";
import { errorMessage } from "../errors.js";
import { truncateLine } from "../formatting.js";
import { type MessageKey, t } from "../i18n/index.js";
import { logger } from "../logger.js";
import { redactMcpSecrets, scanMcpAddArgv } from "../mcp/argv-safety.js";
import {
  addServer,
  listServers,
  logoutServer,
  type McpCliDeps,
  type McpOutcome,
  removeServer,
} from "../mcp/mcp-cli.js";
import {
  formatMcpStatusCard,
  type McpListPayload,
  tokenizeChatArgs,
} from "../mcp/mcp-formatters.js";
import { McpLoginFlow } from "../mcp/mcp-login-flow.js";
import { formatReminderTime, parseReminderTime } from "../reminders/reminder-parse.js";
import { MAX_REMINDERS_PER_ROOM, type ReminderEntry } from "../reminders/reminder-store.js";
import type { BoundScheduleCommands } from "../schedule/schedule-commands.js";
import { describeSchedule, formatWhen } from "../schedule/schedule-rule.js";
import type { ScheduledTask } from "../schedule/task-store.js";
import type { UpdateCommandIO } from "../update/updater.js";
import { unquotedWin32DrivePath } from "../win32-path.js";
import { findModelMatch, sameModel } from "./model-switch.js";
import type { BashResultView, PiRpc, UpstreamQueues } from "./pi-rpc.js";
import { BashTimeoutError, UPSTREAM_ALREADY_COMPACTED, upstreamClearQueueSend } from "./pi-rpc.js";
import { RecapBusyError, RecapEmptyError } from "./recap.js";
import { type CommandVerdict, REFUSED } from "./stage-verdict.js";

/** Mirror of the upstream steering/followUp queues (router's queue_update view). */
export interface QueueSnapshot {
  steering: string[];
  followUp: string[];
}

// ── /mcp 指令族(spec #246):MCP 服务器管理 ────────────────────────────
//
// 编排槽(照 ctx.reminders 的「router 按消息预绑定」口径):命令层不接触
// pi CLI 的执行细节 —— 四条短命令与登录单飞编排器都在槽里,测试喂假件。
// 槽未装配(deps.mcp 缺)→ 命令回复「未启用」,绝不落回 pi。
export interface McpOrchestration {
  /** `pi mcp list --json`:成败按 JSON 内容判定(退出码不可信,spec #246)。 */
  list(): Promise<McpOutcome<McpListPayload>>;
  /** `pi mcp add ...`:命令层分词后的 argv 原样透传,校验归 pi。 */
  add(argv: readonly string[]): Promise<McpOutcome<string>>;
  /** `pi mcp remove <名>`。 */
  remove(name: string): Promise<McpOutcome<string>>;
  /** `pi mcp logout <名>`。 */
  logout(name: string): Promise<McpOutcome<string>>;
  /** 登录单飞编排器(状态机与代次栅栏在 McpLoginFlow 内)。 */
  login: McpLoginFlow;
  /** 已配置服务器的密钥值清单(读 pi 的 mcp.json:env/headers 的值、键名含
   *  secret/token/credential/password 的字符串值)。/mcp 全家回执过它脱敏
   *  —— list 状态卡的传输行与服务器错误详情会原样回显配置内容(E2E 实测
   *  泄漏,工单 sec-mcp-secret-redaction 追加)。Absence = 无名单可遮(测试
   *  场景按需装配;生产装配恒有)。 */
  configuredSecrets?(): Promise<string[]>;
}

/** mcp.json 里算密钥的键名口径(值整体入名单)。 */
const MCP_SECRET_KEY_RE = /secret|token|credential|password/i;
/** 名单最小长度:更短的值误伤面大(遮坏正常文案),不入名单。 */
const MCP_SECRET_MIN_LEN = 8;

/** 读 pi 的 mcp.json 候选文件,提取密钥类值。fail-soft:文件不存在/坏 JSON
 *  返回空数组 —— 脱敏是回执前的补充防线,不得让它打断命令本身。 */
export function readMcpConfigSecrets(configPaths: readonly string[]): string[] {
  const secrets = new Set<string>();
  for (const configPath of configPaths) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(configPath, "utf-8"));
    } catch {
      continue;
    }
    collectMcpSecretValues(parsed, secrets, 0);
  }
  return [...secrets].filter((value) => value.length >= MCP_SECRET_MIN_LEN);
}

function collectMcpSecretValues(node: unknown, out: Set<string>, depth: number): void {
  if (depth > 6 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectMcpSecretValues(item, out, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    if (typeof value === "string") {
      if (/^(env|headers)$/i.test(key)) {
        // env/headers 子树是 K=V 结构:值全收(服务器启动参数常带密钥)。
        collectAllStringValues(value, out, 0);
        continue;
      }
      if (MCP_SECRET_KEY_RE.test(key) && value.length >= MCP_SECRET_MIN_LEN) out.add(value);
    }
    collectMcpSecretValues(value, out, depth + 1);
  }
}

function collectAllStringValues(node: unknown, out: Set<string>, depth: number): void {
  if (depth > 4 || node === null || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) collectAllStringValues(item, out, depth + 1);
    return;
  }
  for (const value of Object.values(node as Record<string, unknown>)) {
    if (typeof value === "string") {
      if (value.length >= MCP_SECRET_MIN_LEN) out.add(value);
    } else {
      collectAllStringValues(value, out, depth + 1);
    }
  }
}

/** 真实装配:pi CLI 执行缝(缺省 = node + 解析出的 cli.js)+ 登录编排器。
 *  deps 原样透传给执行缝与编排器(测试可注入 spawn/runLogin 假件)。 */
export function createMcpOrchestration(deps: McpCliDeps = {}): McpOrchestration {
  return {
    list: () => listServers(deps),
    add: (argv) => addServer(argv, deps),
    remove: (name) => removeServer(name, deps),
    logout: (name) => logoutServer(name, deps),
    login: new McpLoginFlow(deps),
    configuredSecrets: async () =>
      readMcpConfigSecrets(deps.mcpConfigPaths ?? [path.join(runtimeLayout().piHome, "agent", "mcp.json")]),
  };
}

/** 命令层看到的编排槽 = 编排能力 + router 按本消息预绑定的守卫判定。 */
export interface McpCommandContext extends McpOrchestration {
  /** adminRoom 守卫(router 按消息预绑定,命令层不接触 chatId/userId):
   *  管理员 + (多工程:管理房间 | 单工程:私聊)—— /login 族同口径。 */
  adminAllowed: boolean;
}


export interface SlashCommandContext {
  rpc: PiRpc;
  /** Send a reply back to the originating chat */
  reply: (text: string) => Promise<void>;
  /** Called right before a prompt is handed to pi — the point the shared
   *  default instance starts serving this room. The router binds it to the
   *  serving-room marker; absent in tests that do not care. (Review #387,
   *  round 7: `delivers` missed `/queue`, `/interrupt` and the unhandled-slash
   *  fallthrough, which all start turns from the command plane.) */
  onTurnStarted?: () => void;
  /** Live queue snapshot maintained by the router (queue_update mirror).
   *  Absent/undefined entries mean "no queue seen yet" = empty. */
  queueView?: () => QueueSnapshot | undefined;
  /** 清队成功后把镜像钉成权威空(issue #115 阶段1):/stop //interrupt 自己
   *  清掉的队列若只等上游 queue_update 推送归零,推送与重启生命周期之间的
   *  竞态会让「自己清的」误触发队列丢失回执。Absence = 不钉(测试场景)。 */
  setQueueMirror?: (snapshot: QueueSnapshot) => void;
  /** 审计缝(issue #124):命令层只按真实语义上报「发生了什么」(如 /stop
   *  实际清掉几条),落账仍在 router。Absence = 不上报(测试场景)。 */
  audit?: (event: string, detail?: string) => void;
  /** 交接卡(issue #122):/recap 显式生成;/new //clear 前的自动出卡
   *  (recap.onNew 开 + 轮数达标才动)。卡片投递(含多工程管理房抄送)在
   *  router 侧;这里只见类型化错误(忙/空)与重置记账的钩子。Absence =
   *  能力未装配,不吞命令(落回 pi,未知命令得到正常报错)。 */
  recap?: {
    run: () => Promise<void>;
    beforeNew: () => Promise<void>;
    onSwitched: () => void;
  };
  /** Every rpc of this instance (default + started project rpcs) — enables
   *  `/reload all` (issue #55). Absent = /reload stays single-process. */
  allRpcs?: () => PiRpc[];
  /** /update 热更新(桥自更新 spec §4):本消息是否管理房语境 —— router 按
   *  login 先例计算(multiProject ? isManagementRoom : !isGroupChat;单工程
   *  DM 即管理房)。Absence/false = 非管理房,编排器守卫拒绝。 */
  adminRoom?: boolean;
  /** /update 编排器插槽(发起/取消/查询的最小接口,同步段固定顺序在编排器
   *  的 handleCommand 内,§5.3)。Absence = 未装配,回 cmd.update.unavailable
   *  —— 不落回 pi(落回会把命令文本喂给模型)。 */
  updater?: {
    handle: (args: string, io: UpdateCommandIO) => Promise<boolean>;
  };
  /** 在跑 bash 记账(/bashstop 的"列出"数据源)。Absence = /bashstop 只能
   *  盲停(仍然可用:上游 abortBash 无在跑命令时是无害空操作)。 */
  bashTracker?: BashTracker;
  /** bash 回帖截断上限(字符,config `bashOutputLimit` 派生值)。Absence =
   *  默认值(BASH_OUTPUT_LIMIT_DEFAULT)。 */
  bashOutputLimit?: number;
  /** TUI ↔ Matrix 会话镜像(/attach /detach,TUI 双端协同)。attach/detach
   *  返回已渲染好的房间文案(router 侧拼装:绑定房间 + i18n);rebase 在
   *  /new /switch 换会话后同步镜像的「当前会话文件」;active 供 /new 追加
   *  「重新 /attach」提示的判据。Absence = 镜像能力不可用,回复不可用文案。 */
  sessionMirror?: {
    attach: () => Promise<string>;
    detach: () => Promise<string>;
    /** 本进程当前是否挂着镜像。 */
    active: () => boolean;
    /** 换会话成功后同步镜像基线(新 sessionFile;尚无文件时传 undefined)。 */
    rebase: (sessionFile: string | undefined) => void;
    /** 当前会话文件路径(换会话后取新值用;不可用时 undefined)。 */
    currentSessionFile: () => Promise<string | undefined>;
  };
  /** 聊天里的定时提醒(/remind,issue #117):router 按本消息的房间与发起人
   *  预先绑定好的视图 —— 命令层不接触 chatId/userId。Absence = 未装配
   *  (回复不可用文案)。 */
  reminders?: {
    /** 落盘 + 起定时器;false = 本房间达到活跃提醒上限。 */
    add(text: string, dueAt: number): boolean;
    /** 本房间的活跃提醒,最早到期优先。 */
    list(): ReminderEntry[];
    /** 取消本房间列表的第 index(1 基)条;序号不存在返回 undefined。 */
    removeByIndex(index: number): ReminderEntry | undefined;
  };
  /** 定时任务(`/schedule` + `schedule_task` 工具,spec #401):router 按本
   *  消息的房间预绑定的视图 —— 命令层不接触 store 也不接触 chatId。
   *  Absence = 未装配(回复不可用文案)。 */
  schedules?: BoundScheduleCommands;
  /** /mcp 指令族(spec #246):MCP 服务器管理的编排槽(含 router 按消息
   *  预绑定的 adminRoom 守卫判定,见 McpCommandContext)。Absence = 未装配
   *  (回复「未启用」文案,绝不落回 pi)。 */
  mcp?: McpCommandContext;
  /** Router-owned per-rpc transient state (queue mirror, pending extension
   *  questions) must not survive a restart: the new subprocess knows nothing
   *  of old question ids, and a stale question would swallow the room's next
   *  message as a bogus "answer". */
}

// ── `!`/`!!` bash 快捷执行(≈ pi TUI 的 !/!!)──────────────────────────

/** 解析结果:excluded = `!!` 语义(结果不写入上下文)。 */
export interface BangCommand {
  excluded: boolean;
  command: string;
}

/**
 * 触发规则(共识):1~2 个感叹号(全角 ！/半角 !/混用)+ 空白 + 非空命令。
 * 无空格(`!git`)、光杆 `!`、三个以上感叹号(`!!! 好厉害`)一律返回 null ——
 * 消息照常走 prompt 当普通文本,聊天里的感叹句永不误触。
 */
export function parseBangCommand(text: string): BangCommand | null {
  const match = BANG_COMMAND.exec(text);
  if (!match) return null;
  return { excluded: match[1]!.length === 2, command: match[2]!.trim() };
}

/** 在跑 bash 的一笔账:命令文本 + 开始时刻(/bashstop 列表展示用)。 */
export interface InFlightBash {
  command: string;
  startedAt: number;
}

/**
 * 在跑 bash 记账。上游 RpcSessionState 不暴露"bash 是否在跑",courier 只能
 * 自己记自己发出的命令(/bash 与 `!`/`!!` 共用);/bashstop 据此列出后调用
 * 上游 abortBash 一刀切中止。WeakMap 按 pi 进程记账;销账靠 promise 落定的
 * finally —— 进程重启后久未落定的残账最多让列表多显示一行,abortBash 对新
 * 进程是无害空操作。
 */
export interface BashTracker {
  list(rpc: PiRpc): InFlightBash[];
  /** 记账;返回销账函数(promise 落定的 finally 调用,幂等)。 */
  track(rpc: PiRpc, command: string): () => void;
}

export function createBashTracker(): BashTracker {
  const inflight = new WeakMap<PiRpc, InFlightBash[]>();
  return {
    list(rpc) {
      return (inflight.get(rpc) ?? []).map((entry) => ({ ...entry }));
    },
    track(rpc, command) {
      const entries = inflight.get(rpc) ?? [];
      const entry: InFlightBash = { command, startedAt: Date.now() };
      entries.push(entry);
      inflight.set(rpc, entries);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        const current = inflight.get(rpc);
        const index = current?.indexOf(entry) ?? -1;
        if (index >= 0) current!.splice(index, 1);
      };
    },
  };
}

/** 秒级时长的人类可读形式(列表里"已跑多久"):59s / 1m05s / 12m30s。 */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m${String(seconds).padStart(2, "0")}s`;
}

/** bash 超时的人话文案(票 #220):BashTimeoutError 时返回本地化提示
 *  (含已等待分钟数与调法),其他错误返回 undefined 走各自原路径。
 *  /bash 与 `!`/`!!` 两处 catch 共用,判定只有这一份。 */
export function bashTimeoutText(err: unknown): string | undefined {
  if (!(err instanceof BashTimeoutError)) return undefined;
  return t("cmd.bash.timeout", {
    command: err.command,
    minutes: Math.max(1, Math.round(err.waitedMs / 60_000)),
  });
}

/** bash 结果的统一回帖(/bash 与 `!`/`!!` 共用):命令行 + 代码块输出 +
 *  退出码;被中止时显示已捕获的部分输出,不打退出码。excluded 附注语义。
 *  limit = 截断上限(字符,config bashOutputLimit 派生;缺省用默认值)。
 *  platform 可注入(缺省当前进程)供任意 CI 回归 win32 提示分支(spec #256):
 *  win32 上命令以非零码失败且含未加引号的 `X:\` 路径时,末尾附一行 bash
 *  路径写法提示 —— 只提示,不改写命令。 */
export function formatBashReply(
  command: string,
  result: BashResultView,
  excluded = false,
  limit: number = BASH_OUTPUT_LIMIT_DEFAULT,
  platform: NodeJS.Platform = process.platform,
): string {
  const suffix = excluded ? t("cmd.bash.notWritten") : "";
  const output = result.output.length > limit
    ? result.output.slice(0, limit) + `\n${t("common.truncated")}`
    : result.output;
  if (result.cancelled) {
    return `${t("cmd.bash.aborted", { command, suffix })}\n\`\`\`\n${output || t("common.noOutput")}\n\`\`\``;
  }
  const reply = `$ ${command}${suffix}\n\`\`\`\n${output || t("common.noOutput")}\n\`\`\`\n${t("common.exitCode", { code: result.exitCode })}`;
  const winPathHint = platform === "win32"
    && typeof result.exitCode === "number"
    && result.exitCode !== 0
    && unquotedWin32DrivePath(command)
  ? `\n${t("cmd.bash.winPathHint")}`
  : "";
  return reply + winPathHint;
}

/** 流式预览的回帖形态(spec #193,`!`/`!!` 活卡中间帧):inProgress 头 +
 *  输出代码块。与终态回帖的保头口径相反,这里保**尾** —— 对齐 TUI 视口
 *  永远看最新输出的观感;截断标记落在代码块首行(切的是头部)。limit =
 *  尾部保留上限(字符,config bashOutputLimit 派生);空输出用「无输出」占位。 */
export function formatBashPreview(
  command: string,
  output: string,
  excluded = false,
  limit: number = BASH_OUTPUT_LIMIT_DEFAULT,
): string {
  const suffix = excluded ? t("cmd.bash.excludedNote") : "";
  const head = output.length > limit ? `${t("common.truncated")}\n` : "";
  const tail = output.length > limit ? output.slice(-limit) : output;
  return `${t("router.bang.inProgress", { command, suffix })}\n\`\`\`\n${head}${tail || t("common.noOutput")}\n\`\`\``;
}

/** Total queued messages in a snapshot (0 when absent). */
export function queueTotal(snapshot: QueueSnapshot | undefined): number {
  return (snapshot?.steering.length ?? 0) + (snapshot?.followUp.length ?? 0);
}

/**
 * Fallback queue warning for /stop and /interrupt replies on old upstreams
 * (<0.84.4, clear_queue rejected — issue #112): abort alone preserves the
 * queues, so remaining messages would fire on the NEXT turn — surface that
 * explicitly. Null when nothing is queued. On current upstreams the commands
 * clear the queue instead and report what was dropped.
 */
export function queueWarning(snapshot: QueueSnapshot | undefined): string | null {
  const total = queueTotal(snapshot);
  if (total === 0) return null;
  const lines = [...(snapshot?.steering ?? []), ...(snapshot?.followUp ?? [])].map(
    (m) => `- ${truncateLine(m)}`
  );
  return t("cmd.queue.warning", { count: total, lines: lines.join("\n") });
}

/** Append the queue warning (if any) to a reply line. */
function withQueueWarning(replyText: string, snapshot: QueueSnapshot | undefined): string {
  const warning = queueWarning(snapshot);
  return warning ? `${replyText}\n${warning}` : replyText;
}

/**
 * View of one clear_queue answer for the i18n reply (issue #112): count +
 * bounded line list, same rendering style as queueWarning. Null when the
 * upstream had nothing left to clear (e.g. the turn consumed the queue
 * between our mirror snapshot and the clear).
 */
export function clearedQueuesView(cleared: UpstreamQueues): { count: number; lines: string } | null {
  const all = [...cleared.steering, ...cleared.followUp];
  if (all.length === 0) return null;
  return { count: all.length, lines: all.map((m) => `- ${truncateLine(m)}`).join("\n") };
}

// --- Instance-wide restart (/reload all + login success — issue #55) --------

export interface ReloadAllResult {
  /** Labels of rpcs that were idle and got restarted. */
  restarted: string[];
  /** Labels of rpcs that were streaming — skipped, need a later /reload. */
  busy: string[];
  /** Labels of rpcs that could not be queried (not started / unreachable) —
   *  they pick the new credentials up on their next start anyway. */
  skipped: string[];
}

/** The display name of an rpc in reload summaries (project label or 默认). */
function rpcDisplayName(rpc: PiRpc): string {
  return rpc.label ?? t("cmd.rpc.defaultName");
}

/**
 * Restart every IDLE rpc of the instance so a fresh pi subprocess re-reads
 * pi's credential/config files (issue #55: after /login writes credentials,
 * and for /reload all). Busy (streaming) rpcs are skipped — an abrupt restart
 * would kill a running turn; the room is told to /reload them later.
 * Unqueryable rpcs (lazy, never started) are skipped: their FIRST start reads
 * the fresh file anyway.
 */
export async function restartIdleRpcs(
  rpcs: readonly PiRpc[]
): Promise<ReloadAllResult> {
  const result: ReloadAllResult = { restarted: [], busy: [], skipped: [] };
  for (const rpc of rpcs) {
    const name = rpcDisplayName(rpc);
    try {
      const state = await rpc.requireClient().getState();
      if (state.isStreaming) {
        result.busy.push(name);
        continue;
      }
      // 重启生命周期由 PiRpc 自身广播(瞬态状态自清,spec #72 票6)
      await rpc.restart();
      result.restarted.push(name);
    } catch {
      result.skipped.push(name);
    }
  }
  return result;
}

/** Render a reload summary for the room. Pure — directly testable. */
export function formatReloadAllResult(result: ReloadAllResult): string {
  const sep = t("common.listSep");
  const parts: string[] = [];
  parts.push(
    result.restarted.length > 0
      ? t("cmd.reloadAll.restarted", { count: result.restarted.length, names: result.restarted.join(sep) })
      : t("cmd.reloadAll.none")
  );
  if (result.busy.length > 0) {
    parts.push(t("cmd.reloadAll.skippedBusy", { count: result.busy.length, names: result.busy.join(sep) }));
  }
  if (result.skipped.length > 0) {
    parts.push(t("cmd.reloadAll.unreachable", { names: result.skipped.join(sep) }));
  }
  return parts.join("\n");
}

/** "/queue" without arguments — render the steering/followUp mirror. The
 *  pendingMessageCount cross-check runs on the EMPTY path too: a mirror that
 *  looks empty only because queue_update events were missed must not read as
 *  "queue is empty" when upstream still holds pending messages. */
async function replyQueueView(rpc: PiRpc, snapshot: QueueSnapshot | undefined, reply: (text: string) => Promise<void>): Promise<void> {
  const steering = snapshot?.steering ?? [];
  const followUp = snapshot?.followUp ?? [];
  let upstream: number | undefined;
  try {
    const state = await rpc.requireClient().getState();
    if (typeof state.pendingMessageCount === "number") upstream = state.pendingMessageCount;
  } catch {
    // State query is best-effort; the mirror alone still serves the reply.
  }
  const mirrored = steering.length + followUp.length;
  if (mirrored === 0) {
    if (typeof upstream === "number" && upstream > 0) {
      await reply(t("cmd.queue.localEmptyUpstreamHas", { count: upstream }));
      return;
    }
    await reply(t("cmd.queue.empty"));
    return;
  }
  const lines: string[] = [t("cmd.queue.header")];
  if (steering.length > 0) {
    lines.push(t("cmd.queue.steering", { count: steering.length }));
    for (const m of steering) lines.push(`- ${truncateLine(m)}`);
  }
  if (followUp.length > 0) {
    lines.push(t("cmd.queue.followUp", { count: followUp.length }));
    for (const m of followUp) lines.push(`- ${truncateLine(m)}`);
  }
  // Cross-check the in-memory mirror against upstream's pendingMessageCount —
  // a mismatch means the mirror is stale (e.g. events were missed); upstream wins.
  if (typeof upstream === "number" && upstream !== mirrored) {
    lines.push(t("cmd.queue.mismatch", { upstream, mirror: mirrored }));
  }
  await reply(lines.join("\n"));
}

/**
 * 等 agent 空闲:轮询 getState,不依赖 agent_settled 事件。
 *
 * 上游 RpcClient.waitForIdle 只订阅未来的 agent_settled、不查当前状态 ——
 * abort 在订阅完成前就已 settle 时(快模型/回声场景,毫秒级),它必然
 * 空等 60s 超时,/interrupt 的新指令随之丢失(2026-10-11 真机复现:
 * 日志里 run 已 settled,waitForIdle 仍报 "Timeout waiting for agent to
 * become idle")。轮询对任何 abort→settle 时序都成立。
 */
export async function waitForAgentIdle(
  client: { getState(): Promise<{ isStreaming: boolean }> },
  timeoutMs = 60_000
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await client.getState()).isStreaming) return;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("agent did not become idle after abort");
}

// --- All-agents idle (update orchestrator, hot-update spec §5.3) -------------

/** 全实例探测的一笔账:确认在跑的实例数 + 查不动的实例数。 */
export interface AllAgentsProbe {
  streaming: number;
  unreachable: number;
}

/** 全实例空闲等待选项(超时/间隔默认与单实例版同源;测试注入短值)。 */
export interface WaitForAllAgentsIdleOptions {
  timeoutMs?: number;
  intervalMs?: number;
  /** 每轮探测后的回调(编排器的预告与进度回报数据源)。 */
  onTick?: (probe: AllAgentsProbe) => void | Promise<void>;
  /** 取消缝:返回 true 立即正常返回(是否真是 cancel 由编排器按代次仲裁)。 */
  shouldAbort?: () => boolean;
}

/** 等待超时的类型化错误:detail 带最终计数 —— 便于区分「任务真没跑完」
 *  与「实例挂了导致的假等待」。 */
export class AllAgentsIdleTimeoutError extends Error {
  constructor(public readonly probe: AllAgentsProbe) {
    super(`agents did not all become idle (streaming=${probe.streaming}, unreachable=${probe.unreachable})`);
    this.name = "AllAgentsIdleTimeoutError";
  }
}

/**
 * 对全部实例各做一次忙闲探测(编排器发起时判定三分支用)。
 *
 * 单实例查询抛错(requireClient 未连接时同步抛,pi-rpc.ts:666-674 ——
 * 默认进程未连接 / 项目进程 restart 的 stop→start 窗口;lazy 未启动的项目
 * 进程不在 allRpcs() 里、不在返回值里,不在此列)→ 该实例计入 unreachable,
 * 不算空闲 —— 确认不了空闲就不重启,宁多等不误杀任务;「查不动的实例单独
 * 记账、不混入判定」的口径先例见 restartIdleRpcs 的 catch→skipped。
 */
export async function probeAllAgents(rpcs: readonly PiRpc[]): Promise<AllAgentsProbe> {
  const results = await Promise.all(
    rpcs.map(async (rpc): Promise<boolean | null> => {
      try {
        return (await rpc.requireClient().getState()).isStreaming;
      } catch {
        return null; // unreachable:查不动 ≠ 空闲
      }
    })
  );
  let streaming = 0;
  let unreachable = 0;
  for (const result of results) {
    if (result === null) unreachable += 1;
    else if (result) streaming += 1;
  }
  return { streaming, unreachable };
}

/**
 * 全实例忙闲等待:每 tick 对每个实例探测,全部实例【确认】空闲才返回 ——
 * 单实例 waitForAgentIdle 的全实例变体(桥自更新 spec §5.3)。
 *
 * 与单实例版同一决策:保持轮询而非订阅事件 —— 上游 waitForIdle 只订阅
 * 未来的 agent_settled、不查当前状态,abort 先于订阅 settle 时必假超时
 * (waitForAgentIdle 注释,2026-10-11 真机复现)。单实例版保持不动
 * (//interrupt 的语义与既有验收不破坏)。
 */
export async function waitForAllAgentsIdle(
  rpcs: readonly PiRpc[],
  options: WaitForAllAgentsIdleOptions = {}
): Promise<void> {
  const { timeoutMs = 30 * 60_000, intervalMs = 150, onTick, shouldAbort } = options;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (shouldAbort?.()) return;
    const probe = await probeAllAgents(rpcs);
    await onTick?.(probe);
    if (probe.streaming === 0 && probe.unreachable === 0) return;
    if (Date.now() >= deadline) throw new AllAgentsIdleTimeoutError(probe);
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** /stop 与 //interrupt 共用的清队机制(issue #112):快照 → 上游清队,
 *  旧上游拒清即 clearFailed。钉零(#115)刻意留给调用方在各自原时点做
 *  (/stop 在 abort 后,//interrupt 在 prompt 后):清队 RPC 应答与 clear
 *  之前生成的事件推送之间没有有序性保证,早钉会被迟到的非空推送覆写且
 *  无人再钉 —— 原时点钉零是 #115 验证过的形态,不因抽 helper 而改变。
 *  module 内部缝:回执文案(stop.* vs interrupt.*)与后续动作(审计 /
 *  waitForIdle+prompt)归各 case。 */
async function clearQueuesBeforeAbort(
  rpc: PiRpc,
  queueView: (() => QueueSnapshot | undefined) | undefined
): Promise<{ snapshot: QueueSnapshot | undefined; cleared: UpstreamQueues | undefined; clearFailed: boolean }> {
  const snapshot = queueView?.();
  let cleared: UpstreamQueues | undefined;
  let clearFailed = false;
  if (queueTotal(snapshot) > 0) {
    try {
      cleared = await upstreamClearQueueSend(rpc.requireClient());
    } catch {
      clearFailed = true;
    }
  }
  return { snapshot, cleared, clearFailed };
}

/** /stop 与 //interrupt 共用的清队回执梯子(2026-10-27 扫描批次去重):
 *  四形态 = 有清掉条目 / 清成功但已空(上游权威空,无陈旧警告)/ 上游拒清
 *  (降级警告)/ 无队列可清。base 是各自命令的完成语;cleared 行格式两命令
 *  不同(stop 单串,interrupt 完成语换行拼接),经 formatCleared 注入。
 *  #115 钉零时点语义不动(见 clearQueuesBeforeAbort),这里只收口"回执文本
 *  怎么选"。 */
function reportClearOutcome(shape: {
  base: string;
  cleared: UpstreamQueues | undefined;
  clearFailed: boolean;
  snapshot: QueueSnapshot | undefined;
  formatCleared: (view: { count: number; lines: string }) => string;
}): string {
  const view = shape.cleared ? clearedQueuesView(shape.cleared) : null;
  if (view) return shape.formatCleared(view);
  if (shape.cleared) return shape.base;
  if (shape.clearFailed) {
    return withQueueWarning(`${shape.base}\n${t("cmd.queue.clearUnsupported")}`, shape.snapshot);
  }
  return withQueueWarning(shape.base, shape.snapshot);
}

// --- Session directory scanning (/sessions, /switch — issue #56 票5) ----------

export interface SessionSummary {
  /** Absolute path — what /switch hands to switchSession. */
  path: string;
  /** File name, e.g. 2026-09-05T12-00-00-000Z_<sessionId>.jsonl. */
  file: string;
  /** Last-modified time (ms epoch) — the list sorts by it, newest first. */
  mtimeMs: number;
}

/**
 * Scan a session dir for pi session files (*.jsonl), newest first. A missing
 * or unreadable dir yields [] (the caller reports "找不到会话目录").
 *
 * Recursive on purpose: pi lays sessions out as `<base>/<workdir-slug>/<file>.jsonl`
 * (one subdirectory per working directory, e.g. `--tmp-pi-verify-workdir--`), so a
 * flat readdir of the base sees zero files even when sessions exist — /sessions
 * reported "📭 会话目录为空" and /switch 永远序号越界 (2026-10-11 真机发现).
 */
export function listSessions(dir: string): SessionSummary[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(dir, { recursive: true }) as string[];
  } catch {
    return [];
  }
  const sessions: SessionSummary[] = [];
  for (const rel of entries) {
    if (!rel.endsWith(".jsonl")) continue;
    const full = path.join(dir, rel);
    try {
      const st = fs.statSync(full);
      if (!st.isFile()) continue;
      sessions.push({ path: full, file: path.basename(rel), mtimeMs: st.mtimeMs });
    } catch {
      // Raced deletion between readdir and stat — skip.
    }
  }
  return sessions.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/** The session dir a process scans: its own --session-dir, else pi's default.
 *  pi 默认目录恒在 piHome(pi CLI 的家 ~/.pi/agent/sessions,布局解析的
 *  agentSessionsDir)—— 刻意不随桥的 configDir 迁移,否则 Linux 升级会把
 *  pi 的会话目录带跑(spec #258 票03 修正)。 */
export function resolveSessionDir(rpc: PiRpc): string {
  return rpc.sessionDir ?? runtimeLayout().agentSessionsDir;
}

/**
 * Display name of a session: the LAST "session_info" entry's name field.
 * Regex-scanned per jsonl line (no full JSON parse); giant files skip the
 * lookup — the name is a display nicety, never load-bearing.
 */
export function readSessionName(filePath: string): string | undefined {
  try {
    if (fs.statSync(filePath).size > 2 * 1024 * 1024) return undefined;
    const text = fs.readFileSync(filePath, "utf-8");
    let last: string | undefined;
    for (const match of text.matchAll(/"type":"session_info".*?"name":"((?:[^"\\]|\\.)*)"/g)) {
      try {
        last = JSON.parse(`"${match[1]}"`) as string;
      } catch {
        last = match[1];
      }
    }
    const name = last?.replace(/\s+/g, " ").trim();
    return name || undefined;
  } catch {
    return undefined;
  }
}

/** Compact local time for the /sessions list: YYYY-MM-DD HH:mm. */
function formatMtime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/** "/sessions" — the top-10 newest sessions with a /switch hint. */
async function replySessionList(rpc: PiRpc, reply: (text: string) => Promise<void>): Promise<void> {
  const dir = resolveSessionDir(rpc);
  const sessions = listSessions(dir).slice(0, 10);
  if (sessions.length === 0) {
    const reason = fs.existsSync(dir) ? t("cmd.sessions.emptyDir") : t("cmd.sessions.noDir");
    await reply(t("cmd.sessions.empty", { reason, dir }));
    return;
  }
  const lines = sessions.map((s, i) => {
    const name = readSessionName(s.path);
    return `${i + 1}. ${s.file}  ${formatMtime(s.mtimeMs)}${name ? `  ${name}` : ""}`;
  });
  await reply(t("cmd.sessions.list", { lines: lines.join("\n") }));
}

// --- Skill listing (/skills — spec #214) -------------------------------------

/**
 * /skills 的最小输入形状:上游 RpcSlashCommand 的结构投影,只取展示所需
 * 字段 —— 纯函数测试不必伪造完整 SourceInfo,真实 RpcSlashCommand[] 结构
 * 兼容、可直接传入。
 */
export interface SkillCommandView {
  /** 已含 "skill:" 前缀(如 "skill:ask-matt"),行首展示 "/skill:ask-matt"。 */
  name: string;
  description?: string;
  source: string;
  sourceInfo?: { scope?: string };
}

/** 分组展示顺序(user → project → other),标签键一一对应。 */
const SKILL_GROUP_ORDER = ["user", "project", "other"] as const;
type SkillGroupKey = (typeof SKILL_GROUP_ORDER)[number];

const SKILL_GROUP_LABEL_KEY: Record<SkillGroupKey, MessageKey> = {
  user: "cmd.skills.group.user",
  project: "cmd.skills.group.project",
  other: "cmd.skills.group.other",
};

/** scope → 分组键:只认 user/project,未知值(含上游 temporary)一律归
 *  「其他」—— 防御性归组,不因未知枚举值崩溃。 */
function skillGroupKey(scope: string | undefined): SkillGroupKey {
  if (scope === "user" || scope === "project") return scope;
  return "other";
}

/** 单行展示:`/skill:名称 — 描述`(描述单行化并约 60 字符截断);
 *  缺描述只显名字、不带空描述段。 */
export function formatSkillLine(entry: SkillCommandView): string {
  const invocation = `/${entry.name}`;
  const description = entry.description?.trim();
  return description ? `${invocation} — ${truncateLine(description, 60)}` : invocation;
}

/**
 * /skills 回复文本(spec #214):只列技能(source === "skill"),不混扩展
 * 命令与提示词模板;按作用域分组、组内按名字母序,全量不设上限;零技能时
 * 回复安装指路。纯函数,直接单测 —— 与 listSessions 同一接缝风格。
 */
export function formatSkillsList(commands: readonly SkillCommandView[]): string {
  const skills = commands.filter((c) => c.source === "skill");
  if (skills.length === 0) return t("cmd.skills.empty");
  const groups = new Map<SkillGroupKey, SkillCommandView[]>();
  for (const skill of skills) {
    const key = skillGroupKey(skill.sourceInfo?.scope);
    const bucket = groups.get(key) ?? [];
    bucket.push(skill);
    groups.set(key, bucket);
  }
  const blocks: string[] = [];
  for (const key of SKILL_GROUP_ORDER) {
    const bucket = groups.get(key);
    if (!bucket) continue;
    // 按名字母序(码元比较,确定性优先于 locale 语义 —— 技能名是标识符)。
    bucket.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    blocks.push(
      t("cmd.skills.group", {
        label: t(SKILL_GROUP_LABEL_KEY[key]),
        lines: bucket.map(formatSkillLine).join("\n"),
      })
    );
  }
  return t("cmd.skills.header", { lines: blocks.join("\n\n") });
}

// ── /mcp 子命令分派(spec #246)─────────────────────────────────────────


/**
 * /mcp 子命令分派(spec #246)。调用前守卫已过(未装配/非管理员,见
 * case "/mcp");这里只管分派、回执与审计 —— 审计按真实结果上报(服务器名
 * 入账),--env/--header 的值不落账、任何回执不回显。
 */
async function handleMcpCommand(
  args: string,
  mcp: McpCommandContext,
  reply: (text: string) => Promise<void>,
  audit?: (event: string, detail?: string) => void,
): Promise<void> {
  const spaceIndex = args.indexOf(" ");
  const sub = (spaceIndex === -1 ? args : args.slice(0, spaceIndex)).toLowerCase();
  const rest = (spaceIndex === -1 ? "" : args.slice(spaceIndex + 1)).trim();

  switch (sub) {
    // 裸 /mcp 与 /mcp list 同义:先「检查中」再出状态卡(两段式,/recap 与
    // /compact 先例)—— pi mcp list 逐服务器探测连接,有秒级延迟。
    case "":
    case "list": {
      await reply(t("cmd.mcp.list.checking"));
      // 配置侧密钥名单:状态卡的传输行与服务器错误详情原样回显配置内容
      //(env/header/oauth 值跟着泄漏,E2E 实测),回执前统一脱敏。
      const configured = (await mcp.configuredSecrets?.()) ?? [];
      const shield = (text: string): string => redactMcpSecrets(text, configured);
      const outcome = await mcp.list();
      if (outcome.kind === "unavailable") {
        await reply(t("cmd.mcp.unavailable", { detail: shield(outcome.message) }));
        return;
      }
      if (outcome.kind === "failed") {
        await reply(t("cmd.mcp.list.failed", { message: shield(outcome.message) }));
        return;
      }
      await reply(shield(formatMcpStatusCard(outcome.data)));
      return;
    }

    case "help":
      await reply(t("cmd.mcp.help"));
      return;

    case "add": {
      if (!rest) {
        await reply(t("cmd.mcp.add.usage"));
        return;
      }
      const tokenized = tokenizeChatArgs(rest);
      if (!tokenized.ok) {
        // 未闭合引号:用法 + 分词器的人话原因(已解析前缀不执行)。
        await reply(`${t("cmd.mcp.add.usage")}\n❌ ${tokenized.error}`);
        return;
      }
      const argv = tokenized.argv;
      const scanned = scanMcpAddArgv(argv);
      if (scanned.localFlag) {
        await reply(t("cmd.mcp.add.localUnsupported"));
        return;
      }
      if (scanned.name === undefined) {
        await reply(t("cmd.mcp.add.usage"));
        return;
      }
      const outcome = await mcp.add(argv);
      // 名单并集:刚敲进来的 argv 值(scanned)+ 已配置服务器的密钥值 ——
      // pi 的报错两边都可能回显。
      const addSecrets = [...((await mcp.configuredSecrets?.()) ?? []), ...scanned.secrets];
      if (outcome.kind === "unavailable") {
        // pi 的报错可能引用 argv(--env/--header 的值),回执前脱敏(与
        // failed 分支同纪律:版本门诊断串同样可能带上 pi 回显的输出尾部)。
        await reply(t("cmd.mcp.unavailable", { detail: redactMcpSecrets(outcome.message, addSecrets) }));
        return;
      }
      if (outcome.kind === "failed") {
        // pi 的报错可能引用 argv(--env/--header 的值),回执前脱敏。
        await reply(t("cmd.mcp.add.failed", { message: redactMcpSecrets(outcome.message, addSecrets) }));
        return;
      }
      // 成功回执用本地文案,不透传 pi stdout —— 它可能回显配置内容(含值)。
      // 旧版 pi(<1.0)会把命令当 prompt 喂模型:exit 0、无确认形状 →
      // 回执与审计都带降级提示,不静默记成突变。
      const unverified = outcome.confirmed === false;
      audit?.(AUDIT_EVENTS.mcpAdd, `add ${scanned.name}${unverified ? " (unverified)" : ""}`);
      await reply(
        unverified
          ? `${t("cmd.mcp.add.ok", { name: scanned.name })}\n${t("cmd.mcp.add.unverified")}`
          : t("cmd.mcp.add.ok", { name: scanned.name }),
      );
      return;
    }

    case "remove":
    case "logout": {
      // 与 add/login 同一引号分词口径:带空格的引号名(`/mcp remove "my
      // server"`)必须可达;未闭合引号给用法 + 人话原因,多余 token 一律用法。
      const tokenized = tokenizeChatArgs(rest);
      const usage = t(sub === "remove" ? "cmd.mcp.remove.usage" : "cmd.mcp.logout.usage");
      if (!tokenized.ok) {
        await reply(`${usage}\n❌ ${tokenized.error}`);
        return;
      }
      if (tokenized.argv.length !== 1) {
        await reply(usage);
        return;
      }
      const name = tokenized.argv[0]!;
      const outcome = sub === "remove" ? await mcp.remove(name) : await mcp.logout(name);
      // 与 list 同纪律:remove/logout 的 pi 报错可能回显配置内容(含值)。
      const configured = (await mcp.configuredSecrets?.()) ?? [];
      if (outcome.kind === "unavailable") {
        await reply(t("cmd.mcp.unavailable", { detail: redactMcpSecrets(outcome.message, configured) }));
        return;
      }
      if (outcome.kind === "failed") {
        await reply(
          t(sub === "remove" ? "cmd.mcp.remove.failed" : "cmd.mcp.logout.failed", {
            message: redactMcpSecrets(outcome.message, configured),
          })
        );
        return;
      }
      // 与 add 同款降级提示:exit 0 但无 pi ≥1.0 确认形状 → 回执与审计都带提示。
      const unverified = outcome.confirmed === false;
      const unverifiedSuffix = unverified ? " (unverified)" : "";
      if (sub === "remove") {
        audit?.(AUDIT_EVENTS.mcpRemove, `remove ${name}${unverifiedSuffix}`);
        await reply(
          unverified
            ? `${t("cmd.mcp.remove.ok", { name })}\n${t("cmd.mcp.remove.unverified")}`
            : t("cmd.mcp.remove.ok", { name }),
        );
      } else {
        audit?.(AUDIT_EVENTS.mcpLogout, `logout ${name}${unverifiedSuffix}`);
        await reply(
          unverified
            ? `${t("cmd.mcp.logout.ok", { server: name })}\n${t("cmd.mcp.logout.unverified", { server: name })}`
            : t("cmd.mcp.logout.ok", { server: name }),
        );
      }
      return;
    }

    case "login": {
      const tokenized = tokenizeChatArgs(rest);
      if (!tokenized.ok || tokenized.argv.length === 0) {
        await reply(t("cmd.mcp.login.usage"));
        return;
      }
      const argv = tokenized.argv;
      const server = argv[0]!;
      // --timeout <秒> 是唯一认的 flag;其余(含未知 flag / 游离参数)一律
      // 用法回执 —— 不猜,错参数宁可不发起。
      let timeoutSec: number | undefined;
      let valid = true;
      for (let i = 1; i < argv.length; i += 1) {
        if (argv[i] === "--timeout") {
          const raw = argv[i + 1];
          if (raw === undefined || !/^\d+$/.test(raw)) {
            valid = false;
            break;
          }
          timeoutSec = Number.parseInt(raw, 10);
          i += 1;
          continue;
        }
        valid = false;
        break;
      }
      if (!valid) {
        await reply(t("cmd.mcp.login.usage"));
        return;
      }
      const started = mcp.login.start(server, timeoutSec, {
        // 授权 URL 即时转发本房间(附回跳限制与 SSH 隧道提示)。
        onAuthUrl: (url, authServer) => reply(t("cmd.mcp.login.authUrl", { url, server: authServer })),
        // 终局回执 + 审计(结果进账;invalidated 不经此回调,编排器保证)。
        onFinished: async (outcome) => {
          switch (outcome.kind) {
            case "done": {
              audit?.(
                AUDIT_EVENTS.mcpLogin,
                `login ${outcome.server}: ${outcome.already ? "already signed in" : "signed in"}`,
              );
              await reply(
                outcome.already
                  ? t("cmd.mcp.login.already", { server: outcome.server })
                  : t("cmd.mcp.login.done", { server: outcome.server })
              );
              return;
            }
            case "failed": {
              const codeSuffix = outcome.code !== undefined ? t("cmd.mcp.login.failedCode", { code: outcome.code }) : "";
              audit?.(
                AUDIT_EVENTS.mcpLogin,
                `login ${outcome.server}: failed${outcome.code !== undefined ? ` (exit ${outcome.code})` : ""}`,
              );
              await reply(t("cmd.mcp.login.failed", { server: outcome.server, codeSuffix, message: outcome.message }));
              return;
            }
            case "expired":
              audit?.(AUDIT_EVENTS.mcpLogin, `login ${outcome.server}: expired after ${outcome.timeoutSec}s`);
              await reply(t("cmd.mcp.login.expired", { server: outcome.server, timeoutSec: outcome.timeoutSec }));
              return;
            case "unavailable":
              // 版本门(pi 缺失):与短命令同口径的 unavailable 回执,
              // 不结成普通 failed。登录从未发起,审计如实记 unavailable。
              audit?.(AUDIT_EVENTS.mcpLogin, `login ${outcome.server}: unavailable`);
              await reply(t("cmd.mcp.unavailable", { detail: outcome.message }));
              return;
            case "invalidated":
              return; // 作废流不发回执(防御性;编排器不会传进来)
          }
        },
      });
      if (started.kind === "busy") {
        // 单飞拒绝:回报在途登录的服务器名(编排器 busy.server)。
        await reply(t("cmd.mcp.login.busy", { server: started.server }));
        return;
      }
      await reply(t("cmd.mcp.login.started", { server }));
      // 编排挂后台:URL 与终局经 hooks 异步上抛,不阻塞命令管道。
      void started.done;
      return;
    }

    default:
      await reply(t("cmd.mcp.usage"));
      return;
  }
}


/** Verdict of one slash command: `false` = nobody owns it (fall through to the
 *  prompt, pi expands its own skills/templates); `true` = the bridge ran it and
 *  the room got the effect; `REFUSED` = the bridge owned it and replied a "no"
 *  (usage, unknown target, permission, feature not wired) without running
 *  anything (spec #401 / review #387). The third answer exists because a
 *  scheduled fire is charged off this value: charging a refusal would retire a
 *  `times: 1` task after a permission message nobody asked for.
 *  不涵盖「跑了但失败」(❌ 执行失败 / 压缩被打断 / 扩展取消):那是执行后的
 *  失败,房间看到的是结果回执,仍计一轮。 */
export async function handleSlashCommand(
  text: string,
  ctx: SlashCommandContext
): Promise<CommandVerdict> {
  const { rpc, reply, queueView, setQueueMirror } = ctx;
  const trimmed = text.trim();
  if (!trimmed.startsWith("/")) return false;
  // 命令名(审计详情用):/stop 与 /abort 的别名同语义,如实上报触发词。
  const commandWord = trimmed.split(/\s+/)[0]!.toLowerCase();

  const spaceIndex = trimmed.indexOf(" ");
  // 分发键统一小写:/Stop /Help 这类大写输入此前会落 default 被当普通
  // 文本转发(审计工程批 票21;命令大小写不敏感与登记表/裁决口径一致)。
  const name = (spaceIndex === -1 ? trimmed : trimmed.slice(0, spaceIndex)).toLowerCase();
  const args = (spaceIndex === -1 ? "" : trimmed.slice(spaceIndex + 1)).trim();

  try {
    switch (name) {
      // --- Session lifecycle -------------------------------------------------
      case "/recap": {
        // 交接卡(issue #122):先「生成中」回执再等卡片,两段式(/bash 先例)。
        // 忙碌/空会话以类型化错误抛出,这里转人话;其余错误透传信息。
        if (!ctx.recap) return false;
        await reply(t("cmd.recap.generating"));
        try {
          await ctx.recap.run();
        } catch (err) {
          if (err instanceof RecapBusyError) {
            await reply(t("cmd.recap.busy"));
            return REFUSED;
          }
          if (err instanceof RecapEmptyError) {
            await reply(t("cmd.recap.empty"));
            return REFUSED;
          }
          await reply(t("cmd.generic.error", { message: errorMessage(err) }));
        }
        return true;
      }

      case "/new":
      case "/clear": {
        // /new 联动(issue #122):旧会话被清掉「之前」出卡 —— 生成失败在
        // beforeNew 内部吞掉(warn),绝不阻塞换会话。失败不吞换会话的
        // 钉点测试在 recap 集成里。
        await ctx.recap?.beforeNew();
        const { cancelled } = await rpc.requireClient().newSession();
        await reply(cancelled ? t("cmd.new.cancelled") : t("cmd.new.ok"));
        if (!cancelled) {
          // 镜像(active)跟随房间进程而非写死的文件 id,目录级 watch 对新
          // 会话照常生效;过期的是终端里那条附加命令 —— 指路重新 /attach。
          if (ctx.sessionMirror?.active()) {
            ctx.sessionMirror.rebase(await ctx.sessionMirror.currentSessionFile());
            await reply(t("cmd.new.mirrorHint"));
          }
          ctx.recap?.onSwitched(); // 轮数记账归零:新会话的 /recap 从零数起
        }
        return true;
      }

      case "/compact": {
        // 两段式(spec #218 票 #219):先「压缩中」回执,结果由 PiRpc.compact
        // 双源(RPC 应答 / compaction_end 事件)收尾 —— 上游 send() 应答超时
        // 写死 30s,慢压缩走旧路径必然假失败,重试又撞 Already compacted。
        await reply(t("cmd.compact.generating"));
        const outcome = await rpc.compact(args || undefined);
        switch (outcome.kind) {
          case "ok": {
            if (!outcome.result) {
              // 旧版对端:事件无 result 载荷,能确认压缩完成即收。
              await reply(t("cmd.compact.okSimple"));
              break;
            }
            const line = [
              t("cmd.compact.ok"),
              t("cmd.compact.tokens", { before: outcome.result.tokensBefore }),
              t("cmd.compact.summary", { summary: outcome.result.summary.slice(0, 500) }),
            ].join("");
            await reply(line);
            break;
          }
          case "failed": {
            // 事件 errorMessage 带「Compaction failed: 」前缀,应答 error 不带
            // —— 展示前剥掉。Already compacted 是正常重入(两通道各一形态,
            // 精确匹配防真失败消息含该词组被误吞),人话提示而非报错。
            if (UPSTREAM_ALREADY_COMPACTED.has(outcome.message)) {
              await reply(t("cmd.compact.alreadyCompacted"));
            } else {
              await reply(t("cmd.generic.error", { message: outcome.message.replace(/^Compaction failed: /, "") }));
            }
            break;
          }
          case "interrupted":
            await reply(t("cmd.compact.interrupted"));
            break;
        }
        return true;
      }

      case "/stop":
      case "/abort": {
        // pi TUI Esc semantics (issue #112): clear the queue BEFORE aborting
        // (reverse order lets abort keep consuming queued messages), then
        // report exactly what was dropped. Old upstreams (<0.84.4) reject
        // clear_queue → fall back to the spec #51 behaviour: abort only, and
        // warn that the queue survives.
        const { snapshot, cleared, clearFailed } = await clearQueuesBeforeAbort(rpc, queueView);
        await rpc.requireClient().abort();
        // 钉零(#115):清队成功 = 上游权威为空,镜像立即归零,不等
        // queue_update 推送 —— 推送与重启生命周期赛跑时会误触发「队列丢失」回执。
        if (cleared) setQueueMirror?.({ steering: [], followUp: [] });
        // 审计(issue #124,#115 回填):队列清理是运行时突变 —— 命令层
        // 按真实语义上报(实际清掉的条数),router 落账。
        if (cleared) {
          const clearedCount = cleared.steering.length + cleared.followUp.length;
          ctx.audit?.("queue.clear", `${commandWord} cleared ${clearedCount} queued message(s)`);
        }
        await reply(
          reportClearOutcome({
            base: t("cmd.stop.ok"),
            cleared,
            clearFailed,
            snapshot,
            formatCleared: (view) => t("cmd.stop.cleared", view),
          })
        );
        return true;
      }

      // --- Reminders (issue #117):先落盘再跑,重启不丢 -------------------------
      case "/remind": {
        if (!ctx.reminders) {
          await reply(t("cmd.remind.unavailable"));
          return REFUSED;
        }
        if (!args) {
          await reply(t("cmd.remind.usage"));
          return REFUSED;
        }
        if (args === "list") {
          const roomList = ctx.reminders.list();
          if (roomList.length === 0) {
            await reply(t("cmd.remind.list.empty"));
            return true;
          }
          const lines = roomList.map((entry, i) =>
            t("cmd.remind.list.item", { n: i + 1, when: formatReminderTime(entry.dueAt), text: entry.text, user: entry.username })
          );
          await reply(t("cmd.remind.list.header", { lines: lines.join("\n") }));
          return true;
        }
        if (args === "rm" || args.startsWith("rm ")) {
          const numText = args.slice(2).trim();
          const index = Number(numText);
          if (!numText || !Number.isInteger(index) || index < 1) {
            await reply(t("cmd.remind.rm.usage"));
            return REFUSED;
          }
          const removed = ctx.reminders.removeByIndex(index);
          if (!removed) {
            await reply(t("cmd.remind.rm.notFound"));
            return REFUSED;
          }
          await reply(t("cmd.remind.rm.ok", { text: removed.text }));
          return true;
        }
        const spaceIndex = args.indexOf(" ");
        const whenText = spaceIndex === -1 ? args : args.slice(0, spaceIndex);
        const text = spaceIndex === -1 ? "" : args.slice(spaceIndex + 1).trim();
        if (!text) {
          await reply(t("cmd.remind.usage"));
          return REFUSED;
        }
        const dueAt = parseReminderTime(whenText, Date.now());
        if (dueAt === null) {
          await reply(t("cmd.remind.invalidTime", { input: whenText }));
          return REFUSED;
        }
        if (!ctx.reminders.add(text, dueAt)) {
          await reply(t("cmd.remind.limit", { max: MAX_REMINDERS_PER_ROOM }));
          return REFUSED;
        }
        await reply(t("cmd.remind.ok", { when: formatReminderTime(dueAt), text }));
        return true;
      }

      // --- Scheduled tasks (spec #401):到点往本房间会话里注入一段提示词 ----
      // 创建走工具(自 2026-12 起就没有手打规则这条路),本命令族只查看与
      // 管理 —— 与 /remind 同理:能描述规则的界面只有一个。
      case "/schedule": {
        if (!ctx.schedules) {
          await reply(t("cmd.schedule.unavailable"));
          return REFUSED;
        }
        const [verb = "list", ...rest] = args ? args.split(/\s+/) : ["list"];
        const target = rest.join(" ").trim();
        const line = (task: ScheduledTask, index: number) =>
          t("cmd.schedule.list.item", {
            n: index + 1,
            id: task.id,
            name: task.name,
            rule: describeSchedule(task.schedule),
            state: task.done
              ? t("schedule.tool.done")
              : task.enabled
                ? t("schedule.tool.active")
                : t("schedule.tool.paused"),
            runs: task.runs,
            of: task.times === 0 ? "" : `/${task.times}`,
            next: task.nextDueAt === undefined ? "" : ` · ${t("schedule.tool.next")} ${formatWhen(task.nextDueAt)}`,
            quiet: task.silent ? ` · ${t("schedule.tool.silentTag")}` : ""
          });

        if (verb === "list") {
          const rows = ctx.schedules.list();
          if (rows.length === 0) {
            await reply(t("cmd.schedule.list.empty"));
            return true;
          }
          await reply(t("cmd.schedule.list.header", { lines: rows.map(line).join("\n") }));
          return true;
        }
        if (verb === "show") {
          const task = target ? ctx.schedules.find(target) : undefined;
          if (!task) {
            await reply(target ? t("cmd.schedule.notFound") : t("cmd.schedule.usage"));
            return REFUSED;
          }
          const detail = [
            line(task, ctx.schedules.list().indexOf(task)),
            `${t("schedule.tool.command")}: ${task.command}`,
            task.lastFiredAt === undefined ? "" : `${t("schedule.tool.last")}: ${formatWhen(task.lastFiredAt)}`,
            task.lastError ? `${t("schedule.tool.lastError")}: ${task.lastError}` : ""
          ].filter(Boolean);
          await reply(detail.join("\n"));
          return true;
        }
        if (verb === "rm" || verb === "remove") {
          const removed = target ? ctx.schedules.remove(target) : undefined;
          if (!removed) {
            await reply(t("cmd.schedule.notFound"));
            return REFUSED;
          }
          await reply(t("schedule.tool.removed", { id: removed.id, name: removed.name }));
          return true;
        }
        if (verb === "on" || verb === "off" || verb === "enable" || verb === "disable") {
          const enabled = verb === "on" || verb === "enable";
          const task = target ? ctx.schedules.setEnabled(target, enabled) : undefined;
          if (!task) {
            await reply(t("cmd.schedule.notFound"));
            return REFUSED;
          }
          await reply(t(enabled ? "cmd.schedule.enabledOk" : "cmd.schedule.disabledOk", { id: task.id, name: task.name }));
          return true;
        }
        if (verb === "silent") {
          const task = target ? ctx.schedules.find(target) : undefined;
          if (!task) {
            await reply(t("cmd.schedule.notFound"));
            return REFUSED;
          }
          const next = !task.silent;
          const updated = ctx.schedules.setSilent(target, next);
          if (!updated) {
            await reply(t("cmd.schedule.notFound"));
            return REFUSED;
          }
          await reply(
            t("cmd.schedule.silentOk", { id: updated.id, name: updated.name, value: t(next ? "cmd.schedule.silentOn" : "cmd.schedule.silentOff") })
          );
          return true;
        }
        if (verb === "run") {
          const task = target ? ctx.schedules.find(target) : undefined;
          if (!task) {
            await reply(t("cmd.schedule.notFound"));
            return REFUSED;
          }
          // 跑不跑要听 `runNow` 的:它可能被不重叠规则或本轮还在注入的触发挡掉,
          // 那时回一句「已立即运行」就是谎话(评审 #387)。没跑起来也不能记账:
          // 那一轮什么都没发生,回 REFUSED。
          const verdict = await ctx.schedules.run(target);
          if (verdict === "started") {
            await reply(t("cmd.schedule.runOk", { id: task.id, name: task.name }));
            return true;
          }
          await reply(
            t(
              verdict === "overlap" ? "cmd.schedule.runOverlap" : verdict === "firing" ? "cmd.schedule.runFiring" : "cmd.schedule.runDeclined",
              { id: task.id, name: task.name }
            )
          );
          return REFUSED;
        }
        await reply(t("cmd.schedule.usage"));
        return REFUSED;
      }

      // --- Send semantics (pi TUI parity) -------------------------------------
      case "/queue": {
        if (!args) {
          await replyQueueView(rpc, queueView?.(), reply);
          return true;
        }
        // Alt+Enter semantics: followUp queue while streaming; an idle session
        // degenerates to a plain prompt upstream (deliberately no state check).
        ctx.onTurnStarted?.();
        await rpc.promptQueued(args);
        await reply(t("cmd.queue.enqueued"));
        return true;
      }

      case "/interrupt": {
        if (!args) {
          await reply(t("cmd.interrupt.usage"));
          return REFUSED;
        }
        const state = await rpc.requireClient().getState();
        if (!state.isStreaming) {
          ctx.onTurnStarted?.();
          await rpc.prompt(args);
          await reply(t("cmd.interrupt.idle"));
          return true;
        }
        // Same clear-first order as /stop (issue #112) — the clear mechanics
        // live in clearQueuesBeforeAbort; the #115 pin stays at this command's
        // original post-prompt timing (see the helper's doc for why).
        const { snapshot, cleared, clearFailed } = await clearQueuesBeforeAbort(rpc, queueView);
        await rpc.requireClient().abort();
        await waitForAgentIdle(rpc.requireClient());
        ctx.onTurnStarted?.();
        await rpc.prompt(args);
        // 与 /stop 同款钉零(issue #115):清队成功后不等 queue_update 推送。
        if (cleared) setQueueMirror?.({ steering: [], followUp: [] });
        await reply(
          reportClearOutcome({
            base: t("cmd.interrupt.done"),
            cleared,
            clearFailed,
            snapshot,
            formatCleared: (view) => `${t("cmd.interrupt.done")}\n${t("cmd.interrupt.cleared", view)}`,
          })
        );
        return true;
      }

      // --- Small utilities (issue #56 票5) ------------------------------------
      case "/last": {
        const last = await rpc.requireClient().getLastAssistantText();
        const text = last?.trim();
        if (!text) {
          await reply(t("cmd.last.none"));
          return true;
        }
        await reply(text.length > 3000 ? `${text.slice(0, 3000)}\n${t("common.truncated")}` : text);
        return true;
      }

      case "/cyclemodel": {
        const result = await rpc.requireClient().cycleModel();
        if (!result) {
          await reply(t("cmd.cyclemodel.none"));
          return REFUSED;
        }
        await reply(t("cmd.cyclemodel.ok", { model: `${result.model.provider}/${result.model.id}`, thinking: result.thinkingLevel }));
        return true;
      }

      case "/cyclethinking": {
        const result = await rpc.requireClient().cycleThinkingLevel();
        if (!result) {
          await reply(t("cmd.cyclethinking.none"));
          return REFUSED;
        }
        await reply(t("cmd.cyclethinking.ok", { level: result.level }));
        return true;
      }

      case "/autocompact": {
        const arg = args.toLowerCase();
        if (arg !== "on" && arg !== "off") {
          const state = await rpc.requireClient().getState();
          await reply(
            t("cmd.autocompact.usage", { state: state.autoCompactionEnabled ? t("common.on") : t("common.off") })
          );
          return REFUSED;
        }
        await rpc.requireClient().setAutoCompaction(arg === "on");
        await reply(t("cmd.autocompact.ok", { state: arg === "on" ? t("common.enabled") : t("common.disabled") }));
        return true;
      }

      case "/autoretry": {
        const arg = args.toLowerCase();
        if (arg !== "on" && arg !== "off") {
          // RpcSessionState exposes no autoRetry query field — usage only.
          await reply(t("cmd.autoretry.usage"));
          return REFUSED;
        }
        await rpc.requireClient().setAutoRetry(arg === "on");
        await reply(t("cmd.autoretry.ok", { state: arg === "on" ? t("common.enabled") : t("common.disabled") }));
        return true;
      }

      case "/sessions": {
        await replySessionList(rpc, reply);
        return true;
      }

      case "/switch": {
        const state = await rpc.requireClient().getState();
        if (state.isStreaming) {
          await reply(t("cmd.switch.streaming"));
          return REFUSED;
        }
        const index = Number.parseInt(args, 10);
        if (!args || Number.isNaN(index) || index < 1) {
          await reply(t("cmd.switch.usage"));
          return REFUSED;
        }
        const sessions = listSessions(resolveSessionDir(rpc)).slice(0, 10);
        const target = sessions[index - 1];
        if (!target) {
          await reply(t("cmd.switch.outOfRange", { index }));
          return REFUSED;
        }
        const result = await rpc.requireClient().switchSession(target.path);
        await reply(result.cancelled ? t("cmd.switch.cancelled") : t("cmd.switch.ok", { file: target.file }));
        if (!result.cancelled) {
          ctx.sessionMirror?.rebase(await ctx.sessionMirror.currentSessionFile());
        }
        return true;
      }

      // --- TUI ↔ Matrix 会话镜像 ------------------------------------------------
      case "/attach": {
        if (!ctx.sessionMirror) {
          await reply(t("cmd.attach.unavailable"));
          return REFUSED;
        }
        await reply(await ctx.sessionMirror.attach());
        return true;
      }

      case "/detach": {
        if (!ctx.sessionMirror) {
          await reply(t("cmd.attach.unavailable"));
          return REFUSED;
        }
        await reply(await ctx.sessionMirror.detach());
        return true;
      }

      case "/reload": {
        // /reload all (issue #55): every rpc of the instance, idle ones only.
        if (args === "all") {
          if (!ctx.allRpcs) {
            await reply(t("cmd.reload.allUnavailable"));
            return REFUSED;
          }
          await reply(t("cmd.reload.allInProgress"));
          const result = await restartIdleRpcs(ctx.allRpcs());
          await reply(formatReloadAllResult(result));
          return true;
        }
        await reply(t("cmd.reload.inProgress"));
        try {
          await rpc.restart();
          const state = await rpc.requireClient().getState();
          await reply(t("cmd.reload.ok", { model: state.model?.id ?? "unknown" }));
        } catch (err) {
          await reply(t("cmd.reload.failed", { message: errorMessage(err) }));
        }
        return true;
      }

      // --- Hot update (/update family, 桥自更新 spec) -------------------------
      case "/update": {
        // 同步段固定顺序(§5.3 硬契约):①子命令分派(check/cancel)→ ②同步
        // 守卫链(root/管理房/参数)→ ③编排分支 CAS 占位 —— 全部在编排器的
        // handleCommand 内零 await 完成,首个 await 之前占位已落定(async 函数
        // 首个 await 前同步执行)。预告回执完成后立即返回 true;等待/安装/
        // 重启由编排器后台循环驱动,不 await 进命令调用栈。未装配不落回 pi
        // (落回会把命令文本喂给模型),回 unavailable 文案(recap 先例的反例)。
        if (!ctx.updater) {
          await reply(t("cmd.update.unavailable"));
          return REFUSED;
        }
        return await ctx.updater.handle(args, {
          reply,
          adminRoom: ctx.adminRoom === true,
          allRpcs: ctx.allRpcs ?? (() => [rpc]),
          audit: ctx.audit,
        });
      }

      // --- Model / thinking --------------------------------------------------
      case "/model": {
        if (!args) {
          const models = await rpc.requireClient().getAvailableModels();
          if (models.length === 0) {
            await reply(t("cmd.model.none"));
            return true;
          }
          const current = await rpc.requireClient().getState();
          const list = models
            .map((m) => `• ${m.provider}/${m.id}${sameModel(m, current.model) ? t("cmd.model.currentMarker") : ""}`)
            .join("\n");
          await reply(t("cmd.model.list", { list }));
          return true;
        }
        // 解析规则单点(2026-10-27 扫描批次):引用判定走 config.parseModelRef,
        // 裸 id 匹配落 model-switch(与预设/降级链共用),这里只管回执与 setModel。
        const parsed = parseModelRef(args);
        let applied: { provider: string; id: string };
        if (parsed) {
          applied = parsed;
        } else {
          const models = await rpc.requireClient().getAvailableModels();
          const match = findModelMatch(models, args.trim());
          if (!match) {
            await reply(t("cmd.model.notFound", { id: args.trim() }));
            return REFUSED;
          }
          applied = match;
        }
        // 回执带厂商(issue #344):只回裸 id 会丢掉刚选中的 provider;上游返回
        // 缺字段/空串时回落到请求参数(真值判断,避免拼出孤零零的 '/')。
        const result = (await rpc.requireClient().setModel(applied.provider, applied.id)) as {
          provider?: string;
          id?: string;
        };
        const provider = result.provider || applied.provider;
        const id = result.id || applied.id;
        await reply(t("cmd.model.ok", { model: `${provider}/${id}` }));
        return true;
      }

      case "/models": {
        const models = await rpc.requireClient().getAvailableModels();
        if (models.length === 0) {
          await reply(t("cmd.model.none"));
          return true;
        }
        const current = await rpc.requireClient().getState();
        await reply(
          models
            .map((m) => `• ${m.provider}/${m.id}${sameModel(m, current.model) ? t("cmd.model.currentMarker") : ""}`)
            .join("\n")
        );
        return true;
      }

      case "/thinking": {
        if (!args) {
          const state = await rpc.requireClient().getState();
          await reply(t("cmd.thinking.usage", { level: state.thinkingLevel }));
          return REFUSED;
        }
        await rpc.requireClient().setThinkingLevel(args as Parameters<RpcClient['setThinkingLevel']>[0]);
        await reply(t("cmd.thinking.ok", { level: args }));
        return true;
      }

      // --- Session info / export ---------------------------------------------
      case "/session":
      case "/cost": {
        const stats = await rpc.requireClient().getSessionStats();
        await reply(
          [
            t("cmd.session.sessionId", { id: stats.sessionId }),
            t("cmd.session.messages", { count: stats.totalMessages }),
            t("cmd.session.tokens", { count: stats.tokens.total }),
            t("cmd.session.cost", { cost: `$${stats.cost.toFixed(4)}` }),
          ].join("\n")
        );
        return true;
      }

      case "/status": {
        const state = await rpc.requireClient().getState();
        const modelName = state.model
          ? `${state.model.provider}/${state.model.name || state.model.id}`
          : "unknown";
        await reply(t("cmd.status.ok", { model: modelName, streaming: state.isStreaming ? t("common.yes") : t("common.no") }));
        return true;
      }

      case "/name": {
        if (!args) {
          await reply(t("cmd.name.usage"));
          return REFUSED;
        }
        await rpc.requireClient().setSessionName(args);
        await reply(t("cmd.name.ok", { name: args }));
        return true;
      }

      case "/export": {
        const result = await rpc.requireClient().exportHtml(args || undefined);
        await reply(t("cmd.export.ok", { path: result.path }));
        return true;
      }

      // --- Bash ----------------------------------------------------------------
      case "/bash": {
        if (!args) {
          await reply(t("cmd.bash.usage"));
          return REFUSED;
        }
        const release = ctx.bashTracker?.track(rpc, args);
        try {
          const result = await rpc.bash(args);
          await reply(formatBashReply(args, result, false, ctx.bashOutputLimit));
          return true;
        } catch (err) {
          // 超时弃权(票 #220):报已等待时长与调法,其余照旧透传外层。
          const timeoutText = bashTimeoutText(err);
          if (timeoutText) {
            await reply(timeoutText);
            return true;
          }
          throw err;
        } finally {
          release?.();
        }
      }

      case "/bashstop": {
        const inflight = ctx.bashTracker?.list(rpc) ?? [];
        if (inflight.length === 0) {
          await reply(t("cmd.bashstop.none"));
          return true;
        }
        const lines = inflight.map(
          (entry) => `- \`${entry.command}\`${t("cmd.bashstop.running", { elapsed: formatElapsed(Date.now() - entry.startedAt) })}`
        );
        await rpc.requireClient().abortBash();
        await reply(t("cmd.bashstop.ok", { count: inflight.length, lines: lines.join("\n") }));
        return true;
      }

      // --- Skills(技能发现,spec #214)----------------------------------------
      case "/skills": {
        // 只列技能;无参数、不支持过滤(带参数也不产生过滤效果)。查询失败
        // 落既有 catch 管道的 cmd.generic.error 回执,不新增错误分支。
        const commands = await rpc.requireClient().getCommands();
        await reply(formatSkillsList(commands));
        return true;
      }

      // --- MCP 服务器管理(spec #246)------------------------------------------
      case "/mcp": {
        // 未装配 → 「未启用」回执,绝不落回 pi:/mcp 不是 pi 的会话命令,
        // 透传只会换来模型对不存在的命令一本正经的幻觉回复。
        if (!ctx.mcp) {
          await reply(t("cmd.mcp.unwired"));
          return REFUSED;
        }
        // adminRoom 守卫(判定由 router 按本消息预绑定,含多工程管理房间
        // 口径):非管理员礼貌拒绝,不给拓扑信息。
        if (!ctx.mcp.adminAllowed) {
          await reply(t("cmd.mcp.forbidden"));
          return REFUSED;
        }
        await handleMcpCommand(args, ctx.mcp, reply, ctx.audit);
        return true;
      }

      // `/help` is eaten by Element Web's composer before it ever reaches the
      // server, so the listing needs a name the client does not own. `/commands`
      // is the one to advertise; `/pi-help` is the literal form for anyone who
      // looks for the bridge behind pi.
      case "/help":
      case "/commands":
      case "/pi-help": {
        await reply(helpText());
        return true;
      }

      // --- Fallthrough: extension commands, skills, prompt templates -----------
      default: {
        // /skill:name, /template and extension commands are expanded by pi
        // itself. Always forward: pi's prompt treats unknown commands as plain
        // text and expands skills/templates, so a whitelist here would break
        // /skill: (skills are never in get_commands).
        ctx.onTurnStarted?.();
        await rpc.prompt(trimmed);
        return true;
      }
    }
  } catch (err) {
    // 命令名进日志(F5 顺手):「谁遭殃」一眼可查 —— 例:登录成功触发的自动
    // 重启连带击杀在途命令时,回执只有笼统文案,日志必须能对上是哪条命令。
    logger.error(`❌ command execution failed [${commandWord}]: ${errorMessage(err)}`);
    await reply(t("cmd.generic.error", { message: errorMessage(err) }));
    return true;
  }
}

/** 统一 /help 文本:Pi 原生组 → 桥增强组 → 透传说明 → 管理组(auth 侧拥有,
 *  见 admin-commands 的 adminCommandHelpText)。 */
function helpText(): string {
  return [
    t("cmd.help.group.pi"),
    "",
    t("cmd.help.group.bridge"),
    "",
    t("cmd.help.passthrough"),
    "",
    adminCommandHelpText(),
  ].join("\n");
}
