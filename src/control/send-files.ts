/**
 * The send-files request handler — the single seam where every send policy is
 * judged (target, file, size, caption, ordering). The HTTP edge only
 * authenticates and forwards; the CLI only transports. Keeping the policy here
 * means a future caller (another transport, a manual tool) cannot accidentally
 * skip it.
 */
import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import {
  type ControlSession,
  type FileResolution,
  MAX_CAPTION_LENGTH,
  MAX_SEND_FILES,
  type ResolvedFile,
  type SendErrorCode,
  SendFilesError,
  type SendFilesFailure,
  type SendFilesRequest,
  type SendFilesSuccess,
  type TargetResolution,
} from "./protocol.js";

export interface SendFilesAudit {
  targetRoomId?: string;
  /** The class of target the request named (never the raw user input). */
  targetKind: "current" | "project" | "user";
  files: number;
  bytes: number;
  ok: boolean;
  code?: SendErrorCode;
}

export interface SendFilesDeps {
  /** Rechecked here even though the file policy also enforces it: the handler
   *  is the policy seam, so it never trusts a pre-resolved file blindly. */
  maxBytes: number;
  resolveTarget: (to: string | undefined, session: ControlSession) => Promise<TargetResolution>;
  resolveFile: (input: string, session: ControlSession) => Promise<FileResolution>;
  sendText: (roomId: string, text: string) => Promise<string>;
  sendFile: (roomId: string, file: ResolvedFile) => Promise<string>;
  /** Preflight: can this bridge safely send *anything* into the room? Checked
   *  before the caption so a crypto-less bridge never posts plaintext into an
   *  encrypted room and then refuses the file. */
  assertSendable?: (roomId: string) => Promise<void>;
  /** One line per request, success or failure; never file contents or tokens. */
  audit?: (entry: SendFilesAudit) => void;
}

export interface HandlerResult {
  status: number;
  body: SendFilesSuccess | SendFilesFailure;
}

const STATUS_FOR: Record<SendErrorCode, number> = {
  bad_request: 400,
  unauthorized: 401,
  not_ready: 503,
  not_enabled: 503,
  bridge_not_running: 503,
  unknown_target: 400,
  untrusted_user: 400,
  target_not_joined: 400,
  file_not_found: 400,
  file_not_regular: 400,
  file_forbidden: 400,
  file_too_large: 413,
  too_many_files: 400,
  caption_too_long: 400,
  e2ee_unavailable: 502,
  send_failed: 502,
};

type ParsedRequest =
  | { ok: true; value: SendFilesRequest }
  | { ok: false; code: SendErrorCode; message: string };

function parseRequest(input: unknown): ParsedRequest {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return { ok: false, code: "bad_request", message: t("control.error.badRequest") };
  }
  const raw = input as Record<string, unknown>;
  const files = raw.files;
  if (!Array.isArray(files) || files.length === 0) {
    return { ok: false, code: "bad_request", message: t("control.error.badRequest") };
  }
  if (files.length > MAX_SEND_FILES) {
    return { ok: false, code: "too_many_files", message: t("control.error.tooManyFiles", { max: MAX_SEND_FILES }) };
  }
  if (!files.every((file) => typeof file === "string" && file.trim() !== "")) {
    return { ok: false, code: "bad_request", message: t("control.error.badRequest") };
  }
  if (raw.caption !== undefined) {
    if (typeof raw.caption !== "string") return { ok: false, code: "bad_request", message: t("control.error.badRequest") };
    // Spec says "characters"; count code points so an emoji caption is not
    // rejected at half its visible length.
    if ([...(raw.caption as string)].length > MAX_CAPTION_LENGTH) {
      return { ok: false, code: "caption_too_long", message: t("control.error.captionTooLong", { max: MAX_CAPTION_LENGTH }) };
    }
  }
  if (raw.to !== undefined && (typeof raw.to !== "string" || raw.to.trim() === "")) {
    return { ok: false, code: "bad_request", message: t("control.error.badRequest") };
  }
  return {
    ok: true,
    value: {
      files: files.map((file) => (file as string).trim()),
      ...(raw.caption !== undefined ? { caption: raw.caption as string } : {}),
      ...(raw.to !== undefined ? { to: (raw.to as string).trim() } : {}),
    },
  };
}

function failure(
  status: number,
  code: SendErrorCode,
  message: string,
  extra: { file?: string; sent?: SendFilesSuccess["sent"]; captionEventId?: string | null } = {}
): HandlerResult {
  return {
    status,
    body: {
      ok: false,
      ...(extra.captionEventId !== undefined ? { captionEventId: extra.captionEventId } : {}),
      ...(extra.sent !== undefined ? { sent: extra.sent } : {}),
      error: { code, message, ...(extra.file !== undefined ? { file: extra.file } : {}) },
    },
  };
}

/** The send layer is allowed to name one policy-level failure it cannot return
 *  as a value: an encrypted room with no crypto stack. Everything else is a
 *  generic transport failure. */
function sendFailureCode(err: unknown): SendErrorCode {
  if (err instanceof SendFilesError) return err.code;
  // The transport's own class: `assertSendable` runs before `sendFile`, so its
  // refusal must not degrade to a generic send_failed.
  if (err instanceof Error && err.name === "EncryptedRoomUnsupportedError") return "e2ee_unavailable";
  return "send_failed";
}

/** Audit only the class of target the request named: the raw input can carry an
 *  MXID, and the room id is already in its own field. */
function targetKind(to: string | undefined): SendFilesAudit["targetKind"] {
  if (to === undefined || to === "current") return "current";
  return to.startsWith("@") ? "user" : "project";
}

export async function handleSendFiles(
  input: unknown,
  session: ControlSession,
  deps: SendFilesDeps
): Promise<HandlerResult> {
  const audit: SendFilesAudit = { targetKind: "current", files: 0, bytes: 0, ok: false };
  try {
    const result = await runSendFiles(input, session, deps, audit);
    audit.ok = result.body.ok;
    if (!result.body.ok) audit.code = result.body.error.code;
    return result;
  } catch (err) {
    // An unexpected throw still leaves one audit line: "we were asked, and it
    // blew up" is exactly the evidence an operator needs.
    audit.code = "send_failed";
    throw err;
  } finally {
    deps.audit?.(audit);
  }
}

async function runSendFiles(
  input: unknown,
  session: ControlSession,
  deps: SendFilesDeps,
  audit: SendFilesAudit
): Promise<HandlerResult> {
  const parsed = parseRequest(input);
  if (!parsed.ok) return failure(STATUS_FOR[parsed.code], parsed.code, parsed.message);
  audit.files = parsed.value.files.length;
  audit.targetKind = targetKind(parsed.value.to);

  const target = await deps.resolveTarget(parsed.value.to, session);
  if (!target.ok) return failure(STATUS_FOR[target.code], target.code, target.message);
  audit.targetRoomId = target.roomId;

  // Preflight before anything is sent: an encrypted room on a crypto-less
  // bridge must fail as one unit, not after the caption already leaked.
  if (deps.assertSendable) {
    try {
      await deps.assertSendable(target.roomId);
    } catch (err) {
      const code = sendFailureCode(err);
      const message =
        code === "e2ee_unavailable"
          ? t("control.error.e2eeUnavailable")
          : t("control.error.sendFailed", { message: errorMessage(err) });
      return failure(STATUS_FOR[code], code, message);
    }
  }

  // Resolve every file before sending anything: a bad path must never leave a
  // half-sent batch behind.
  const resolved: ResolvedFile[] = [];
  for (const inputPath of parsed.value.files) {
    const result = await deps.resolveFile(inputPath, session);
    if (!result.ok) return failure(STATUS_FOR[result.code], result.code, result.message, { file: result.file });
    if (result.file.size > deps.maxBytes) {
      return failure(
        STATUS_FOR.file_too_large,
        "file_too_large",
        t("control.error.fileTooLarge", { max: Math.max(1, Math.round(deps.maxBytes / (1024 * 1024))), path: result.file.path }),
        { file: inputPath }
      );
    }
    audit.bytes += result.file.size;
    resolved.push(result.file);
  }

  const sent: SendFilesSuccess["sent"] = [];
  let captionEventId: string | null = null;
  const caption = parsed.value.caption;
  if (caption !== undefined && caption.trim() !== "") {
    try {
      captionEventId = await deps.sendText(target.roomId, caption);
    } catch (err) {
      return failure(STATUS_FOR.send_failed, "send_failed", t("control.error.sendFailed", { message: errorMessage(err) }), {
        sent,
        captionEventId,
      });
    }
  }

  for (let index = 0; index < resolved.length; index += 1) {
    const file = resolved[index]!;
    try {
      const eventId = await deps.sendFile(target.roomId, file);
      sent.push({ file: parsed.value.files[index]!, path: file.path, name: file.name, size: file.size, eventId });
    } catch (err) {
      const code = sendFailureCode(err);
      const message =
        code === "e2ee_unavailable"
          ? t("control.error.e2eeUnavailable")
          : t("control.error.sendFailed", { message: errorMessage(err) });
      return failure(STATUS_FOR[code], code, message, {
        file: parsed.value.files[index],
        sent,
        captionEventId,
      });
    }
  }

  return { status: 200, body: { ok: true, captionEventId, sent } };
}
