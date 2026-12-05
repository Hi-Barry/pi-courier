/**
 * The pi side of a schedule request, over a temp spool and a stub environment
 * (spec #401 T07). Nothing here starts a bridge: the tool's whole job is to
 * append one line and report the bridge's answer, so the two things worth
 * pinning are what lands in the file and what comes back to the model.
 *
 * This file exists because the extension had no test at all. The serving-room
 * expiry that made "every 30 minutes" impossible in a long-lived session, and
 * the ack offset that could report a successful add as unanswered, both sat in
 * the one file no test imported (`extensions/scheduler.ts`, loaded by jiti from
 * source at every spawn — see the tooling commit that put it under tsc/biome).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import register from "../extensions/scheduler.js";

const ROOM = "!_gz8ylaY6DugKkVh_XWJL-AmRpXotQ-Z9Wkr99ArdXA:cluephone.org";

interface ToolResult {
  content: Array<{ type: string; text: string }>;
  details?: Record<string, unknown>;
}

interface Tool {
  name: string;
  exposure?: string;
  execute(toolCallId: string, params: Record<string, unknown>): Promise<ToolResult>;
}

/** Load the extension against a stub pi API and hand back the tool it registers. */
function loadTool(): { tool: Tool; discover: () => string[] } {
  let tool: Tool | undefined;
  const listeners: Array<() => { skillPaths: string[] }> = [];
  register({
    registerTool: (registered: unknown) => {
      tool = registered as Tool;
    },
    on: (_event: string, handler: unknown) => {
      listeners.push(handler as () => { skillPaths: string[] });
    }
  } as never);
  if (!tool) throw new Error("the scheduler extension registered no tool");
  return { tool, discover: () => listeners.flatMap((handler) => handler().skillPaths) };
}

/** The tool publishes its request by appending one line; wait for that line and
 *  return the uuid it carries, so a test can answer exactly that request. */
async function readRequest(inbox: string): Promise<Record<string, unknown>> {
  for (let attempt = 0; attempt < 400; attempt += 1) {
    const lines = readFileSync(inbox, "utf8").split("\n").filter((line) => line.trim() !== "");
    if (lines.length > 0) return JSON.parse(lines[lines.length - 1]!) as Record<string, unknown>;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("the tool appended no request line");
}

describe("scheduler extension request spool (spec #401 T07)", () => {
  let dir: string;
  let inbox: string;
  let acks: string;

  const send = (tool: Tool, params: Record<string, unknown>): Promise<ToolResult> => tool.execute("call-1", params);

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "courier-spool-"));
    inbox = join(dir, "default.schedule-inbox.jsonl");
    acks = join(dir, "default.schedule-acks.jsonl");
    writeFileSync(inbox, "", "utf8");
    writeFileSync(acks, "", "utf8");
    process.env.PI_COURIER_SCHEDULE_INBOX = inbox;
    process.env.PI_COURIER_SCHEDULE_ACKS = acks;
    process.env.PI_COURIER_INSTANCE_KEY = "default";
  });

  afterEach(() => {
    for (const key of [
      "PI_COURIER_SCHEDULE_INBOX",
      "PI_COURIER_SCHEDULE_ACKS",
      "PI_COURIER_INSTANCE_KEY",
      "PI_COURIER_SERVING_ROOM",
      "PI_COURIER_SKILLS_DIR"
    ]) {
      delete process.env[key];
    }
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it("asks for pi-courier doctor when the session was never wired", async () => {
    delete process.env.PI_COURIER_SCHEDULE_INBOX;
    const { tool } = loadTool();
    const result = await send(tool, { action: "list" });
    expect(result.details).toMatchObject({ ok: false, reason: "not-wired" });
    expect(result.content[0]!.text).toContain("doctor");
  });

  it("adds one line naming the room it was asked in, and returns the bridge's own answer", async () => {
    process.env.PI_COURIER_SERVING_ROOM = join(dir, "schedule-serving.json");
    writeFileSync(
      process.env.PI_COURIER_SERVING_ROOM,
      JSON.stringify({ chatId: ROOM, transport: "matrix", updatedAt: Date.now() - 40 * 60_000 }),
      "utf8"
    );
    const { tool } = loadTool();
    const pending = send(tool, { action: "add", command: "summarise the CI failures", every: "1h", times: 0 });

    const request = await readRequest(inbox);
    expect(request).toMatchObject({ action: "add", command: "summarise the CI failures", every: "1h", chatId: ROOM });
    expect(typeof request.uuid).toBe("string");
    // Fields the model did not send are absent, not null: the bridge reads an
    // absent field as "not asked for" and a null as a value.
    expect(Object.keys(request)).not.toContain("cron");
    expect(Object.keys(request)).not.toContain("id");

    const answer = "Scheduled \u23f0 build check — every 1h, next 2026-12-02 17:00";
    appendFileSync(acks, `${JSON.stringify({ uuid: request.uuid, ok: true, text: answer })}\n`, "utf8");
    const result = await pending;
    expect(result.details).toMatchObject({ ok: true, action: "add" });
    expect(result.content[0]!.text).toBe(answer);
  });

  it("carries no room of its own for a dedicated instance — its file name is the room", async () => {
    process.env.PI_COURIER_INSTANCE_KEY = ROOM;
    process.env.PI_COURIER_SERVING_ROOM = join(dir, "schedule-serving.json");
    writeFileSync(process.env.PI_COURIER_SERVING_ROOM, JSON.stringify({ chatId: ROOM, updatedAt: Date.now() }), "utf8");
    const { tool } = loadTool();
    const pending = send(tool, { action: "list" });
    const request = await readRequest(inbox);
    expect(request).not.toHaveProperty("chatId");
    expect(request).toMatchObject({ action: "list" });
    // Answer it: the tool parks on the bridge's ack, and a promise left hanging here
    // outlives the temporary directory it was pointed at (review #387 nit).
    appendFileSync(acks, `${JSON.stringify({ uuid: request.uuid, ok: true, text: "⏰ nothing scheduled" })}\n`, "utf8");
    const result = await pending;
    expect(result.details).toMatchObject({ ok: true, action: "list" });
  });

  it("hands a refusal back as a refusal, in the bridge's words", async () => {
    const { tool } = loadTool();
    const pending = send(tool, { action: "add", command: "every morning", every: "5s" });
    const request = await readRequest(inbox);
    const refusal = "\u23f0 below the 1 minute floor — the smallest accepted rule is \"1m\"";
    appendFileSync(acks, `${JSON.stringify({ uuid: request.uuid, ok: false, text: refusal })}\n`, "utf8");
    const result = await pending;
    expect(result.details).toMatchObject({ ok: false });
    expect(result.content[0]!.text).toBe(refusal);
  });

  it("skips acks that are not its own — including one already on disk", async () => {
    // 评审 #387：工具从「调用开始时的文件末尾」读起。于是两条要求同时存在：
    // 别人写的应答不得拿来交卷,而桥够快时写在前面的真应答又可能被跳过
    // (那是 P2 的竞态,本例只钉住前半条)。
    appendFileSync(acks, `${JSON.stringify({ uuid: "another-call", ok: true, text: "the wrong answer" })}\n`, "utf8");
    const { tool } = loadTool();
    const pending = send(tool, { action: "list" });
    const request = await readRequest(inbox);
    const answer = "\u23f0 no tasks in this room";
    appendFileSync(acks, `${JSON.stringify({ uuid: request.uuid, ok: true, text: answer })}\n`, "utf8");
    const result = await pending;
    expect(result.content[0]!.text).toBe(answer);
    expect(result.content[0]!.text).not.toContain("the wrong answer");
  });

  it("says what to check when the bridge never answers", async () => {
    // Fake timers from the start: the request line is appended synchronously, so
    // the test can read it and then hand the clock to the ack wait.
    vi.useFakeTimers();
    const { tool } = loadTool();
    const pending = send(tool, { action: "list" });
    const request = JSON.parse(readFileSync(inbox, "utf8").split("\n").filter((line) => line !== "").pop()!) as {
      uuid: string;
    };
    expect(request.uuid).toBeTruthy();
    await vi.advanceTimersByTimeAsync(5_100);
    const result = await pending;
    expect(result.details).toMatchObject({ ok: false, reason: "no-ack" });
    expect(result.content[0]!.text).toContain("/schedule list");
    expect(result.content[0]!.text).not.toContain("the wrong answer");
  });

  it("ships the skill that teaches it, when the bridge named the directory", () => {
    const { discover } = loadTool();
    expect(discover()).toEqual([]);
    process.env.PI_COURIER_SKILLS_DIR = join(dir, "skills");
    expect(loadTool().discover()).toEqual([join(dir, "skills")]);
  });
});
