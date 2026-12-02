/**
 * RunTimeline 状态机（spec #366 票 1）。
 *
 * 只断言出站端口行为与最终房间内容：sendLiveCard/editReply/sendReply 收到
 * 了什么、顺序如何、失败后是否重试/换卡；不断言内部状态字段。
 * 属性测试用 fast-check 随机生成批次与失败计划，断言「不丢、不重、不乱序、
 * 最多一张活卡、滚动不重渲染旧内容」。
 *
 * 不变量覆盖（spec「测试决策」§不变量）：
 * 1 不丢 / 2 不重 / 3 不乱序 / 4 最多一张活卡 / 5 不刷屏 / 6 失败可收敛 /
 * 8 重启安全 / 9 终答有界——本文件覆盖；7 模式稳定属 router 层，票 3 覆盖。
 * router 出站缝的同类属性测试也在票 3；本文件是状态机纯模块缝。
 */
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { composeCardText, renderTimelineBlocks, RunTimeline } from "../src/rpc/run-timeline";
import type { RunTimelineOptions, RunTimelinePort } from "../src/rpc/run-timeline";

const TARGET = { chatId: "!room:server", transport: "matrix", username: "barry" };

interface Slot {
  kind: "card" | "reply";
  text: string;
}

/** 记录出站调用并按房间顺序维护消息槽：edit 更新原卡，open/reply 追加。 */
class RecordingPort implements RunTimelinePort {
  readonly calls: string[] = [];
  readonly slots: Slot[] = [];
  /** 编辑只能指向当前活卡；跨卡编辑记在这里供不变量断言。 */
  readonly staleEdits: string[] = [];
  failEdits = 0;
  failOpens = 0;
  failReplies = 0;
  /** 在途编辑闸门：restart 作废写回测试用。 */
  editGate?: Promise<void>;
  private seq = 0;
  private activeEventId?: string;
  private readonly cards = new Map<string, Slot>();

  async sendLiveCard(_chatId: string, _transport: string, text: string): Promise<string | undefined> {
    this.calls.push(`open:${text}`);
    if (this.failOpens > 0) {
      this.failOpens -= 1;
      throw new Error("open failed");
    }
    this.seq += 1;
    const eventId = `$card-${this.seq}`;
    const slot: Slot = { kind: "card", text };
    this.slots.push(slot);
    this.cards.set(eventId, slot);
    this.activeEventId = eventId;
    return eventId;
  }

  async editReply(_chatId: string, _transport: string, eventId: string, text: string): Promise<void> {
    this.calls.push(`edit:${eventId}:${text}`);
    if (this.editGate) await this.editGate;
    if (this.failEdits > 0) {
      this.failEdits -= 1;
      throw new Error("edit failed");
    }
    if (this.activeEventId !== eventId) this.staleEdits.push(eventId);
    const slot = this.cards.get(eventId);
    if (!slot) throw new Error(`unknown card ${eventId}`);
    slot.text = text;
  }

  async sendReply(_chatId: string, _transport: string, text: string): Promise<void> {
    this.calls.push(`reply:${text}`);
    if (this.failReplies > 0) {
      this.failReplies -= 1;
      throw new Error("reply failed");
    }
    this.slots.push({ kind: "reply", text });
  }

  /** 房间最终可见文本（卡片取最后一次成功编辑，普通消息按发送顺序）。 */
  roomText(): string {
    return this.slots.map((slot) => slot.text).join("\n\n");
  }

  openCalls(): string[] {
    return this.calls.filter((call) => call.startsWith("open:"));
  }

  editCalls(): string[] {
    return this.calls.filter((call) => call.startsWith("edit:"));
  }
}

function makeTimeline(port: RecordingPort, overrides: Partial<RunTimelineOptions> = {}): RunTimeline {
  return new RunTimeline({
    port,
    throttleMs: () => 0,
    maxCardChars: 200,
    maxFailures: 3,
    backoffBaseMs: 10,
    ...overrides,
  });
}

/** fake 时钟结算：跑完所有已排定时器（含重试）并清微任务。 */
async function settle(): Promise<void> {
  await vi.runAllTimersAsync();
}

/** 每个 id 在房间文本里恰好一次，且保持给定顺序。 */
function expectEachOnceInOrder(text: string, ids: readonly string[]): void {
  for (const id of ids) {
    expect(text.split(id)).toHaveLength(2);
  }
  let last = -1;
  for (const id of ids) {
    const at = text.indexOf(id);
    expect(at).toBeGreaterThan(last);
    last = at;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("纯渲染口径", () => {
  it("块间空行、空块剔除", () => {
    expect(renderTimelineBlocks(["A", "", "B"])).toBe("A\n\nB");
    expect(renderTimelineBlocks([])).toBe("");
  });

  it("卡局部拼接：无卡直接用新块，有卡空行追加", () => {
    expect(composeCardText("", ["A"])).toBe("A");
    expect(composeCardText("A", ["B"])).toBe("A\n\nB");
    expect(composeCardText("A", [])).toBe("A");
  });
});

describe("开卡与合并窗口", () => {
  it("首帧立即开卡；窗口内多次 append 合并成一次 edit", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000 });
    tl.beginRun(TARGET);

    tl.append(["B0"]);
    await settle();
    expect(port.calls).toEqual(["open:B0"]);

    tl.append(["B1"]);
    tl.append(["B2"]);
    await vi.advanceTimersByTimeAsync(999);
    expect(port.calls).toHaveLength(1); // 窗口未到，不刷新

    await vi.advanceTimersByTimeAsync(1);
    expect(port.calls[1]).toBe("edit:$card-1:B0\n\nB1\n\nB2");
    expect(port.roomText()).toBe("B0\n\nB1\n\nB2");
  });

  it("窗口内无新块不产生空编辑", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    await vi.advanceTimersByTimeAsync(5000);
    expect(port.calls).toEqual(["open:B0"]);
  });

  it("空块/空白块不进状态", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port);
    tl.beginRun(TARGET);
    tl.append(["", "   "]);
    await settle();
    expect(port.calls).toEqual([]);
  });

  it("长 run：20 个 turn 只有一张卡、零普通消息", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { maxCardChars: 10_000 });
    tl.beginRun(TARGET);
    for (let i = 0; i < 20; i += 1) {
      tl.append([`B${i}`]);
      await settle();
    }
    expect(port.openCalls()).toHaveLength(1);
    expect(port.editCalls()).toHaveLength(19);
    expect(port.calls.filter((call) => call.startsWith("reply:"))).toHaveLength(0);
    expect(port.roomText()).toBe(Array.from({ length: 20 }, (_, i) => `B${i}`).join("\n\n"));
    expect(port.staleEdits).toEqual([]);
  });
});

describe("滚动（唯一的多卡来源）", () => {
  it("超限时定稿旧卡、新卡只装新文本，继续追加不重复旧内容", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000, maxCardChars: 20 });
    tl.beginRun(TARGET);

    tl.append(["B0"]);
    await settle();
    expect(port.roomText()).toBe("B0");

    // 合并后 B0 + B1..B5 超过 20 字符 → 旧卡定稿 B0，新文本切片滚动。
    tl.append(["B1", "B2", "B3", "B4", "B5"]);
    await vi.advanceTimersByTimeAsync(1000);

    expect(port.slots[0]?.text).toBe("B0"); // 旧卡只保留既有累积
    expect(port.openCalls()).toHaveLength(2); // 滚动最后一篇开新卡
    const cardsAfterRollover = port.slots.filter((slot) => slot.kind === "card").map((slot) => slot.text);
    expect(cardsAfterRollover[1]).not.toContain("B0"); // 新卡不重渲染旧历史
    const roomAfterRollover = port.roomText();
    for (const block of ["B1", "B2", "B3", "B4", "B5"]) {
      expect(roomAfterRollover.match(new RegExp(block, "g"))).toHaveLength(1);
    }

    // 后续追加编辑新卡，旧卡不再被碰。
    tl.append(["B6"]);
    await settle();
    expect(port.roomText()).toContain("B6");
    expect(port.slots[0]?.text).toBe("B0");
    expect(port.editCalls().some((call) => call.includes("$card-1") && call.includes("B6"))).toBe(false);
  });

  it("无卡且单批超限：按切片滚动，最后一片开卡", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { maxCardChars: 20 });
    tl.beginRun(TARGET);
    tl.append(["B0", "B1", "B2", "B3", "B4", "B5"]);
    await settle();

    expect(port.openCalls()).toHaveLength(1);
    expect(port.calls.filter((call) => call.startsWith("reply:"))).toHaveLength(1);
    const room = port.roomText();
    for (const block of ["B0", "B1", "B2", "B3", "B4", "B5"]) {
      expect(room.match(new RegExp(block, "g"))).toHaveLength(1);
    }
  });
});

describe("编辑失败：退避重试，不整轮降级", () => {
  it("失败一次后重试成功，同一张卡、无重复", async () => {
    const port = new RecordingPort();
    port.failEdits = 1;
    const tl = makeTimeline(port);
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.append(["B1"]);
    await settle();

    expect(port.editCalls()).toHaveLength(2); // 失败一次 + 重试成功
    expect(port.openCalls()).toHaveLength(1); // 没有换卡
    expect(port.roomText()).toBe("B0\n\nB1");
  });

  it("开卡失败一次后退避重试成功，不丢首帧", async () => {
    const port = new RecordingPort();
    port.failOpens = 1;
    const tl = makeTimeline(port);
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();

    expect(port.openCalls()).toHaveLength(2); // 失败一次 + 重试成功
    expect(port.roomText()).toBe("B0");
  });

  it("退避阶梯含 16s：5 次重试后耗尽才换卡", async () => {
    const port = new RecordingPort();
    port.failEdits = 6;
    const tl = makeTimeline(port, { maxFailures: 5, backoffBaseMs: 1000 }); // 默认 5 次重试
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.append(["B1"]);
    await settle();

    // 初始 edit + 1/2/4/8/16s 五次重试 = 6 次失败，第 7 次才判耗尽并换卡。
    expect(port.editCalls()).toHaveLength(6);
    expect(port.openCalls()).toHaveLength(2);
    expect(port.roomText()).toBe("B0\n\nB1");
  });

  it("重试耗尽后带 pending 换新卡，旧卡停在最后成功态", async () => {
    const port = new RecordingPort();
    port.failEdits = 4; // maxFailures=3：1/2/4s 三次重试后第 4 次失败耗尽
    const tl = makeTimeline(port, { maxFailures: 3 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.append(["B1"]);
    await settle();

    expect(port.openCalls()).toHaveLength(2); // 旧卡 + 换卡
    expect(port.slots[0]?.text).toBe("B0");
    expect(port.roomText()).toBe("B0\n\nB1");
    expect(port.calls.filter((call) => call.startsWith("reply:"))).toHaveLength(0); // 不逐轮直发
  });

  it("退避耗尽且换卡也失败：保留 pending，finalize 批量补发", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { maxFailures: 3 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    // 初始开卡成功后再注入失败：编辑与换卡同时失败。
    port.failEdits = 10;
    port.failOpens = 1;
    tl.append(["B1"]);
    await settle();

    expect(port.roomText()).toBe("B0");
    await tl.finalize();
    expect(port.roomText()).toBe("B0\n\nB1"); // 终答前批量补发
    expect(port.calls.filter((call) => call.startsWith("reply:")).length).toBeGreaterThan(0);
  });
});

describe("finalize：有界等待，不被退避链阻塞", () => {
  it("pending 立即落卡，finalize 后零迟到编辑", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.append(["B1"]); // 窗口未到，pending
    await tl.finalize();

    expect(port.roomText()).toBe("B0\n\nB1");
    const callsAfterFinalize = port.calls.length;
    await vi.advanceTimersByTimeAsync(10_000);
    expect(port.calls).toHaveLength(callsAfterFinalize); // 定时器已取消
    tl.append(["B2"]);
    await settle();
    expect(port.calls).toHaveLength(callsAfterFinalize); // 终态后不再接收
  });

  it("编辑持续失败：只尝试一次，随后批量补发，不等退避", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port);
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    port.failEdits = 10;
    tl.append(["B1"]);
    await tl.finalize();

    expect(port.editCalls()).toHaveLength(1); // finalize 只做一次立即尝试（失败）
    expect(port.roomText()).toBe("B0\n\nB1");
    expect(port.calls.filter((call) => call.startsWith("reply:")).length).toBeGreaterThan(0);
  });

  it("finalize 滚动中途 sendReply 失败：剩余切片仍补发，不丢", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000, maxCardChars: 20 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    port.failReplies = 1; // 滚动第一片失败一次，finalize 必须重试而不是清状态
    tl.append(["B1", "B2", "B3", "B4", "B5"]);
    await tl.finalize();

    const room = port.roomText();
    expect(room).toContain("B0");
    expectEachOnceInOrder(room, ["B1", "B2", "B3", "B4", "B5"]);
  });

  it("agentEnd(willRetry=true) 不定稿；false 才终态结算", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.append(["B1"]);
    await tl.agentEnd(true);
    tl.append(["B2"]); // 自动重试期间继续追加同一张卡
    await settle();
    expect(port.openCalls()).toHaveLength(1);
    expect(port.roomText()).toBe("B0\n\nB1\n\nB2");

    await tl.agentEnd(false);
    const callsAfterFinalize = port.calls.length;
    tl.append(["B3"]);
    await settle();
    expect(port.calls).toHaveLength(callsAfterFinalize); // 终态后不再接收
  });
});

describe("run 边界与重启", () => {
  it("beginRun 丢弃旧卡编辑权；新 run 新卡", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port);
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.beginRun(TARGET);
    tl.append(["B1"]);
    await settle();

    expect(port.openCalls()).toHaveLength(2);
    expect(port.roomText()).toBe("B0\n\nB1");
    expect(port.editCalls()).toHaveLength(0);
  });

  it("restart 取消待发定时器，不再编辑旧卡", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port, { throttleMs: () => 1000 });
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();
    tl.append(["B1"]); // 定时器待发
    tl.restart();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(port.roomText()).toBe("B0");
    expect(port.editCalls()).toHaveLength(0);
  });

  it("restart 作废在途编辑写回：旧卡不再被新 run 编辑", async () => {
    const port = new RecordingPort();
    const tl = makeTimeline(port);
    tl.beginRun(TARGET);
    tl.append(["B0"]);
    await settle();

    let release!: () => void;
    port.editGate = new Promise<void>((resolve) => {
      release = resolve;
    });
    tl.append(["B1"]);
    const inFlight = tl.flushNow();
    await Promise.resolve();
    await Promise.resolve();
    expect(port.editCalls()).toHaveLength(1); // 编辑已进入端口，卡在闸门上
    tl.restart();
    release();
    await inFlight;

    expect(port.editCalls()).toHaveLength(1); // 在途 edit 已发出，但不再有后续写回

    tl.beginRun(TARGET);
    tl.append(["B2"]);
    await settle();
    expect(port.openCalls()).toHaveLength(2);
    expect(port.editCalls()).toHaveLength(1); // 新 run 不会编辑旧卡
    expect(port.staleEdits).toEqual([]);
  });
});

describe("属性测试：不丢、不重、不乱序", () => {
  it("任意批次/失败序列下每个块恰好出现一次且顺序保持", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.array(fc.integer({ min: 0, max: 999 }), { maxLength: 3 }), { maxLength: 12 }),
        fc.integer({ min: 0, max: 4 }),
        fc.integer({ min: 0, max: 2 }),
        async (batches, failEdits, failOpens) => {
          const port = new RecordingPort();
          port.failEdits = failEdits;
          port.failOpens = failOpens;
          const tl = new RunTimeline({
            port,
            throttleMs: () => 1000,
            maxCardChars: 120,
            maxFailures: 3,
            backoffBaseMs: 10,
          });
          tl.beginRun(TARGET);

          const ids: string[] = [];
          let nextId = 0;
          for (const batch of batches) {
            const blocks = batch.map(() => `#${nextId++}#`);
            ids.push(...blocks);
            tl.append(blocks);
            await vi.advanceTimersByTimeAsync(1000);
          }
          await tl.finalize();
          await vi.runAllTimersAsync();

          const room = port.roomText();
          expectEachOnceInOrder(room, ids); // 不丢/不重/不乱序
          expect(port.staleEdits).toEqual([]); // 编辑永远指向当前活卡
          const callsAfterFinalize = port.calls.length;
          tl.append(["#late#"]);
          await vi.runAllTimersAsync();
          expect(port.calls).toHaveLength(callsAfterFinalize); // finalize 后零迟到编辑/零新消息
        }
      ),
      { numRuns: 40 }
    );
  });
});
