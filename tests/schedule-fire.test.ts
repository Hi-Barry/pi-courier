/**
 * The mapping between what the pipeline did with a fire and what the clock
 * charges for it (spec #401). Four outcomes, four different sentences: an agent
 * turn, a command the bridge ran itself, a send that threw, and a stage that
 * stopped the message. Only one of those four means "the creator is not
 * authorized here", and writing that sentence for the others sent the next
 * reader to the room's permission list (review #387).
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setLocale } from "../src/i18n";
import { fireScheduledTask } from "../src/schedule/schedule-fire";
import type { ScheduledTask } from "../src/schedule/task-store";
import type { PipelineOutcome } from "../src/rpc/message-router";
import type { ExternalMessage } from "../src/types";

const TASK = { id: "a1b2c3", name: "nightly", command: "/schedule list", chatId: "!room:server" } as ScheduledTask;

describe("fireScheduledTask (spec #401)", () => {
  let logs: string[];

  /** The three seams the mapping is given: a verdict, the built message, a log line. */
  const harness = (outcome: PipelineOutcome) => ({
    handleIncoming: async () => outcome,
    messageFor: async (): Promise<ExternalMessage> => ({ text: TASK.command }) as unknown as ExternalMessage,
    log: (line: string) => logs.push(line)
  });

  beforeEach(() => {
    setLocale("en");
    logs = [];
  });

  afterEach(() => {
    setLocale("zh");
  });

  it("charges an agent turn without qualification", async () => {
    const verdict = await fireScheduledTask(TASK, harness({ accepted: true }));
    expect(verdict).toEqual({ accepted: true });
    expect(logs).toEqual([]);
  });

  it("charges a command the bridge ran itself, and says no agent turn will settle it", async () => {
    // `times` has to bound a slash-command task or a `times: 1` cron fires every
    // occurrence forever; `settles: false` is what keeps the clock from waiting
    // for an agent_end that a bridge-handled command never sends.
    const verdict = await fireScheduledTask(TASK, harness({ accepted: false, consumedBy: "slashCommands", executed: true }));
    expect(verdict).toEqual({ accepted: true, settles: false });
    expect(logs[0]).toContain('executed by the bridge in stage "slashCommands"');
  });

  it("names a failed send as a failed send", async () => {
    const verdict = await fireScheduledTask(TASK, harness({ accepted: false, consumedBy: "prompt", deliveryFailed: true }));
    expect(verdict.accepted).toBe(false);
    expect(verdict.reason).toBe("the send to pi failed (stage prompt) — the room got the failure notice, the agent never received the command");
  });

  it("keeps the authorization sentence for the two stages that deny the creator", async () => {
    // No reason on purpose: the clock's fallback wording ("its creator is not
    // authorized here") is right for these two and wrong for everything else.
    for (const stage of ["authorizationGate", "guestTrigger"]) {
      const verdict = await fireScheduledTask(TASK, harness({ accepted: false, consumedBy: stage, deniesCreator: true }));
      expect(verdict).toEqual({ accepted: false });
    }
  });

  it("names the stage for every other stop, in the room's language", async () => {
    const verdict = await fireScheduledTask(TASK, harness({ accepted: false, consumedBy: "rpcStart" }));
    expect(verdict.accepted).toBe(false);
    expect(verdict.reason).toBe("pipeline stage rpcStart took the fire before the agent saw it — nothing ran");

    setLocale("zh");
    const zh = await fireScheduledTask(TASK, harness({ accepted: false, consumedBy: "botFilter" }));
    expect(zh.reason).toContain("管道阶段 botFilter");
    expect(zh.reason).not.toContain("未受信任");
  });
});
