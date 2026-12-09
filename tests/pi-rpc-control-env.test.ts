/**
 * Guarded spawn × control channel (spec #393): the guard blanks every
 * inherited environment key it does not allow-list, so the bridge's per-session
 * control token must ride the per-instance `env` overlay that is merged AFTER
 * that blanking pass. This pins the order, not just the presence of the vars.
 */
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PiRpc, type PiRpcOptions } from "../src/rpc/pi-rpc";

const { constructed } = vi.hoisted(() => ({ constructed: [] as Array<Record<string, unknown>> }));

vi.mock("@earendil-works/pi-coding-agent", () => ({
  RpcClient: class {
    constructor(options: Record<string, unknown>) {
      constructed.push(options);
    }
    async start(): Promise<void> {}
    async getState(): Promise<unknown> {
      return {};
    }
    async stop(): Promise<void> {}
    onEvent(): () => void {
      return () => {};
    }
  },
}));

vi.mock("../src/config", () => ({
  loadConfig: () => ({}),
  BASH_TIMEOUT_MINUTES_DEFAULT: 10,
}));

const homes: string[] = [];

function startRpc(options: PiRpcOptions): Promise<PiRpc> {
  const rpc = new PiRpc({ cliPath: "/nonexistent/pi-cli.js", ...options });
  return rpc.start().then(() => rpc);
}

const lastEnv = (): Record<string, string> => constructed[constructed.length - 1]!.env as Record<string, string>;

beforeEach(() => {
  constructed.length = 0;
  process.env.PI_COURIER_CONTROL_TOKEN = "inherited-from-bridge";
  process.env.PI_COURIER_CONTROL_URL = "http://127.0.0.1:1";
  process.env.PI_COURIER_TEST_SECRET = "must-not-leak";
});

afterEach(() => {
  delete process.env.PI_COURIER_CONTROL_TOKEN;
  delete process.env.PI_COURIER_CONTROL_URL;
  delete process.env.PI_COURIER_TEST_SECRET;
  for (const home of homes.splice(0)) fs.rmSync(home, { recursive: true, force: true });
});

describe("guarded spawn keeps the bridge-injected control env", () => {
  it("清空继承项之后并入会话令牌、URL 与日志路径", async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), "pi-courier-guard-home-"));
    homes.push(home);

    await startRpc({
      guard: { home, allow: [], agentDir: "/nonexistent/agent" },
      env: {
        PI_COURIER_CONTROL_URL: "http://127.0.0.1:4321",
        PI_COURIER_CONTROL_TOKEN: "session-token",
        PI_COURIER_LOG_PATH: "/var/log/pi-courier/run.log",
      },
    });

    const env = lastEnv();
    expect(env.PI_COURIER_CONTROL_URL).toBe("http://127.0.0.1:4321");
    expect(env.PI_COURIER_CONTROL_TOKEN).toBe("session-token");
    expect(env.PI_COURIER_LOG_PATH).toBe("/var/log/pi-courier/run.log");
    // The guard's blanking still applies to everything it was not offered.
    expect(env.PI_COURIER_TEST_SECRET).toBe("");
    expect(env.HOME).toBe(home);
  });
});
