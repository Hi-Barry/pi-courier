/**
 * User identity (spec #72 票5/C6) — the single point for "what is a user
 * identity here". Three representations coexist (cross-transport need +
 * config-storage history), and every conversion/matching rule between them
 * lives HERE as a named, tested function instead of scattered compat code:
 *
 *  - namespaced（存储形式）: "matrix:@user:server" — trustedUsers/adminUserId/
 *    powerElevatedUsers 等配置账本统一用它区分不同 transport 下的同 ID。
 *  - native（Matrix API 形式）: "@user:server" — 房间成员/邀请/权力等级操作。
 *  - display（展示形式）: "@user:server (matrix)" — /trusted 输出;完整保留
 *    homeserver 段(旧实现的截断是文档化怪癖,审计工程批 票21 修正)。
 */

/** 存储形式:按 transport 加命名空间前缀;已是该前缀形式则幂等返回
 *  (重复叠加会让同用户出现两个账本身份 —— 审计工程批 票23)。 */
export function namespacedId(userId: string, transport?: string): string {
  if (!transport) return userId;
  return userId.startsWith(`${transport}:`) ? userId : `${transport}:${userId}`;
}

/** native 形式:剥掉 transport 前缀(Matrix API 消费);无前缀形式原样返回。 */
export function nativeMxid(namespaced: string): string {
  return namespaced.startsWith("matrix:") ? namespaced.slice("matrix:".length) : namespaced;
}

/** transport 命名空间前缀识别:配置账本的存储形式只有这两个历史 transport
 *  (displayIdentity 与 matchesTrustedEntry 共用同一规则);native 段 =
 *  前缀之后的完整 ID。MXID 内部的冒号不是段边界。 */
const NAMESPACED_ENTRY = /^(matrix|telegram):(.+)$/;

/** 展示形式:/trusted 输出。已知 transport 前缀 → 完整 native ID(含
 *  homeserver 段;旧实现的截断是文档化怪癖,审计工程批 票21 修正);
 *  非命名空间形式(裸 MXID)原样返回。 */
export function displayIdentity(namespaced: string): string {
  const m = NAMESPACED_ENTRY.exec(namespaced);
  return m ? `${m[2]} (${m[1]})` : namespaced;
}

/**
 * 信任账本匹配(/revoke 的统一规则):完整条目精确匹配优先;未命中时,
 * 允许裸 ID(无 transport 前缀的 telegram ID 或 /trusted 展示的 native MXID)
 * 匹配带前缀条目的 native 段(transport 前缀之后的完整 ID)。前缀识别与
 * displayIdentity 用同一规则,因此裸形式存量条目(裸 MXID 等,无 transport
 * 前缀)只走精确匹配 — MXID 内部的冒号不是段边界,裸 homeserver 段这样的
 * 短输入不构成撤销凭据;比较始终按完整段对齐,不是任意后缀。
 */
export function matchesTrustedEntry(revokeId: string, entry: string): boolean {
  if (entry === revokeId) return true;
  const m = NAMESPACED_ENTRY.exec(entry);
  return m !== null && m[2] === revokeId;
}

/**
 * Whether two ledger entries name the same user in any supported spelling.
 * `/revoke` must delete every form: the same person can exist as a bare legacy
 * entry and as a transport-namespaced entry at once, and leaving one behind
 * means the revoke reported success while trust survives. A bare form matches
 * a namespaced entry with the same native segment; two namespaced entries only
 * match when the transport is the same.
 */
export function sameUserIdentity(a: string, b: string): boolean {
  if (a === b) return true;
  const ma = NAMESPACED_ENTRY.exec(a);
  const mb = NAMESPACED_ENTRY.exec(b);
  const na = ma ? ma[2]! : a;
  const nb = mb ? mb[2]! : b;
  if (na !== nb) return false;
  return ma === null || mb === null || ma[1] === mb[1];
}

/**
 * 管理员匹配(统一规则,含存量兼容):config 的 adminUserId 规范上是
 * namespaced 形式;极早期部署存过裸 ID — 双形式比较作为显式命名的兼容
 * 规则保留(替代 isAdminUser 里无名的 `||` 兜底)。
 */
export function matchesAdmin(adminUserId: string, userId: string, transport?: string): boolean {
  return adminUserId === namespacedId(userId, transport) || adminUserId === userId;
}
