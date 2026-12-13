/**
 * Leveled logger shared by the bridge runtime.
 *
 * Levels: debug < info < warn < error. The write threshold defaults to
 * "info" (DEBUG lines are not emitted unless raised); the CLI can raise it
 * via `--level debug` (run / logs), and config `logLevel` can lower/raise
 * the write threshold for the service.
 *
 * Output format: `[ISO timestamp] [LEVEL] [label] message` — one line per
 * call; the `[label]` segment appears only on `withLabel()` views (project
 * tagging). Objects are JSON-serialized; string args are newline-flattened
 * (⏎) so one call always yields one physical line (journald-friendly, and a
 * tagged line can never be split into unlabeled continuations).
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 0, info: 1, warn: 2, error: 3 };
const LEVEL_NAMES: Record<LogLevel, string> = { debug: "DEBUG", info: "INFO", warn: "WARN", error: "ERROR" };

/** Truncation limits keep log lines bounded (journald-friendly). */
const MAX_STRING = 2000;

/**
 * Log-line suppression window, shared by every logger instance: while open,
 * lines whose message contains one of the substrings are dropped at every
 * level, from any module. Matching runs on the UNtruncated rendering — a
 * >2000-char noise line must not escape by having its pattern past the
 * truncation point. Process-wide state is honest here: the SDK's LogService
 * is itself process-wide.
 *
 * THE ONE SILENCE POLICY of this codebase lives in this docblock. Every
 * window must be listed here with its reason, so "why is this line quiet?"
 * always has a single place to look. Real errors must stay visible — only
 * the entries below are ever suppressed. Known limitation (honest about the
 * mechanism): a window is a process-wide substring filter, not per-call
 * correlation — while a window is open, any OTHER concurrent line matching
 * its pattern is silenced too. The windows are scoped tight (one sync, one
 * awaited call) to keep that collateral surface minimal; suppressed logging
 * never changes values — errors still throw and callers still handle them:
 *
 * 1. Initial-sync replay noise (window opened in transports/matrix.ts around
 *    client.start()): the SDK's first sync replays history and emits two
 *    known-benign error patterns — "Decryption error" for messages we lack
 *    keys for, "M_NOT_FOUND" for purged events behind a stale sync token.
 *    The connectedAt filter drops those events anyway, so the errors are
 *    noise; the window closes as soon as the sync resolves (even on failure).
 *
 * 2. Expected-miss queries (transports/matrix-rooms.ts, the expected-miss
 *    helper around each query member's SDK call): a query that answers
 *    404 / M_NOT_FOUND is a "not present" answer, not a failure — the
 *    RoomOps contract turns it into null — but the SDK still logs the raw
 *    HTTP error at ERROR. The per-call window keeps new query-shaped heals
 *    quiet without any composition-root wrapping (see the concurrency
 *    limitation above).
 *
 * The returned closer removes exactly ONE copy of each substring this call
 * added, so nested windows sharing a pattern (sync window open while a
 * per-call miss window closes) tear down only their own copy.
 */
let suppressionPatterns: string[] = [];

export function suppressLogLines(...substrings: string[]): () => void {
  suppressionPatterns.push(...substrings);
  return () => {
    for (const p of substrings) {
      const i = suppressionPatterns.indexOf(p);
      if (i !== -1) suppressionPatterns.splice(i, 1);
    }
  };
}

function isSuppressed(args: unknown[]): boolean {
  if (suppressionPatterns.length === 0) return false;
  const stringify = (a: unknown): string => {
    if (typeof a === "string") return a;
    try {
      return JSON.stringify(a);
    } catch {
      return String(a); // BigInt / circular object must not throw from a log call
    }
  };
  const msg = args.map(stringify).join(" ");
  return suppressionPatterns.some(p => msg.includes(p));
}

export interface LeveledLogger {
  setLogLevel(level: LogLevel): void;
  getLogLevel(): LogLevel;
  isEnabled(level: LogLevel): boolean;
  /** Derive a view that prefixes every line with `[label]` (project tagging).
   *  Threshold and suppression are read through to the parent on every call.
   *  An empty/undefined label yields the parent itself (no-op derivation). */
  withLabel(label: string | undefined): LeveledLogger;
  debug(...args: unknown[]): void;
  info(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
}

/**
 * Create an isolated leveled logger. The write threshold lives in the
 * instance, so tests never share that piece of module state; the one
 * deliberately shared piece is the suppression window below, which models
 * process-wide events (the SDK sync replay and per-call expected misses —
 * see the policy docblock above) rather than logger configuration.
 */
export function createLogger(initial: LogLevel = "info"): LeveledLogger {
  let threshold: LogLevel = initial;

  const isEnabled = (level: LogLevel): boolean => LEVEL_ORDER[level] >= LEVEL_ORDER[threshold];

  const write = (level: LogLevel, args: unknown[], label?: string): void => {
    if (!isEnabled(level)) return;
    if (isSuppressed(args)) return;
    const labelPart = label ? [`[${label}]`] : [];
    const line = [`[${new Date().toISOString()}]`, `[${LEVEL_NAMES[level]}]`, ...labelPart, ...args.map(formatArg)].join(" ");
    if (level === "error" || level === "warn") {
      console.error(line);
    } else {
      console.log(line);
    }
  };

  const logger: LeveledLogger = {
    setLogLevel: (level: LogLevel) => {
      threshold = level;
    },
    getLogLevel: () => threshold,
    isEnabled,
    withLabel: (label: string | undefined) => {
      const trimmed = label?.trim();
      if (!trimmed) return logger;
      return {
        setLogLevel: logger.setLogLevel,
        getLogLevel: logger.getLogLevel,
        isEnabled: logger.isEnabled,
        withLabel: (next) => (next?.trim() ? logger.withLabel(next.trim()) : logger),
        debug: (...args: unknown[]) => write("debug", args, trimmed),
        info: (...args: unknown[]) => write("info", args, trimmed),
        warn: (...args: unknown[]) => write("warn", args, trimmed),
        error: (...args: unknown[]) => write("error", args, trimmed),
      };
    },
    debug: (...args: unknown[]) => write("debug", args),
    info: (...args: unknown[]) => write("info", args),
    warn: (...args: unknown[]) => write("warn", args),
    error: (...args: unknown[]) => write("error", args),
  };
  return logger;
}

/** Parse a CLI/config level string; undefined when invalid. */
export function parseLogLevel(value: string): LogLevel | undefined {
  const v = value.trim().toLowerCase();
  if (v === "debug" || v === "info" || v === "warn" || v === "error") return v;
  if (v === "warning") return "warn";
  if (v === "err" || v === "fatal") return "error";
  return undefined;
}

function formatArg(arg: unknown): string {
  if (typeof arg === "string") {
    const oneLine = arg.replace(/\r\n|\r|\n/g, "⏎");
    return oneLine.length > MAX_STRING ? `${oneLine.slice(0, MAX_STRING)}…(+${oneLine.length - MAX_STRING} chars)` : oneLine;
  }
  if (typeof arg === "object" && arg !== null) {
    try {
      const s = JSON.stringify(arg);
      return s && s.length > MAX_STRING ? `${s.slice(0, MAX_STRING)}…` : (s ?? String(arg));
    } catch {
      return String(arg);
    }
  }
  return String(arg);
}

const defaultLogger = createLogger();

export const logger: LeveledLogger = defaultLogger;
export const setLogLevel = defaultLogger.setLogLevel;
export const getLogLevel = defaultLogger.getLogLevel;
export const isEnabled = defaultLogger.isEnabled;
