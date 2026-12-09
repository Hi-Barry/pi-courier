import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ControlSession } from "../src/control/protocol";
import type { HandlerResult } from "../src/control/send-files";
import { startControlServer } from "../src/control/server";
import { ControlSessionRegistry } from "../src/control/session-registry";

const temps: string[] = [];
const servers: Array<{ close(): Promise<void> }> = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-courier-control-"));
  temps.push(dir);
  return dir;
}

function session(overrides: Partial<ControlSession> = {}): ControlSession {
  return { kind: "project", workdir: "/projects/demo", fixedRoomId: "!room:server", ...overrides };
}

async function start(
  handler: (request: unknown, session: ControlSession) => Promise<HandlerResult> = async () => ({
    status: 200,
    body: { ok: true, captionEventId: null, sent: [] },
  })
) {
  const registry = new ControlSessionRegistry();
  const token = registry.register(session());
  const stateFile = path.join(tempDir(), "control.json");
  const server = await startControlServer({
    registry,
    handler,
    health: () => ({ ready: true, version: "1.2.3" }),
    operator: { kind: "operator", workdir: os.homedir() },
    stateFile,
    version: "1.2.3",
  });
  servers.push(server);
  return { server, registry, token, stateFile };
}

afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("control server", () => {
  it("只监听回环地址，健康检查不需要令牌", async () => {
    const { server } = await start();

    expect(new URL(server.url).hostname).toBe("127.0.0.1");
    const response = await fetch(`${server.url}/v1/health`);
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, ready: true, version: "1.2.3", pid: process.pid });
  });

  it("缺少或错误的令牌返回 401，且不调用处理器", async () => {
    const handler = vi.fn(
      async (): Promise<HandlerResult> => ({ status: 200, body: { ok: true, captionEventId: null, sent: [] } })
    );
    const registry = new ControlSessionRegistry();
    registry.register(session());
    const server = await startControlServer({
      registry,
      handler,
      health: () => ({ ready: true, version: "1" }),
      operator: { kind: "operator", workdir: os.homedir() },
      stateFile: path.join(tempDir(), "control.json"),
      version: "1",
    });
    servers.push(server);

    const missing = await fetch(`${server.url}/v1/send-files`, { method: "POST", body: "{}" });
    const wrong = await fetch(`${server.url}/v1/send-files`, {
      method: "POST",
      headers: { authorization: "Bearer nope" },
      body: "{}",
    });

    expect(missing.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("有效令牌把请求交给处理器，会话身份按令牌解析", async () => {
    const handler = vi.fn(
      async (_request: unknown, _session: ControlSession): Promise<HandlerResult> => ({
        status: 200,
        body: { ok: true, captionEventId: null, sent: [{ file: "a", path: "/a", name: "a", size: 1, eventId: "$e" }] },
      })
    );
    const { server, token } = await start(handler);

    const response = await fetch(`${server.url}/v1/send-files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ files: ["a.txt"] }),
    });

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toMatchObject({ ok: true, sent: [{ eventId: "$e" }] });
    expect(handler).toHaveBeenCalledWith(
      { files: ["a.txt"] },
      expect.objectContaining({ kind: "project", fixedRoomId: "!room:server" })
    );
  });

  it("坏 JSON、未知路由与超长请求体各有明确应答", async () => {
    const { server, token } = await start();
    const auth = { authorization: `Bearer ${token}`, "content-type": "application/json" };

    const badJson = await fetch(`${server.url}/v1/send-files`, { method: "POST", headers: auth, body: "{" });
    const notFound = await fetch(`${server.url}/v1/nope`);
    const tooBig = await fetch(`${server.url}/v1/send-files`, {
      method: "POST",
      headers: auth,
      body: JSON.stringify({ files: ["x".repeat(2 * 1024 * 1024)] }),
    });

    expect(badJson.status).toBe(400);
    expect(notFound.status).toBe(404);
    expect(tooBig.status).toBe(413);
  });

  it("状态文件 0600、内容指向本服务，关闭后删除", async () => {
    const { server, stateFile } = await start();

    const stat = fs.statSync(stateFile);
    // Windows has no POSIX permission bits; the 0600 claim is a POSIX one.
    if (process.platform !== "win32") expect(stat.mode & 0o777).toBe(0o600);
    const payload = JSON.parse(fs.readFileSync(stateFile, "utf8")) as { url: string; token: string; pid: number };
    expect(payload.url).toBe(server.url);
    expect(payload.token).toMatch(/^[0-9a-f]{64}$/);
    expect(payload.pid).toBe(process.pid);

    await server.close();
    expect(fs.existsSync(stateFile)).toBe(false);
  });

  it("关闭时先等在途请求结束，不会把发送掐在半路", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let entered!: () => void;
    const started = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const { server, token } = await start(async (): Promise<HandlerResult> => {
      entered();
      await gate;
      return { status: 200, body: { ok: true, captionEventId: null, sent: [] } };
    });

    const request = fetch(`${server.url}/v1/send-files`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ files: ["a.txt"] }),
    }).catch(() => undefined);
    // Wait until the handler is actually inside the request, so close() cannot
    // race an empty in-flight set.
    await started;

    let closed = false;
    const closing = server.close().then(() => {
      closed = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(closed).toBe(false);

    release();
    await closing;
    expect(closed).toBe(true);
    await request;
  });
});
