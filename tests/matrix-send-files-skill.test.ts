import * as fs from "node:fs";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { schedulerSkillsDir } from "../src/schedule/schedule-paths";

const skillDir = path.join(process.cwd(), "skills", "matrix-send-files");
const skillFile = path.join(skillDir, "SKILL.md");

describe("bundled matrix-send-files skill", () => {
  it("随包发布，并由 scheduler 扩展的资源发现目录加载", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(process.cwd(), "package.json"), "utf8")) as { files?: string[] };
    expect(pkg.files).toContain("skills/");
    expect(fs.existsSync(skillFile)).toBe(true);
    expect(schedulerSkillsDir()).toBe(path.join(process.cwd(), "skills"));
  });

  it("frontmatter 的 name 与目录一致，描述非空", () => {
    const text = fs.readFileSync(skillFile, "utf8");
    const frontmatter = /^---\n([\s\S]*?)\n---/.exec(text)?.[1] ?? "";
    expect(frontmatter).toMatch(/^name: matrix-send-files$/m);
    expect(frontmatter).toMatch(/^description: .+/m);
  });

  it("教的是唯一命令，并明确禁止翻凭据/逆向安装目录", () => {
    const text = fs.readFileSync(skillFile, "utf8");
    expect(text).toContain("pi-courier send --file");
    expect(text).toContain("pi-courier.json");
    expect(text).toContain("auth.json");
    expect(text).toContain("不要自己登录 Matrix");
  });
});
