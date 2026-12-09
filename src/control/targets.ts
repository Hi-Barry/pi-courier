/**
 * Target resolution: turns the CLI's `--to` into one room id.
 *
 * v1 (spec #393) supports three classes: the current room, a project room by
 * label, and a trusted user's DM. Ticket #394 only wires the first two
 * resolution sources that need no extra registries (fixed/current); project
 * lookup and trusted DMs land in #396/#397 without moving this seam.
 */
import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import { matchesTrustedEntry } from "../identity.js";
import { normalizeLabelKey, projectLabelOf } from "../project-labels.js";
import type { ControlSession, TargetResolution } from "./protocol.js";

export interface ProjectTargetSource {
  name?: string;
  workdir: string;
}

export interface TargetDeps {
  /** Cached join state from the live Matrix client (never a remote probe). */
  isRoomJoined: (roomId: string) => boolean;
  /** The configured project map (roomId → entry); labels resolve exactly like
   *  `/pmctl` and `pi-courier logs` resolve them. */
  listProjects?: () => Array<[string, ProjectTargetSource]>;
  /** Trusted-user ledger, in its stored namespaced form. */
  trustedUsers?: () => string[];
  /** Find-or-create the bot↔user DM; only reachable for a trusted MXID. */
  resolveDm?: (userId: string) => Promise<string>;
}

const MXID = /^@[^:\s]+:.+$/;
const ROOM_ID_OR_ALIAS = /^[!#][^:\s]*:.+$/;

/** At most this many labels before the list is elided: the message is a hint,
 *  not a directory dump. */
const MAX_LISTED_PROJECTS = 20;

function withProjects(target: string, deps: TargetDeps): string {
  const all = (deps.listProjects?.() ?? []).map(([, entry]) => projectLabelOf(entry)).sort();
  if (all.length === 0) return t("control.error.unknownTarget", { target });
  const labels = all.length > MAX_LISTED_PROJECTS ? [...all.slice(0, MAX_LISTED_PROJECTS), "…"] : all;
  return `${t("control.error.unknownTarget", { target })}(${t("control.error.availableProjects", { projects: labels.join(", ") })})`;
}

export async function resolveSendTarget(
  to: string | undefined,
  session: ControlSession,
  deps: TargetDeps
): Promise<TargetResolution> {
  const requested = to?.trim() || "current";
  if (requested === "current") {
    const roomId = session.fixedRoomId ?? session.currentRoom?.();
    if (!roomId) {
      return {
        ok: false,
        code: "unknown_target",
        message: `${t("control.error.unknownTarget", { target: "current" })} ${t("control.error.currentTargetHint")}`,
      };
    }
    if (!deps.isRoomJoined(roomId)) {
      return { ok: false, code: "target_not_joined", message: t("control.error.targetNotJoined", { room: roomId }) };
    }
    return { ok: true, roomId };
  }

  if (ROOM_ID_OR_ALIAS.test(requested)) {
    return { ok: false, code: "unknown_target", message: t("control.error.roomIdNotAllowed") };
  }

  if (MXID.test(requested)) {
    const trusted = deps.trustedUsers?.() ?? [];
    if (!trusted.some((entry) => matchesTrustedEntry(requested, entry))) {
      return { ok: false, code: "untrusted_user", message: t("control.error.untrustedUser", { user: requested }) };
    }
    if (!deps.resolveDm) {
      return { ok: false, code: "unknown_target", message: withProjects(requested, deps) };
    }
    try {
      const roomId = await deps.resolveDm(requested);
      if (!deps.isRoomJoined(roomId)) {
        return { ok: false, code: "target_not_joined", message: t("control.error.targetNotJoined", { room: roomId }) };
      }
      return { ok: true, roomId };
    } catch (err) {
      return {
        ok: false,
        code: "unknown_target",
        message: t("control.error.dmFailed", { user: requested, message: errorMessage(err) }),
      };
    }
  }

  const key = normalizeLabelKey(requested);
  const matches = (deps.listProjects?.() ?? []).filter(([, entry]) => normalizeLabelKey(projectLabelOf(entry)) === key);
  if (matches.length === 1) {
    const roomId = matches[0]![0];
    if (!deps.isRoomJoined(roomId)) {
      return { ok: false, code: "target_not_joined", message: t("control.error.targetNotJoined", { room: roomId }) };
    }
    return { ok: true, roomId };
  }
  if (matches.length > 1) {
    // Config validation keeps labels unique under this key; two matches mean a
    // hand-edited file. Refuse rather than pick one.
    return { ok: false, code: "unknown_target", message: withProjects(requested, deps) };
  }
  return { ok: false, code: "unknown_target", message: withProjects(requested, deps) };
}
