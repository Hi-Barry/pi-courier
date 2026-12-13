import { MatrixError } from "matrix-bot-sdk";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import { logger, suppressLogLines } from "../logger.js";
import { BOT_REGISTRY_EVENT_TYPE, PROJECT_META_EVENT_TYPE, type ProjectRoomMeta, type RoomOps } from "./interface.js";
import type { MatrixClientPort } from "./matrix-client.js";

/** A missing (or not-visible) state event is a query answer, not a failure —
 *  shared by every getRoomStateEvent-backed query member. */
function isStateNotFound(err: unknown): boolean {
  return err instanceof MatrixError && (err.statusCode === 404 || err.errcode === "M_NOT_FOUND");
}

/**
 * Expected-miss window: the SDK logs a failed request at ERROR before
 * rejecting it (lib/http.js, MatrixHttpClient), so a query that is ABOUT to
 * be answered "not found" first floods the log with an ERROR line. This
 * helper opens the silence window around exactly one awaited SDK call and
 * closes it in finally — the window can never leak past the call.
 *
 * Why silence at all is a single documented policy: see the suppressLogLines
 * docblock in src/logger.ts (entry 2, expected-miss queries). The 404 → null
 * contract itself is unchanged; only the SDK's noise for it disappears, and
 * never for non-404 errors (their lines carry a different errcode).
 */
const EXPECTED_MISS_PATTERN = "M_NOT_FOUND";

async function queryExpectedMiss<T>(read: () => Promise<T>): Promise<T | null> {
  const closeMissWindow = suppressLogLines(EXPECTED_MISS_PATTERN);
  try {
    return await read();
  } catch (err) {
    if (isStateNotFound(err)) return null;
    throw err;
  } finally {
    closeMissWindow();
  }
}

/**
 * RoomOps adapter for Matrix — the room-capability half of the Matrix
 * integration. MatrixProvider composes this instance and the composition
 * root hands it to the /pmctl path and the startup space ensure; the
 * message-I/O half (Transport) stays in matrix.ts.
 *
 * The adapter reaches the live client through injected accessors instead
 * of holding the provider, so nothing in here can accidentally grow
 * transport concerns. Failure semantics follow the RoomOps doc: every
 * operation throws with a meaningful message, the query members
 * (getBotUserId, encryptionAvailable, getPowerLevels) report not-connected
 * or not-present instead. The query members' expected 404 misses are
 * silenced per call at this boundary (queryExpectedMiss) — callers never
 * need a log-suppression window to stay quiet; the policy lives in
 * src/logger.ts.
 */
export class MatrixRoomOps implements RoomOps {
  /** Set by MatrixProvider after connect, once the crypto stack verdict is in. */
  encryptionAvailable = false;

  constructor(
    private deps: {
      getClient: () => MatrixClientPort | undefined;
      getBotUserId: () => string | undefined;
      /** Transport-side cache purge after the bot actively leaves a room. */
      onLeftRoom: (roomId: string) => void;
    }
  ) {}

  private get client(): MatrixClientPort {
    const client = this.deps.getClient();
    if (!client) throw new Error(t("room.notConnected"));
    return client;
  }

  /** Create a private room — the general primitive (name + invitees; E2EE
   *  state opt-in, only pass encrypted=true when encryptionAvailable). */
  async createRoom(opts: { name: string; inviteUserIds: string[]; encrypted?: boolean }): Promise<string> {
    const roomId = await this.client.createRoom({
      name: opts.name,
      invite: opts.inviteUserIds,
      preset: "private_chat",
      ...(opts.encrypted
        ? {
            initial_state: [
              {
                type: "m.room.encryption",
                state_key: "",
                content: { algorithm: "m.megolm.v1.aes-sha2" },
              },
            ],
          }
        : {}),
    });
    return roomId;
  }

  /** Create a private project room (used by /pmctl new). */
  async createProjectRoom(name: string, inviteUserId: string): Promise<string> {
    return this.createRoom({ name, inviteUserIds: [inviteUserId] });
  }

  /** Create a private space (m.space organizational container). */
  async createSpace(opts: { name: string; inviteUserIds: string[] }): Promise<string> {
    return this.client.createRoom({
      name: opts.name,
      invite: opts.inviteUserIds,
      preset: "private_chat",
      visibility: "private",
      creation_content: { type: "m.space" },
    });
  }

  /** Link a room into a space (used by the startup space ensure). */
  async addRoomToSpace(spaceRoomId: string, childRoomId: string): Promise<void> {
    const botUserId = this.deps.getBotUserId();
    const colon = botUserId?.indexOf(":") ?? -1;
    // Keep everything after the first colon: a homeserver with a port
    // (`@bot:example.org:8448`) must keep the port in `via`.
    const via = botUserId && colon >= 0 ? [botUserId.slice(colon + 1)] : [];
    // m.space.child (state_key = child room id) is what makes Element show
    // the room inside the space.
    await this.client.sendStateEvent(spaceRoomId, "m.space.child", childRoomId, { via });
    // m.room.parent lives in the child room; the bot may lack power there
    // (rooms it did not create). Element works from m.space.child alone.
    try {
      await this.client.sendStateEvent(childRoomId, "m.room.parent", spaceRoomId, {
        via,
        canonical: true,
      });
    } catch (err) {
      // best-effort(房间头徽章,装饰性)—— 留 debug 痕迹(审计稳定性批 票12)
      logger.debug(`[rooms] m.room.parent write skipped for ${childRoomId}: ${errorMessage(err)}`);
    }
  }

  /** Unlink a room from a space (used by /pmctl rm). */
  async removeRoomFromSpace(spaceRoomId: string, childRoomId: string): Promise<void> {
    // Empty content drops the child from the space's view (m.space.child
    // with no via servers is not a resolvable child).
    await this.client.sendStateEvent(spaceRoomId, "m.space.child", childRoomId, {});
    // Clear the child-side badge too — best-effort; the bot leaves the room
    // right after, so remaining members keep a clean room header.
    try {
      await this.client.sendStateEvent(childRoomId, "m.room.parent", spaceRoomId, {});
    } catch (err) {
      // best-effort —— 同上,留 debug 痕迹
      logger.debug(`[rooms] m.room.parent clear skipped for ${childRoomId}: ${errorMessage(err)}`);
    }
  }

  /** Invite a user into a room (space membership). */
  async inviteUser(roomId: string, userId: string): Promise<void> {
    await this.client.inviteUser(userId, roomId);
  }

  /** Rename a room (used to brand the DM as the management room). */
  async setRoomName(roomId: string, name: string): Promise<void> {
    await this.client.sendStateEvent(roomId, "m.room.name", "", { name });
  }

  /** Read a room's display name; null when absent (query-member contract,
   *  same 404 / M_NOT_FOUND handling as getPowerLevels). */
  async getRoomName(roomId: string): Promise<string | null> {
    const event = await queryExpectedMiss(
      () => this.client.getRoomStateEvent(roomId, "m.room.name", "") as Promise<{ name?: string }>,
    );
    return event?.name ?? null;
  }

  /** Read a room's avatar mxc URL; null when the room has none. */
  async getRoomAvatar(roomId: string): Promise<string | null> {
    const content = await queryExpectedMiss(
      () => this.client.getRoomStateEvent(roomId, "m.room.avatar", "") as Promise<{ url?: string }>,
    );
    return content?.url ?? null;
  }

  /** Set a room's avatar from an uploaded mxc URL (m.room.avatar state). */
  async setRoomAvatar(roomId: string, avatarUrl: string, info?: Record<string, unknown>): Promise<void> {
    await this.client.sendStateEvent(roomId, "m.room.avatar", "", {
      url: avatarUrl,
      ...(info ? { info } : {}),
    });
  }

  /** Read the bot account's own profile avatar mxc URL; null when unset (the
   *  avatar_url sub-key is optional — a missing profile answers 404
   *  M_NOT_FOUND, an empty one comes back as a profile without the key). */
  async getProfileAvatarUrl(): Promise<string | null> {
    const profile = await queryExpectedMiss(async () => this.client.getUserProfile(await this.client.getUserId()));
    return (profile as { avatar_url?: string } | undefined)?.avatar_url ?? null;
  }

  /** Set the bot account's own profile avatar from an uploaded mxc URL. */
  async setProfileAvatar(avatarUrl: string): Promise<void> {
    await this.client.setAvatarUrl(avatarUrl);
  }

  /** Upload media to the homeserver's content repository; returns mxc URL. */
  async uploadMedia(data: Buffer, contentType: string): Promise<string> {
    return this.client.uploadContent(data, contentType);
  }

  /** Set a user's power level in a room (used to make the project owner admin). */
  async setUserPowerLevel(roomId: string, userId: string, level: number): Promise<void> {
    await this.client.setUserPowerLevel(userId, roomId, level);
  }

  /** Read a room's power-level state (m.room.power_levels); null when the
   *  room reports 404 / M_NOT_FOUND for it (the query-member contract). */
  async getPowerLevels(roomId: string): Promise<Record<string, unknown> | null> {
    // A room without (visible) power levels is a query result, not a failure:
    // 404 / M_NOT_FOUND reports null and the unified trusted-user elevation
    // treats it as an empty users map (writes anyway).
    return queryExpectedMiss(
      () => this.client.getRoomStateEvent(roomId, "m.room.power_levels", "") as Promise<Record<string, unknown>>,
    );
  }

  /** Have the bot actively leave a room (used by /pmctl rm). */
  async leaveRoom(roomId: string, reason?: string): Promise<void> {
    await this.client.leaveRoom(roomId, reason);
    this.deps.onLeftRoom(roomId);
  }

  /** Who is in the room (MXIDs). Query member: a room we cannot read answers
   *  with an empty list rather than throwing, so a caller that only wants to
   *  match names against faces never has to guard a reply path. */
  async listRoomMembers(roomId: string): Promise<string[]> {
    try {
      const members = await this.client.getJoinedRoomMembers(roomId);
      return Array.isArray(members) ? members : [];
    } catch {
      return [];
    }
  }

  /** `#alias:server` → `!opaque:server`; an id is returned as given. Null when
   *  the alias does not resolve (unknown alias, no permission, server error) —
   *  the caller decides what a missing room means. */
  async resolveRoomId(roomOrAlias: string): Promise<string | null> {
    if (!roomOrAlias.startsWith("#")) return roomOrAlias;
    try {
      const resolved = await this.client.resolveRoom(roomOrAlias);
      return typeof resolved === "string" && resolved.startsWith("!") ? resolved : null;
    } catch {
      return null;
    }
  }

  /** 票02(spec #299):登记一个 bot 身份进房间 —— 每 bot 一条状态事件,
   *  state_key = 其 MXID,内容带写入方署名;同 MXID 幂等覆盖,无写冲突。 */
  async registerRoomBot(roomId: string, botUserId: string): Promise<void> {
    await this.client.sendStateEvent(roomId, BOT_REGISTRY_EVENT_TYPE, botUserId, {
      registeredBy: this.deps.getBotUserId() ?? null,
      registeredAt: Date.now(),
    });
  }

  /** 票02(spec #299):读房间内已登记的 bot 身份清单。全量房间状态里按
   *  登记簿类型过滤 state_key —— 不逐 key 探测,一次调用拿全名单。
   *  来源校验(任务2 审计整改):状态事件自带的 sender 不可伪造,条目仅当
   *  content.registeredBy === sender 才采信 —— 房内任何人都可写自定义状态
   *  事件,没有这条校验,恶意成员可把真人(如 admin)登记成 bot,令
   *  botFilter 永久静默吞掉其消息。 */
  async getRoomBots(roomId: string): Promise<string[]> {
    const events = await this.client.getRoomState(roomId);
    return events
      .filter(
        (e) =>
          e.type === BOT_REGISTRY_EVENT_TYPE &&
          typeof e.state_key === "string" &&
          typeof e.content?.registeredBy === "string" &&
          // The registrant must be the identity it registers: otherwise a
          // member with state-write power could name an arbitrary MXID as a
          // bot and have botFilter silently swallow that user's messages.
          e.state_key === e.sender &&
          e.content.registeredBy === e.sender
      )
      .map((e) => e.state_key);
  }

  /** 票03(spec #299):写项目房元数据(state_key="" 单例,整写覆盖)。 */
  async setProjectMeta(roomId: string, meta: ProjectRoomMeta): Promise<void> {
    await this.client.sendStateEvent(roomId, PROJECT_META_EVENT_TYPE, "", meta);
  }

  /** 票03(spec #299):读项目房元数据;404/M_NOT_FOUND → null(query-member
   *  契约,与 getRoomName 同款)。形状校验(任务2 审计整改):元数据是房间
   *  成员可写事件,烂形状直接当 null,防垃圾数据流入认领链。 */
  async getProjectMeta(roomId: string): Promise<ProjectRoomMeta | null> {
    const meta = await queryExpectedMiss(
      () => this.client.getRoomStateEvent(roomId, PROJECT_META_EVENT_TYPE, "") as Promise<ProjectRoomMeta>,
    );
    if (!meta || typeof meta !== "object") return null;
    if (typeof meta.name !== "string" || !meta.name.trim()) return null;
    if (meta.gitUrl !== undefined && typeof meta.gitUrl !== "string") return null;
    if (meta.defaultBranch !== undefined && typeof meta.defaultBranch !== "string") return null;
    return meta;
  }

  /** The bot's own Matrix user ID (null if not connected). */
  getBotUserId(): string | null {
    return this.deps.getBotUserId() ?? null;
  }
}
