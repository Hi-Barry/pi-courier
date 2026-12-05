---
name: scheduler
description: Create and manage scheduled tasks for the current chat room with the schedule_task tool. Use when a user asks for something to run at a certain time, again and again, or on a weekday/hourly rhythm ("every 5 min", "next sunday 10am", "each morning before standup").
---

# Scheduled tasks (pi-courier #401)

A scheduled task is a stored prompt plus a time rule, owned by **this room**. When it
fires, the bridge injects that prompt into **this room's own session**, so the agent
runs it with the conversation still behind it, and the agent's normal replies are what
the room sees. There is no separate worker and no shell on a timer: the payload is a
prompt, and it inherits this room's path guard.

The tool is registered with `direct` exposure: it is already in your tool list, so call it
directly. Do not spend a turn on `tool_search("schedule task")` looking for it.

**Not a task.** "Serve this inbox and keep watching until I say stop" has no time rule
that expresses it — that is a role, not a schedule. Ask for a session that keeps running
instead of scheduling one.

## What is a schedule, and what is not

| the user says | do this |
| --- | --- |
| "run X every 5 min", "each 2 hours", "daily at 9", "next sunday 10am", "on the 1st at midnight" | `schedule_task` with `action: "add"` |
| "run X in 30 minutes" once, and they will read the answer here | `/remind 30m <text>` is enough **only** for a plain ping; if real work has to happen, it is a task with `recurring: false` |
| "run X now", "run X and tell me when done" | just do it; a task is for a rule they stated |
| "every now and then", "from time to time" | ask what they mean. Never invent a cadence |

**Scheduling is not running.** When the user states a rule, create the task and stop
there — do not execute the command now as well. The first fire is the run they asked
for, and doing the work twice confuses the room about which answer is the scheduled
one. Run it immediately only when they said "now" beside the rule ("start now and
then every hour"), and say so when you do.

## The rule you send

Exactly **one** rule shape per task: `every`, `cron`, `at`, or the calendar fields
(`minute` `hour` `weekday` `day` `month`, and `year` to pin an exact date). Two shapes at
once is a refusal, not a precedence. Times are the **bridge's local timezone**: there is
no timezone field, so "09:00" means 09:00 where the bridge runs.

Convert their words, do not guess at them:

| they say | you send |
| --- | --- |
| every 5 min / each half hour | `every: "5m"` / `every: "30m"` |
| every 2 hours, every 3 days | `every: "2h"`, `every: "3d"` |
| every day at 09:00 | `hour: 9` (minute defaults to 0) |
| weekdays at 09:00 | `cron: "0 9 * * 1-5"` |
| Mondays at 08:30 | `cron: "30 8 * * 1"` or `weekday: 1, hour: 8, minute: 30` |
| the 1st of every month, midnight | `cron: "0 0 1 * *"` or `day: 1` |
| every 15 minutes between 09:00 and 17:00 on workdays | `cron: "*/15 9-17 * * 1-5"` |
| tomorrow 10:00 | `at: "<ISO date>T10:00"` (compute tomorrow from today's date) |
| 2027-03-01 07:00, once | `year: 2027, month: 3, day: 1, hour: 7` |
| "every 10 seconds" | refuse: 1 minute is the floor, and say so |

Three traps worth knowing:

- `day` **and** `weekday` together is a **union**, not an intersection, because that is
  what cron does. "The 1st and every Monday" is one rule; "the first Monday" is
  `cron: "0 0 1-7 * 1"` **plus** a check, so say what you built and let the user confirm.
- A run happens in a future that may look nothing like today. Write `command`
  self-contained: name the file, the branch, the question — not "the thing we discussed".
- `times` counts fires (`0` is unlimited, 1-999 otherwise); `recurring: false` is exactly
  `times: 1`. A finished task stays in the list marked done, which is what answers "why
  did it stop?"

## Behaviour to describe honestly

- **Missed fires are skipped, never run late.** If the bridge was down at 09:00, the run
  does not happen at 11:00; the room gets one line saying how many were skipped.
- **No overlap for agent turns.** While a task's previous run is still going, its next fire is
  skipped with one notice line. A slow task cannot pile up on its room. A fire the bridge
  answers itself (a `!` command, `/pmctl …`) has no agent turn and can overlap its next
  occurrence.
- Each fire posts a short `⏰` notice first unless the task is `silent`
  (`/schedule silent <n>`), and the agent's replies after it are the progress feed.
- A task can never outrank the person who created it: the fire is injected as them.
- 20 tasks per room, one minute minimum interval.
- Removing the room's project removes its tasks.

## Managing them

Ask for it in words, or the user can type it: `/schedule list`, `/schedule show <n|id>`,
`/schedule rm <n>`, `/schedule on|off <n>`, `/schedule silent <n>`, `/schedule run <n>`
(`run` fires once now and leaves the schedule alone). Same rows, same numbers, from the
tool: `action: "list" | "show" | "remove" | "enable" | "disable" | "silent" | "run"` with
`id` or the 1-based `index` from this room's list.

`channel` is honoured **only** from the admin room: one room never schedules into another.

## Always report

After `action: "add"`, tell the user the task id, the rule as stored, and the next run
time from the tool's result. If it failed, quote the reason it gave — the bridge refuses
ambiguous rules on purpose, and the fix is a clearer question, not another spelling.
