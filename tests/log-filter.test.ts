import { describe, expect, it } from "vitest";
import { buildLogFilterArgs } from "../src/log-filter";

const labels = ["ai-api", "www", "MyApp"];
const req = (over: Partial<Parameters<typeof buildLogFilterArgs>[0]> = {}) => ({
  unit: "pi-courier",
  availableLabels: labels,
  requestedProjects: [] as string[],
  level: "info" as const,
  follow: true,
  ...over,
});

describe("buildLogFilterArgs — level (existing-behavior repair, spec #34)", () => {
  it("default info filters by anchored level lines (replaces the dead -p flag)", () => {
    const r = buildLogFilterArgs(req());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.args).toEqual([
      "--user", "-u", "pi-courier", "-f",
      "--grep", "^\\[(INFO|WARN|ERROR)\\] ",
    ]);
    expect(r.args).not.toContain("-p");
  });

  it("debug emits no grep at all (every level passes, matching the old intent)", () => {
    const r = buildLogFilterArgs(req({ level: "debug" }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args).not.toContain("--grep");
  });

  it("warn/error narrow the level alternation", () => {
    const w = buildLogFilterArgs(req({ level: "warn" }));
    if (!w.ok) throw new Error("unexpected");
    expect(w.args).toContain("^\\[(WARN|ERROR)\\] ");
    const e = buildLogFilterArgs(req({ level: "error" }));
    if (!e.ok) throw new Error("unexpected");
    expect(e.args).toContain("^\\[(ERROR)\\] ");
  });

  it("follow=false drops -f (status window), lineCount adds -n", () => {
    const r = buildLogFilterArgs(req({ follow: false, lineCount: 15 }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args).not.toContain("-f");
    expect(r.args).toContain("-n");
    expect(r.args).toContain("15");
  });

  it("rejects an unknown level (typo must not silently widen the view)", () => {
    const r = buildLogFilterArgs({ ...req(), level: "verbose" as never });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain("verbose");
  });
});

describe("buildLogFilterArgs — project selection", () => {
  it("single project: level AND label in one anchored pattern", () => {
    const r = buildLogFilterArgs(req({ requestedProjects: ["ai-api"] }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args).toContain("^\\[(INFO|WARN|ERROR)\\] \\[(?i:(ai-api))\\]");
  });

  it("multiple projects OR together", () => {
    const r = buildLogFilterArgs(req({ requestedProjects: ["ai-api", "www"] }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args).toContain("^\\[(INFO|WARN|ERROR)\\] \\[(?i:(ai-api|www))\\]");
  });

  it("user spelling need not match case — level tokens stay case-sensitive (audit batch 3 票21)", () => {
    // 大小写/NFKC 变体由 JS 侧解析兜住(用户不必精确拼写),模式里嵌的是
    // 解析出的存量原始形式 "MyApp" —— 日志行 [label] 就是这个写法,而
    // PCRE2 (?i:…) 只做大小写折叠不做 NFKC,嵌变体拼写会检测通过却永远
    // 空匹配(工单 fix-label-nfkc-two-side-normalization,反转旧断言)。
    const r = buildLogFilterArgs(req({ requestedProjects: ["myapp"] }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args).not.toContain("--case=0"); // 全局折叠已去除:LEVEL 名不再被折叠
    expect(r.args.join(" ")).toContain("(?i:(MyApp))");
  });

  it("NFKC 变体拼写解析到存量标签,grep 携带存量原始形式(工单 fix-label-nfkc-two-side-normalization)", () => {
    // 全角 Ａpp 与 App、组合重音 cafe\u0301 与 café 在统一口径下互为变体
    const r = buildLogFilterArgs(
      req({ availableLabels: ["Ａpp", "café"], requestedProjects: ["App", "cafe\u0301"] })
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.args.join(" ")).toContain("(?i:(Ａpp|café))");
  });

  it("重复请求同一标签的不同变体拼写,grep 去重为一条存量形式", () => {
    const r = buildLogFilterArgs(req({ requestedProjects: ["myapp", "MYAPP"] }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args.join(" ")).toContain("(?i:(MyApp))");
  });

  it("regex metacharacters in a label are escaped, not interpreted", () => {
    const r = buildLogFilterArgs(req({ availableLabels: ["a.b+c"], requestedProjects: ["a.b+c"] }));
    if (!r.ok) throw new Error("unexpected");
    expect(r.args).toContain("^\\[(INFO|WARN|ERROR)\\] \\[(?i:(a\\.b\\+c))\\]");
  });

  it("unknown project errors with the available list", () => {
    const r = buildLogFilterArgs(req({ requestedProjects: ["nope"] }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain("nope");
    expect(r.message).toContain("ai-api");
    expect(r.message).toContain("www");
  });

  it("error lists EVERY unknown project (one round-trip suffices)", () => {
    const r = buildLogFilterArgs(req({ requestedProjects: ["nope", "nah"] }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain("nope");
    expect(r.message).toContain("nah");
  });

  it("no projects configured → the error says so instead of listing nothing", () => {
    const r = buildLogFilterArgs(req({ availableLabels: [], requestedProjects: ["x"] }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.message).toContain("无项目");
  });
});
