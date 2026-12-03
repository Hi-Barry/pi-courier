import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * CI 配置哨兵(scripts/ci-config-sentinel.mjs)的外部行为:
 * - seed 只允许新建哨兵或刷新自己的哨兵,绝不覆盖真实配置;
 * - verify 校验字节、state 目标、文件存在性;
 * - 失败输出不泄漏配置内容。
 *
 * 子进程用临时 HOME/USERPROFILE/TMPDIR,与开发机/CI 的真实配置完全隔离。
 */
const script = fileURLToPath(new URL("../scripts/ci-config-sentinel.mjs", import.meta.url));

let home: string;

function configPath(): string {
  return process.platform === "win32"
    ? join(home, ".pi", "pi-courier.json")
    : join(home, ".config", "pi-courier", "pi-courier.json");
}

function statePath(): string {
  return join(home, "pi-courier-ci-config-sentinel.json");
}

function run(mode: string) {
  return spawnSync(process.execPath, [script, mode], {
    env: {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      TMPDIR: home,
      TEMP: home,
      TMP: home,
      // CI runner 可能设置 XDG/APPDATA；空串按“未设置”处理,确保布局只看临时 HOME。
      XDG_CONFIG_HOME: "",
      XDG_DATA_HOME: "",
      XDG_STATE_HOME: "",
      APPDATA: "",
    },
    encoding: "utf-8",
  });
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "pi-courier-sentinel-test-"));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("CI 配置哨兵", () => {
  it("seed 后在临时家目录生成哨兵,verify 通过", () => {
    expect(run("seed").status).toBe(0);
    expect(readFileSync(configPath(), "utf-8")).toContain("must-survive");
    const verify = run("verify");
    expect(verify.status).toBe(0);
    expect(verify.stdout).toContain("OK");
  });

  it("重复 seed 自己的哨兵是幂等的", () => {
    expect(run("seed").status).toBe(0);
    expect(run("seed").status).toBe(0);
    expect(run("verify").status).toBe(0);
  });

  it("被测试改写后 verify 失败,且不在输出里泄漏配置内容", () => {
    expect(run("seed").status).toBe(0);
    const secret = '{"accessToken":"SENTINEL-SECRET"}';
    writeFileSync(configPath(), secret);
    const verify = run("verify");
    expect(verify.status).toBe(1);
    expect(verify.stderr).toContain("FAIL config file changed");
    expect(verify.stderr).not.toContain("SENTINEL-SECRET");
  });

  it("已存在真实配置时拒绝 seed,文件原样保留", () => {
    mkdirSync(dirname(configPath()), { recursive: true, mode: 0o700 });
    writeFileSync(configPath(), '{"matrix":{"accessToken":"REAL-TOKEN"}}');
    const seed = run("seed");
    expect(seed.status).toBe(1);
    expect(seed.stderr).toContain("refusing to overwrite existing config");
    expect(readFileSync(configPath(), "utf-8")).toContain("REAL-TOKEN");
  });

  it("state 目标与本次解析路径不一致时 verify 失败", () => {
    expect(run("seed").status).toBe(0);
    const state = JSON.parse(readFileSync(statePath(), "utf-8"));
    state.target = join(home, "somewhere-else.json");
    writeFileSync(statePath(), JSON.stringify(state));
    const verify = run("verify");
    expect(verify.status).toBe(1);
    expect(verify.stderr).toContain("state target mismatch");
  });

  it("state 缺失时 verify 失败", () => {
    expect(run("seed").status).toBe(0);
    rmSync(statePath());
    const verify = run("verify");
    expect(verify.status).toBe(1);
    expect(verify.stderr).toContain("no seed state");
  });
});