/**
 * Session registry: one token per pi child (plus one operator token for manual
 * CLI use). The token is the only thing a caller presents; the bridge looks up
 * the session it belongs to, so a request can never name its own room or root.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import type { ControlSession } from "./protocol.js";

export class ControlSessionRegistry {
  private sessions = new Map<string, ControlSession>();

  constructor(private readonly makeToken: () => string = () => randomBytes(32).toString("hex")) {}

  register(session: ControlSession): string {
    const token = this.makeToken();
    this.sessions.set(token, session);
    return token;
  }

  registerWithToken(token: string, session: ControlSession): void {
    this.sessions.set(token, session);
  }

  /** Constant-time over the registered set: a loopback timing oracle is not a
   *  real threat, but the cost is a handful of comparisons and the intent is
   *  easier to keep right than a Map lookup's "it's probably fine". */
  resolve(token: string): ControlSession | undefined {
    const presented = Buffer.from(token, "utf8");
    for (const [known, session] of this.sessions) {
      const candidate = Buffer.from(known, "utf8");
      if (candidate.length !== presented.length) continue;
      if (timingSafeEqual(candidate, presented)) return session;
    }
    return undefined;
  }

  clear(): void {
    this.sessions.clear();
  }

  /** Drop every token whose session was pinned to this room (`/pmctl rm`):
   *  a removed project must not keep an outbound capability alive. */
  revokeRoom(roomId: string): number {
    let removed = 0;
    for (const [token, session] of this.sessions) {
      if (session.kind === "project" && session.fixedRoomId === roomId) {
        this.sessions.delete(token);
        removed += 1;
      }
    }
    return removed;
  }
}
