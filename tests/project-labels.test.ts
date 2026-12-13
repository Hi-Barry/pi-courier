import { describe, expect, it } from "vitest";
import { normalizeLabelKey, projectLabelOf, validateProjectLabel } from "../src/project-labels";

describe("validateProjectLabel 判定边界(审计工程批 票21)", () => {
  it("astral 字符按感知字符计数,NFKC 归一后视为同标签", () => {
    // 30 个 emoji = 30 个感知字符(旧实现按 UTF-16 记 60)
    const emoji = "🍵".repeat(30);
    expect(validateProjectLabel(emoji, [])).toBeNull();
    // NFKC:全角 A 与半角 A、组合重音与预合成 é 视为冲突(NFKC 不折 ß/ss)
    expect(validateProjectLabel("Ａpp", ["App"])).toContain("App");
    expect(validateProjectLabel("cafe\u0301", ["caf\u00e9"])).toContain("caf\u00e9");
  });
});

describe("normalizeLabelKey / 唯一性双侧 NFKC 口径(工单 fix-label-nfkc-two-side-normalization)", () => {
  it("口径 = NFKC 兼容分解 + 大小写折叠,是三处按名比较的唯一基准", () => {
    expect(normalizeLabelKey("Ａpp")).toBe(normalizeLabelKey("App"));
    expect(normalizeLabelKey("cafe\u0301")).toBe(normalizeLabelKey("caf\u00e9"));
    expect(normalizeLabelKey("MyApp")).toBe("myapp");
  });

  it("存量侧也是 NFKC 不稳定形式时同样判冲突(旧实现存量侧仅 toLowerCase,双向漏检)", () => {
    // 旧实现:候选侧 NFKC、存量侧只折叠 → 以下两条都能重复注册成功。
    // 文案以 zh 表为锚:提示必须写「NFKC 归一」,不能退回「仅大小写不同」
    // (组合重音等变体与大小写无关)。
    const clash = validateProjectLabel("App", ["Ａpp"]);
    expect(clash).toContain("Ａpp");
    expect(clash).toContain("NFKC 归一");
    expect(validateProjectLabel("Ａpp", ["App"])).toContain("App");
  });
});

describe("projectLabelOf", () => {
  it("prefers an explicit name", () => {
    expect(projectLabelOf({ name: "ai-api", workdir: "/home/u/Projects/whatever" })).toBe("ai-api");
  });

  it("falls back to the workdir basename when no name", () => {
    expect(projectLabelOf({ workdir: "/home/u/Projects/myapp" })).toBe("myapp");
    expect(projectLabelOf({ name: "   ", workdir: "/srv/tools/www" })).toBe("www");
  });

  it("tolerates odd workdirs (trailing slash, root)", () => {
    expect(projectLabelOf({ workdir: "/home/u/Projects/app/" })).toBe("app");
    expect(projectLabelOf({ workdir: "/" })).toBe("/");
  });
});

describe("validateProjectLabel", () => {
  it("accepts ordinary names", () => {
    expect(validateProjectLabel("ai-api", [])).toBeNull();
    expect(validateProjectLabel("中文项目", [])).toBeNull();
  });

  it("rejects empty/whitespace-only names", () => {
    expect(validateProjectLabel("", [])).toContain("不能为空");
    expect(validateProjectLabel("   ", [])).toContain("不能为空");
  });

  it("rejects brackets and whitespace (they would break the log format)", () => {
    expect(validateProjectLabel("a]b", [])).toContain("方括号");
    expect(validateProjectLabel("a[b", [])).toContain("方括号");
    expect(validateProjectLabel("a b", [])).toContain("空白");
    expect(validateProjectLabel("a\tb", [])).toContain("空白");
  });

  it("rejects names longer than 30 characters", () => {
    expect(validateProjectLabel("x".repeat(30), [])).toBeNull();
    expect(validateProjectLabel("x".repeat(31), [])).toContain("30");
  });

  it("rejects case-insensitive collisions with existing labels", () => {
    expect(validateProjectLabel("myapp", ["MyApp", "other"])).toContain("MyApp");
    expect(validateProjectLabel("free", ["MyApp"])).toBeNull();
  });

  it("projectLabelOf 对缺 workdir 的畸形条目不再抛错(手编/预设-only 条目)", () => {
    // 2026-10-11 真机:projects 里混入只有预设字段、没有 workdir/name 的条目
    // 时,path.basename(undefined) 会把整条 /pmctl 消息炸掉
    expect(projectLabelOf({ name: "alpha", workdir: "/x/y" })).toBe("alpha");
    expect(projectLabelOf({ workdir: "/x/y" })).toBe("y");
    expect(projectLabelOf({ name: 42, workdir: "/x/y" } as never)).toBe("y");
    expect(projectLabelOf({} as never)).toBe("");
    expect(projectLabelOf({ name: "  ", workdir: undefined } as never)).toBe("");
  });
});
