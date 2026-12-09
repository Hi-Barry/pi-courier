/**
 * run 级工具时间线（spec #366 票 3）。
 *
 * 用户可见契约：一个 agent run 一张进度卡；工具行与旁白按序进卡；
 * write/多行 bash/edit 不再独立成条、不再清卡；错误轮独立直达但卡继续；
 * 终答先结算卡再独立发送；hide 只过滤工具行、旁白仍进卡；
 * `aggregateToolTurns:false` / 编辑缝缺失退回旧逐条流。
 *
 * 只断言出站调用（sendLiveCard / editReply / sendReply）与最终房间内容，
 * 不断言内部状态。时间线节流用 fake timers（workflowProgressCardThrottleMs=1）。
 */
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { ConfigStore } from "../src/config";
import type { MessageRouterDeps } from "../src/rpc/message-router";
import type { PiRpc } from "../src/rpc/pi-rpc";
import { makeFakeRpc, makeMemoryStore, makeMsg, makeRouterFixture } from "./helpers";

const TOOL_LINE = "🔧 `bash` (cmd=ls)";
const WRITE_LINE = "🔧 `write` (content=/** * doc, path=/src/x.ts)";

type EditReplyFn = NonNullable<MessageRouterDeps["editReply"]>;
type SendLiveCardFn = NonNullable<MessageRouterDeps["sendLiveCard"]>;

interface Fixture {
  router: ReturnType<typeof makeRouterFixture>["router"];
  rpc: PiRpc;
  store: ReturnType<typeof makeRouterFixture>["store"];
  replies: string[];
  order: string[];
  editReply: ReturnType<typeof vi.fn>;
  sendLiveCard: ReturnType<typeof vi.fn>;
}

interface Overrides {
  editReply?: MessageRouterDeps["editReply"];
  sendLiveCard?: MessageRouterDeps["sendLiveCard"];
}

/** 中间轮：可选旁白 + N 条 bash 工具调用。 */
function toolTurn(text?: string, calls = 1, cmd = "ls"): AssistantMessage {
  const content: Array<Record<string, unknown>> = [];
  if (text !== undefined) content.push({ type: "text", text });
  for (let i = 0; i < calls; i += 1) {
    content.push({ type: "toolCall", name: "bash", arguments: { cmd } });
  }
  return { role: "assistant", content, stopReason: "stop" } as unknown as AssistantMessage;
}

/** write 大段参数轮：content 原始值含换行。 */
function writeTurn(text?: string): AssistantMessage {
  const content: Array<Record<string, unknown>> = [];
  if (text !== undefined) content.push({ type: "text", text });
  content.push({ type: "toolCall", name: "write", arguments: { content: "/**\n * doc", path: "/src/x.ts" } });
  return { role: "assistant", content, stopReason: "stop" } as unknown as AssistantMessage;
}

/** 多行 bash 命令：原始 command 含换行，卡片行应压平成单行。 */
function multilineBashTurn(): AssistantMessage {
  return {
    role: "assistant",
    content: [{ type: "toolCall", name: "bash", arguments: { command: "echo a\necho b" } }],
    stopReason: "stop",
  } as unknown as AssistantMessage;
}

function finalTurn(text: string): AssistantMessage {
  return { role: "assistant", content: [{ type: "text", text }], stopReason: "stop" } as unknown as AssistantMessage;
}

function errorTurn(text: string, errorMessage: string): AssistantMessage {
  return {
    role: "assistant",
    content: [
      { type: "text", text },
      { type: "toolCall", name: "bash", arguments: { cmd: "ls" } },
    ],
    stopReason: "error",
    errorMessage,
  } as unknown as AssistantMessage;
}

/** fake 时钟结算：跑完窗口/重试定时器并清微任务。 */
async function flush(): Promise<void> {
  await vi.runAllTimersAsync();
  await Promise.resolve();
}

async function makeFixture(
  storeOpts: Record<string, unknown> = {},
  overrides: Overrides = {}
): Promise<Fixture> {
  const replies: string[] = [];
  const order: string[] = [];
  let cardSeq = 0;
  const editReplyRaw = overrides.editReply ?? (async () => {});
  const sendLiveCardRaw = overrides.sendLiveCard ?? (async () => `$card-${(cardSeq += 1)}`);
  const editReply = vi.fn(async (...args: Parameters<EditReplyFn>) => {
    order.push(`edit:${args[2]}`);
    await editReplyRaw(...args);
  });
  const sendLiveCard = vi.fn(async (...args: Parameters<SendLiveCardFn>) => {
    const eventId = await sendLiveCardRaw(...args);
    order.push(`open:${eventId ?? "none"}`);
    return eventId;
  });
  const { router, rpc, store } = makeRouterFixture({
    rpc: makeFakeRpc(),
    // persist 缝必须是 no-op(与 tests/helpers.ts 夹具同源):默认 saveConfig
    // 会写真实用户配置。本文件第 204 行 store.update() 是 v1.9.0 引入的
    // (spec #366 票3),漏传第二参时一次 vitest run 就会覆盖
    // ~/.config/pi-courier/pi-courier.json(issue #383)。
    store: makeMemoryStore(ConfigStore, { workflowProgressCardThrottleMs: 1, ...storeOpts }),
    sendReply: async (_chatId: string, _transport: string, text: string) => {
      replies.push(text);
      order.push(`reply:${text.slice(0, 8)}`);
    },
    extra: { editReply, sendLiveCard } as Partial<MessageRouterDeps>,
  });
  await router.handleIncoming(makeMsg({ text: "do work" }));
  router.handleEvent({ type: "agent_start" }, rpc);
  return { router, rpc, store, replies, order, editReply, sendLiveCard };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("一个 run 一张时间线卡", () => {
  it("工具/旁白/write 全进同一张卡；终答独立；write 不再独立成条", async () => {
    const fx = await makeFixture();

    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.sendLiveCard.mock.calls[0]![2]).toBe(TOOL_LINE);
    expect(fx.replies).toEqual([]);

    // 旁白 + 工具同回合：旁白进卡，不单独成消息
    fx.router.handleEvent({ type: "turn_end", message: toolTurn("我先看看") }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.editReply).toHaveBeenCalledTimes(1);
    expect(fx.editReply.mock.calls[0]![2]).toBe("$card-1");
    expect(fx.editReply.mock.calls[0]![3]).toBe(`${TOOL_LINE}\n\n我先看看\n\n${TOOL_LINE}`);
    expect(fx.replies).toEqual([]);

    // write 大段参数：只占卡里一行，不开新卡、不清卡
    fx.router.handleEvent({ type: "turn_end", message: writeTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.editReply).toHaveBeenCalledTimes(2);
    expect(fx.editReply.mock.calls[1]![3]).toContain(WRITE_LINE);
    expect(fx.replies).toEqual([]);
    expect(fx.order).toEqual(["open:$card-1", "edit:$card-1", "edit:$card-1"]);

    // 终答独立一条，卡不再编辑
    fx.router.handleEvent({ type: "turn_end", message: finalTurn("完成") }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toContain("完成");
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.editReply).toHaveBeenCalledTimes(2);
    expect(fx.order.at(-1)).toContain("reply:完成");
  });

  it("多行 bash 命令压平成卡片单行，不独立成条", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: multilineBashTurn() }, fx.rpc);
    await flush();

    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    const card = fx.sendLiveCard.mock.calls[0]![2] as string;
    expect(card).toContain("command=echo a echo b");
    expect(card).not.toContain("\n"); // 单条工具行不含裸换行
    expect(fx.replies).toEqual([]);
  });

  it("4000 溢出：旧卡定稿、新文本切片，内容不丢", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn(undefined, 250) }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.replies.length).toBeGreaterThan(0); // 前 n-1 片普通消息

    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.editReply).toHaveBeenCalledTimes(1);
    expect(fx.editReply.mock.calls[0]![2]).toBe("$card-1");

    const finalCard = fx.editReply.mock.calls[0]![3] as string;
    const room = [...fx.replies, finalCard].join("\n");
    expect(room.match(/🔧/g)).toHaveLength(251); // 250 + 后续 1
  });

  it("grouping 在 run 起点冻结：mid-run 改 aggregateToolTurns 只影响下一 run", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);

    fx.store.update({ aggregateToolTurns: false });
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.editReply).toHaveBeenCalledTimes(1); // 本 run 仍走卡

    fx.router.handleEvent({ type: "agent_start" }, fx.rpc);
    fx.router.handleEvent({ type: "turn_end", message: toolTurn("next") }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1); // 下一 run 才转 stream
    expect(fx.replies.some((reply) => reply.includes("next"))).toBe(true);
  });

  it("长 run：10 个工具轮只有一张卡，零普通消息", async () => {
    const fx = await makeFixture();
    for (let i = 0; i < 10; i += 1) {
      fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
      await flush();
    }
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.editReply).toHaveBeenCalledTimes(9);
    expect(fx.replies).toEqual([]);

    fx.router.handleEvent({ type: "turn_end", message: finalTurn("done") }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toContain("done");
  });

  it("agent_start 开新 run 新卡；旧卡不再编辑", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);

    fx.router.handleEvent({ type: "agent_start" }, fx.rpc);
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(2);
    expect(fx.editReply).not.toHaveBeenCalled();
  });

  it("交接卡捕获：wait 不动卡，settled 结算卡，新 run 新卡", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.editReply).toHaveBeenCalledTimes(1);

    const inflight = fx.router.handleIncoming(makeMsg({ text: "/recap" }));
    await vi.runAllTimersAsync();
    expect(fx.rpc.prompt).toHaveBeenCalledWith(expect.stringContaining("5 个要点"));

    // 中间轮被捕获（wait）：不进卡，卡保持原样
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.editReply).toHaveBeenCalledTimes(1);

    // 终答被捕获（settled）：卡片投递替代原生回复；时间线一并结算
    fx.router.handleEvent({ type: "turn_end", message: finalTurn("总结终答") }, fx.rpc);
    await inflight;
    await flush();
    expect(fx.replies.some((reply) => reply.includes("交接卡"))).toBe(true);

    // 新 run 新卡，不编辑被捕获序列的旧卡
    fx.router.handleEvent({ type: "agent_start" }, fx.rpc);
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(2);
    expect(fx.editReply).toHaveBeenCalledTimes(1);
  });
});

describe("错误与重试：独立直达，不清卡", () => {
  it("错误轮发独立消息；后续工具轮继续同一张卡", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);

    fx.router.handleEvent({ type: "turn_end", message: errorTurn("坏了", "rate limited") }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toContain("坏了");
    expect(fx.replies[0]).toContain("❌ 本轮失败: rate limited");
    expect(fx.replies[0]).toContain("bash");
    expect(fx.editReply).not.toHaveBeenCalled();

    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.editReply).toHaveBeenCalledTimes(1);
    expect(fx.editReply.mock.calls[0]![2]).toBe("$card-1");
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
  });

  it("agent_end(willRetry=true) 不定稿；false 才终态结算", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);

    fx.router.handleEvent({ type: "agent_end", willRetry: true }, fx.rpc);
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.editReply).toHaveBeenCalledTimes(1); // 自动重试继续同一张卡

    fx.router.handleEvent({ type: "agent_end", willRetry: false }, fx.rpc);
    await flush();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1); // 终态后不再开新卡
    expect(fx.editReply).toHaveBeenCalledTimes(1); // 也不再编辑
  });

  it("空内容/aborted 轮不动卡、不发消息", async () => {
    const fx = await makeFixture();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();

    fx.router.handleEvent(
      {
        type: "turn_end",
        message: { role: "assistant", content: [], stopReason: "aborted" } as unknown as AssistantMessage,
      },
      fx.rpc
    );
    await flush();
    expect(fx.editReply).not.toHaveBeenCalled();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);

    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.editReply).toHaveBeenCalledTimes(1);
    expect(fx.editReply.mock.calls[0]![2]).toBe("$card-1");
  });

  it("错误轮无工具时仍挂状态脚注（旧通用路径语义）", async () => {
    const fx = await makeFixture();
    const errTurn = {
      role: "assistant",
      content: [{ type: "text", text: "坏了" }],
      stopReason: "error",
      errorMessage: "boom",
    } as unknown as AssistantMessage;
    fx.router.handleEvent({ type: "turn_end", message: errTurn }, fx.rpc);
    await flush();

    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toContain("❌ 本轮失败: boom");
    expect(fx.replies[0]).toContain("📂"); // 状态脚注
  });
});

describe("编辑失败与终答有界", () => {
  it("编辑失败一次后重试成功，不换卡", async () => {
    const editReply = vi.fn().mockRejectedValueOnce(new Error("boom"));
    const fx = await makeFixture({}, { editReply });
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();

    expect(editReply).toHaveBeenCalledTimes(2); // 失败一次 + 重试成功
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(editReply.mock.calls[1]![3]).toContain("bash");
  });

  it("终答有界等待：在途编辑挂起时 2s 后仍发终答", async () => {
    const fx = await makeFixture({}, { editReply: vi.fn(() => new Promise<void>(() => {})) });
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.editReply).toHaveBeenCalledTimes(1); // 在途编辑挂起

    fx.router.handleEvent({ type: "turn_end", message: finalTurn("done") }, fx.rpc);
    await flush(); // finalize 的 2s 超时放行终答

    expect(fx.replies.some((reply) => reply.includes("done"))).toBe(true);
  });
});

describe("可见性与逃生口", () => {  it("hide 只过滤工具行：旁白仍进卡，工具行不出现", async () => {
    const fx = await makeFixture({ hideToolCalls: true });
    fx.router.handleEvent({ type: "turn_end", message: toolTurn("working") }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
    expect(fx.sendLiveCard.mock.calls[0]![2]).toBe("working");
    expect(fx.sendLiveCard.mock.calls[0]![2]).not.toContain("bash");

    fx.router.handleEvent({ type: "turn_end", message: finalTurn("done") }, fx.rpc);
    await flush();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toContain("done");
  });

  it("hide 且无旁白：不产生卡片消息", async () => {
    const fx = await makeFixture({ hideToolCalls: true });
    fx.router.handleEvent({ type: "turn_end", message: toolTurn() }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).not.toHaveBeenCalled();
    expect(fx.editReply).not.toHaveBeenCalled();
    expect(fx.replies).toEqual([]);
  });

  it("aggregateToolTurns:false：退回逐条流，工具行随文本直发", async () => {
    const fx = await makeFixture({ aggregateToolTurns: false });
    fx.router.handleEvent({ type: "turn_end", message: toolTurn("第一步") }, fx.rpc);
    await flush();
    expect(fx.sendLiveCard).not.toHaveBeenCalled();
    expect(fx.editReply).not.toHaveBeenCalled();
    expect(fx.replies).toHaveLength(1);
    expect(fx.replies[0]).toContain("第一步");
    expect(fx.replies[0]).toContain("bash");
  });

  it("编辑缝缺失：退回逐条流", async () => {
    const replies: string[] = [];
    const { router, rpc } = makeRouterFixture({
      rpc: makeFakeRpc(),
      store: makeMemoryStore(ConfigStore, { workflowProgressCardThrottleMs: 1 }),
      sendReply: async (_chatId: string, _transport: string, text: string) => {
        replies.push(text);
      },
    });
    await router.handleIncoming(makeMsg({ text: "do work" }));
    router.handleEvent({ type: "agent_start" }, rpc);
    router.handleEvent({ type: "turn_end", message: toolTurn("第一步") }, rpc);
    await flush();

    expect(replies).toHaveLength(1);
    expect(replies[0]).toContain("第一步");
    expect(replies[0]).toContain("bash");
  });
});

describe("属性测试：run 级不变量", () => {
  it("随机旁白/工具序列：所有可见条目恰好一次且顺序保持，card 模式零逐条消息", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(fc.boolean(), { minLength: 1, maxLength: 6 }), async (narrated) => {
        const fx = await makeFixture();
        const expected: string[] = [];
        for (let i = 0; i < narrated.length; i += 1) {
          const cmd = `c${i}`;
          const narration = narrated[i] ? `n${i}` : undefined;
          if (narration) expected.push(narration);
          expected.push(`cmd=${cmd}`);
          fx.router.handleEvent({ type: "turn_end", message: toolTurn(narration, 1, cmd) }, fx.rpc);
          await flush();
        }
        fx.router.handleEvent({ type: "turn_end", message: finalTurn("done") }, fx.rpc);
        await flush();

        const cardText =
          (fx.editReply.mock.calls.at(-1)?.[3] as string | undefined) ??
          (fx.sendLiveCard.mock.calls[0]?.[2] as string | undefined) ??
          "";
        for (const token of expected) {
          expect(cardText.split(token)).toHaveLength(2); // 恰好一次
        }
        let last = -1;
        for (const token of expected) {
          const at = cardText.indexOf(token);
          expect(at).toBeGreaterThan(last);
          last = at;
        }
        expect(fx.sendLiveCard).toHaveBeenCalledTimes(1);
        expect(fx.replies).toHaveLength(1); // 只有终答
        expect(fx.replies[0]).toContain("done");
      }),
      { numRuns: 20 }
    );
  });
});
