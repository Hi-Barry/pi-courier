/**
 * CardSession — 同一条 Matrix 编辑缝(editReply/sendLiveCard)上的卡片机件
 * (#354,评审卡2:机件沉到缝下;spec #366 票4:旧工具活卡已删除)。
 *
 * 本模块保留:
 *  - CardGeneration:出站代次(捕获/stale/递增),清卡路径共用同一不变量
 *    「凡是清卡路径都递增,窗口内的迟到写回一律作废」;
 *  - WorkflowProgressCards:工作流进度卡(按 runId 多卡账本 + 节流 +
 *    降级放大间隔重试 + 终态 finalized + 旧 run 中断编辑)。
 *
 * 工具时间线已迁至 run-timeline.ts(spec #366):一个 run 一张卡,失败退避/
 * 换卡/finalize 有界等待都在那边,本模块不再保留第二套聚合逻辑。
 */

import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import { logger } from "../logger.js";
import type { ReplyTarget } from "../types.js";
import { parseWorkflowProgress } from "../workflow/adapter.js";
import { renderWorkflowProgress, type WorkflowCardLabels } from "../workflow/render.js";
import { isTerminal, type WorkflowProgressIR, type WorkflowRunStatus } from "../workflow/types.js";
import type { PiRpc } from "./pi-rpc.js";
import type { RpcRestartHooks } from "./restart-hooks.js";

/** 编辑缝的最小形状(standalone 组合根注入;缺席 = 机器整体禁用)。 */
export interface CardEditSeam {
  editReply: (chatId: string, transport: string, eventId: string, text: string) => Promise<void>;
  sendLiveCard: (chatId: string, transport: string, text: string) => Promise<string | undefined>;
}

/**
 * 出站代次(#242 意见2 → #354 单点):清卡路径递增;步骤发起时捕获、写回
 * 前校验 —— 「开卡/编辑挂起期间恰好跨越清卡点(前一序列中止后立即开新
 * 对话的亚秒窗口)」的迟到状态写回一律作废,杜绝「在途开卡把刚清掉的
 * 活卡写回新对话」。
 */
export class CardGeneration {
  private value = 0;

  /** 步骤发起时捕获;写回前以 stale() 校验。 */
  capture(): number {
    return this.value;
  }

  stale(captured: number): boolean {
    return this.value !== captured;
  }

  /** 清卡单一入口的代次半边(#242 评审整改):删除与递增同进同出,不留
   *  「只删不递增」的复活窗口。 */
  bump(): void {
    this.value += 1;
  }
}

// ── 工作流进度活卡(工作流状态机票3)─────────────────────────────────────
// dwf 进度快照聚合进同一张活卡就地刷新;与工具时间线(run-timeline.ts)完全
// 并列、互不触碰 —— 本账本不进时间线的清卡,finalize 也不动本账本。工作流
// 卡的生命周期由 runId 驱动。输入只有内部 IR(parseWorkflowProgress 产出),
// 渲染只有 renderWorkflowProgress;本文件不出现 dwf 事件字符串与快照字段名。

interface WorkflowCard {
  /** 卡片 event_id,同 runId 的后续编辑都指向它 */
  eventId: string;
  /** 已渲染文本(最后一次成功出站的完整内容) */
  text: string;
  /** 终态已落卡:永不再编辑(不复活) */
  finalized: boolean;
  /** 编辑失败置位:后续快照按放大间隔重试,不降级逐条直发 */
  degraded: boolean;
  /** 上次成功编辑时间(Date.now()),节流基准 */
  lastEditAt: number;
}

interface WorkflowCardLedger {
  cards: Map<string, WorkflowCard>;
  /** In-flight first-card opens by runId: a second snapshot that arrives before
   *  the first send resolves must wait and edit that card, not open another. */
  opening: Map<string, Promise<void>>;
  /** 当前活跃 run:新 runId 到来且旧卡未终态时,旧卡补一次中断编辑 */
  activeRunId?: string;
}

export interface WorkflowProgressCardsDeps {
  /** 编辑缝;缺席 = handle 恒 no-op。 */
  seam?: CardEditSeam;
  /** 启用判定(配置开 + 缝齐备;router 现读现判)。 */
  isEnabled: () => boolean;
  /** 节流间隔(router 以 store 现读现判)。 */
  throttleMs: () => number;
  /** 绑定解析(replay/未绑定 → undefined,快照安全旁路)。 */
  targetFor: (rpc: PiRpc) => ReplyTarget | undefined;
  /** 文案组装(router 一次组装,当前 locale)。 */
  labels: WorkflowCardLabels;
  /** 降级重试间隔(毫秒):数值单一来源在 config。 */
  degradedRetryMs: number;
  /** 重启失效钩子(键 "workflow-card")。 */
  restart: RpcRestartHooks;
}

export class WorkflowProgressCards {
  private ledgers = new WeakMap<PiRpc, WorkflowCardLedger>();
  private generations = new WeakMap<PiRpc, CardGeneration>();
  /** 累积合并的底稿(按 rpc+runId):快照的 agents 是活动视图,新快照
   *  以此为底 upsert,完成/跳过的子代理才不会从卡片上消失。 */
  private lastIr = new WeakMap<PiRpc, Map<string, WorkflowProgressIR>>();
  /** 上次渲染的归一状态(按 rpc+runId):状态翻转检测的记账。 */
  private lastStatus = new WeakMap<PiRpc, Map<string, WorkflowRunStatus>>();

  constructor(private readonly deps: WorkflowProgressCardsDeps) {}

  private generationOf(rpc: PiRpc): CardGeneration {
    const gen = this.generations.get(rpc) ?? new CardGeneration();
    this.generations.set(rpc, gen);
    return gen;
  }

  /** 清账本 + 递增代次的单一入口(子进程重启回调):在途出站的迟到写回
   *  一律作废。 */
  private invalidate(rpc: PiRpc): void {
    this.generationOf(rpc).bump();
    this.ledgers.delete(rpc);
    this.lastIr.delete(rpc);
    this.lastStatus.delete(rpc);
  }

  /** 进度快照 → 工作流卡(编辑链异步结算,fire-and-forget;失败只记账)。 */
  handle(rpc: PiRpc, rawEntry: unknown): void {
    if (!this.deps.isEnabled()) return;
    const target = this.deps.targetFor(rpc);
    // 无 target(replay / 未绑定):安全旁路 —— 解析都不做,不留任何状态。
    if (!target) return;
    const { editReply, sendLiveCard } = this.deps.seam ?? {};
    if (!editReply || !sendLiveCard) return;

    // adapter 判别:非进度条目(undefined)→ 维持现状 debug 日志路径。
    // 两段解析:先裸解析取 runId(纯函数,无副作用),再带上一份 IR 累积合并
    // —— router 不触碰快照内部字段,runId 只从 IR 读回。
    const bare = parseWorkflowProgress(rawEntry);
    if (!bare) {
      logger.debug("[agent] session entry written");
      return;
    }
    const lastIrMap = this.lastIr.get(rpc) ?? new Map<string, WorkflowProgressIR>();
    this.lastIr.set(rpc, lastIrMap);
    const ir = parseWorkflowProgress(rawEntry, lastIrMap.get(bare.runId)) ?? bare;
    lastIrMap.set(ir.runId, ir);

    const generation = this.generationOf(rpc);
    const captured = generation.capture();
    const stale = (): boolean => generation.stale(captured);
    const ledger = this.ledgers.get(rpc) ?? { cards: new Map<string, WorkflowCard>(), opening: new Map<string, Promise<void>>() };
    this.ledgers.set(rpc, ledger);
    this.deps.restart.once(rpc, "workflow-card", () => this.invalidate(rpc));

    const prevCard = ledger.cards.get(ir.runId);
    // finalized 卡永不复活:终态后同 runId 的迟到快照直接忽略。
    if (prevCard?.finalized) return;

    // 状态翻转 = 与上次渲染的归一状态不同(首见快照不算翻转)。
    const prevStatus = this.lastStatus.get(rpc)?.get(ir.runId);
    const statusFlipped = prevStatus !== undefined && prevStatus !== ir.status;
    const terminal = isTerminal(ir.status);

    const supersededRunId = ledger.activeRunId !== undefined && ledger.activeRunId !== ir.runId
      ? ledger.activeRunId
      : undefined;
    const supersededCard = supersededRunId !== undefined ? ledger.cards.get(supersededRunId) : undefined;
    const supersededPending = supersededCard !== undefined && !supersededCard.finalized;

    const text = renderWorkflowProgress(ir, this.deps.labels);
    const throttleMs = this.deps.throttleMs();

    // 降级中的卡:按放大间隔用最新文本重试编辑(不逐条直发)。
    if (prevCard?.degraded) {
      if (Date.now() - prevCard.lastEditAt < this.deps.degradedRetryMs) return;
      void (async () => {
        try {
          await editReply(target.chatId, target.transport, prevCard.eventId, text);
        } catch (err) {
          logger.warn(`workflow card degraded retry failed for ${target.chatId}: ${errorMessage(err)}`);
          return;
        }
        if (stale()) return;
        prevCard.text = text;
        prevCard.degraded = false;
        prevCard.lastEditAt = Date.now();
        if (terminal) {
          prevCard.finalized = true;
          lastIrMap.delete(ir.runId);
          this.lastStatus.get(rpc)?.delete(ir.runId);
        }
      })();
      return;
    }

    // 节流:进度刷新类快照距上次编辑 < throttleMs 跳过;状态翻转与终态立即编辑。
    if (prevCard && !statusFlipped && !terminal && Date.now() - prevCard.lastEditAt < throttleMs) return;

    ledger.activeRunId = ir.runId;
    const statusMap = this.lastStatus.get(rpc) ?? new Map<string, WorkflowRunStatus>();
    statusMap.set(ir.runId, ir.status);
    this.lastStatus.set(rpc, statusMap);

    // First-card open gate, set synchronously before the async work starts: a
    // second snapshot for the same runId sees it and waits instead of opening
    // a second card (the ledger only gains `cards[runId]` after the send).
    let openingGate: { promise: Promise<void>; release: () => void } | undefined;
    if (!prevCard && !ledger.opening.has(ir.runId)) {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      ledger.opening.set(ir.runId, promise);
      openingGate = { promise, release };
    }

    void (async () => {
      try {
        const pendingOpen = ledger.opening.get(ir.runId);
        if (pendingOpen && pendingOpen !== openingGate?.promise) {
          // A first-card send is in flight: wait for it, then update that card.
          await pendingOpen;
          const card = ledger.cards.get(ir.runId);
          if (!card || card.finalized) return;
          try {
            await editReply(target.chatId, target.transport, card.eventId, text);
          } catch (err) {
            logger.warn(`workflow card edit failed for ${target.chatId}: ${errorMessage(err)}`);
            if (!stale()) {
              card.degraded = true;
              card.lastEditAt = Date.now();
            }
            return;
          }
          if (stale()) return;
          card.text = text;
          card.lastEditAt = Date.now();
          if (terminal) {
            card.finalized = true;
            lastIrMap.delete(ir.runId);
            statusMap.delete(ir.runId);
          }
          return;
        }
        // 新 runId 且旧活跃卡非终态:先补一次「已中断,另起新卡」编辑再开新卡
      // (spec 票3:顺序约束 —— 旧卡收敛在前,新卡出站在后)。
      if (supersededPending && supersededCard) {
        try {
          await editReply(target.chatId, target.transport, supersededCard.eventId, `${supersededCard.text}\n\n${t("workflow.card.superseded")}`);
          if (!stale()) supersededCard.finalized = true;
        } catch (err) {
          // 旧卡补编辑失败不阻塞新卡:保留未终态 + degraded,后续同 runId
          // 快照还能走降级重试(先 finalized 会让重试分支永不可达)。
          logger.warn(`workflow card interrupt-edit failed for ${target.chatId}: ${errorMessage(err)}`);
          supersededCard.degraded = true;
        }
        if (stale()) return;
      }
      if (!prevCard) {
        const eventId = await sendLiveCard(target.chatId, target.transport, text).catch(() => undefined);
        if (!eventId) {
          // 开卡失败不留状态:下一快照自然重试开卡。
          logger.debug(`workflow card: no event_id for ${target.chatId} — next snapshot retries opening one`);
          return;
        }
        if (stale()) return;
        const card: WorkflowCard = { eventId, text, finalized: terminal, degraded: false, lastEditAt: Date.now() };
        ledger.cards.set(ir.runId, card);
        if (terminal) {
          lastIrMap.delete(ir.runId);
          statusMap.delete(ir.runId);
        }
        // Bound the per-rpc card ledger: finalized cards are never edited again,
        // so the oldest ones can go once the map is large.
        if (ledger.cards.size > 100) {
          for (const [id, entry] of ledger.cards) {
            if (ledger.cards.size <= 100) break;
            if (entry.finalized) ledger.cards.delete(id);
          }
        }
        return;
      }
      try {
        await editReply(target.chatId, target.transport, prevCard.eventId, text);
      } catch (err) {
        // 失败降级:保留最后一次成功 text,置 degraded,放大间隔重试。
        logger.warn(`workflow card edit failed for ${target.chatId}: ${errorMessage(err)}`);
        if (!stale()) {
          prevCard.degraded = true;
          prevCard.lastEditAt = Date.now();
        }
        return;
      }
      if (stale()) return;
      prevCard.text = text;
      prevCard.lastEditAt = Date.now();
      if (terminal) {
        prevCard.finalized = true;
        lastIrMap.delete(ir.runId);
        statusMap.delete(ir.runId);
      }
      } finally {
        if (openingGate) {
          openingGate.release();
          if (ledger.opening.get(ir.runId) === openingGate.promise) ledger.opening.delete(ir.runId);
        }
      }
    })();
  }
}
