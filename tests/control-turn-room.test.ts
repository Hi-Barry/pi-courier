import { describe, expect, it } from "vitest";
import { TurnRoomTracker } from "../src/control/turn-room";

describe("TurnRoomTracker", () => {
  it("只有回合进行中才有当前房间", () => {
    const tracker = new TurnRoomTracker();
    expect(tracker.current()).toBeUndefined();

    tracker.started("!a:server");
    expect(tracker.current()).toBe("!a:server");

    tracker.settled("!a:server");
    expect(tracker.current()).toBeUndefined();
  });

  it("别的房间迟到的收尾不会清掉正在跑的回合", () => {
    const tracker = new TurnRoomTracker();
    tracker.started("!a:server");
    tracker.started("!b:server");
    tracker.settled("!a:server");

    expect(tracker.current()).toBe("!b:server");

    tracker.settled("!b:server");
    expect(tracker.current()).toBeUndefined();
  });
});
