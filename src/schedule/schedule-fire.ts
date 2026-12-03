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
  // Both answers below mean "no run": the task keeps its next occurrence. They
  // differ in where the next person looks, so both travel — to the operator log
  // and into the task's `lastError`.
  if (outcome.deliveryFailed) {
    deps.log(`schedule: fire of task ${task.id} failed to send to pi in stage "${outcome.consumedBy}" — no run is charged`);
    return { accepted: false, reason: t("schedule.lastError.sendFailed", { stage: outcome.consumedBy }) };
  }
  deps.log(`schedule: fire of task ${task.id} was consumed by pipeline stage "${outcome.consumedBy}" — no run is charged`);
  // No reason: a stage refused it, and the only thing a stage that swallowed a
  // message has in common is that the room's own rules were not satisfied.
  return { accepted: false };
}
