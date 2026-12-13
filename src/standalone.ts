/**
 * Standalone entry — runs the bridge as its own process (systemd-friendly),
 * talking to pi over RPC mode instead of living inside pi as an extension.
 *
 * Usage:
 *   node dist/standalone.js [--workdir <dir>] [--pi-cli <path>] [--session-dir <dir>] [--debug]
 *
 * Architecture:
 *   Messenger (Matrix/Telegram/...) ──> bridge ──> pi --mode rpc (JSONL over stdio)
 *   Messenger <── replies <────────── bridge <── agent events (stdout JSONL)
 */

import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { AUDIT_EVENTS, AuditLog } from "./audit/audit-log.js";
import { ChallengeAuth } from "./auth/challenge-auth.js";
import { migrateAliasChannelKeys } from "./auth/channel-keys.js";
import {
  attachmentsDirectory,
  attachmentsMaxBytes,
  bashTimeoutMinutes,
  ConfigStore,
  diskHardMb,
  diskSoftMb,
  heapAlertPercent,
  heartbeatIntervalSeconds,
  inboxMode,
  managementRoomId,
  presetProblems,
  resolveLanguage,
  rpcRespawnLimit,
  runtimeLayout,
  THINKING_LEVELS,
} from "./config.js";
import { resolveSendableFile } from "./control/file-policy.js";
import type { ControlSession } from "./control/protocol.js";
import { SendFilesError } from "./control/protocol.js";
import { type HandlerResult, handleSendFiles } from "./control/send-files.js";
import { type ControlServerHandle, startControlServer } from "./control/server.js";
import { ControlSessionRegistry } from "./control/session-registry.js";
import { resolveSendTarget } from "./control/targets.js";
import { TurnRoomTracker } from "./control/turn-room.js";
import { errorMessage } from "./errors.js";
import { truncateLine } from "./formatting.js";
import { setLocale, t } from "./i18n/index.js";
import { buildLegacyMigrationPlan, runLegacyMigration } from "./legacy-migration.js";
import { acquireLock, releaseLock } from "./lock.js";
import { logger, parseLogLevel, setLogLevel } from "./logger.js";
import { applyProxySettings, proxyChildEnv, redactProxyUrl } from "./proxy.js";
import { ReminderClock } from "./reminders/reminder-clock.js";
import type { ReminderEntry } from "./reminders/reminder-store.js";
import { ReminderStore } from "./reminders/reminder-store.js";
import { CRASH_EXIT_CODE, CRASH_NOTIFY_TIMEOUT_MS, createCrashGuard } from "./resilience/crash-guard.js";
import { diskFreeBytes } from "./resilience/disk-free.js";
import { Heartbeat } from "./resilience/heartbeat.js";
import { clearManualStop, manualStopMarkerPath, markManualStop } from "./resilience/manual-stop.js";
import { ResourceGuard } from "./resilience/resource-guard.js";
import { WriteFailureRecorder } from "./resilience/write-failure.js";
import type { PersistedAttachmentEntry } from "./rpc/attachment-ledger.js";
import { createMcpOrchestration } from "./rpc/command-map.js";
import { createMessageRouter } from "./rpc/message-router.js";
import { PiRpc } from "./rpc/pi-rpc.js";
import { PmctlController } from "./rpc/pmctl-controller.js";
import { ProjectManager } from "./rpc/project-manager.js";
import { consumeQueueSnapshots, type QueueSnapshotEntry, QueueSnapshotStore } from "./rpc/queue-snapshots.js";
import { ScheduleClock } from "./schedule/schedule-clock.js";
import { fireScheduledTask } from "./schedule/schedule-fire.js";
import { ScheduleInbox } from "./schedule/schedule-inbox.js";
import { DEFAULT_INSTANCE_KEY, schedulePaths, schedulerChildEnv, schedulerSpawnArgs } from "./schedule/schedule-paths.js";
import type { ScheduledTask } from "./schedule/task-store.js";
import { TaskStore } from "./schedule/task-store.js";
import { createShutdownChain } from "./shutdown-chain.js";
import { ensureSpaceAndManagementRoom } from "./space-topology.js";
import { createStartupState, runStartupHeals } from "./startup-state.js";
import { JsonStateFile } from "./state/json-file.js";
import { AttachmentStore } from "./transports/attachments.js";
import { FileEventLedger } from "./transports/event-ledger.js";
import type { RoomOps } from "./transports/interface.js";
import { EncryptedRoomUnsupportedError, MatrixProvider } from "./transports/matrix.js";
import { createMatrixClient } from "./transports/matrix-client.js";
import type { ExternalMessage, SendOptions } from "./types.js";
import { consumePendingUpdate, PendingUpdateStore, pendingUpdatePath } from "./update/pending-update.js";
import { UpdateOrchestrator } from "./update/updater.js";
import { runUpgrade } from "./update/upgrade.js";
import { readBridgeVersion } from "./version.js";
import { suppressKnownWarnings } from "./warnings.js";
import { resolveWorkdir } from "./workdir.js";

suppressKnownWarnings();

function parseArgs(argv: string[]): { workdir?: string; logLevel?: string } {
  const result: { workdir?: string; logLevel?: string } = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    switch (arg) {
      case "--workdir":
        result.workdir = argv[++i];
        break;
      case "--level":
        result.logLevel = argv[++i];
        break;
      case "--setup":
      case "--configure":
        console.warn(t("cli.arg.deprecatedSetup"));
        break;
      case "--pi-cli":
        console.warn(t("cli.arg.deprecatedCliPath"));
        i++;
        break;
      case "--session-dir":
        console.warn(t("cli.arg.deprecatedSessionDir"));
        i++;
        break;
      case "--debug":
        console.warn(t("cli.arg.deprecatedDebug"));
        break;
      default:
        console.warn(t("cli.arg.unknown", { arg }));
    }
  }
  return result;
}

export async function main(argv: string[] = process.argv.slice(2)): Promise<void> {
  // ---- 布局解析 + 旧布局迁移(spec #258 票03)--------------------------------
  // 进程内第一件事:经 runtimeLayout()(config.ts 的进程内唯一布局实例,
  // 与 cli.ts 及其余消费模块同源缓存)解析三根分离布局(configDir/dataDir/
  // stateDir,票01),并在拿单实例锁「之前」执行旧布局迁移(票02 时序冻结)
  // —— 旧 ~/.pi 下的 Matrix 存储/crypto/附件/状态叶子(含非 Windows 的配置
  // 文件)先搬进新家,之后锁、ConfigStore、Matrix SDK 存储才在新位置落盘。
  // 迁移逐项独立、失败只警告不抛(runLegacyMigration 内建),绝不卡死启动;
  // 迁移清单经日志缝(logger.info/warn)可见,这里不再重复包装。迁移日志
  // 先于语言解析:此时 locale 还是默认值,属已知可接受(语言要读配置,配置
  // 要等迁移搬家)。
  const layout = runtimeLayout();
  const migration = runLegacyMigration({
    plan: buildLegacyMigrationPlan({ platform: process.platform, homedir: os.homedir(), layout }),
  });
  if (migration.failed.length > 0) {
    // Continuing would let the bridge create the new-home paths, so the next
    // start would see "both exist" and silently abandon the legacy data
    // forever. Stop before any new path is written; the next start retries.
    console.error(
      t("migration.failedAbort", {
        count: migration.failed.length,
        labels: migration.failed.map((f) => f.item.label).join(", "),
      })
    );
    process.exit(1);
  }

  // Single-instance guard (lockPath injected from the resolved layout)
  if (!acquireLock(layout.lockPath)) {
    console.error("[bridge] another pi-courier instance is already running — exiting");
    process.exit(1);
  }

  // One load, one in-memory copy for the whole process; everything below —
  // including first-run workdir resolution — reads and writes through it.
  // There is no direct loadConfig/saveConfig use left in this file.
  // NOTE: resolve `config` only AFTER store.update calls are done — update()
  // replaces the in-memory object, so an earlier alias would go stale.
  const store = new ConfigStore();

  // 语言解析(issue #83)必须在 parseArgs 之前:废弃参数警告跟随语言。
  const language = resolveLanguage(store.get());
  setLocale(language.locale);
  if (language.source === "system" || language.source === "default") {
    logger.info(
      t(
        language.source === "system" ? "startup.language.system" : "startup.language.default",
        // 配置文件路径经布局注入(spec #258 票03):文案不再硬编码 ~/.pi。
        { locale: language.locale, path: layout.configPath }
      )
    );
  }

  const args = parseArgs(argv);
  // 项目预设与降级链的启动校验(issue #119/#121):只提示不拦截 —— 坏条目
  // 在应用/切换时被跳过,绝不让一条手编错误挡住进程启动。
  for (const problem of presetProblems(store.get())) {
    if (problem.code === "modelRef") {
      logger.warn(t("startup.preset.badModelRef", { path: problem.path, value: problem.value ?? "" }));
    } else if (problem.code === "thinkingLevel") {
      logger.warn(
        t("startup.preset.badThinkingLevel", {
          path: problem.path,
          value: problem.value ?? "",
          allowed: THINKING_LEVELS.join(", "),
        })
      );
    } else {
      logger.warn(t("startup.preset.badFallbacksList", { path: problem.path }));
    }
  }
  const workdir = await resolveWorkdir(args.workdir, store, undefined, (wd) =>
    logger.info(t("startup.workdirSaved", { workdir: wd, path: layout.configPath }))
  );
  const config = store.get();
  const sessionDir = config.sessionDir;
  const cliPath = config.cliPath;

  // Log level: CLI --level > config.logLevel > default "info"
  const cliLevel = args.logLevel ? parseLogLevel(args.logLevel) : undefined;
  const configLevel = typeof config.logLevel === "string" ? parseLogLevel(config.logLevel) : undefined;
  setLogLevel(cliLevel ?? configLevel ?? "info");

  // ---- durable state (issue #114 + spec #258 票03) ---------------------------
  // stateDir(0700,布局解析的状态根)收桥的派生状态文件:磁盘是备份,内存
  // 是热路径。心跳/审计/台账/快照/人工停止标记全部落 stateDir(旧
  // ~/.pi/pi-courier-state/ 的五个叶子已由启动期迁移平移进来);配置在
  // configDir、Matrix SDK 存储在 dataDir、PID 锁在 stateDir,各归各根。
  // 路径先于启动期硬阈值派生:人工停止标记必须在任何退出路径之前清除
  // (否则上次 stop 留下的标记会让看门狗一直跳过,连硬退崩溃循环都不拉起)。
  const stateDir = layout.stateDir;
  const manualStopMarker = manualStopMarkerPath(stateDir);
  clearManualStop(manualStopMarker);

  // ---- resource guard: startup disk hard threshold (spec #247 票04) -----------
  // 资源守卫先于一切网络接线构造并做启动期硬阈值检查(proxy/Matrix 连接/pi
  // 拉起都在其后):低于硬阈值只写死因日志即退、不发管理房留言 —— 「满盘 →
  // systemd 拉起 → 启动检查又硬退」的循环每轮不重连网络、不刷管理房,循环
  // 代价收敛为本地日志一行 + systemd StartLimitBurst 熔断(README 见)。
  // 异常退出进行中(崩溃守卫/磁盘硬阈值):信号处理器不得写人工停止标记 ——
  // 否则真崩溃会被看门狗当成「运维主动停止」而不再拉起。
  let abnormalExit = false;
  const resourceGuard = new ResourceGuard({
    readDiskFreeBytes: () => diskFreeBytes(workdir),
    notify: (message) => {
      const mgmtRoom = managementRoomId(store.get());
      // false = 当前投不出去(未配管理房/启动期 Matrix 尚未连接):资源守卫
      // 会保留告警翻转状态,下一 tick 重试 —— 启动期软告警不会被永久吞掉。
      if (!mgmtRoom || !matrix?.isConnected) return false;
      // 必须接 catch:sendReplyStrict 在未连接/发送失败时 reject,而
      // process 上的 unhandledRejection 崩溃守卫会把一条软告警发送失败
      // 升级成非零退出(可能形成崩溃循环)。同文件其他同类调用一律静默。
      void sendReplyStrict(mgmtRoom, message).catch(() => {});
      return true;
    },
    onHardExit: (message) => {
      abnormalExit = true;
      // 与 L1 同一条「留言 + 退出」语义(spec #247 L3):先尽力把死因留言
      // 发出去(整条限时,超时放弃),再断 transport 走退出链 —— 原来是
      // fire-and-forget 紧接着断连,死因留言存在竞态,可能永远发不出去。
      void (async () => {
        const mgmtRoom = managementRoomId(store.get());
        if (mgmtRoom && matrix?.isConnected) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, CRASH_NOTIFY_TIMEOUT_MS);
            timer.unref?.();
            sendReplyStrict(mgmtRoom, message)
              .catch(() => {})
              .finally(() => {
                clearTimeout(timer);
                resolve();
              });
          });
        }
        try {
          await shutdownChain.shutdown("disk hard threshold", CRASH_EXIT_CODE);
        } finally {
          process.exit(CRASH_EXIT_CODE);
        }
      })();
    },
    log: (message) => logger.error(message),
    softBytes: diskSoftMb(config) * 1024 * 1024,
    hardBytes: diskHardMb(config) * 1024 * 1024,
    heapAlertPercent: heapAlertPercent(config),
  });
  if (resourceGuard.startHardThresholdBreached()) {
    releaseLock(layout.lockPath);
    process.exit(CRASH_EXIT_CODE);
  }

  // ---- outbound proxy (spec #201 票 #203) ------------------------------------
  // 出网代理接线必须先于任何出网:Matrix 客户端创建(底层 request 启动即读
  // 环境变量)、pi 拉起、向导进入都在其后。顺序:解析 → 校验 → 覆写进程
  // 环境(大小写两套)→ 装配 undici 代理调度器(桥自己的 fetch 腿)。无代
  // 理时 applyProxySettings 零动作,行为与旧版直连逐字节一致;手编错误
  // (如 socks5://)在此抛双语提示,进程经底部 catch 停下,不留连接超时。
  const proxySettings = applyProxySettings(config);
  if (proxySettings.source !== "none") {
    logger.info(t("proxy.active", { proxy: redactProxyUrl(proxySettings.proxy!), source: proxySettings.source, path: layout.configPath }));
  }

  // ---- startup state (spec #99 票7 / #106) ----------------------------------
  // 组合根的三块启动期状态(配对码去向、收养许可、自愈编排)收进可注入
  // 模块,先于一切使用它的接线构造:ChallengeAuth 的回调从第一天就指向
  // 已构造的槽 —— 不再有「先声明、约 200 行后才赋值 + 注释保平安」的
  // 晚绑定;槽未接线时配对码进缓冲,接线后补发。
  const startup = createStartupState({ store });
  const auth = new ChallengeAuth(
    (code, username) => {
      logger.info(`🔐 Challenge code for @${username}: ${code}`);
      void startup.sendPairingNotice(
        t("startup.pairingNotice", { username, code })
      );
    },
    (message, level) => logger.info(`[auth:${level ?? "info"}] ${message}`)
  );
  // Auth state persistence flows through command effects (admin-commands.ts)
  // applied by the router via the injected store — the engine never saves.
  if (config.auth) {
    auth.loadFromConfig(config.auth);
  }

  // ---- transports ------------------------------------------------------------
  // A plain registry (no manager class): each configured transport is wired
  // inline below. Matrix additionally carries the RoomOps capability, which
  // is handed to the router separately (only the /pmctl path consumes it).
  // 单 adapter 直连(spec #72 票8/C8):Transport 字符串注册表是只有一个
  // 实现的假想 seam —— 按同文件 RoomOps 注释的自我标准降级为组合根内部
  // 细节。第二个消息 transport 真正出现时,在这里重新立 seam。
  let matrix: MatrixProvider | undefined;
  let roomOps: RoomOps | undefined;

  if (config.matrix?.homeserverUrl && config.matrix?.accessToken) {
    // 赋值给外层变量(内层 const 会遮蔽,导致 !matrix 恒真——真机冒烟抓到)
    matrix = new MatrixProvider(
      config.matrix,
      (chatId) => auth.isChannelEnabled(chatId),
      // Matrix SDK 存储路径注入缝(spec #258 票03):组合根把布局解析的
      // dataDir 叶子经工厂闭包注入 SDK 客户端 —— 存储落 dataDir/matrix-store.json
      // 与 dataDir/matrix-crypto(旧 ~/.pi 带前缀的两者已由启动期迁移搬入),
      // provider 与工厂类型签名保持不变。
      (cfg) =>
        createMatrixClient(cfg, {
          storagePath: layout.matrixStorePath,
          cryptoDir: layout.matrixCryptoDir,
        }),
    );
    // Attachment intake (issue #66): the store needs the Matrix client for
    // downloads, so it is created here and handed to the provider. Both read
    // config at construction time — changes take effect on restart like every
    // other config field.
    const attachments = new AttachmentStore(
      {
        rootDir: attachmentsDirectory(config),
        maxBytes: attachmentsMaxBytes(config),
      },
      matrix.mediaSource,
      // 磁盘类写失败聚合(spec #247 票04):TDZ 闭包次序,recordDiskWriteFailure
      // 声明在 stateDir 区,运行期(首个附件落盘)才被调用。
      (err) => recordDiskWriteFailure("attachment")(err)
    );
    matrix.setAttachmentStore(attachments);
    roomOps = matrix.roomOps;
  }

  if (!matrix) {
    // No Matrix config yet — do NOT exit. Under systemd/docker restart
    // policies an exit(1) here crash-loops the service and makes
    // `pi-courier setup` unreachable (exec fails while restarting).
    // Stay up and wait for configuration instead.
    logger.warn("⚠️ Matrix connection not configured (missing homeserver or access token).");
    logger.warn("   Run `pi-courier setup` to finish configuration, then restart the service.");
    logger.warn("   Waiting for configuration… (Ctrl+C / SIGTERM to quit)");
    await new Promise<never>(() => {
      // Keep the event loop alive — a bare promise has no handles, so the
      // process would exit immediately instead of waiting for configuration.
      setInterval(() => {}, 60_000);
    });
  }

  // ---- outbound control channel (spec #393) --------------------------------
  // Loopback only; every pi child gets a token pinned to its session (fixed
  // room for a project process, the serving room for the shared default one).
  // A failed bind is logged and the bridge keeps running: sending is an add-on,
  // not a startup precondition.
  let controlServer: ControlServerHandle | undefined;
  let controlSendHandler: ((request: unknown, session: ControlSession) => Promise<HandlerResult>) | undefined;
  let currentRoomResolver: () => string | undefined = () => undefined;
  const controlNotReady = (): HandlerResult => ({
    status: 503,
    body: { ok: false, error: { code: "not_ready", message: t("control.error.notReady") } },
  });
  const controlRegistry = new ControlSessionRegistry();
  try {
    controlServer = await startControlServer({
      registry: controlRegistry,
      handler: async (request, session) => (controlSendHandler ? controlSendHandler(request, session) : controlNotReady()),
      health: () => ({ ready: matrix?.isConnected === true, version: readBridgeVersion() ?? "unknown" }),
      operator: { kind: "operator", workdir: os.homedir() },
      stateFile: path.join(stateDir, "control.json"),
      version: readBridgeVersion() ?? "unknown",
      log: (line) => logger.warn(`[control] ${line}`),
    });
    logger.info(`🎛️ outbound control channel: ${controlServer.url}`);
  } catch (err) {
    logger.warn(`outbound control channel unavailable: ${errorMessage(err)}`);
  }
  const controlEnv = (token: string): Record<string, string> =>
    controlServer
      ? {
          PI_COURIER_CONTROL_URL: controlServer.url,
          PI_COURIER_CONTROL_TOKEN: token,
          PI_COURIER_LOG_PATH: layout.runLogPath,
        }
      : {};
  const defaultControlToken = controlRegistry.register({
    kind: "default",
    workdir,
    currentRoom: () => currentRoomResolver(),
  });

  // ---- scheduled tasks: paths (spec #401) ----------------------------------
  // Declared here because every spawn site needs them: the `-e` arg, the
  // per-instance child environment, and the ProjectManager a few lines below.
  const schedPaths = schedulePaths(stateDir);

  // ---- pi RPC -------------------------------------------------------------
  // --continue: resume the most recent session on restart (same as `pi -c`),
  // so bridge/service restarts and /reload keep the conversation context.
  // -e <scheduler>: the default process needs the extension exactly like a
  // project process does — single-project mode is the common deployment, and an
  // instance without it cannot offer a scheduled task at all (the model then
  // improvises with a systemd timer). Project instances get the same list from
  // `baseOptions.args` below.
  const rpcArgs: string[] = ["--continue", ...schedulerSpawnArgs()];
  if (sessionDir) {
    rpcArgs.push("--session-dir", sessionDir);
  }
  // ---- rpc respawn wiring (spec #247 票05) ------------------------------------
  // pi 子进程意外崩溃的自动拉起配置:默认 rpc 与项目子进程共用同一包装类,
  // 两个接线点同款注入 —— 项目进程自动获得同款自愈。达上限的告警经管理房
  // 下发(文案双表,标签区分默认/项目进程)。
  const rpcRespawn = {
    limit: rpcRespawnLimit(config),
    onGiveUp: (broken: PiRpc) => {
      const mgmtRoom = managementRoomId(store.get());
      if (!mgmtRoom || !matrix?.isConnected) return;
      void sendReplyStrict(
        mgmtRoom,
        t("resilience.rpcRespawnGaveUp", {
          label: broken.label ?? t("resilience.rpcLabelDefault"),
          count: String(rpcRespawnLimit(config)),
        })
      ).catch(() => {});
    },
  };
  const rpc = new PiRpc({
    cliPath,
    cwd: workdir,
    args: rpcArgs,
    // 调度器子环境与 `-e` 同处必配:工具能加载但读不到收件箱,就只会回一句
    // 「未接线」,模型随即自己写 systemd 单元顶上去。共享 default 实例按
    // `default` 身份上报房间(spec #401 §3)。控制口令牌同批下发(spec #393):
    // default 会话的「当前房间」由悬浮 marker 解析,不来自环境。
    env: {
      ...schedulerChildEnv(schedPaths, DEFAULT_INSTANCE_KEY),
      ...controlEnv(defaultControlToken),
    },
    // 组合根传参(票 #202-#206 评审收尾):生产主路径把已加载的 config 交给
    // RPC 层,spawn 点不再自读配置盘;loadConfig 兜底只留给其他入口自洽。
    proxyConfig: config,
    // bash 自管通道等待上限(票 #220):config bashTimeoutMinutes 派生注入。
    bashTimeoutMs: bashTimeoutMinutes(config) * 60_000,
    respawn: rpcRespawn,
  });

  // ---- scheduled tasks: per-room trackers (spec #401) -----------------------
  // Who last spoke in a room (a created task is filed under that identity, so a
  // fire can never outrank the person who asked) and which room the *shared*
  // default process is serving right now. Both are memory-first: the serving-room
  // file is rewritten on a switch, never per message, because disk stays off the
  // hot path in this codebase.
  const roomRequesters = new Map<string, { userId: string; username: string; transport: string; isGroupChat: boolean }>();
  let servingRoom: { chatId: string; transport: string; updatedAt: number } | undefined;
  /** The shared default process's live turn (spec #393 `current`). Only the
   *  default session reads it; project sessions have a fixed room. */
  const turnRooms = new TurnRoomTracker();
  /** Who last spoke in this room — a fact, recorded for every inbound message: the
   *  scheduler asks it who set a task, whether or not the room ends up being served. */
  const noteSpeaker = (msg: ExternalMessage): void => {
    roomRequesters.set(msg.chatId, {
      userId: msg.userId,
      username: msg.username,
      transport: msg.transport,
      // 定时触发要重放这个形状 —— 房间是私聊还是群聊决定授权路径,猜不得
      // (猜错就是触发静默消失在闸门里,spec #401 实测踩过)。
      isGroupChat: msg.isGroupChat
    });
  };
  /** Which room the shared default process is serving. Only a message the bridge takes
   *  to a prompt may move it (`onRoomServed`): a message stopped by a gate, answered by
   *  the bridge itself, or replayed out of the backlog used to retitle the instance, and
   *  a `schedule_task` issued during room A's turn was filed in room B under B's last
   *  speaker (review #387, round 6). */
  const markServingRoom = (msg: ExternalMessage): void => {
    // 只有真正由共享 default 进程服务的房间才能撑这位「我现在在服务谁」。
    // 自己拥有进程的房间(多项目工程房,或任意模式下的护栏房)一说话就把
    // marker 抢走,会把共享房里的定时任务/`send --to current` 错误地登记到
    // 项目房里 —— 实测:DM 里的一分钟烟雾测试被另一个房间的 10 秒外消息拐跑。
    if (projectManager.usesDedicatedProcess(msg.chatId)) return;
    // The control channel's `current` is live-turn state, not the last room we
    // ever served: a settled conversation must not answer for the next one.
    turnRooms.started(msg.chatId);
    if (servingRoom?.chatId === msg.chatId) return;
    if (servingRoom) {
      // 共享进程在多间房之间来回切换本身就制造歧义:不静默,留一行日志。
      logger.warn(`schedule: shared instance switched rooms ${servingRoom.chatId} → ${msg.chatId}; a task created around this moment belongs to the room that spoke last`);
    }
    servingRoom = { chatId: msg.chatId, transport: msg.transport, updatedAt: Date.now() };
    try {
      fs.writeFileSync(schedPaths.servingFile, JSON.stringify(servingRoom), { mode: 0o600 });
    } catch (err) {
      logger.warn(`serving-room marker write failed: ${errorMessage(err)}`);
    }
  };
  const transportOf = (chatId: string): string => roomRequesters.get(chatId)?.transport ?? "matrix";

  // After a service restart memory starts empty. A scheduler request can only
  // arrive while a message from that very room is being handled — which fills the
  // memory map first — so the fallback never widens what a request may claim; it
  // just keeps the marker readable by hand (and by tests) when nothing has been
  // said yet. The file is bridge-written at 0600; a payload never becomes truth.
  const servingRoomNow = (): { chatId: string; transport: string } | undefined => {
    if (servingRoom) return servingRoom;
    try {
      const parsed = JSON.parse(fs.readFileSync(schedPaths.servingFile, "utf8")) as { chatId?: unknown; transport?: unknown };
      return typeof parsed.chatId === "string" ? { chatId: parsed.chatId, transport: typeof parsed.transport === "string" ? parsed.transport : "matrix" } : undefined;
    } catch {
      return undefined;
    }
  };
  // The default session's `current` is read at request time, never at spawn:
  // this is what makes the shared process correct in single-project mode.
  currentRoomResolver = () => turnRooms.current();

  // ---- multi-project routing -------------------------------------------------
  // Project rooms get their own pi process (isolated cwd/session); DM and
  // unmapped rooms use the shared default Rpc. Agent events from a project
  // process are routed back to the owning room.
  // Declared before sendReply below: outbound 📤 lines resolve their label
  // through labelForRoom (spec #34) — ordering kept explicit so the closure
  // does not rely on hoisting.
  const projectControlTokens = new Map<string, string>();
  const projectManager = new ProjectManager({
    defaultRpc: rpc,
    baseOptions: {
      cliPath,
      // Every instance the bridge starts carries the scheduler extension, so a
      // session reached from a room can offer "do this every weekday at 09:00".
      // Guarded rooms append their own `-e <guard>` and `--no-approve` to these.
      args: ["--continue", ...schedulerSpawnArgs()],
      // The shared default process answers as the `default` instance: its room
      // changes with every conversation, so it resolves the room from the
      // serving-room marker instead of from a name fixed at spawn.
      env: {
        ...schedulerChildEnv(schedPaths, DEFAULT_INSTANCE_KEY),
        ...controlEnv(defaultControlToken),
      },
      proxyConfig: config,
      bashTimeoutMs: bashTimeoutMinutes(config) * 60_000,
      respawn: rpcRespawn,
    },
    onRoomEvent: (_roomId, event, rpc) => {
      router.handleEvent(event, rpc);
    },
    store,
    multiProject: store.get().multiProject === true,
    // A project room is its own scheduler instance, named by its room id: that is
    // what makes the inbox file name the authority on which room asked.
    scheduleEnvFor: (roomId) => schedulerChildEnv(schedPaths, roomId),
    // The control token is pinned to this room and workdir by the bridge; a
    // project child never gets to name either (spec #393).
    controlEnvForRoom: (roomId, projectWorkdir) => {
      // A guarded room's filesystem fence also fences this capability: its
      // token may only send from the workdir, never from the bridge home.
      const guarded = projectManager.projectMap()[roomId]?.guard === true;
      const session: ControlSession = {
        kind: "project",
        workdir: projectWorkdir,
        fixedRoomId: roomId,
        allowHome: !guarded,
      };
      const existing = projectControlTokens.get(roomId);
      if (existing) {
        controlRegistry.registerWithToken(existing, session);
        return controlEnv(existing);
      }
      const token = controlRegistry.register(session);
      projectControlTokens.set(roomId, token);
      return controlEnv(token);
    },
    // 项目预设回执(issue #119):应用/失败各一行,发进项目房。sendReply
    // 声明在下方 —— 与 onRoomEvent → router 同款闭包次序,调用只发生在
    // 进程启动之后,构造期从不触及。
    notifyRoom: (roomId, text) => {
      void sendReply(roomId, "matrix", text);
    },
    // 绑定消失(`/pmctl rm` 或 `/pmctl unbind`)就吊销该房间的控制令牌:
    // unbind 不销毁房间,所以不能等 onRoomRemoved 那套房间级清账。
    onProjectRemoved: (roomId) => {
      projectControlTokens.delete(roomId);
      controlRegistry.revokeRoom(roomId);
    },
  });

  // The control door's actual work, bound once the live client and the project
  // map exist. Requests that arrive earlier (the port is already listening) get
  // not_ready instead of a half-wired dependency.
  if (controlServer) {
    const maxSendBytes = attachmentsMaxBytes(config);
    const bridgeHome = os.homedir();
    const filePolicy = {
      homeDir: bridgeHome,
      deniedPaths: [
        layout.configPath,
        path.join(layout.piHome, "agent"),
        layout.matrixStorePath,
        layout.matrixCryptoDir,
        path.join(bridgeHome, ".ssh"),
        path.join(bridgeHome, ".gnupg"),
        path.join(bridgeHome, ".aws"),
        path.join(bridgeHome, ".kube"),
      ],
      deniedStateDir: layout.stateDir,
      stateLogsDir: layout.stateLogsDir,
    };
    controlSendHandler = async (request, session) => {
      if (!matrix?.isConnected) return controlNotReady();
      return handleSendFiles(request, session, {
        maxBytes: maxSendBytes,
        resolveTarget: (to, active) =>
          resolveSendTarget(to, active, {
            isRoomJoined: (roomId) => matrix!.isRoomJoined(roomId),
            listProjects: () => projectManager.listProjects(),
            trustedUsers: () => store.get().auth?.trustedUsers ?? [],
            resolveDm: (userId) => matrix!.getOrCreateDmRoom(userId),
          }),
        resolveFile: (input, active) =>
          resolveSendableFile(input, {
            workdir: active.workdir,
            maxBytes: maxSendBytes,
            allowHome: active.allowHome !== false,
            ...filePolicy,
          }),
        audit: (entry) => {
          auditLog.append(
            AUDIT_EVENTS.fileSend,
            "system",
            entry.targetRoomId ?? "control",
            `target=${entry.targetKind} room=${entry.targetRoomId ?? "unknown"} files=${entry.files} bytes=${entry.bytes} ok=${entry.ok}${entry.code ? ` code=${entry.code}` : ""}`
          );
        },
        sendText: (roomId, text) => matrix!.sendMessage(roomId, text),
        assertSendable: (roomId) => matrix!.assertSendable(roomId),
        sendFile: async (roomId, file) => {
          try {
            return await matrix!.sendFile(roomId, file);
          } catch (err) {
            if (err instanceof EncryptedRoomUnsupportedError) {
              throw new SendFilesError("e2ee_unavailable", t("control.error.e2eeUnavailable"));
            }
            throw err;
          }
        },
      });
    };
  }

  // ---- message routing ------------------------------------------------------
  // 发送内核(票 #210 评审收尾):失败必须抛出 —— 上线欢迎卡靠它把失败
  // 带进 /pmctl new 的管理房回执附注;其余调用方一律经 sendReply 静默。
  const sendReplyStrict = async (chatId: string, text: string, opts?: SendOptions): Promise<void> => {
    const provider = matrix;
    if (!provider) throw new Error("Transport matrix not found");
    if (!provider.isConnected) throw new Error("Transport matrix not connected");
    await provider.sendMessage(chatId, text, opts);
  };
  const sendReply = async (chatId: string, transport: string, text: string, opts?: SendOptions): Promise<void> => {
    try {
      // transport 参数仅诊断显示(下方日志与错误文案拼贴),不参与 adapter
      // 查找 —— C8 退役注册表后,全文已无按 transport 名寻址的消费方
      // (grep 证实:仅剩字符串插值);签名保留以维持日志口径不变。
      // ExternalMessage.transport 字段本身是路由元数据,照旧携带。
      // opts(spec #364)只有终答点名一处给,其余调用点不传 = 逐字节不变。
      await sendReplyStrict(chatId, text, opts);
      logger
        .withLabel(projectManager.labelForRoom(chatId))
        .debug(`📤 [${transport}] ${truncateLine(text, 500)}`);
    } catch (err) {
      logger.error(`send failed (${transport}): ${errorMessage(err)}`);
    }
  };
  // Silent no-op when the transport is missing/disconnected (typing is best-effort).
  // 票06(spec #299):active=false 供工具流关闭的房间回合结束即停 typing。
  const sendTyping = async (chatId: string, _transport: string, active = true): Promise<void> => {
    if (matrix?.isConnected) await matrix.sendTyping(chatId, active);
  };
  // 已读回执(spec:docs/specs/read-receipts.md):同样是尽力而为 —— 没连上就什幺
  // 也不发生,transport 自己吞错,回执永远不是回复的前置条件。
  const markRead = async (chatId: string, messageId: string): Promise<void> => {
    if (matrix?.isConnected) await matrix.markRead(chatId, messageId);
  };
  const disconnectAll = async (): Promise<unknown> => {
    // Close the control door first: no new file request may outlive the client
    // it would send through.
    await controlServer?.close().catch(() => {});
    return matrix ? matrix.disconnect() : undefined;
  };

  // 配对码去向接线(票7,spec #99 #106):落地目标此刻才存在 —— 交给启动
  // 状态模块持槽;此前到达的配对码已被缓冲,接线即按序补发。不等待:补发
  // 永不阻塞启动(常规路径缓冲为空,这就是一次纯赋值)。
  void startup.wirePairingSink(sendReply);

  // ---- space (organizational) mode -----------------------------------------
  // With the space enabled (multi-project only), the management room is
  // bot-created inside the space at startup; adopting the first DM is
  // reserved for the degraded path (space ensure failed this run). Note:
  // a DM arriving while the ensure is still in flight is served normally
  // but not adopted — same accepted startup-window class as the lazy
  // project-process early events.
  // 收养许可的两态(初值 !isSpaceMode,降级唯一翻转口 allowAdoption)归
  // 启动状态模块持有;router 只拿到只读查询。
  const pmctl = new PmctlController({
    projectManager,
    roomOps,
    store,
    // 任务2 审计整改:认领流闭环需要把 guest 房 enable 为 mentions 频道。
    auth,
    // 上线欢迎卡发送缝(票 #210):/pmctl new 成功后向新项目房发卡。
    // sendReplyStrict 声明在上方,闭包仅在运行期命令处理时触达。
    notifyRoom: sendReplyStrict,
  });

  // ---- durable state (issue #114) --------------------------------------------
  // 目录在此创建(0700);路径本身已在上方派生,供人工停止标记使用。
  try {
    fs.mkdirSync(stateDir, { recursive: true, mode: 0o700 });
  } catch (err) {
    logger.warn(`state dir unavailable (state files degrade to in-memory): ${errorMessage(err)}`);
  }

  // ---- shutdown ----------------------------------------------------------------
  // 共享优雅退出链(spec #247 票01):停 pi RPC → 断 transport → 放单实例锁
  // → 退出。信号路径缺省退出码 0,与历史逐字节一致;崩溃守卫(票03)与
  // 磁盘硬阈值(票04)携带非零码走同一条链,重入标志归链持有。
  // 必须在 heartbeat.start() 之前构造:资源守卫的 onHardExit 闭包引用
  // shutdownChain,启动窗口内 tick 跌破硬阈值时不能撞上 TDZ(否则异常被
  // heartbeat 吞成一行 warn,运行期硬退静默失效)。
  const shutdownChain = createShutdownChain({
    stopRpc: () => rpc.stop(),
    disconnectAll,
    releaseLock: () => releaseLock(layout.lockPath),
    exit: (code) => process.exit(code),
    log: (message) => logger.info(message),
  });
  // 正常信号退出(pi-courier stop / restart)先写人工停止标记:看门狗看到
  // 标记就跳过本轮判定,不会把刚停掉的服务重新拉起。崩溃守卫与磁盘硬阈值
  // 走的是异常路径,刻意不写标记 —— 它们需要被看门狗/ systemd 拉起。
  const handleStopSignal = (signal: string): void => {
    if (!abnormalExit && !shutdownChain.isShuttingDown() && !markManualStop(manualStopMarker)) {
      logger.warn(
        `manual stop marker write failed: ${manualStopMarker} (watchdog may restart the service)`
      );
    }
    void shutdownChain.shutdown(signal);
  };
  process.on("SIGTERM", () => handleStopSignal("SIGTERM"));
  process.on("SIGINT", () => handleStopSignal("SIGINT"));
  // Windows delivers Ctrl+Break (and some service-stop handoffs) as SIGBREAK
  // — SIGTERM never arrives there (evaluation 2026-10-13). POSIX defines the
  // signal too, where it essentially never fires; same shutdown path, so
  // registering it is harmless everywhere.
  process.on("SIGBREAK", () => handleStopSignal("SIGBREAK"));

  // ---- disk write-failure aggregation (spec #247 票04) ------------------------
  // 桥内写路径(状态文件保存:附件台账/队列快照/提醒,审计日志,附件落盘,
  // 事件台账)的磁盘类写失败(ENOSPC/EDQUOT)统一聚合:首条立即告警,之后
  // 指数退避(5 分钟起步、每次翻倍、封顶 1 小时)。各写路径既有降级契约
  // 不变,recorder 只是附加可见性。notify 走 sendReplyStrict(TDZ 闭包次序同上:构造期不
  // 调用,运行期时 sendReplyStrict 已声明)。
  const writeFailures = new WriteFailureRecorder({
    notify: (info) => {
      const mgmtRoom = managementRoomId(store.get());
      if (!mgmtRoom || !matrix?.isConnected) return;
      void sendReplyStrict(
        mgmtRoom,
        t("resilience.writeFailure", { code: info.code, count: String(info.count), sources: info.sources.join("、") })
      ).catch(() => {});
    },
    log: (message) => logger.warn(message),
  });
  const recordDiskWriteFailure =
    (source: string) =>
    (err: unknown): void => {
      try {
        writeFailures.record(source, err);
      } catch {
        // 聚合通道自身失败不放大写路径
      }
    };

  const attachmentsLedger = new JsonStateFile<PersistedAttachmentEntry[]>(
    path.join(stateDir, "pending-attachments.json"),
    [],
    recordDiskWriteFailure("state-file")
  );

  // ---- heartbeat + periodic self-check tick (spec #247 票02) ------------------
  // 周期自检基座:每 tick(默认 30 秒,可配)原子写一个心跳 JSON 到派生
  // 状态目录 —— 外部看门狗(票06/07)判死活与僵死的唯一依据。onTick 接
  // 票04 资源水位守卫(一次 tick 干两件事,定时器不翻倍)。定时器 unref,
  // 不阻碍优雅退出;写失败 fire-and-forget,永不抛。
  const heartbeat = new Heartbeat({
    filePath: path.join(stateDir, "heartbeat.json"),
    intervalMs: heartbeatIntervalSeconds(config) * 1000,
    readDiskFreeBytes: () => diskFreeBytes(workdir),
    onTick: () => resourceGuard.runChecks(),
  });
  heartbeat.start();

  // ---- offline inbox (issue #113):已处理事件台账 -----------------------------
  // JSONL 追加 + 启动压实(7 天窗);首运会话(freshStart)里 stale 维持全丢,
  // 自第二个会话起「stale 且台账没见过」= 离线积压。模式来自 config 派生,
  // off = 与旧版逐字节一致。transport 在装配后回填(与附件仓库同一接缝)。
  const eventLedger = new FileEventLedger(path.join(stateDir, "event-ledger.jsonl"), {
    onDiskWriteFailure: recordDiskWriteFailure("event-ledger"),
  });
  matrix?.setEventLedger(eventLedger, inboxMode(config));

  // ---- queue snapshots (issue #115 阶段2):队列镜像的磁盘半边 ------------------
  // 镜像每次变化(经 router 注入的落盘缝)进/出 queue-snapshots.json;服务级
  // 重启后由下方启动消费补发「未执行」回执。只覆盖多工程项目房 —— 项目房↔
  // 进程映射在 config 里跨重启稳定;单工程默认进程绑运行时 DM,还原会误发
  // 旧房间,按票面保守路线整段不做。
  const queueSnapshots = new QueueSnapshotStore(
    new JsonStateFile<QueueSnapshotEntry[]>(
      path.join(stateDir, "queue-snapshots.json"),
      [],
      // 状态文件保存挂点(spec #247 票04):队列镜像写满盘时同样进聚合,
      // 不再只剩逐条 warn。
      recordDiskWriteFailure("queue-snapshots")
    )
  );

  // ---- /update 热更新(桥自更新 spec §5.5/§5.6):pending-update.json ------
  // 换血完成后、触发重启「之前」由编排器写入(可感知成功,写失败放弃自动
  // 重启);新进程启动时经下方启动消费发「更新完成」回执并销账(consume-once)。
  const pendingUpdateStore = new PendingUpdateStore(pendingUpdatePath(stateDir));

  // ---- /update 编排器(spec §8 组合根):进程内单例状态机 ----------------------
  // 全部执行缝用模块默认实现(undici fetch / 真实 spawn / process.getuid /
  // process.platform / command-map 的全实例探测与等待);唯一必填的 pendingUpdate
  // 指向 stateDir。升级子进程显式带上生效代理增量(桥进程 env 已覆写,#320
  // 再做一层可测的接线;CLI 路径同样注入)。测试缝在
  // tests/update-orchestrator.test.ts 单独构造。
  const updateProxyEnv = proxyChildEnv(proxySettings);
  const updateOrchestrator = new UpdateOrchestrator({
    pendingUpdate: pendingUpdateStore,
    upgrade: (_from, _to, hooks) => runUpgrade({ envOverrides: updateProxyEnv, onProgress: hooks?.onProgress }),
  });

  // ---- audit log (issue #124):敏感动作的追加式证据 ----------------------------
  // audit.jsonl 只追加不改写(排查即证据),10MB 轮转留 2 份;写失败计数到
  // 阈值向管理房告警一次(审计故障不放大成可用性故障,但一定可见)。启动
  // 即写一行 bridge.start —— 顺带当可写性探针,写不进去启动横幅就报警。
  const auditLog = new AuditLog(path.join(stateDir, "audit.jsonl"), {
    onDegraded: (message) => {
      const managementRoom = managementRoomId(store.get());
      if (managementRoom) {
        void sendReply(managementRoom, "matrix", t("audit.degraded", { message }));
      }
    },
    onDiskWriteFailure: recordDiskWriteFailure("audit"),
  });
  auditLog.append(AUDIT_EVENTS.bridgeStart, "system", "", `pi-courier started (pid ${process.pid})`);

  // ---- reminders (issue #117):先落盘再跑,重启不丢 ---------------------------
  // 时钟句柄不跨进程:reminders.json 才是真相,start() 在 transports 连接后
  // 重装载并补起全部定时器,离线窗口过期的提醒立即补投(注明迟到)。
  const reminderStore = new ReminderStore(
    new JsonStateFile<ReminderEntry[]>(
      path.join(stateDir, "reminders.json"),
      [],
      // 状态文件保存挂点(spec #247 票04):提醒落盘失败同样进聚合。
      recordDiskWriteFailure("reminders")
    )
  );
  const reminderClock = new ReminderClock(reminderStore, (delivery) =>
    sendReply(delivery.chatId, delivery.transport, delivery.text)
  );

  // ---- scheduled tasks (spec #401):磁盘是真相,定时器是把手 ----------------
  // 与提醒同一机制:任务落盘才跑,重启后 start() 重新装载并重新排程。不同
  // 的一点:错过的触发一概要跑 —— 迟到的提醒仍是提醒,迟到的执行是今天没人
  // 要的工作。
  const scheduleStore = new TaskStore(
    new JsonStateFile<ScheduledTask[]>(schedPaths.storeFile, [], recordDiskWriteFailure("schedule"))
  );
  const scheduleClock = new ScheduleClock(
    scheduleStore,
    // 注入 = 把存好的命令当成「这个房间的用户刚打进来」送进入站链路:实例
    // 选择、忙碌房间排队、回复绑定、typing、工具卡片、路径护栏全部复用。
    // 诚实回执(spec #401 真机回归):这里曾恒返回 true,于是被 authorizationGate
    // 吞掉的触发照样计入一次运行 —— 任务看着「已跑完」,房间却从未收到命令。
    // 管道说没送进去,就不能记运行,任务继续排程等下一次。
    (task) =>
      fireScheduledTask(task, {
        handleIncoming: (msg) => {
          // 触发就是那一房的一回合:说话人的记录要跟着走;marker 只跟真被服务的消息走(onRoomServed)。共享实例里,`schedule_task`
          // 读的就是这个 marker 决定新任务登记到哪一房 —— 触发不刷新的话,A 房里
          // 的一次触发会让工具把任务登记进最后有人说话的那间 B,并以 B 的发言人
          // 身份运行(评审 #387)。
          noteSpeaker(msg);
          return router.handleIncoming(msg);
        },
        messageFor: scheduledTaskMessage,
        log: (line) => logger.warn(line)
      }),
    (chatId, transport, text) => sendReply(chatId, transport, text)
  );
  /** A fire travels as its creator: there is no authorization bypass, and that is
   *  what caps a task at the privilege of the person who asked for it. */
  const scheduledTaskMessage = async (task: ScheduledTask): Promise<ExternalMessage> => ({
    chatId: task.chatId,
    transport: task.transport,
    username: task.username,
    userId: task.userId,
    timestamp: new Date(),
    messageId: `schedule-${task.id}-${Date.now()}`,
    // 群聊/私聊逐字沿用该房间自己收到的消息形状:授权阶段就按这一项裁决,
    // 之前按「是否项目房」猜,群聊房里的触发被 authorizationGate 静默吐掉。
    // 本进程未见过该房任何消息时(重启后首触发)问一次 transport,再不成才
    // 回退群聊语义(群聊 = 需点名,而触发本就带 wasMentioned)。
    isGroupChat: await fireIsGroupChat(task.chatId),
    // 绑定房与管理房是群聊,其余是单工程模式下的管理员私聊。
    // 不靠 @ 触发的房间模式会把它当成没被点名的消息丢掉,而这类房间恰恰是
    // 定时任务最有用的地方。
    wasMentioned: true,
    origin: "schedule",
    payload: { kind: "text", text: task.command }
  });
  /** DM or group, as the room's own inbound messages report it. Memory first (a
   *  fire always follows a real message in that room at least once), then one
   *  transport lookup, then group semantics — never a guess that can authorize
   *  something the room would not. */
  const fireIsGroupChat = async (chatId: string): Promise<boolean> => {
    const seen = roomRequesters.get(chatId);
    if (seen) return seen.isGroupChat;
    if (matrix) {
      try {
        return await matrix.isRoomGroupChat(chatId);
      } catch (err) {
        logger.warn(`schedule: room shape lookup failed for ${chatId}: ${errorMessage(err)} — treating it as a group chat`);
      }
    }
    return true;
  };
  const scheduleInbox = new ScheduleInbox({
    inboxDir: schedPaths.inboxDir,
    ackFile: schedPaths.ackFile,
    rejectFile: schedPaths.rejectFile,
    seen: new JsonStateFile<string[]>(schedPaths.seenFile, [], recordDiskWriteFailure("schedule")),
    store: scheduleStore,
    clock: scheduleClock,
    // 房间来自文件名(子进程写不出别人的身份):非 default 实例的 key 就是房间号。
    roomOfInstance: (instanceKey) =>
      instanceKey === DEFAULT_INSTANCE_KEY ? undefined : { chatId: instanceKey, transport: transportOf(instanceKey) },
    claimsRoomFor: (instanceKey, chatId) => instanceKey === DEFAULT_INSTANCE_KEY && servingRoomNow()?.chatId === chatId,
    transportOf,
    isAdminRoom: (chatId) => managementRoomId(store.get()) === chatId,
    requesterOf: (chatId) => {
      // The scheduler tool runs inside a turn: file it under that turn's
      // starter, not the room's last speaker (a mid-turn message from someone
      // else must not become the task's identity). The last-speaker map is
      // only a fallback for a room the router has not seen a turn in yet.
      const turnStarter = router.requesterForRoom(chatId);
      if (turnStarter) return turnStarter;
      const seen = roomRequesters.get(chatId);
      return seen ? { userId: seen.userId, username: seen.username } : undefined;
    },
    // 访客与 /remind 同线:周期运行是安排好的主动发送,不因走工具而放行。
    isGuestRequester: (userId, transport) => auth.isGuestUser(userId, transport)
  });

  // 离线积压结算冻结信号(#136 修法B):onMessage 在 connect() resolve 前
  // 就接好,初始同步的 replayed 积压先于「transports connected」进缓冲,旧
  // 5s 定时器会在未连接里开火、征询发不出去按忽略丢积压。信号在连接阶段
  // 结束后统一放行(成功或已处理的失败分支都放 = 降级态回旧语义)。
  let releaseBacklogSettle!: () => void;
  const backlogTransportsReady = new Promise<void>((resolve) => {
    releaseBacklogSettle = resolve;
  });

  const router = createMessageRouter({
    projectManager,
    auth,
    sendReply,
    sendTyping,
    markRead,
    roomOps,
    store,
    pmctl,
    // 活卡聚合接线(spec #235 票4):Matrix transport 的编辑原语(票1:
    // sendMessage 穿出 event_id + editMessage)适配成 router 的可选编辑缝
    // (票2/票3)。未配置 Matrix 时整个不注入 = 聚合禁用,行为与旧版逐字节
    // 一致。transport 参数仅与 sendReply 形状对齐(诊断口径),不参与适配;
    // 编辑与普通消息走同一条 per-room FIFO 发送通道,E2EE 房间由加密层自动
    // 加密,无需特殊处理。
    // 表情作答缝(票02 #269)同门:replyWithId 取征询消息 event_id,
    // sendReaction 种表情(票01 原语;不进 FIFO,顺序无关)。双双注入才启用,
    // 未配置 Matrix 时同样整个不注入 = 功能禁用,行为与旧版逐字节一致。
    ...(matrix
      ? {
          sendLiveCard: (chatId: string, transport: string, text: string) => {
            void transport;
            return matrix!.sendMessage(chatId, text);
          },
          editReply: async (chatId: string, transport: string, messageId: string, text: string) => {
            void transport;
            // editMessage 穿出的替换事件 event_id,router 侧无消费方:显式
            // 吞掉保持 editReply 的 Promise<void> 契约。
            await matrix!.editMessage(chatId, messageId, text);
          },
          replyWithId: (chatId: string, transport: string, text: string) => {
            void transport;
            return matrix!.sendMessage(chatId, text);
          },
          sendReaction: async (chatId: string, eventId: string, emoji: string) => {
            // reaction 事件 event_id,router 侧无消费方:显式吞掉保持
            // Promise<void> 契约。
            await matrix!.sendReaction(chatId, eventId, emoji);
          },
        }
      : {}),
    managementRoomAdoptionAllowed: () => startup.managementRoomAdoptionAllowed(),
    attachmentsLedger,
    reminders: reminderClock,
    // /schedule 指令族与工具落地的同一对 store/clock,按消息绑定房间
    // (spec #401)。
    schedules: { store: scheduleStore, clock: scheduleClock },
    // run 收尾释放任务的在途标记 —— no-overlap 规则的释放点;同一收尾也关掉
    // 控制通道的 `current`,避免回合结束后还拿上一个房间当答案(spec #393)。
    onRunSettled: (chatId) => {
      turnRooms.settled(chatId);
      scheduleClock.markRunFinished(chatId);
    },
    // 共享实例服务对象的 marker:只有真被送去 prompt 的消息才能搬它(评审 #387 第六轮)。
    onRoomServed: markServingRoom,
    queueSnapshots,
    audit: auditLog,
    // /update 热更新(桥自更新 spec §8):编排器经 router 的 slashCommands
    // 阶段按消息预绑定 IO 接入;adminRoom 映射在 router 侧(login 先例)。
    updater: updateOrchestrator,
    backlogTransportsReady,
    // /mcp 指令族(spec #246):pi CLI 执行缝 + 登录单飞编排器。pi 定位把
    // config.cliPath(PI_CLI_PATH 折入)作解析头段传入 —— 与桥子进程
    // (PiRpcOptions.cliPath,本文件上方)同一来源,PI_CLI_PATH/自定义
    // cliPath 部署下 /mcp 不会操作到另一个 pi;未配置时走解析链回退段。
    // 未注入整个编排槽 = /mcp 回「未启用」。
    mcp: createMcpOrchestration({ resolveCliPath: () => PiRpc.resolveCliPath(cliPath) }),
  });

  // 房间消亡销账(issue #114/#117 后续):/pmctl rm 确认后清掉该房间的附件
  // 清单与提醒 —— 意图已无人能兑现,不等 TTL。此时 router/时钟才存在,故在
  // 装配后回填;失败在 pmctl 侧已兜(仅 warn),这里不加层。
  pmctl.onRoomRemoved = (roomId) => {
    const attachments = router.purgeRoomAttachments(roomId);
    const reminders = reminderClock.purgeRoom(roomId);
    // 定时任务同批销账(spec #401):房间没了,它的节奏也没人兑现。
    const tasks = scheduleStore.purgeRoom(roomId);
    // 队列快照同批销账(issue #115 阶段2):项目没了,「未执行」报告无人可投。
    queueSnapshots.remove(roomId);
    if (attachments + reminders + tasks > 0) {
      logger.info(
        `purged room state after project removal: ${attachments} attachment(s), ${reminders} reminder(s), ${tasks} scheduled task(s)`
      );
    }
  };

  matrix?.onMessage((msg) => {
    // 谁在这间房说话、共享进程正在服务哪间房 —— 调度器用它回答「这条任务是
    // 谁定的」(「现在服务哪间房」改到真要 prompt 时才刷)(spec #401)。
    noteSpeaker(msg);
    router.handleIncoming(msg).catch((err) => {
      logger.error("❌ message handling error:", errorMessage(err));
    });
  });
  // reaction 入站分发(票02 #269):用户点击表情经 provider 的过滤缝汇入
  // router 统一入口(信任闸门在 router 内,fail-closed)。
  matrix?.onReaction((reaction) => {
    router.handleReaction(reaction);
  });
  matrix?.onError((err) => {
    logger.error(`❌ ${matrix.type} error:`, errorMessage(err));
  });

  // ---- agent events → replies ------------------------------------------------
  rpc.onEvent((event) => {
    router.handleEvent(event, rpc);
  });

  // ---- startup ----------------------------------------------------------------
  try {
    await matrix?.connect().catch((err: unknown) => {
      throw new Error(`matrix connection failed: ${errorMessage(err)}`);
    });
    logger.info(`✅ transports connected: matrix=${matrix?.isConnected ? "up" : "down"}`);

    // Channel keys written as `#alias:server` never match an event — authorisation
    // looks rooms up by exact room id — so those rooms sit disabled while the
    // config and `/channels` both claim otherwise. This repairs them, and it must
    // run AFTER connect(): resolving an alias goes over the client, which does not
    // exist before the transport connects — running it earlier made every lookup
    // fail and left every alias key in place. Unresolvable aliases are left alone:
    // a transient failure must not delete an operator's decision.
    if (roomOps?.resolveRoomId && config.auth?.channels && Object.keys(config.auth.channels).length > 0) {
      const repaired = await migrateAliasChannelKeys(config.auth.channels, (alias) => roomOps!.resolveRoomId!(alias));
      if (!repaired.unchanged) {
        store.update({ auth: { ...store.get().auth!, channels: repaired.channels } });
        auth.loadFromConfig(store.get().auth!);
        logger.info(
          `[channel-keys] rewrote ${repaired.moved.length} alias key(s) to room ids, dropped ${repaired.dropped.length} duplicate(s)` +
            (repaired.unresolved.length ? `, ${repaired.unresolved.length} still unresolved` : "")
        );
      }
    }
  } catch (err) {
    logger.warn("⚠️ some transports failed to connect:", errorMessage(err));
    // Friendly diagnostics for the two common E2EE/device-state failures so
    // users get the fix instead of a raw stack trace.
    const msg = errorMessage(err);
    if (msg.includes("M_BAD_JSON") && msg.includes("device_id")) {
      logger.warn(t("startup.cryptoDeviceMismatch"));
      // 排障路径跟随布局(spec #258 票03):加密库已迁 dataDir/matrix-crypto。
      logger.warn(t("startup.cryptoResetHint", { path: layout.matrixCryptoDir }));
    } else if (msg.includes("One time key") || msg.includes("already exists")) {
      logger.warn(t("startup.otkMismatch"));
      logger.warn(t("startup.otkResetHint"));
    }
  }
  // 连接阶段结束(成功或已处理的失败),放行离线积压结算(#136)。
  releaseBacklogSettle();

  // ---- queue snapshot consumption (issue #115 阶段2) --------------------------
  // 服务级重启后的「未执行」回执此刻补发:上个进程欠的排队清单,逐项目房
  // 一条,发完即清(consume-once)。矩阵没连上就整段跳过 —— 条目留给下次
  // 成功启动,连接级故障不许销毁报告;send 直连 transport(失败抛错可见),
  // 单房失败仅 warn 且条目照清:快照是死亡进程的报告,不是投递承诺。
  if (matrix?.isConnected) {
    await consumeQueueSnapshots(queueSnapshots, {
      // A guarded binding has its own process even in single-project mode; the
      // old isProjectRoom filter skipped it and then cleared its snapshot.
      isProjectRoom: (roomId) => projectManager.usesDedicatedProcess(roomId),
      send: async (roomId, text) => {
        // sendMessage 自 #235 票1 起穿出 event_id,此处消费方仍只要完成
        // 语义,显式吞掉返回值保持 Promise<void> 契约。
        await matrix.sendMessage(roomId, text);
      },
    }).catch((err: unknown) => {
      logger.warn(`queue snapshot consumption failed: ${errorMessage(err)}`);
    });

    // ---- pending-update consumption(桥自更新 spec §5.6)----------------------
    // 上个进程换血后留下的「更新完成」回执,此刻补发并销账(consume-once:
    // 发送失败也销账,错过一条通知好过永远重试)。同样以 isConnected 为前置
    // —— 连不上留待下次成功启动,与队列快照同契约。单工程(managementRoomId
    // 为 undefined)内部自会跳过发送、审计照落、照旧销账。
    consumePendingUpdate(pendingUpdateStore, {
      send: async (roomId, text) => {
        await matrix.sendMessage(roomId, text);
      },
      audit: (event, actor, chatId, detail) => auditLog.append(event, actor, chatId, detail),
      managementRoomId: managementRoomId(store.get()),
    });
  }

  // ---- space ensure -----------------------------------------------------------
  // Lazy + idempotent (config.space.roomId / managementRooms[0]); any failure
  // degrades to the unspace'd behaviour and re-opens DM adoption. Runs before
  // rpc.start so the room wiring is complete before the first prompt lands.
  // 提醒时钟也在此刻启动(issue #117):迟到补投要走 sendReply,必须等
  // transport 连接落定 —— 早发必被"未连接"吞掉,提醒就真丢了。
  await reminderClock.start().catch((err: unknown) => {
    logger.warn(`reminder clock failed to start: ${errorMessage(err)}`);
  });
  if (roomOps) {
    const spaceResult = await ensureSpaceAndManagementRoom({ roomOps, store, sendReply });
    if (spaceResult === "degraded") startup.allowAdoption();

    // #42 票1: trusted users are admins in every managed room. Runs
    // unconditionally — space or degraded mode alike (the adopted-DM
    // management room and project rooms need it as much as a bot-created
    // one); per-room failures warn inside and never touch the startup
    // tri-state above.
    // The whole heal sequence (power sweep → room identity → bot avatar)
    // lives in runStartupHeals — 编排自 space.ts 迁入启动状态模块
    // (spec #99 #105 建立,#106 票7 搬家)。Identity reads on fresh
    // rooms hit expected M_NOT_FOUNDs — silenced per call inside the
    // RoomOps adapter itself (matrix-rooms.ts), so no suppression window
    // is opened here anymore and new query-shaped heals stay quiet for
    // free.
    await runStartupHeals(roomOps, store);
  }

  try {
    await rpc.start();
    const state = await rpc.requireClient().getState();
    logger.info(`✅ pi RPC connected (model: ${state.model?.id ?? "unknown"}, session: ${state.sessionId ?? "?"})`);
  } catch (err) {
    logger.error("[bridge] failed to start pi RPC:", errorMessage(err));
    await disconnectAll();
    releaseLock(layout.lockPath);
    process.exit(1);
  }
  // spec #401: the scheduler arms only after the pi RPC is up — a row due inside the
  // old window fired into a mailbox nobody had opened, recorded `sendFailed`, and spent
  // the occurrence (review #387, round 6). `start()` derives from *now*, so starting
  // later accounts more as missed and never replays a fire.
  // 调度器(spec #401):先装钟(错过的一概跳过并汇成一行),再开信箱。
  // 信箱自己听文件系统事件,再加一把兼顶扫 — — watcher 挂了也不会「工具
  // 写了没人收」。
  await scheduleClock.start().catch((err: unknown) => {
    logger.warn(`schedule clock failed to start: ${errorMessage(err)}`);
  });
  scheduleInbox.start();
  const scheduleDrainSweep = setInterval(() => scheduleInbox.drain(), 15_000);
  scheduleDrainSweep.unref();


  // ---- crash guard (spec #247 票03) ---------------------------------------------
  // L1 全局兜底:未捕获异常/未处理 Promise 拒绝 → 记录死因 → 尽力向管理房
  // 留言(限时 5 秒,失败不追;未配管理房/未连接静默)→ 沿共享退出链非零码
  // 有序退出。notify 里未配管理房/transport 未连接时静默返回,守卫只记日志。
  // 启动链仍由底部 main().catch 护(既有,保持不动);运行期逃逸由守卫接住。
  const crashGuard = createCrashGuard({
    log: (message) => logger.error(message),
    notify: (reason) => {
      const mgmtRoom = managementRoomId(store.get());
      if (!mgmtRoom || !matrix?.isConnected) return Promise.resolve();
      return sendReplyStrict(mgmtRoom, t("crash.notice", { reason }));
    },
    shutdown: (reason, exitCode) => {
      abnormalExit = true;
      return shutdownChain.shutdown(reason, exitCode);
    },
    hardExit: (code) => process.exit(code),
  });
  process.on("uncaughtException", (err) => void crashGuard.handleCrash("uncaughtException", err));
  process.on("unhandledRejection", (reason) => void crashGuard.handleCrash("unhandledRejection", reason));

  logger.info("🚀 pi-courier ready. Waiting for messages...");
}

// Direct execution: `node dist/standalone.js [--workdir ...]`
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("[bridge] fatal:", err);
    // 布局此刻可能未解析(早期异常):现场重取一次拿锁路径,fail 也只影响清理。
    try {
      releaseLock(runtimeLayout().lockPath);
    } catch {
      // ignore — best-effort cleanup on an already-failing startup
    }
    process.exit(1);
  });
}
