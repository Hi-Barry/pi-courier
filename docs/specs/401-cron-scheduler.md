# Spec #401: Cron scheduler — run a stored prompt in a channel's own session, on a clock

[English](401-cron-scheduler.md) | [简体中文](401-cron-scheduler.zh-CN.md)

> issue: 本仓库自有需求(上游无对应票面)。姊妹票:issue #117(`/remind` 一次性文本提醒)
> —— 那张管「到点说一句话」,这张管「到点干一次活」。
>
> Requested 2026-12-02. Name note: the request said `401-cron-schedular`; the file is
> `401-cron-scheduler.md`.
>
> 评审结论(2026-12-02):三条已定 —— 重叠跳火(no overlap / no spam)、只用桥的本地时区
> (`tz` 归后续票)、spec 双语(en + zh-CN)。

## Problem statement

`/remind` (issue #117) already owns a clock, a persisted store, and the discipline that
goes with them. It is still, by design, two things this feature is not:

- **one-shot** — `ReminderEntry.dueAt` is a single instant, and delivery removes the row;
- **a string, not a task** — its delivery callback is `sendReply(chatId, transport, text)`,
  so the outcome is a chat line, never work.

What is missing is a schedule that runs *something the agent does*, in the room that asked
for it, with that room's conversation still behind it. A channel that says "every weekday
09:00 summarise the CI failures here" wants the same session that knows what "here" is.

Three properties define the feature:

1. **The model is the author.** A tool call, not a typed command, is the primary surface: a
   member speaks in whatever words they speak ("next sunday 10am", "elk 5 min"), and the
   model turns that into a structured rule. The bridge never guesses at prose.
2. **Execution reuses the inbound path.** A fire injects the stored command as if that room's
   user had typed it, so instance selection, busy-room queueing, reply binding, typing
   indicators, tool cards, and the path guard all behave exactly as they do for a real message.
3. **The bridge owns the clock.** Pi is an RPC child; it starts and stops per room. A schedule
   outliving every process is the bridge's job, and its state stays disk-first so a restart
   cannot forget a task.

**Non-goals.** No external crontab, no second daemon, no job queue across bridge instances,
no shell-task runner (the payload is a prompt, and the session's own guard still judges what
it may touch), and no natural-language parser in TypeScript.

## The shape that was built

| Piece | File | Owns |
|---|---|---|
| cron evaluation | `src/cron/cron.ts` | 5/6-field expressions + `@daily` nicknames → `nextAfter(expr, now)` |
| rule normalisation | `src/schedule/schedule-rule.ts` | tool input → one canonical `Schedule`; every refusal names the field |
| store | `src/schedule/task-store.ts` | `JsonStateFile<ScheduledTask[]>` at `<stateDir>/schedule.json`, per-room cap, shape guard |
| clock | `src/schedule/schedule-clock.ts` | one armed timer, single-flight tick, fire → inject → re-arm or retire |
| inbox | `src/schedule/schedule-inbox.ts` | drains `<stateDir>/schedule-inbox/*.jsonl` from the pi children |
| pi surface | `extensions/scheduler.ts` | `schedule_task` tool + `resources_discover` for the skill |
| skill | `skills/scheduler/SKILL.md` | when to schedule, language → rule cookbook, reporting rules |
| injection | `src/rpc/message-router.ts` | `origin: "schedule"` on the pipeline, ahead of authorization |
| chat commands | `src/rpc/command-map.ts` + `src/i18n/{en,zh}.ts` | `/schedule list \| rm \| enable \| disable \| silent` |
| wiring | `src/standalone.ts`, `src/rpc/project-manager.ts` | `-e <extension>`, env for the child, guard allow list |

No new runtime dependency. `cron.ts` is in-tree for the same reason `reminder-parse.ts` is:
three runtime deps is a number this project defends, and the grammar we accept is small.

## Time rules: the model parses language, the bridge parses structure

`reminder-parse.ts` states the rule this feature inherits: *a reminder that fires at a
surprising time is worse than one that refuses to parse.* So the boundary does not move.

- The **model** maps prose to fields. `next sunday 10am` is `{ weekday: 0, hour: 10 }` or
  `cron: "0 10 * * 0"`; `elk 5 min` is `every: "5m"`. The skill carries that cookbook.
- The **bridge** accepts only structured input, normalises it, and refuses anything ambiguous.
  A refusal returns the offending field, so the model re-asks the user instead of retrying
  variations until one parses.

`times` and `cron` from the original request are two members of one schema, and the schema is
deliberately flat at the call site:

| Field | Type | Default | Meaning |
|---|---|---|---|
| `action` | `add \| list \| show \| remove \| enable \| disable \| run` | `add` | what to do |
| `command` | string | — | prompt injected into the room's session |
| `every` | string (`5m`, `2h`, `3d`) | — | interval rule |
| `cron` | string (5 or 6 fields, or a nickname) | — | calendar rule |
| `at` | string (ISO-8601, local or `Z`) | — | one-shot rule |
| `minute` `hour` `weekday` `day` `month` | int | — | calendar sugar, normalised to `cron` |
| `year` | int | — | with `at` absent, pins a one-shot on that `month`/`day`/`hour` |
| `recurring` | bool | true unless `at` | `false` ≡ `times: 1` |
| `times` | int `0..999` | `0` | fires allowed; `0` = unlimited |
| `name` | string | first 40 chars of `command` | label for lists and notices |
| `channel` | string | this instance's room | only honoured for the admin room |
| `silent` | bool | false | no ⏰ notice on fire |

**Time base: the bridge's local timezone, full stop.** No `tz` field ships in #401. Zone-aware
arithmetic is most of the fiddly part of a cron evaluator (offsets that change under a rule,
the nonexistent 02:30 on a spring-forward day, the ambiguous one on a fall-back day), and every
deployment this bridge runs in is a single-user box already sitting in the timezone its
inhabitants mean. `nextAfter(expr, now)` therefore reads the host calendar, and the follow-up
ticket in *Out of scope* owns the zone work.

Exactly one rule shape per task (`every` | `cron` | `at` | calendar-sugar | `year`+parts);
more than one is a refusal, not a precedence. Storage keeps only the canonical
`{kind: "cron" | "interval" | "once", …}`, so the clock has one path and tests have one shape
to compare. The floor is **1 minute**: `every: "10s"` is refused, because a sub-minute task in
a chat bridge is a bug wearing a feature's clothes.

## Delivery: the injected message

A fire builds an `ExternalMessage` and calls the existing `router.handleIncoming()`:

- `chatId` / `transport` from the task, `payload.kind: "text"`, `text: command`;
- **`userId` / `username` are the creator's.** The authorization stage then passes the message
  on its own terms and reply/mention behaviour stays normal. There is no auth bypass, which
  also fixes the privilege ceiling: a task can never outrank whoever asked for it;
- **`wasMentioned: true`.** Without it a `mentions-trusted` room would drop the message as
  unaddressed, which is precisely the room mode the feature is most useful in;
- `replayed: false`, so the offline-backlog confirmation path does not fire;
- `origin: "schedule"`, the one new pipeline marker: it skips the mention-required gate
  independently of `wasMentioned`, so the marker's meaning survives a future rename of the
  Matrix-level field, and it lets audit log the fire as machine-originated rather than as a
  person typing.

Everything downstream is already written: `getRpcForRoom()` starts a dead instance
(`--continue` + the room's own `--session-dir`), a busy room queues the message the way it
queues a fast typist, and `bindReplyTarget()` puts the answer in the room. **Progress needs no
new code** — the agent's normal replies are the progress feed. One notice line precedes the
injection so a room can tell a machine fire from a human message:

```
⏰ schedule a1b2c3 · build check · 0 9 * * 1-5 · run 4/10
```

`/schedule silent <n>` toggles that line per task; the result still posts.

## How a pi child asks for a schedule

The tool executes inside a pi child; the clock must live in the bridge. The channel between
them is a file, not a socket:

- the child **appends** one JSON record per call to `<stateDir>/schedule-inbox.jsonl`
  (`O_APPEND`, one `write()` under 4 KB, so records cannot interleave);
- the bridge drains the spool on start, on a `fs.watch`, and once per clock tick; drain is
  idempotent by record `uuid`, so a crash between drain and truncate cannot double-add;
- the bridge stays the **only** writer of `schedule.json`. Two writers of a rewritten JSON
  document is the corruption this shape exists to avoid;
- a spool line that fails validation is moved aside to `schedule-rejected.log` with the reason,
  never retried, and never reaches the store.

A file means a schedule created two seconds before the bridge dies still exists, and no new
port, token, or restart coupling appears in the deployment.

Three wiring consequences, all of them load-bearing:

1. **`-e <extensions/scheduler.ts>` goes into `baseOptions.args`** (`standalone.ts`), so the
   default RPC and every project RPC get it. The guard adds its own `-e` per guarded room
   today; the two compose.
2. **The guard's env is an allow list.** `guardEnvironment()` keeps `GUARD_ENV_KEYS` and blanks
   the rest, so `PI_COURIER_ROOM_ID` and `PI_COURIER_SCHEDULE_SPOOL` must be merged in
   explicitly next to `PI_COURIER_GUARD_*`, with bridge-computed values. Whatever the child
   inherits is never trusted; the values are already per-spawn.
3. **The skill must be readable.** `guardReadOnlyPaths()` allows `<agentDir>/skills` and
   `~/.agents`, not this package, so the bundled `skills/` directory joins
   `guardSpawnOptions()`' `extraAllow`. Otherwise the tool is announced and its instructions are
   unreadable in exactly the rooms where the guard is on.

## Room resolution

The room a task belongs to is **the room the request was made in**, and the member never types
a Matrix room id.

- Room-dedicated instance (a bound project room, or any guarded room): the bridge knows the
  room at spawn, so it passes `PI_COURIER_ROOM_ID` and the tool reads it.
- **Shared default instance** (single-project mode, or unmapped rooms in multi-project mode):
  one process serves several rooms, and an env captured at spawn would name the first one
  forever. The bridge therefore writes the room it is serving to the file named by
  `PI_COURIER_SERVING_ROOM`, and the tool reads it. A tool call always happens during the turn
  that is currently being served, so the value is right for the same reason the reply binding is
  right.
- **When the marker moves.** At the point a prompt is actually accepted by the room's pi
  process — the `prompt` stage, and the command-plane sites that call `rpc.prompt` /
  `promptQueued` (`/queue`, `/interrupt`, and the unhandled-slash fallthrough) — and not
  before. Arrival is not service: a message stopped by a gate, one the bridge answers itself,
  and one replayed out of the backlog all used to retitle the shared instance, so a
  `schedule_task` issued during room A's turn was filed in room B under B's last speaker.
  Neither `delivers` nor `needsRpc` is the test: a capture stage may deliver without starting
  a turn, and the command plane starts turns without a `delivers` stage (review #387,
  rounds 6-7).
- **Age is not a rejection reason.** The marker is rewritten on a room *switch*, not per
  message, so an hour-old `updatedAt` is what one room talking to one shared session for an
  hour looks like. A ten-minute cutoff on the reader used to answer "not bound to a room" in
  exactly that case, which made "every 30 minutes" impossible to schedule at all. What the
  marker may never decide alone is *which* room: the file name is the authority, and a claim
  is consulted **only** for a shared instance and only after `ScheduleInbox.claimsRoomFor`
  agrees with it. For a dedicated instance the claim is not answered with an error, it is
  simply never read — `resolveRoom` returns the bound room first, so a forged claim is inert
  rather than fatal. That is why the reader may be lenient: the authority is the other side
  of the pipe.
- `channel` on the tool is honoured **only when the requesting room is the admin room**, and
  then only to name another room. A member naming someone else's room is refused: scheduling
  is a privilege the room grants itself, never one it grants elsewhere.
- **`channel` moves the room, never the identity.** The task is filed under the requester of
  the room that *asked*, not the target room's last speaker: a fire is injected as its
  creator, so borrowing a stranger's identity would either strand the task behind that
  person's authorization or let it run with their privileges. The target room's transport is
  used for the notice, because that is where the notice goes.

## Clock semantics

`schedule-clock.ts` inherits four lessons already paid for in `reminder-clock.ts`: disk is the
truth and the timer is a handle; Node clamps `setTimeout` at 2^31-1 ms so long leads are armed
in chunks; exactly one timer is ever armed for the earliest next fire; and `tick()` is
single-flight with a re-entry warning rather than an overlapping run.

Two rules are specific to recurring work:

- **Missed fires are skipped, never run late.** A bridge that was down over every 09:00 fire
  wakes up, prints one `⚠️ skipped 3 run(s) of <name> while offline`, re-arms the next
  occurrence, and does not deliver a stale summary from a day nobody asked for. This is the
  opposite of `/remind`, which is right to catch up: a late reminder is still a reminder, while
  a late run is work nobody wants.
- **No pile-ups (confirmed 2026-12-02).** If a task's previous run is still in flight, the new
  fire is skipped with one notice line, never queued behind itself, so a slow task can never
  spam its own room. A recurring task that outruns its own interval is a bug, and the cheapest
  correct behaviour is to say so loudly and keep the schedule.
- **What no-overlap does not cover: the command plane.** The mark that enforces it is `inFlight`,
  and only an `agent_end` clears it. A fire the bridge answered itself is charged with
  `settles: false` and leaves no mark — a `!` command or a long `/pmctl new` that outruns its own
  interval **can** therefore overlap its next occurrence. That is the accepted trade: holding a
  mark that nothing will ever settle would freeze the task until the stuck window expired, which
  is the worse of the two. Overlap during the *injection* itself is a different guard (`firing`)
  and it does hold, which is what bounds a task that names another task in `/schedule run`.

### What one fire charges

A fire is charged once, in one place (`deliverOnce`). The pipeline answers with a *verdict*, not a
boolean (rounds 3-5 of review #387). Three stage flags describe what a stage is able to do; a
stage-level flag is never evidence about one message, so a stage that replies "no" this time
answers `REFUSED` for itself and that outranks its `executes` flag:

| what the pipeline did | charged? | an agent turn follows? | what `lastError` says |
| --- | --- | --- | --- |
| injected, the agent accepted it | yes | yes | cleared |
| the bridge ran the command itself (`executes`: the slash plane, `!` commands) | yes | no — so nothing may hold `inFlight` | cleared |
| the bridge refused it before running anything (`REFUSED`: usage, unknown target, permission, a feature not wired) | no | no | the command was refused, stage named |
| the send to pi threw (`deliveryFailed`) | no | no | the send failed, stage named |
| the room does not trust the creator (`deniesCreator`: `authorizationGate` and nothing else) | no | no | the authorization sentence |
| any other stage stopped it | no | no | the stage is named |

Writing "its creator is not authorized in this room" for the rows that are not about trust
accused the wrong person: task `a` running `/schedule run b` is stopped by `slashCommands`, and
the room does not care who created `a`. The flags sit next to each stage declaration, and a stage
without a flag is treated as "the fire stopped here", not as "the creator is untrusted". A command
the bridge ran itself is still a run — `times` has to bound it, or a `times: 1` cron task fires
every occurrence forever.

Two flag corrections came with the same round. `roomBinding` no longer claims `executes`: its
handler resolves the room's process and always returns `false`, so it consumes nothing. And
`guestTrigger` no longer claims `deniesCreator`: a scheduled fire leaves that stage at its
`origin === "schedule"` line, before any trust question is asked, so the flag described a path no
fire can take and would have labelled an unreachable case as the creator's fault.

What is deliberately **not** a refusal: a command that ran and then failed — the `❌ command
execution failed` reply, `/compact` interrupted, an extension cancelling `/new`. The room was
told the outcome of a run, and re-running a command that was already half applied is worse than
charging one. `REFUSED` is for the case where nothing was attempted.

Two stages still answer only "handled", so a refusal inside them is charged as an executed run:
`pmctl` (its gates and usage lines live in `PmctlController`, whose verbs return `void`) and
`adminCommands` (the pure module's verdict is `handled`). Registered under *recorded, not changed*
below.

`/schedule run` answers with what actually happened — `started`, `overlap`, `firing`, `refused` —
and each of the three declines has its own wording, because "the previous run is still going" and
"its own fire is still being injected" are different facts a reader acts on differently. A declined
run answers `REFUSED` out of the command plane as well, so it is not charged there either. The
tool's `run` action asks the same question before it acks: that ack is synchronous, so it reads a
probe rather than waiting for the fire.

Two bounds keep a single bad fire from quieting the whole clock:

- the injection is awaited with the stuck window as a deadline. A promise that never settles —
  the child killed between accept and run — writes that fire off: no charge, the occurrence
  passes, one loud line. It has to be a deadline and not just an expiring mark, because the
  tick awaits the injection and would otherwise never return.
- a due row that throws is quarantined on the clock itself, with a timestamp. While a row is set
  aside, its effective due time is the end of the window (`FAIL_QUARANTINE_MS`, 15 minutes) — both
  for the `for (;;)` pass and for `arm()`, which picks the earliest due row and waits
  `Math.max(0, next - now)`. A set remembered for one tick was not enough: the row is still in the
  past when the next tick starts, so the guard expired exactly when it was needed and the clock
  re-selected the same throwing row at 0 ms, burning the process and the log around one bad row.
  When the window passes the row is tried again — the throw may have been a transient write or a
  transport hiccup — and the rest of the clock kept running throughout.

`times` decrements on a *delivered* fire only — a skip does not consume a run. On reaching the
limit the row is marked `done` and reported once, rather than deleted, so `/schedule list`
can still answer "why did this stop". Removing a room (`/pmctl rm`) purges its tasks exactly as
it purges its reminders.

## Skill: what it teaches, and how it is found

`exposure: "direct"` — the tool is declared to the model in every bridge session, and the
skill is what makes it usable rather than what makes it findable. A deferred tool is invisible
until `tool_search` activates it, which turns the entry point into a two-hop chain, and "run
this every morning" has to work on the first ask. The schema therefore costs every session a
few hundred tokens per turn; flip the one line in `extensions/scheduler.ts` back to
`"deferred"` if that is the trade you want. Either way the skill has to say what the code does:
it described `deferred` after the flip, which told a model to go looking for a tool already in
front of it.

`extensions/scheduler.ts` returns `skillPaths: [<package>/skills]` from `resources_discover`,
so the skill reaches every bridge-driven session without installing pi-courier as a pi package.
`package.json`'s `files` list ships `dist/`, `extensions/`, `scripts/` and `assets/`, but not
`skills/` — adding it is part of the work, and a missing entry there is invisible until an
installed package fails to find its own skill.
The extension keeps the guard's rule of importing nothing from the pi package: it is loaded by
path, and a runtime dependency would make the scheduler depend on the shape of a package it is
supposed to survive unchanged.

The skill body covers: when a request is a schedule and when it is just a question; the
language → rule cookbook (including "next sunday 10am" and "every 5 min" and their refusal
cases); always reporting task id, human-readable rule, and next run time after an `add`; never
inventing a rule the user did not state, and asking instead; that a run continues this room's
context, so a task meant to outlive the conversation should restate what it needs; that the
command is a prompt and inherits the room's guard; and the per-room cap.

## Security notes

- The schedule file and spool live in `stateDir` (0700, bridge-owned).
- A task is a stored prompt that runs later as its creator. Untrusted members cannot create
  one: the room mode gates their message before it reaches a session, and the tool's own
  resolution refuses a `channel` it was not granted.
- Spool records are size-capped and validated against the same normaliser the tool uses, so a
  hostile child cannot smuggle a rule the tool would have refused.
- Firing does not raise privileges: the injected message travels the same authorization stage a
  human message travels.

## Out of scope for #401

`/remind` stays as it is. The honest end state is one clock with two delivery modes
(`text` and `command`) and `times: 1` covering reminders, but merging them changes `/remind`'s
storage and reply text, so it is a follow-up ticket, not a quiet side effect of this one.

Two more tickets are deliberately not here: **per-task `tz`** (see *Time base* — needs
calendar arithmetic in an explicit zone, plus its DST test table), and **`/schedule edit`**
(reconfiguring a task in place, which needs a rule-diff reply to be trustworthy).

## Tickets

- **T01** `cron.ts`: 5/6-field parse, nicknames, `nextAfter`, DST-boundary cases, error codes.
  Tests: property-based monotonicity (`nextAfter(nextAfter(t)) > nextAfter(t)`), every nickname,
  every rejection.
- **T02** `schedule-rule.ts`: normalisation table, one-rule-shape refusal, 1-minute floor,
  host-local time only (no `tz` field). Tests: table-driven + property test that any accepted
  rule yields a next fire strictly after `now`.
- **T03** `task-store.ts`: `JsonStateFile` shape guard, per-room cap (20), `markDone`,
  `purgeRoom`. Tests mirror `reminder-store` coverage.
- **T04** `schedule-clock.ts`: recurring re-arm, chunked arm, single-flight tick, skip-missed,
  skip-while-running, decrement-on-delivery-only. Tests with fake timers.
- **T05** `schedule-inbox.ts`: drain, idempotent `uuid`, reject file, truncate-after-drain.
  Tests with real temp files.
- **T06** router injection: `origin` marker, creator identity passes authorization,
  `mentions-trusted` accepts a fire, busy-room queue path, notice text + `silent`. Tests
  `router-schedule-*.test.ts` in the existing `router-remind.test.ts` style.
- **T07** `extensions/scheduler.ts`: schema, env resolution, the serving-room marker file
  (`PI_COURIER_SERVING_ROOM`, no staleness refusal — see *Room resolution*), admin-only
  `channel`, direct exposure, `resources_discover`. Tests with a temp spool and stub env
  (`tests/scheduler-extension-claim.test.ts`, `tests/scheduler-extension-spool.test.ts`).
- **T08** wiring: `-e` in `baseOptions.args`, guard env merge, guard `extraAllow` for the skill
  directory. Test: spawn-args assertions in the existing `project-manager` test style.
- **T09** `/schedule` command family, `en` + `zh` strings, README (bilingual) feature table,
  `package.json` `files` += `skills/`, `pi-courier doctor` check that the spool is writable and
  the clock is armed. `command-map.ts` has no `/schedule` today, so the name is free; note that
  the bridge intercepts slash commands before pi does, so a pi-level `/schedule` from another
  package would be shadowed by this one.

## Verification

`npm run typecheck && npm run test && npm run lint` per ticket. Manual smoke, in order: create
an `every 1m` task in a bound room and watch the fire; create one from a `mentions-trusted`
room; `/schedule silent`; stop the bridge across two fires and confirm one skip notice and no
back-fill; `/pmctl rm` a room with a task and confirm the purge; run a guarded room's smoke to
prove the skill is readable and the tool refuses an ungranted `channel`.

## Implementation status

Shipped on `feat/401-cron-scheduler`: `src/cron/cron.ts` (parser + DST-safe
evaluator), `src/schedule/{schedule-rule,task-store,schedule-clock,schedule-inbox,schedule-commands,schedule-paths}.ts`,
`extensions/scheduler.ts` (tool + `resources_discover` skill delivery),
`skills/scheduler/SKILL.md`, the `/schedule` command family, and the spawn-side
wiring (`schedulerSpawnArgs` on every instance, per-room
`schedulerChildEnv`, guard `extraAllow` += the skills dir). 115 tests in
`tests/{cron,schedule-rule,schedule-clock,schedule-inbox,router-schedule,guest-policy}.test.ts`.

Deltas from the text above:

- **Only rooms served by the shared default process may move the serving-room
  marker.** Project rooms run their own pi process, whose inbox file name already
  names the room; letting one of them rewrite the marker stole the room of every
  shared-instance request. Measured: a DM task created seconds after a project
  room spoke was filed under that project room and fired there. A room switch of
  the shared instance now also logs one warning line, because two rooms sharing a
  session is the remaining ambiguity this marker cannot resolve.

- **A fire copies the room's own DM/group verdict**, it does not derive one. The
  first version set `isGroupChat` from "is this a project or management room", and
  in a plain group room `authorizationGate` then dropped every fire silently — the
  `⏰` notice arrived, the command never reached pi. `noteSpeaker` now records
  `isGroupChat` from each room's real inbound envelope, a fire reuses it, and a
  room the process has not heard from yet gets one `MatrixProvider.isRoomGroupChat`
  lookup before falling back to group semantics.

- **`exposure: "direct"`, not `"deferred"`.** A deferred tool is invisible until
  `tool_search` activates it, which makes the entry point a two-hop chain; "run
  this every morning" has to work on the first ask. The schema therefore costs
  every session a few hundred tokens per turn — flip the one line in
  `extensions/scheduler.ts` back to `"deferred"` if that trade is the one you want.

- **Guests are blocked from every scheduler action**, not only from the slash
  command. A recurring run is a scheduled proactive send, so letting a guest
  reach it through the tool would undo the `/remind` rule; the inbox checks the
  stored requester against `auth.isGuestUser` before applying anything.
- **A fire is charged only when a delivery stage actually took the text.** The
  bridge used to answer its own injection with `true`, so a fire stopped by
  `authorizationGate` (a creator the room does not trust, e.g. a cross-bridged
  identity) still burned a run: the task reported `done`, the room never saw a
  word. `handleIncoming` now returns a `PipelineOutcome`, `delivers: true` marks
  the stages that hand text to the room's agent (`loginCapture`,
  `extensionCapture`, `prompt`), a refused fire charges nothing, keeps its next
  occurrence, and writes `lastError` so `/schedule show <id>` can answer "why did
  it stop?".
- **Inbox file names escape an unsafe instance key.** A room id carries `!` and `:`,
  and `:` is illegal in a Windows file name, so on the windows CI job every
  dedicated-room request failed to be written and vanished unread. A key that is
  already safe (`default`) still names its own file; anything else becomes a readable
  prefix plus the key's hex, which reverses and cannot collide, and names written
  before the escaping are still recognised.
- **No `doctor` check yet.** `doctor` does not currently verify that the spool
  directory is writable or that the clock armed. Tracked as a follow-up: a
  non-writable spool today shows up as the tool's own "no answer from the bridge"
  reply rather than as a startup warning.

Three more, from the review of PR #387 — each of them a case where the bridge reported
success for something that did not happen:

- **A bare `year` is refused.** `{year: 2027}` reached the cron compiler, which does not read
  the field, and came back as `* * * * *` — "every minute". `{year: 2027, hour: 9}` became
  `0 9 * * *`, daily at 09:00 forever. A year can pin a date or it can say nothing; the second
  case is a refusal, not a guess, so `normaliseRule` now rejects a `year` with no `month` and
  no `day`. The one-shot branch still accepts `{year, month}` alone (the day defaults to the
  first, which is what `calendarToCron` already did for a month without a year).
- **A failed send to pi is not a delivery.** The `prompt` stage answered "this message is
  mine" even when the send threw, so the room got `❌ Could not send to pi` and the clock got
  a successful run: `runs + 1`, a `times: 1` task marked `done`, and a "✅ ran 1 time(s)"
  notice on top of the failure. A stage may now also answer *consumed but not delivered*
  (`NOT_DELIVERED`), which keeps the later stages off a message whose mailbox was already
  refunded and reports `accepted: false` with `deliveryFailed: true`. No run is charged, the
  task keeps its next occurrence, and the warn line names the send rather than a stage.
- **The extension is under test.** `extensions/scheduler.ts` is loaded by jiti from source at
  every spawn, and nothing imported it in a test — which is why a marker expiry and an ack
  offset could reach review. `tests/scheduler-extension-claim.test.ts` pins the claim file
  (parses, and age is not a rejection), `tests/scheduler-extension-spool.test.ts` drives the
  tool's own path through a temp spool: the request line it appends, the room it attaches, the
  bridge's answer and refusal handed back verbatim, acks that belong to another call skipped,
  and what the model is told when the bridge never answers.

Three more, from the second review of PR #387 — the same class again: the bridge reported one
thing while doing another.

- **A task created through `channel` belongs to the person who asked.** `applyAdd` used to
  re-read the requester of the *target* room, so an admin scheduling on another room's behalf
  filed the task under whoever last spoke there: untrusted last speaker → every fire stopped
  by the authorization gate; trusted one → the fire carries their privileges. The requester of
  the requesting room is now passed in as the actor, and the test gives the two rooms
  different people so the field is asserted rather than assumed.
- **A fire cannot re-enter itself.** `inFlight` says "the agent is running" and can only be set
  once the injection returns, so during the injection there was no mark at all — and the
  injected text walks the slash-command path, so a task whose command is `/schedule run 1`
  recursed, announcing every level, until the stack or the crash guard stopped it. A `firing`
  set now wraps the injection itself: re-entering a task whose own fire is open is refused and
  logged, and an A↔B pair ends after one round instead of one round per hour forever.
- **An unreadable stored row costs one task, not the scheduler.** `isValid` accepted any object
  with a string `kind`, so `{kind:"cron"}` without an `expr` survived a reload and met
  `parseCron(undefined)` during start-up — a throw that left the clock unarmed for every room,
  and with a `nextDueAt` it threw inside `tick`, where `arm()` sits after the loop. Each kind
  is now validated for the fields its own evaluation reads, and both loops are guarded per row
  so the worst a bad row can do is lose itself with a warning.
- **A refused fire says which kind of refusal it was.** Every undelivered fire wrote "its
  creator is not authorized here", including a send to pi that threw. The injection reports a
  verdict (`{ accepted, reason }`), the reason travels into `lastError`, and
  `fireScheduledTask` is now the single mapping between a pipeline outcome and what the clock
  charges — tested at the mapping, not copied into a fixture.
- **A fire is a turn in its room.** It never went through the old per-message
  `noteRoomActivity`, so in a shared instance the marker kept naming the last *human* room: a
  `schedule_task` called during a fire in room A filed the new task in room B, under B's last
  speaker. Injecting a fire now moves the marker at the same point a human prompt does.
- **A fire's run releases its mark in single-project mode.** `onRunSettled` was wired to the
  reply target, but the final `turn_end` deletes an unpinned binding and every binding is
  unpinned when there is only one project: the hook never fired, `inFlight` survived to the
  60-minute stuck sweep, and every interval under it was skipped as an overlap (`every: 5m`
  became hourly). The room whose run ended is now recorded where the binding is released and the
  settle reads it from there. No test emitted an `agent_end` before this, which is how it hid.
- **The spool keeps what it did not consume.** `drainFile` read the whole file, applied the
  lines, rewrote it — and a line the child appended inside that window was in neither the read
  nor the tail, so it vanished without a store entry, an ack or a rejection. Each pass now
  re-reads before rewriting and takes the grown tail; the rewrite drops only what was applied.
- **Enabling is not a late delivery.** Both surfaces re-derived a row's next fire only when it
  had none, so a task paused past its own interval came back with a stale `nextDueAt`, armed at
  0 ms, and ran once late. A stored fire at or before now is treated like no fire.
- **A pinned date is bounded like any other rule.** The `year` + month/day branch built a `Date`
  directly, and `Date` rolls rather than fails: `minute: 90` became 01:30, `hour: 25` became
  tomorrow, `weekday` was dropped. The bounds are the calendar path's, shared now, and
  `weekday` beside a pinned date is refused instead of ignored. The tool schema carries the same
  ranges so the model is told before it guesses.
- **A weekday range may end on 7.** `resolveValue` normalised 7 to Sunday *before* comparing the
  bounds, so `1-7` and `SAT-SUN` were refused as running backwards and `0-7` narrowed to Sunday.
  Values are expanded first and mapped to Sunday when they are collected.
- **The scheduler arms after the RPC does.** A row due inside the startup window fired into a
  mailbox nobody had opened: `sendFailed`, and the occurrence spent. `clock.start()` now runs
  after `rpc.start()`; a fire missed in that window is accounted as missed, which is the rule.

## Tracked after the review, not fixed here

Recorded so the next reader does not have to re-derive them from the thread. Each was
measured; none is on the merge path.

- **A refused one-shot is retired as if it had run.** `fireOne` calls `retireOneShot` before
  the injection, so a one-shot whose fire the room will not authorize disappears with
  `runs: 0` and no notice. The swallowed *interval* is the case that was fixed.
- **A crash between `applyOne` and `rememberApplied` duplicates the add.** The inbox marks an
  applied uuid after the store write; a process dying in between replays the request on the
  next start. Needs the applied set written with the mutation, or a transaction around both.
- **Ack offset and ack truncation race the child.** The extension takes its read offset after
  the append, so an answer the bridge wrote inside the same millisecond can be stepped over;
  the bridge truncates the ack file when a request arrives, which can delete another child's
  unread answer. Both ends of one race, neither fixed — and the extension's own test pins only
  that an ack which arrives later is read, not that one which arrives first cannot be lost.
- **A request that throws while it is applied is retried forever.** `drainFile` rejects a line
  that does not parse (measured: it answers the child and moves on), and each file's drain is
  wrapped, so a throw inside `apply` neither kills the bridge nor eats the queue. What it does
  do is leave the file untruncated and the uuid unremembered, so the same request is applied
  again on the next drain (the file watcher, or the 15 second sweep), with a fresh warning
  each time. Guard `apply` or mark the uuid seen before applying.
- **Two i18n gaps.** `every …` and `once at …` are built as English strings in code, and the
  tool's own refusals (below the floor, two shapes, unknown target) are English-only — on a
  bridge whose default language is zh. `/schedule list` renders the word `interval` into zh
  output for the same reason.
- **`origin: "schedule"` never reached the proactive-send audit.** The audit's source list has
  `slash`, `reminder`, `forward`, `reaction`, `loop` — a scheduled send still arrives as an
  ordinary one, so the audit cannot tell a scheduled send from a model writing directly.
- **`name` is 80 characters in code and 40 in this file.** The code is right; the sentence was
  not corrected when the cap moved.
- **An `agent_end` that names no task is ignored.** The settle timer is what eventually frees
  an `inFlight` mark in that case. The bridge could fall back to `markRunFinished()` with no
  argument on the task's own channel — `agent-side.ts` accepts it and the bridge knows which
  task it woke — but finishing *another* room's run by accident costs more than the timer.
- **`lastError` is one line and the next attempt clears it.** `/schedule show` therefore shows
  what went wrong *last*, which after a retried task is not what went wrong *worst*. Kept as a
  display choice, not a bug: the operator log keeps every refusal.
- **A fire due at the exact top of the minute runs immediately.** `nextFire` starts at
  `from + 1000`, so a cron `0 * * * *` asked at 09:00:00.000 runs at 09:00. Right for a task
  written in the past tense ("every hour at :00, starting now"), and it is what `parseOnce`
  has always done for a bare time.
- **`deliver()`'s charge guard is reached by two callers that answer differently.** `handleDue`
  arrives at it after its own overlap check, so for a scheduled fire the guard is a
  double-check; `runNow` is the caller that depends on it, and the inbox path declines an
  in-flight run before asking at all. The guard is right either way, but a change to it is only
  observable through `/schedule run` and the inbox — not through a normal due fire.
- **Three stages cannot tell a refusal from a run.** `pmctl`, `adminCommands` and the inner
  branches of `/mcp` answer only "handled", so a scheduled `/pmctl rm …` that stops at the admin
  gate, a `/truste …` refused in a non-admin room, or an `/mcp` usage line still consumes one of
  its `times`, while the identical shape in `groupEnable` or `slashCommands` no longer does.
  Splitting them means changing what the controller and the pure module return (`CommandVerdict`
  through every verb of `PmctlController`, a `refused` bit on `AdminCommandResult`, and the ten
  or so `return true` sites inside `handleMcpCommand`); the verdict itself is already in place for
  them to report into.
