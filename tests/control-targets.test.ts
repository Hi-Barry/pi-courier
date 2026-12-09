import { describe, expect, it, vi } from "vitest";
import type { ControlSession } from "../src/control/protocol";
import { resolveSendTarget } from "../src/control/targets";

const joined = () => true;

describe("resolveSendTarget", () => {
  it("项目进程固定发到自己的房间", async () => {
    const session: ControlSession = { kind: "project", workdir: "/w", fixedRoomId: "!p:server" };
    await expect(resolveSendTarget(undefined, session, { isRoomJoined: joined })).resolves.toEqual({
      ok: true,
      roomId: "!p:server",
    });
    await expect(resolveSendTarget("current", session, { isRoomJoined: joined })).resolves.toEqual({
      ok: true,
      roomId: "!p:server",
    });
  });

  it("共享默认进程用本回合房间", async () => {
    const session: ControlSession = { kind: "default", workdir: "/w", currentRoom: () => "!now:server" };
    await expect(resolveSendTarget(undefined, session, { isRoomJoined: joined })).resolves.toEqual({
      ok: true,
      roomId: "!now:server",
    });
  });

  it("没有当前房间或只有操作员令牌时拒绝 current", async () => {
    const noTurn: ControlSession = { kind: "default", workdir: "/w" };
    const operator: ControlSession = { kind: "operator", workdir: "/w" };
    const noTurnResult = await resolveSendTarget(undefined, noTurn, { isRoomJoined: joined });
    expect(noTurnResult).toMatchObject({ ok: false, code: "unknown_target" });
    if (!noTurnResult.ok) expect(noTurnResult.message).toContain("--to");
    await expect(resolveSendTarget("current", operator, { isRoomJoined: joined })).resolves.toMatchObject({
      ok: false,
      code: "unknown_target",
    });
  });

  it("房间已不在时拒绝", async () => {
    const session: ControlSession = { kind: "project", workdir: "/w", fixedRoomId: "!gone:server" };
    await expect(resolveSendTarget(undefined, session, { isRoomJoined: () => false })).resolves.toMatchObject({
      ok: false,
      code: "target_not_joined",
    });
  });

  it("项目名按与 /pmctl 相同的归一化口径解析", async () => {
    const session: ControlSession = { kind: "project", workdir: "/w", fixedRoomId: "!p:server" };
    const deps = {
      isRoomJoined: () => true,
      listProjects: () =>
        [
          ["!demo:server", { name: "Demo", workdir: "/projects/demo" }],
          ["!other:server", { workdir: "/projects/other" }],
        ] as Array<[string, { name?: string; workdir: string }]>,
    };

    await expect(resolveSendTarget("demo", session, deps)).resolves.toEqual({ ok: true, roomId: "!demo:server" });
    await expect(resolveSendTarget("other", session, deps)).resolves.toEqual({ ok: true, roomId: "!other:server" });
  });

  it("未知项目给出可用项目清单；未加入的项目明确拒绝", async () => {
    const session: ControlSession = { kind: "project", workdir: "/w", fixedRoomId: "!p:server" };
    const deps = {
      isRoomJoined: (roomId: string) => roomId !== "!gone:server",
      listProjects: () =>
        [
          ["!demo:server", { name: "demo", workdir: "/projects/demo" }],
          ["!gone:server", { name: "gone", workdir: "/projects/gone" }],
        ] as Array<[string, { name?: string; workdir: string }]>,
    };

    const unknown = await resolveSendTarget("nope", session, deps);
    expect(unknown).toMatchObject({ ok: false, code: "unknown_target" });
    if (!unknown.ok) expect(unknown.message).toContain("demo");

    await expect(resolveSendTarget("gone", session, deps)).resolves.toMatchObject({
      ok: false,
      code: "target_not_joined",
    });
  });

  it("受信用户 MXID 解析为 DM，未受信用户不触达 DM 解析", async () => {
    const session: ControlSession = { kind: "project", workdir: "/w", fixedRoomId: "!p:server" };
    const resolveDm = vi.fn(async () => "!dm:server");
    const deps = {
      isRoomJoined: () => true,
      trustedUsers: () => ["matrix:@alice:server"],
      resolveDm,
    };

    await expect(resolveSendTarget("@alice:server", session, deps)).resolves.toEqual({
      ok: true,
      roomId: "!dm:server",
    });
    expect(resolveDm).toHaveBeenCalledWith("@alice:server");

    await expect(resolveSendTarget("@mallory:server", session, deps)).resolves.toMatchObject({
      ok: false,
      code: "untrusted_user",
    });
    expect(resolveDm).toHaveBeenCalledTimes(1);

    const unjoined = {
      isRoomJoined: () => false,
      trustedUsers: () => ["matrix:@alice:server"],
      resolveDm: async () => "!dm:server",
    };
    await expect(resolveSendTarget("@alice:server", session, unjoined)).resolves.toMatchObject({
      ok: false,
      code: "target_not_joined",
    });
  });

  it("DM 解析失败与房间 ID 直指各有明确拒绝", async () => {
    const session: ControlSession = { kind: "project", workdir: "/w", fixedRoomId: "!p:server" };
    const failing = {
      isRoomJoined: () => true,
      trustedUsers: () => ["@alice:server"],
      resolveDm: async () => {
        throw new Error("boom");
      },
    };

    const dmFailed = await resolveSendTarget("@alice:server", session, failing);
    expect(dmFailed).toMatchObject({ ok: false, code: "unknown_target" });
    if (!dmFailed.ok) expect(dmFailed.message).toContain("boom");

    const roomId = await resolveSendTarget("!other:server", session, { isRoomJoined: joined });
    expect(roomId).toMatchObject({ ok: false, code: "unknown_target" });
    if (!roomId.ok) expect(roomId.message).toContain("三类目标");
  });
});
