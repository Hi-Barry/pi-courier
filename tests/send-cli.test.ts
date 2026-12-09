import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { probeHealth, runSendCommand } from "../src/control/send-cli";

const temps: string[] = [];

function tempStateFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-courier-send-cli-"));
  temps.push(dir);
  return path.join(dir, "control.json");
}

afterEach(() => {
  vi.unstubAllGlobals();
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("probeHealth", () => {
  it("只有控制口自己的 JSON 形状才算桥（200 的陌生服务不算）", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"ok":true}', { status: 200 })));
    expect(await probeHealth("http://127.0.0.1:1")).toBe(true);

    vi.stubGlobal("fetch", vi.fn(async () => new Response("<html>dev server</html>", { status: 200 })));
    expect(await probeHealth("http://127.0.0.1:1")).toBe(false);

    vi.stubGlobal("fetch", vi.fn(async () => new Response('{"ok":true}', { status: 401 })));
    expect(await probeHealth("http://127.0.0.1:1")).toBe(false);
  });
});

function okBody(files = ["a.txt"]) {
  return {
    ok: true,
    captionEventId: null,
    sent: files.map((file, index) => ({
      file,
      path: `/work/${file}`,
      name: file,
      size: 5,
      eventId: `$e${index}`,
    })),
  };
}

function cli(overrides: Partial<Parameters<typeof runSendCommand>[1]> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    const request = JSON.parse(String(init?.body ?? "{}")) as { files?: string[] };
    return new Response(JSON.stringify(okBody(request.files ?? ["a.txt"])), { status: 200 });
  });
  const deps = {
    env: { PI_COURIER_CONTROL_URL: "http://127.0.0.1:1234", PI_COURIER_CONTROL_TOKEN: "tok" },
    stateFile: tempStateFile(),
    fetch: fetchMock as unknown as typeof fetch,
    matrixConfigured: () => true,
    stdout: (line: string) => out.push(line),
    stderr: (line: string) => err.push(line),
    ...overrides,
  };
  return { deps, out, err, fetchMock };
}

describe("pi-courier send CLI", () => {
  it("把 --file / --caption / --to 变成一次控制口请求", async () => {
    const { deps, fetchMock } = cli();

    const code = await runSendCommand(
      ["--file", "a.txt", "--file", "b.txt", "--caption", "产物", "--to", "demo"],
      deps
    );

    expect(code).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:1234/v1/send-files");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
    expect(JSON.parse(String(init.body))).toEqual({
      files: ["a.txt", "b.txt"],
      caption: "产物",
      to: "demo",
    });
  });

  it("成功后逐个打印回执；--json 只输出机器可读结果", async () => {
    const plain = cli();
    await runSendCommand(["--file", "a.txt", "--file", "b.txt"], plain.deps);
    expect(plain.out).toHaveLength(2);
    expect(plain.out[0]).toContain("a.txt");
    expect(plain.out[0]).toContain("$e0");

    const json = cli();
    await runSendCommand(["--file", "a.txt", "--json"], json.deps);
    expect(json.out).toHaveLength(1);
    expect(JSON.parse(json.out[0]!)).toMatchObject({ ok: true, sent: [{ eventId: "$e0" }] });
  });

  it("没有环境变量时回落到状态文件，并先探测健康检查", async () => {
    const stateFile = tempStateFile();
    fs.writeFileSync(stateFile, JSON.stringify({ url: "http://127.0.0.1:9999", token: "from-file" }));
    const probe = vi.fn(async () => true);
    const { deps, fetchMock } = cli({ env: {}, stateFile, probe });

    const code = await runSendCommand(["--file", "a.txt"], deps);

    expect(code).toBe(0);
    expect(probe).toHaveBeenCalledWith("http://127.0.0.1:9999");
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:9999/v1/send-files");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer from-file");
  });

  it("环境变量与状态文件同时存在时环境优先", async () => {
    const stateFile = tempStateFile();
    fs.writeFileSync(stateFile, JSON.stringify({ url: "http://127.0.0.1:9999", token: "from-file" }));
    const probe = vi.fn(async () => true);
    const { deps, fetchMock } = cli({ stateFile, probe });

    const code = await runSendCommand(["--file", "a.txt"], deps);

    expect(code).toBe(0);
    expect(probe).not.toHaveBeenCalled();
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:1234/v1/send-files");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer tok");
  });

  it("状态文件指向已死端口时不发送令牌，直接报桥未运行", async () => {
    const stateFile = tempStateFile();
    fs.writeFileSync(stateFile, JSON.stringify({ url: "http://127.0.0.1:9999", token: "stale" }));
    const probe = vi.fn(async () => false);
    const { deps, err, fetchMock } = cli({ env: {}, stateFile, probe });

    expect(await runSendCommand(["--file", "a.txt"], deps)).toBe(1);
    expect(err.join("\n")).toContain("桥未运行");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("桥未配置 Matrix 时报未启用，而不是桥未运行", async () => {
    const { deps, err } = cli({ env: {}, matrixConfigured: () => false });

    expect(await runSendCommand(["--file", "a.txt"], deps)).toBe(1);
    expect(err.join("\n")).toContain("未启用");
  });

  it("桥不可达时给出明确提示并以 1 退出；--json 也输出机器可读错误", async () => {
    const { deps, err } = cli({
      fetch: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });

    const code = await runSendCommand(["--file", "a.txt"], deps);

    expect(code).toBe(1);
    expect(err.join("\n")).toContain("桥未运行");

    const json = cli({
      fetch: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });
    expect(await runSendCommand(["--file", "a.txt", "--json"], json.deps)).toBe(1);
    expect(JSON.parse(json.out[0]!)).toMatchObject({
      ok: false,
      error: { code: "bridge_not_running" },
    });
  });

  it("服务端错误带 code 原样转述，并列出已发送部分，不泄露令牌", async () => {
    const { deps, err, out } = cli({
      fetch: vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: false,
              sent: [{ file: "a.txt", path: "/w/a.txt", name: "a.txt", size: 5, eventId: "$a" }],
              error: { code: "file_forbidden", message: "这个文件不允许发送" },
            }),
            { status: 403 }
          )
      ) as unknown as typeof fetch,
    });

    const code = await runSendCommand(["--file", "a.txt", "--file", "../secret"], deps);

    expect(code).toBe(1);
    const text = err.join("\n");
    expect(text).toContain("file_forbidden");
    expect(text).toContain("这个文件不允许发送");
    expect(text).not.toContain("tok");
    expect(out.join("\n")).toContain("$a");
  });

  it("缺 --file 或未知参数时按用法错误退出 2", async () => {
    const { deps, err } = cli();

    expect(await runSendCommand([], deps)).toBe(2);
    expect(await runSendCommand(["--file", "a.txt", "--nope"], deps)).toBe(2);
    expect(err.join("\n")).toContain("用法");
  });
});
