import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSendCommand } from "../src/control/send-cli";

const temps: string[] = [];

function tempStateFile(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-courier-send-cli-"));
  temps.push(dir);
  return path.join(dir, "control.json");
}

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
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

  it("没有环境变量时回落到状态文件", async () => {
    const stateFile = tempStateFile();
    fs.writeFileSync(stateFile, JSON.stringify({ url: "http://127.0.0.1:9999", token: "from-file" }));
    const { deps, fetchMock } = cli({ env: {}, stateFile });

    const code = await runSendCommand(["--file", "a.txt"], deps);

    expect(code).toBe(0);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:9999/v1/send-files");
    expect((init.headers as Record<string, string>).authorization).toBe("Bearer from-file");
  });

  it("桥不可达时给出明确提示并以 1 退出", async () => {
    const { deps, err } = cli({
      fetch: vi.fn(async () => {
        throw new Error("ECONNREFUSED");
      }) as unknown as typeof fetch,
    });

    const code = await runSendCommand(["--file", "a.txt"], deps);

    expect(code).toBe(1);
    expect(err.join("\n")).toContain("桥未运行");
  });

  it("服务端错误原样转述，并且不泄露令牌", async () => {
    const { deps, err } = cli({
      fetch: vi.fn(
        async () =>
          new Response(JSON.stringify({ ok: false, error: { code: "file_forbidden", message: "这个文件不允许发送" } }), {
            status: 403,
          })
      ) as unknown as typeof fetch,
    });

    const code = await runSendCommand(["--file", "../secret"], deps);

    expect(code).toBe(1);
    const text = err.join("\n");
    expect(text).toContain("这个文件不允许发送");
    expect(text).not.toContain("tok");
  });

  it("缺 --file 或未知参数时按用法错误退出 2", async () => {
    const { deps, err } = cli();

    expect(await runSendCommand([], deps)).toBe(2);
    expect(await runSendCommand(["--file", "a.txt", "--nope"], deps)).toBe(2);
    expect(err.join("\n")).toContain("用法");
  });
});
