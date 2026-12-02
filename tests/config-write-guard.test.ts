import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ConfigStore, loadConfig, saveConfig, setRuntimeLayoutForTests } from "../src/config";
import { resolveLayout } from "../src/paths";

/**
 * issue #383 回归:测试进程绝不写真实用户配置。
 *
 * v1.9.0 的 router-livecard 夹具漏传内存 store,`update()` 走默认 saveConfig,
 * 一次 vitest run 就把开发机真实 `~/.config/pi-courier/pi-courier.json`
 * 覆盖成夹具内容。这里锁死两条写路径的外部行为:
 * - 未钉临时布局:update()/saveConfig() 必须抛错(且不是被 update 吞掉的 warn);
 * - 钉了临时布局:写盘照常落到临时目录;
 * - 显式注入 no-op persist:任何时候都不写盘、不抛错。
 */

let tmpHome: string;

beforeEach(() => {
  // 每条用例从未隔离状态开始(前面文件/用例可能钉过布局)。
  setRuntimeLayoutForTests(undefined);
  tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "pi-courier-write-guard-"));
});

afterEach(() => {
  setRuntimeLayoutForTests(undefined);
  fs.rmSync(tmpHome, { recursive: true, force: true });
});

function pinTempLayout(): string {
  const layout = resolveLayout({ platform: process.platform, homedir: tmpHome, env: {} });
  setRuntimeLayoutForTests(layout, tmpHome);
  return layout.configPath;
}

describe("测试配置写盘守卫(issue #383)", () => {
  it("Vitest 进程确实带 VITEST 标记(守卫前提)", () => {
    expect(process.env.VITEST).toBeTruthy();
  });

  it("未钉布局 + 默认 persist:update() 直接抛错,不被容错分支吞成 warn", () => {
    const store = new ConfigStore({ workflowProgressCardThrottleMs: 1 });
    expect(() => store.update({ aggregateToolTurns: false })).toThrow(/Refusing to write the real user config from a test/);
  });

  it("未钉布局:直接 saveConfig() 同样抛错", () => {
    expect(() => saveConfig({ workdir: "/should/not/land" })).toThrow(
      /Refusing to write the real user config from a test/,
    );
  });

  it("钉了临时布局:默认 persist 的 update() 正常写进临时目录", () => {
    const configPath = pinTempLayout();
    const store = new ConfigStore({ workflowProgressCardThrottleMs: 1 });
    store.update({ aggregateToolTurns: false });

    expect(JSON.parse(fs.readFileSync(configPath, "utf-8"))).toEqual({
      workflowProgressCardThrottleMs: 1,
      aggregateToolTurns: false,
    });
    // 读侧也走同一临时布局:真实用户配置从未参与。
    expect(loadConfig().aggregateToolTurns).toBe(false);
  });

  it.skipIf(process.platform !== "linux")("环境变量把配置目录指到临时位置:视为合法隔离", () => {
    const previous = process.env.XDG_CONFIG_HOME;
    const xdg = path.join(tmpHome, "xdg-config");
    process.env.XDG_CONFIG_HOME = xdg;
    setRuntimeLayoutForTests(undefined); // 清缓存,按新 env 重新解析
    try {
      const store = new ConfigStore({ workflowProgressCardThrottleMs: 1 });
      expect(() => store.update({ aggregateToolTurns: false })).not.toThrow();
      expect(JSON.parse(fs.readFileSync(path.join(xdg, "pi-courier", "pi-courier.json"), "utf-8"))).toEqual({
        workflowProgressCardThrottleMs: 1,
        aggregateToolTurns: false,
      });
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME;
      else process.env.XDG_CONFIG_HOME = previous;
      setRuntimeLayoutForTests(undefined);
    }
  });

  it("显式注入 no-op persist:未钉布局也不抛错,钉了布局也不写盘", () => {
    const store = new ConfigStore({ workflowProgressCardThrottleMs: 1 }, () => {});
    expect(() => store.update({ aggregateToolTurns: false })).not.toThrow();
    expect(store.get().aggregateToolTurns).toBe(false);

    const configPath = pinTempLayout();
    expect(fs.existsSync(configPath)).toBe(false);
    store.update({ aggregateToolTurns: true });
    expect(fs.existsSync(configPath)).toBe(false);
  });
});