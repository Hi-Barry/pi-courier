/**
 * Wire types shared by the control server, the send-files handler and the CLI.
 *
 * Kept free of runtime imports so both sides of the seam (the bridge process
 * and a `pi-courier send` child) can agree on the shapes without dragging in
 * the Matrix stack.
 */

/** Hard caps for one batch. The handler enforces them; the CLI only advertises them. */
export const MAX_SEND_FILES = 20;
export const MAX_CAPTION_LENGTH = 4000;
/** Request body cap at the HTTP edge (paths + caption never approach this). */
export const MAX_REQUEST_BYTES = 1 * 1024 * 1024;

export type SendErrorCode =
  | "bad_request"
  | "unauthorized"
  | "not_ready"
  | "not_enabled"
  | "bridge_not_running"
  | "unknown_target"
  | "untrusted_user"
  | "target_not_joined"
  | "file_not_found"
  | "file_not_regular"
  | "file_forbidden"
  | "file_too_large"
  | "too_many_files"
  | "caption_too_long"
  | "e2ee_unavailable"
  | "send_failed";

/** Who is calling: a dedicated project process, the shared default process, or
 *  a human/operator using the state-file token. `workdir` is the root relative
 *  paths resolve against; only the default session resolves `current` lazily. */
export interface ControlSession {
  kind: "default" | "project" | "operator";
  workdir: string;
  /** Fixed room for a project process. */
  fixedRoomId?: string;
  /** The room the shared default process is serving right now, if any. */
  currentRoom?: () => string | undefined;
  /** Guarded project sessions may only send files from their workdir; the
   *  bridge home (`~`) stays out of reach. Default true. */
  allowHome?: boolean;
}

/** A failure the send layer can name as a policy code (rather than a generic
 *  transport error). The handler reads `code`; the composition root throws it
 *  for the one capability-level refusal (encrypted room without crypto). */
export class SendFilesError extends Error {
  constructor(
    readonly code: SendErrorCode,
    message: string
  ) {
    super(message);
    this.name = "SendFilesError";
  }
}

/** A file already resolved by the file policy: bytes in memory, metadata for
 *  the `m.file` content. */
export interface ResolvedFile {
  path: string;
  name: string;
  size: number;
  data: Buffer;
  mimetype: string;
}

export type FileResolution =
  | { ok: true; file: ResolvedFile }
  | { ok: false; code: SendErrorCode; message: string; file: string };

export type TargetResolution =
  | { ok: true; roomId: string }
  | { ok: false; code: SendErrorCode; message: string };

export interface SendFilesRequest {
  files: string[];
  caption?: string;
  to?: string;
}

/** Machine-readable success body (`pi-courier send --json` prints it verbatim). */
export interface SendFilesSuccess {
  ok: true;
  captionEventId: string | null;
  sent: Array<{
    file: string;
    path: string;
    name: string;
    size: number;
    eventId: string;
  }>;
}

export interface SendFilesFailure {
  ok: false;
  captionEventId?: string | null;
  sent?: SendFilesSuccess["sent"];
  error: {
    code: SendErrorCode;
    message: string;
    file?: string;
  };
}
