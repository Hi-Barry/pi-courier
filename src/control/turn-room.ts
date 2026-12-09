/**
 * Which room the shared default process is answering *right now* (spec #393).
 *
 * Single-project mode runs one pi process for every room, so "current" cannot
 * come from spawn-time environment. The router tells us when a prompt is
 * accepted and when the run settles; between those two edges, and only then,
 * `current` is defined. A settled room never leaves its turn behind as a guess
 * for the next request.
 */
export class TurnRoomTracker {
  private active: string | undefined;

  started(roomId: string): void {
    this.active = roomId;
  }

  settled(roomId: string): void {
    // A quick A→B switch can deliver B's start before A's settlement; the
    // stale settlement must not clear the room that is actually running.
    if (this.active === roomId) this.active = undefined;
  }

  current(): string | undefined {
    return this.active;
  }
}
