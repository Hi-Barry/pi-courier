import { describe, expect, it, vi } from "vitest";
import { SendFilesError, type ControlSession } from "../src/control/protocol";
import { handleSendFiles } from "../src/control/send-files";

const projectSession: ControlSession = {
  kind: "project",
  workdir: "/projects/demo",
  fixedRoomId: "!project:server",
};

function fakeDeps(overrides: Partial<Parameters<typeof handleSendFiles>[2]> = {}) {
  return {
    maxBytes: 1024,
    resolveFile: vi.fn(async (input: string) => ({
      ok: true as const,
      file: {
        path: `/projects/demo/${input}`,
        name: input,
        size: 5,
        data: Buffer.from("hello"),
        mimetype: "text/plain",
      },
    })),
    resolveTarget: vi.fn(async () => ({ ok: true as const, roomId: "!project:server" })),
    sendText: vi.fn(async () => "$caption"),
    sendFile: vi.fn(async () => "$event"),
    assertSendable: vi.fn(async () => undefined),
    ...overrides,
  };
}

describe("handleSendFiles", () => {
  it("把项目会话里的单个文件发到它固定的项目房", async () => {
    const deps = fakeDeps();

    const result = await handleSendFiles({ files: ["report.txt"] }, projectSession, deps);

    expect(result.status).toBe(200);
    expect(deps.sendFile).toHaveBeenCalledTimes(1);
    expect(deps.sendFile).toHaveBeenCalledWith("!project:server", expect.objectContaining({ name: "report.txt" }));
    expect(result.body).toMatchObject({
      ok: true,
      sent: [{ file: "report.txt", name: "report.txt", eventId: "$event" }],
    });
  });

  it("文件策略拒绝时不发送任何消息", async () => {
    const deps = fakeDeps({
      resolveFile: vi.fn(async (input: string) => ({
        ok: false as const,
        code: "file_forbidden" as const,
        message: "forbidden",
        file: input,
      })),
    });

    const result = await handleSendFiles({ files: ["../secret.txt"] }, projectSession, deps);

    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ ok: false, error: { code: "file_forbidden", file: "../secret.txt" } });
    expect(deps.sendFile).not.toHaveBeenCalled();
    expect(deps.sendText).not.toHaveBeenCalled();
  });

  it("超过大小上限的文件返回 413 且不发送", async () => {
    const deps = fakeDeps({
      resolveFile: vi.fn(async () => ({
        ok: true as const,
        file: { path: "/projects/demo/big.bin", name: "big.bin", size: 2048, data: Buffer.alloc(2048), mimetype: "application/octet-stream" },
      })),
      maxBytes: 1024,
    });

    const result = await handleSendFiles({ files: ["big.bin"] }, projectSession, deps);

    expect(result.status).toBe(413);
    expect(result.body).toMatchObject({ ok: false, error: { code: "file_too_large" } });
    expect(deps.sendFile).not.toHaveBeenCalled();
  });

  it("默认会话没有当前房间时拒绝，不猜上一个房间", async () => {
    const deps = fakeDeps({
      resolveTarget: vi.fn(async () => ({
        ok: false as const,
        code: "unknown_target" as const,
        message: "no current room",
      })),
    });

    const result = await handleSendFiles({ files: ["a.txt"] }, { kind: "default", workdir: "/projects/demo" }, deps);

    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ ok: false, error: { code: "unknown_target" } });
    expect(deps.sendFile).not.toHaveBeenCalled();
  });

  it("坏请求在解析阶段就被拒绝", async () => {
    const deps = fakeDeps();
    for (const body of [{}, { files: [] }, { files: [123] }, { files: ["a", "b"], caption: 5 }]) {
      const result = await handleSendFiles(body, projectSession, deps);
      expect(result.status).toBe(400);
      expect(result.body).toMatchObject({ ok: false, error: { code: "bad_request" } });
    }
    expect(deps.sendFile).not.toHaveBeenCalled();
  });

  it("发送失败返回 502，并带上已经发出去的部分", async () => {
    const deps = fakeDeps({
      resolveFile: vi.fn(async (input: string) => ({
        ok: true as const,
        file: { path: `/projects/demo/${input}`, name: input, size: 3, data: Buffer.from("abc"), mimetype: "text/plain" },
      })),
      sendFile: vi.fn(async () => {
        throw new Error("homeserver down");
      }),
    });

    const result = await handleSendFiles({ files: ["a.txt"] }, projectSession, deps);

    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({
      ok: false,
      sent: [],
      error: { code: "send_failed", file: "a.txt" },
    });
  });

  it("加密组件不可用时返回 e2ee_unavailable，而不是普通发送失败", async () => {
    const deps = fakeDeps({
      sendFile: vi.fn(async () => {
        throw new SendFilesError("e2ee_unavailable", "no crypto");
      }),
    });

    const result = await handleSendFiles({ files: ["a.txt"] }, projectSession, deps);

    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({ ok: false, error: { code: "e2ee_unavailable" } });
  });

  it("预检抛 transport 的 EncryptedRoomUnsupportedError 也归类为 e2ee_unavailable", async () => {
    const refusal = new Error("encrypted room has no crypto stack");
    refusal.name = "EncryptedRoomUnsupportedError";
    const deps = fakeDeps({
      assertSendable: vi.fn(async () => {
        throw refusal;
      }),
    });

    const result = await handleSendFiles({ files: ["a.txt"] }, projectSession, deps);

    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({ ok: false, error: { code: "e2ee_unavailable" } });
  });

  it("发送前预检失败时连 caption 与文件都不发", async () => {
    const deps = fakeDeps({
      assertSendable: vi.fn(async () => {
        throw new SendFilesError("e2ee_unavailable", "no crypto");
      }),
    });

    const result = await handleSendFiles({ files: ["a.txt"], caption: "说明" }, projectSession, deps);

    expect(result.status).toBe(502);
    expect(result.body).toMatchObject({ ok: false, error: { code: "e2ee_unavailable" } });
    expect(deps.sendText).not.toHaveBeenCalled();
    expect(deps.sendFile).not.toHaveBeenCalled();
    expect(deps.resolveFile).not.toHaveBeenCalled();
  });

  it("空白 caption 视为没有 caption，不产生空事件 ID", async () => {
    const deps = fakeDeps();

    const result = await handleSendFiles({ files: ["a.txt"], caption: "   " }, projectSession, deps);

    expect(result.status).toBe(200);
    expect(result.body).toMatchObject({ ok: true, captionEventId: null });
    expect(deps.sendText).not.toHaveBeenCalled();
  });

  it("多文件按输入顺序发送，caption 先于文件", async () => {
    const order: string[] = [];
    const deps = fakeDeps({
      resolveFile: vi.fn(async (input: string) => ({
        ok: true as const,
        file: { path: `/projects/demo/${input}`, name: input, size: 1, data: Buffer.from("x"), mimetype: "text/plain" },
      })),
      sendText: vi.fn(async (_room: string, text: string) => {
        order.push(`caption:${text}`);
        return "$cap";
      }),
      sendFile: vi.fn(async (_room: string, file: { name: string }) => {
        order.push(`file:${file.name}`);
        return `$${file.name}`;
      }),
    });

    const result = await handleSendFiles({ files: ["a", "b", "c"], caption: "说明" }, projectSession, deps);

    expect(order).toEqual(["caption:说明", "file:a", "file:b", "file:c"]);
    expect(result.body).toMatchObject({
      ok: true,
      captionEventId: "$cap",
      sent: [{ file: "a", eventId: "$a" }, { file: "b", eventId: "$b" }, { file: "c", eventId: "$c" }],
    });
  });

  it("中途失败立即停止，返回已发送部分与失败文件", async () => {
    const deps = fakeDeps({
      resolveFile: vi.fn(async (input: string) => ({
        ok: true as const,
        file: { path: `/projects/demo/${input}`, name: input, size: 1, data: Buffer.from("x"), mimetype: "text/plain" },
      })),
      sendFile: vi.fn(async (_room: string, file: { name: string }) => {
        if (file.name === "b") throw new Error("boom");
        return "$a";
      }),
    });

    const result = await handleSendFiles({ files: ["a", "b", "c"] }, projectSession, deps);

    expect(result.status).toBe(502);
    expect(deps.sendFile).toHaveBeenCalledTimes(2);
    expect(result.body).toMatchObject({
      ok: false,
      sent: [{ file: "a", eventId: "$a" }],
      error: { code: "send_failed", file: "b" },
    });
  });

  it("第二个文件解析失败时一条都不发（整批预解析）", async () => {
    let seen = 0;
    const deps = fakeDeps({
      resolveFile: vi.fn(async (input: string) => {
        seen += 1;
        if (seen === 2) {
          return { ok: false as const, code: "file_not_found" as const, message: "missing", file: input };
        }
        return {
          ok: true as const,
          file: { path: `/projects/demo/${input}`, name: input, size: 1, data: Buffer.from("x"), mimetype: "text/plain" },
        };
      }),
    });

    const result = await handleSendFiles({ files: ["a", "b"] }, projectSession, deps);

    expect(result.status).toBe(400);
    expect(deps.sendText).not.toHaveBeenCalled();
    expect(deps.sendFile).not.toHaveBeenCalled();
  });

  it("caption 超过 4000 个字符被拒，恰好 20 个文件可以通过", async () => {
    const tooLong = await handleSendFiles({ files: ["a"], caption: "a".repeat(4001) }, projectSession, fakeDeps());
    expect(tooLong.status).toBe(400);
    expect(tooLong.body).toMatchObject({ ok: false, error: { code: "caption_too_long" } });

    const deps = fakeDeps();
    const twenty = Array.from({ length: 20 }, (_, index) => `f${index}.txt`);
    const result = await handleSendFiles({ files: twenty }, projectSession, deps);
    expect(result.status).toBe(200);
    expect(deps.sendFile).toHaveBeenCalledTimes(20);
  });

  it("一批超过 20 个文件时拒绝", async () => {
    const deps = fakeDeps();
    const files = Array.from({ length: 21 }, (_, index) => `f${index}.txt`);

    const result = await handleSendFiles({ files }, projectSession, deps);

    expect(result.status).toBe(400);
    expect(result.body).toMatchObject({ ok: false, error: { code: "too_many_files" } });
    expect(deps.sendFile).not.toHaveBeenCalled();
  });

  it("把 --to 原样交给目标解析（白名单入口不被丢掉）", async () => {
    const deps = fakeDeps();
    await handleSendFiles({ files: ["a.txt"], to: "demo" }, projectSession, deps);
    expect(deps.resolveTarget).toHaveBeenCalledWith("demo", projectSession);
  });

  it("每次请求落一条审计，成功与失败都记，且不带文件内容", async () => {
    const audit = vi.fn();
    const okDeps = fakeDeps({ audit });
    await handleSendFiles({ files: ["report.txt"] }, projectSession, okDeps);
    expect(audit).toHaveBeenCalledTimes(1);
    expect(audit).toHaveBeenLastCalledWith({
      targetKind: "current",
      targetRoomId: "!project:server",
      files: 1,
      bytes: 5,
      ok: true,
    });
    expect(audit.mock.calls[0]![0]).not.toHaveProperty("data");

    const failDeps = fakeDeps({
      audit,
      resolveFile: vi.fn(async (input: string) => ({
        ok: false as const,
        code: "file_forbidden" as const,
        message: "forbidden",
        file: input,
      })),
    });
    await handleSendFiles({ files: ["secret"] }, projectSession, failDeps);
    expect(audit).toHaveBeenCalledTimes(2);
    expect(audit).toHaveBeenLastCalledWith(
      expect.objectContaining({ files: 1, bytes: 0, ok: false, code: "file_forbidden" })
    );
  });
});
