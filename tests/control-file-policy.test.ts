import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { resolveSendableFile } from "../src/control/file-policy";

const temps: string[] = [];

function tempWorkdir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pi-courier-send-"));
  temps.push(dir);
  return fs.realpathSync(dir);
}

afterEach(() => {
  for (const dir of temps.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("resolveSendableFile", () => {
  it("读取工作目录内的普通文件并给出发送元数据", async () => {
    const workdir = tempWorkdir();
    fs.writeFileSync(path.join(workdir, "report.txt"), "hello");

    const result = await resolveSendableFile("report.txt", { workdir, maxBytes: 1024 });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.file.name).toBe("report.txt");
      // Compare against the same async realpath the policy uses: on Windows the
      // sync and async resolvers can disagree about 8.3 temp segments.
      expect(result.file.path).toBe(await fs.promises.realpath(path.join(workdir, "report.txt")));
      expect(result.file.size).toBe(5);
      expect(result.file.mimetype).toBe("text/plain");
      expect(result.file.data.toString()).toBe("hello");
    }
  });

  it("绝对路径在工作目录内也可以", async () => {
    const workdir = tempWorkdir();
    const file = path.join(workdir, "sub", "a.bin");
    fs.mkdirSync(path.dirname(file));
    fs.writeFileSync(file, Buffer.from([1, 2, 3]));

    const result = await resolveSendableFile(file, { workdir, maxBytes: 1024 });

    expect(result.ok).toBe(true);
    if (result.ok) expect(result.file.mimetype).toBe("application/octet-stream");
  });

  it("工作目录外的路径被拒绝（含 .. 与符号链接逃逸）", async () => {
    const root = tempWorkdir();
    const workdir = path.join(root, "work");
    fs.mkdirSync(workdir);
    const outside = path.join(root, "secret.txt");
    fs.writeFileSync(outside, "nope");
    fs.symlinkSync(outside, path.join(workdir, "link.txt"));

    const withParent = await resolveSendableFile("../secret.txt", { workdir, maxBytes: 1024 });
    const withSymlink = await resolveSendableFile("link.txt", { workdir, maxBytes: 1024 });

    expect(withParent).toMatchObject({ ok: false, code: "file_forbidden" });
    expect(withSymlink).toMatchObject({ ok: false, code: "file_forbidden" });
  });

  it("不存在的文件、目录与超限文件各有明确错误", async () => {
    const workdir = tempWorkdir();
    fs.mkdirSync(path.join(workdir, "folder"));
    fs.writeFileSync(path.join(workdir, "big.bin"), Buffer.alloc(2048));

    await expect(resolveSendableFile("missing.txt", { workdir, maxBytes: 1024 })).resolves.toMatchObject({
      ok: false,
      code: "file_not_found",
    });
    await expect(resolveSendableFile("folder", { workdir, maxBytes: 1024 })).resolves.toMatchObject({
      ok: false,
      code: "file_not_regular",
    });
    await expect(resolveSendableFile("big.bin", { workdir, maxBytes: 1024 })).resolves.toMatchObject({
      ok: false,
      code: "file_too_large",
    });
  });

  it("~ 展开到桥的家目录，家目录内的文档可以发", async () => {
    const root = tempWorkdir();
    const home = path.join(root, "home");
    const workdir = path.join(root, "work");
    fs.mkdirSync(path.join(home, "docs"), { recursive: true });
    fs.mkdirSync(workdir);
    fs.writeFileSync(path.join(home, "docs", "report.md"), "doc");

    const opts = { workdir, homeDir: home, maxBytes: 1024 };
    await expect(resolveSendableFile("~/docs/report.md", opts)).resolves.toMatchObject({
      ok: true,
      file: { name: "report.md", mimetype: "text/markdown" },
    });
    // Windows separator form: a real path on win32; a literal backslash name on
    // POSIX (where `~\...` is not a thing a shell would hand us).
    const backslash = await resolveSendableFile("~\\docs\\report.md", opts);
    if (process.platform === "win32") expect(backslash).toMatchObject({ ok: true });
    else expect(backslash).toMatchObject({ ok: false, code: "file_not_found" });
  });

  it("拒绝名单：桥配置、pi agent 目录、凭据与密钥", async () => {
    const root = tempWorkdir();
    const home = path.join(root, "home");
    const workdir = path.join(root, "work");
    fs.mkdirSync(path.join(home, ".pi", "agent"), { recursive: true });
    fs.mkdirSync(path.join(home, ".ssh"), { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });
    fs.writeFileSync(path.join(home, ".pi", "pi-courier.json"), "{}");
    fs.writeFileSync(path.join(home, ".pi", "pi-courier.json.broken"), "{}");
    fs.writeFileSync(path.join(home, ".pi", "pi-courier.json.doctor-backup"), "{}");
    fs.writeFileSync(path.join(home, ".pi", "pi-courier.json.tmp-abc"), "{}");
    fs.writeFileSync(path.join(home, ".pi", "agent", "auth.json"), "{}");
    fs.writeFileSync(path.join(home, ".ssh", "id_rsa"), "key");
    fs.writeFileSync(path.join(home, ".ssh", "config"), "Host *");
    fs.writeFileSync(path.join(workdir, ".env"), "SECRET=1");
    fs.writeFileSync(path.join(workdir, ".envrc"), "export X=1");
    fs.writeFileSync(path.join(workdir, "id_custom"), "key");
    fs.writeFileSync(path.join(workdir, "server.key"), "key");

    const opts = {
      workdir,
      homeDir: home,
      maxBytes: 1024,
      deniedPaths: [
        path.join(home, ".pi", "pi-courier.json"),
        path.join(home, ".pi", "agent"),
        path.join(home, ".ssh"),
      ],
    };

    for (const input of [
      "~/.pi/pi-courier.json",
      // Byte-copies of the config carry the same Matrix token; the basename
      // rule must cover every sibling the bridge writes.
      "~/.pi/pi-courier.json.broken",
      "~/.pi/pi-courier.json.doctor-backup",
      "~/.pi/pi-courier.json.tmp-abc",
      "~/.pi/agent/auth.json",
      "~/.ssh/id_rsa",
      // Not a sensitive basename: only the denied tree can stop this one.
      "~/.ssh/config",
      ".env",
      ".envrc",
      "id_custom",
      "server.key",
    ]) {
      await expect(resolveSendableFile(input, opts)).resolves.toMatchObject({ ok: false, code: "file_forbidden" });
    }
  });

  it("裸 ~ 是目录，按非普通文件拒绝", async () => {
    const root = tempWorkdir();
    const home = path.join(root, "home");
    const workdir = path.join(root, "work");
    fs.mkdirSync(home, { recursive: true });
    fs.mkdirSync(workdir);

    await expect(resolveSendableFile("~", { workdir, homeDir: home, maxBytes: 1024 })).resolves.toMatchObject({
      ok: false,
      code: "file_not_regular",
    });
  });

  it.skipIf(process.platform === "win32")("FIFO 不会被当成文件打开而挂死", async () => {
    const workdir = tempWorkdir();
    execFileSync("mkfifo", [path.join(workdir, "pipe")]);

    const result = await Promise.race([
      resolveSendableFile("pipe", { workdir, maxBytes: 1024 }),
      new Promise((resolve) => setTimeout(() => resolve("timeout"), 1_000)),
    ]);

    expect(result).toMatchObject({ ok: false, code: "file_not_regular" });
  });

  it("护栏会话只能从 workdir 发，桥家目录不可达", async () => {    const root = tempWorkdir();
    const home = path.join(root, "home");
    const workdir = path.join(root, "work");
    fs.mkdirSync(path.join(home, "docs"), { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });
    fs.writeFileSync(path.join(home, "docs", "log.txt"), "log");
    fs.writeFileSync(path.join(workdir, "ok.txt"), "ok");

    const opts = { workdir, homeDir: home, maxBytes: 1024, allowHome: false };

    await expect(resolveSendableFile("ok.txt", opts)).resolves.toMatchObject({ ok: true });
    await expect(resolveSendableFile("~/docs/log.txt", opts)).resolves.toMatchObject({
      ok: false,
      code: "file_forbidden",
    });
  });

  it("状态目录只放行 logs 子树", async () => {
    const root = tempWorkdir();
    const home = path.join(root, "home");
    const workdir = path.join(root, "work");
    const stateDir = path.join(home, ".local", "state", "pi-courier");
    fs.mkdirSync(path.join(stateDir, "logs"), { recursive: true });
    fs.mkdirSync(workdir, { recursive: true });
    fs.writeFileSync(path.join(stateDir, "pending-attachments.json"), "[]");
    fs.writeFileSync(path.join(stateDir, "logs", "run.log"), "log");

    const opts = {
      workdir,
      homeDir: home,
      maxBytes: 1024,
      deniedStateDir: stateDir,
      stateLogsDir: path.join(stateDir, "logs"),
    };

    await expect(resolveSendableFile("~/.local/state/pi-courier/pending-attachments.json", opts)).resolves.toMatchObject({
      ok: false,
      code: "file_forbidden",
    });
    await expect(resolveSendableFile("~/.local/state/pi-courier/logs/run.log", opts)).resolves.toMatchObject({
      ok: true,
      file: { name: "run.log" },
    });
  });
});
