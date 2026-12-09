/**
 * What a scheduled fire reports back (spec #401).
 *
 * The clock charges a run for a delivery, so this little mapping is the line
 * between "the room went quiet" and "a run happened". Two different failures sit
 * behind a quiet room — a pipeline stage that swallowed the message (look at the
 * stage: an authorization rule, a bot filter, a gate) and a send to pi that threw
 * (look at the child process) — and the person reading `/schedule show` cannot
 * tell them apart unless this says which. It used to answer a bare boolean, so
 * both landed as "its creator is not authorized here" (review #387).
 */

import { t } from "../i18n/index.js";
import type { PipelineOutcome } from "../rpc/message-router.js";
import type { ExternalMessage } from "../types.js";
import type { InjectVerdict } from "./schedule-clock.js";
import type { ScheduledTask } from "./task-store.js";

export interface FireDeps {
  /** The inbound path: a fire travels as if its creator had typed it. */
  handleIncoming: (msg: ExternalMessage) => Promise<PipelineOutcome>;
  /** Build the inbound message for a task (the `⏰` prefix, the creator identity). */
  messageFor: (task: ScheduledTask) => Promise<ExternalMessage>;
  /** One operator line. Passed in so the caller owns the logger and its prefix. */
  log: (line: string) => void;
}

/** Inject one fire and turn the pipeline's verdict into the clock's verdict. */
export async function fireScheduledTask(task: ScheduledTask, deps: FireDeps): Promise<InjectVerdict> {
  const outcome = await deps.handleIncoming(await deps.messageFor(task));
  if (outcome.accepted) return { accepted: true };

  // The bridge ran the command itself (the slash plane: `/schedule run b`,
  // `/model …`, `!ls`). The room asked for an effect and got one, so this is a
  // run — `times` has to bound it or a `times: 1` task fires every occurrence
  // forever. But no agent turn follows, so nothing will ever settle an
  // `inFlight` mark: the clock charges it and leaves the mark alone.
  if (outcome.executed) {
    deps.log(`schedule: fire of task ${task.id} was executed by the bridge in stage "${outcome.consumedBy}" — charged, no agent turn to settle`);
    return { accepted: true, settles: false };
  }

  // Everything below is "no run": the task keeps its next occurrence. What
  // differs is where the next person should look, so each case travels with its
  // own words — to the operator log and into the task's `lastError`.
  if (outcome.deliveryFailed) {
    deps.log(`schedule: fire of task ${task.id} failed to send to pi in stage "${outcome.consumedBy}" — no run is charged`);
    return { accepted: false, reason: t("schedule.lastError.sendFailed", { stage: outcome.consumedBy }) };
  }
  // The stage owned the command and replied "no" — a permission line, a usage
  // line, an unknown target, a feature that is not wired. The room saw a reply,
  // so the fire is over; but nothing ran, so charging it would retire a
  // `times: 1` task on a refusal and `/schedule show` would say nothing had
  // gone wrong (round 5 of review #387).
  if (outcome.refused) {
    deps.log(`schedule: fire of task ${task.id} was refused by stage "${outcome.consumedBy}" — the room got a refusal, no run is charged`);
    return { accepted: false, reason: t("schedule.lastError.commandRefused", { stage: outcome.consumedBy }) };
  }
  if (outcome.deniesCreator) {
    deps.log(`schedule: fire of task ${task.id} was refused by stage "${outcome.consumedBy}" — the room does not trust its creator`);
    // No reason: this is the one case the fallback sentence describes — and the
    // only stage that still carries the flag is `authorizationGate`, since
    // `guestTrigger` lets a scheduled fire past before it asks about trust.
    return { accepted: false };
  }
  deps.log(`schedule: fire of task ${task.id} was consumed by pipeline stage "${outcome.consumedBy}" — no run is charged`);
  return { accepted: false, reason: t("schedule.lastError.stageRefused", { stage: outcome.consumedBy }) };
}
