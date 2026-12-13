/**
 * Outbound file policy — where a path is allowed to come from.
 *
 * Every rule is judged here, in the bridge process, after symlinks are
 * resolved: the pi child never gets to decide what "inside the workdir" means,
 * and the HTTP caller never gets to widen the root. Ticket #394 starts with the
 * session workdir; the bridge home and the sensitive-name denials land in
 * ticket #399 without moving the seam.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { t } from "../i18n/index.js";
import type { FileResolution } from "./protocol.js";

export interface FilePolicyOptions {
  workdir: string;
  maxBytes: number;
  /** Bridge home: `~` expands here, and it is the second allowed root. */
  homeDir?: string;
  /** Paths (files or directories) that are never sendable even inside an
   *  allowed root: bridge config, pi agent dir, crypto store, `.ssh`, … */
  deniedPaths?: string[];
  /** Whole state tree is denied except its logs subtree. */
  deniedStateDir?: string;
  stateLogsDir?: string;
  /** Guarded sessions may only send from their workdir; the bridge home stays
   *  out of reach. Default true (spec #393 §5). */
  allowHome?: boolean;
}

const SENSITIVE_BASENAME = [
  /^\.env/i,
  /\.(pem|key|p12|pfx|kdbx)$/i,
  /^id_/i,
  /^\.netrc$/i,
  /^\.git-credentials$/i,
  /^credentials$/i,
  /^auth\.json$/i,
  // The live config and every byte-copy sibling the bridge writes next to it:
  // `.broken`, `.doctor-backup`, `.tmp-*` all contain matrix.accessToken.
  /^pi-courier\.json(\.|$)/i,
];

/** `~`, `~/x` and Windows `~\x` expand against the bridge home. A bare `~`
 *  names a directory and is rejected downstream by the regular-file check. */
export function expandHome(input: string, homeDir: string): string {
  if (input === "~") return homeDir;
  if (input.startsWith("~/") || input.startsWith("~\\")) return path.join(homeDir, input.slice(2));
  return input;
}

const MIME_BY_EXT: Record<string, string> = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".log": "text/plain",
  ".json": "application/json",
  ".csv": "text/csv",
  ".html": "text/html",
  ".htm": "text/html",
  ".xml": "application/xml",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".gz": "application/gzip",
  ".tar": "application/x-tar",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
};

export function mimetypeOf(filePath: string): string {
  return MIME_BY_EXT[path.extname(filePath).toLowerCase()] ?? "application/octet-stream";
}

/** Whether `target` sits under `root` after both are real paths. A path equal to
 *  the root itself is not a file inside it. */
export function isInsidePath(target: string, root: string): boolean {
  const relative = path.relative(root, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/** Inside-or-equal: used for deny roots (the root itself is denied too). */
export function isInsideOrEqualPath(target: string, root: string): boolean {
  return target === root || isInsidePath(target, root);
}

async function realpathOrNull(candidate: string): Promise<string | null> {
  try {
    return await fs.realpath(candidate);
  } catch {
    return null;
  }
}

/** Canonical form for deny roots: a symlinked deny path must deny the file it
 *  actually reaches, or the deny list is a suggestion. Missing entries fall back
 *  to their lexical absolute form (they may be created later). */
async function canonicalPath(candidate: string): Promise<string> {
  const absolute = path.resolve(candidate);
  return (await realpathOrNull(absolute)) ?? absolute;
}

export async function resolveSendableFile(input: string, opts: FilePolicyOptions): Promise<FileResolution> {
  const homeDir = opts.homeDir ?? opts.workdir;
  const expanded = expandHome(input, homeDir);
  const candidate = path.isAbsolute(expanded) ? expanded : path.resolve(opts.workdir, expanded);
  const resolved = await realpathOrNull(candidate);
  if (resolved === null) {
    return { ok: false, code: "file_not_found", message: t("control.error.fileNotFound", { path: input }), file: input };
  }

  const workdirRoot = (await realpathOrNull(opts.workdir)) ?? path.resolve(opts.workdir);
  const homeRoot = (await realpathOrNull(homeDir)) ?? path.resolve(homeDir);
  const inWorkdir = isInsideOrEqualPath(resolved, workdirRoot);
  const inHome = opts.allowHome !== false && isInsideOrEqualPath(resolved, homeRoot);
  if (!inWorkdir && !inHome) {
    return { ok: false, code: "file_forbidden", message: t("control.error.fileForbidden", { path: input }), file: input };
  }

  const deniedRoots = await Promise.all((opts.deniedPaths ?? []).map(canonicalPath));
  const stateRoot = opts.deniedStateDir === undefined ? undefined : await canonicalPath(opts.deniedStateDir);
  const logsRoot = opts.stateLogsDir === undefined ? undefined : await canonicalPath(opts.stateLogsDir);
  const denied = deniedRoots.some((deny) => isInsideOrEqualPath(resolved, deny));
  const stateDenied =
    stateRoot !== undefined && isInsideOrEqualPath(resolved, stateRoot) &&
    !(logsRoot !== undefined && isInsideOrEqualPath(resolved, logsRoot));
  const sensitiveName = SENSITIVE_BASENAME.some((pattern) => pattern.test(path.basename(resolved)));
  if (denied || stateDenied || sensitiveName) {
    return { ok: false, code: "file_forbidden", message: t("control.error.fileForbidden", { path: input }), file: input };
  }

  // Stat before opening: opening a FIFO O_RDONLY blocks until a writer appears,
  // and a few of those exhaust libuv's fs thread pool. The pre-stat also gives
  // the right error for sockets/directories; the post-open fstat re-checks the
  // same inode so a stat→open race still ends in file_not_regular.
  let pre: Awaited<ReturnType<typeof fs.stat>>;
  try {
    pre = await fs.stat(resolved);
  } catch {
    return { ok: false, code: "file_not_found", message: t("control.error.fileNotFound", { path: input }), file: input };
  }
  if (!pre.isFile()) {
    return { ok: false, code: "file_not_regular", message: t("control.error.fileNotRegular", { path: input }), file: input };
  }

  // Open once and work from the descriptor: checking a path and then reading
  // the path again leaves a window where a same-user agent can swap the target
  // for a symlink. O_NOFOLLOW pins the final component (POSIX); O_NONBLOCK
  // keeps a raced-in FIFO from blocking the open. Windows has no equivalent
  // flags, and its realpath+open window is the documented residual.
  let handle: Awaited<ReturnType<typeof fs.open>>;
  try {
    const flags =
      process.platform === "win32" ? "r" : fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK;
    handle = await fs.open(resolved, flags);
  } catch {
    return { ok: false, code: "file_not_found", message: t("control.error.fileNotFound", { path: input }), file: input };
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      return { ok: false, code: "file_not_regular", message: t("control.error.fileNotRegular", { path: input }), file: input };
    }
    if (stat.size > opts.maxBytes) {
      return {
        ok: false,
        code: "file_too_large",
        message: t("control.error.fileTooLarge", { max: Math.max(1, Math.round(opts.maxBytes / (1024 * 1024))), path: input }),
        file: input,
      };
    }

    const data = await handle.readFile();
    return {
      ok: true,
      file: {
        path: resolved,
        name: path.basename(resolved),
        size: data.byteLength,
        data,
        mimetype: mimetypeOf(resolved),
      },
    };
  } finally {
    await handle.close().catch(() => {});
  }
}
