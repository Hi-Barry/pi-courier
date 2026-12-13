/**
 * English message table (issue #83). Key-aligned to the zh baseline table by
 * the compiler: Record<MessageKey, string> rejects both missing and extra
 * keys at typecheck time — the two tables can never drift.
 */
import type { MessageKey } from "./zh.js";

const en: Record<MessageKey, string> = {
  // ── common ────────────────────────────────────────────────────────────
  "common.cancel": "cancel",
  "common.on": "on",
  "common.off": "off",
  "common.enabled": "enabled",
  "common.disabled": "disabled",
  "common.yes": "yes",
  "common.no": "no",
  "common.truncated": "…(truncated)",
  "common.noOutput": "(no output)",
  "common.exitCode": "exit code: {code}",
  "common.unknown": "unknown",
  "common.listSep": ", ",

  // ── cmd ───────────────────────────────────────────────────────────────
  "cmd.new.ok": "✅ New session started",
  "cmd.new.cancelled": "⚠️ New session cancelled by an extension",
  "cmd.recap.generating": "⏳ Generating the handoff card…",
  "cmd.recap.busy": "⏳ A task is still running — finish it (or /stop) before asking for a handoff card.",
  "cmd.recap.empty": "🤷 Nothing to summarize yet in this session (try after a couple of exchanges).",
  "recap.prompt": "Summarize this session in at most 5 bullets: the goal, what was completed, and what remains. Keep it under 200 words, bullets only, no pleasantries.",
  "recap.card.plain": "📋 Handoff card · {title}",
  "recap.card.titled": "📋 {project} handoff card · {title}",
  "recap.card.context": "📜 Context used: {context}",
  "recap.cc.prefix": "📋 {project} handoff card (project log)",
  // ── bridge admin command replies (admin-commands.ts; previously hardcoded
  //    English — the en strings keep the pre-i18n wording byte-identical) ──
"auth.enable.allAdminOnly": "❌ all mode is admin-only (a trusted user may set trusted-only, mentions or mentions-trusted)",
  "cmd.enable.usage": "Usage: /enable <chatId> <all|mentions|mentions-trusted|trusted-only>",
  "cmd.enable.ok": "✅ Channel {chatId} enabled (mode: {mode})",
  "cmd.enable.notify": "Channel {chatId} enabled ({mode})",
  "cmd.disable.usage": "Usage: /disable <chatId>",
  "cmd.disable.ok": "❌ Channel {chatId} disabled",
  "cmd.disable.notify": "Channel {chatId} disabled",
  "cmd.channels.empty": "No channels configured",
  "cmd.trusted.list": "Trusted users ({count}):\n{users}",
  "cmd.trusted.none": "None",
  "cmd.toggletools.ok": "🔧 Global tool calls {state} in remote messages",
  "cmd.toggletools.hidden": "hidden",
  "cmd.toggletools.shown": "shown",
"cmd.togglefooter.ok": "📝 Status footer {state} in replies",
  "cmd.togglefooter.hidden": "hidden",
  "cmd.togglefooter.shown": "shown",
  "cmd.togglemention.ok": "📣 Mentioning the asker at the top of final answers: {state}",
  "cmd.togglemention.on": "on",
  "cmd.togglemention.off": "off",
  "cmd.toggletags.ok": "🏷 Tagging people the answer names: {state}",
  "cmd.toggletags.on": "on",
  "cmd.toggletags.off": "off",
  "cmd.togglereads.ok": "👁 Read receipts: {state}",
  "cmd.togglereads.on": "on — senders see their message as read",
  "cmd.togglereads.off": "off — the bridge never marks anything read",
  "cmd.toggletools.usage": "Usage: /toggletools [on|off|status] (no argument = toggle)",
  "cmd.toggletools.status": "🔧 Global tool flow: {state} ({reason}); grouping: {grouping}",
  "cmd.toggletools.reason.default": "default shown",
  "cmd.toggletools.reason.globalHide": "global hide switch",
  "cmd.toggletools.grouping.card": "timeline card",
  "cmd.toggletools.grouping.stream": "per-turn messages",
  "cmd.toggletools.grouping.configOff": "config off",
  "cmd.toggletools.grouping.noSeam": "edit seam missing",
  "cmd.revoke.usage": "Usage: /revoke <userId> or /revoke <transport:userId>",
  "cmd.revoke.ok": "🔓 Revoked trust for {userId}",
  "cmd.revoke.notify": "Revoked: {userId}",
  "cmd.revoke.notFound": "❌ User {userId} not found in trusted users",
  "cmd.generic.error": "❌ Command failed: {message}",
  "cmd.bash.error": "❌ bash failed: {message}",
  "cmd.bash.notWritten": "(output not written to context)",
  "cmd.bash.excludedNote": "(output not written to context)",
  "cmd.bash.aborted": "⏹ Aborted: {command}{suffix}",
  "cmd.bash.timeout": "⏹ bash timed out after {minutes} min: {command}\nFor longer-running commands, raise bashTimeoutMinutes in the config and restart.",
  "cmd.bash.winPathHint": "💡 Backslashes in Windows paths are treated as escapes by bash. Use the POSIX form (e.g. /d/share/Projects) or quote the whole path (e.g. 'd:\\share\\Projects').",
  "cmd.queue.warning": "⚠️ {count} queued message(s) will take effect on the next turn:\n{lines}",
  "cmd.rpc.defaultName": "default",
  "cmd.reloadAll.restarted": "✅ Restarted {count} idle process(es): {names}",
  "cmd.reloadAll.none": "💤 No idle processes needed a restart",
  "cmd.reloadAll.skippedBusy": "⚠️ Skipped {count} busy process(es): {names} (run /reload all once they finish)",
  "cmd.reloadAll.unreachable": "⏭️ Not started / unreachable (they will pick up new config on their next start): {names}",
  "cmd.queue.localEmptyUpstreamHas":
    "📋 The local mirror is empty, but upstream still reports {count} pending message(s) (actual execution wins).",
  "cmd.queue.empty": "📋 Queue is empty: no queued steering / followUp messages.",
  "cmd.queue.header": "📋 Current message queue:",
  "cmd.queue.steering": "steering ({count} message(s), injected into the current run):",
  "cmd.queue.followUp": "followUp ({count} message(s), executed on later turns):",
  "cmd.queue.mismatch":
    "ℹ️ Upstream reports {upstream} pending message(s) (local mirror: {mirror}); actual execution wins.",
  "cmd.sessions.emptyDir": "session directory is empty",
  "cmd.sessions.noDir": "session directory not found",
  "cmd.sessions.empty": "📭 {reason}: {dir}",
  "cmd.sessions.list": "📚 Sessions (most recently modified first):\n{lines}\n\nUse /switch <number> to switch.",
  "cmd.compact.generating": "⏳ Compacting context — large sessions can take minutes…",
  "cmd.compact.ok": "✅ Compacted",
  "cmd.compact.tokens": "  tokens: {before} → after compaction (see summary)",
  "cmd.compact.summary": "\nSummary: {summary}",
  "cmd.compact.okSimple": "✅ Compacted",
  "cmd.compact.alreadyCompacted": "ℹ️ Session was just compacted — nothing to do",
  "cmd.compact.interrupted": "⏹ Compaction did not finish (superseded, process restart, or wait timeout) — try /compact again",
  "cmd.stop.ok": "🛑 All tasks stopped. Awaiting your next instruction.",
  "cmd.remind.unavailable": "❌ Reminders are unavailable (the state directory is not usable).",
  "cmd.remind.usage": "Usage: /remind <time> <text> — time formats: 30m / 2h / 1d, HH:MM (rolls to tomorrow if past), ISO (e.g. 2026-10-09T09:00). Example: /remind 30m brew tea",
  "cmd.remind.invalidTime": "❌ Can't read the time \"{input}\". Supported: 30m / 2h / 1d, HH:MM, ISO (e.g. 2026-10-09T09:00).",
  "cmd.remind.ok": "⏰ Reminder set: {when} — {text}",
  "cmd.remind.list.empty": "💤 No active reminders in this room. Set one with /remind <time> <text>.",
  "cmd.remind.list.header": "⏰ Reminders in this room:\n{lines}",
  "cmd.remind.list.item": "{n}. {when} — {text} ({user})",
  "cmd.remind.rm.usage": "Usage: /remind rm <n> (see /remind list)",
  "cmd.remind.rm.ok": "✅ Reminder cancelled: {text}",
  "cmd.remind.rm.notFound": "❌ No such number — check /remind list first.",
  "cmd.remind.limit": "⚠️ This room hit the {max} active-reminder cap; clean up with /remind rm first.",
  "remind.due": "⏰ Reminder for @{user}: {text}",
  "remind.late": "(late by {minutes} min)",
  "remind.dropped": "⚠️ {count} more overdue reminder(s) were silently dropped.",
  // ── scheduled tasks (spec #401: cron scheduler) ───────────────────────
  "schedule.fired": "⏰ schedule {id} · {name} · {rule} · run {run}{of}",
  "schedule.overlap": "⏰ {id} · {name}: the previous run is still going — this fire was skipped (no overlap)",
  "schedule.skippedOffline": "⚠️ {name}: skipped {count} fire(s) while the bridge was down (no back-fill) · next {next}",
  "schedule.finished": "✅ schedule {id} · {name}: finished after {runs} run(s), it will not fire again",
  "schedule.failed": "⚠️ schedule {id} · {name} could not start: {error}",
  "schedule.lastError.notInjected": "this room's pipeline refused the fire — its creator is not authorized here",
  "schedule.lastError.wedged": "the send to pi never came back — this fire was written off (no run charged), the next occurrence stands",
  "schedule.lastError.sendFailed": "the send to pi failed (stage {stage}) — the room got the failure notice, the agent never received the command",
  "schedule.lastError.stageRefused": "pipeline stage {stage} took the fire before the agent saw it — nothing ran",
  "schedule.lastError.commandRefused": "the command was refused before it ran (stage {stage}) — the room got a refusal or a usage line, nothing happened",
  "schedule.tool.added": "✅ scheduled {id} · {name} · {rule} · runs {times} · next {next}",
  "schedule.tool.unlimited": "unlimited",
  "schedule.tool.limit": "❌ this room already has {max} scheduled tasks — remove one first.",
  "schedule.tool.rejected": "❌ {error}",
  "schedule.tool.needCommand": "❌ adding a task needs a command (the prompt injected into this room's session).",
  "schedule.tool.needTarget": "❌ give the task id, or its number in this room's list.",
  "schedule.tool.notFound": "❌ no such scheduled task in this room.",
  "schedule.tool.listEmpty": "🤷 no scheduled tasks in this room.",
  "schedule.tool.removed": "🗑 removed scheduled task {id} · {name}",
  "schedule.tool.enabled": "▶️ enabled scheduled task {id} · {name}",
  "schedule.tool.disabled": "⏸ disabled scheduled task {id} · {name}",
  "schedule.tool.silent": "🔕 silent mode updated for {id} · {name}",
    "schedule.tool.running": "▶️ running {id} · {name} now (the schedule is untouched)",
    "schedule.tool.runDeclined": "{id} · {name} did not start: its previous run is still going, or this room refused it",
  "schedule.tool.noRoom": "❌ this session is not bound to a room the scheduler knows (instance {instance}) — ask from a chat room.",
  "schedule.tool.noRequester": "❌ the scheduler cannot tell whose name to file this task under — ask in the room that should run it.",
  "schedule.tool.guestBlocked": "❌ Scheduled tasks need trusted-user permission — a recurring run is a scheduled send into this room.",
  "schedule.tool.channelDenied": "❌ only the admin room may schedule for another room.",
  "schedule.tool.done": "done",
  "schedule.tool.active": "active",
  "schedule.tool.paused": "disabled",
  "schedule.tool.silentTag": "silent",
  "schedule.tool.next": "next",
  "schedule.tool.last": "last",
  "schedule.tool.lastError": "last error",
  "schedule.tool.rule": "rule",
  "schedule.tool.command": "command",
  "schedule.tool.runs": "runs",
  "schedule.tool.state": "state",
  "cmd.schedule.unavailable": "❌ Scheduled tasks are not wired up (state directory unavailable).",
  "cmd.schedule.usage":
    "Usage: /schedule list | show <n|id> | rm <n> | on|off <n> | silent <n> | run <n>\n" +
    "To create one, just ask pi (e.g. \"summarise the CI failures every weekday at 09:00\").",
  "cmd.schedule.list.header": "⏰ This room's scheduled tasks:\n{lines}",
  "cmd.schedule.list.empty": "💤 No scheduled tasks in this room. Just tell me what rhythm you want.",
  "cmd.schedule.list.item":
    "{n}. {id} {name} — {rule} · {state} · runs {runs}{of}{next}{quiet}",
  "cmd.schedule.notFound": "❌ No such number or id — run /schedule list first.",
  "cmd.schedule.purged": "🗑 removed {count} scheduled task(s).",
  "cmd.schedule.silentOk": "🔕 {id} · {name}: {value}",
  "cmd.schedule.silentOn": "silent (no notice on fire, replies still post)",
  "cmd.schedule.silentOff": "not silent anymore",
  "cmd.schedule.enabledOk": "▶️ enabled {id} · {name}",
  "cmd.schedule.disabledOk": "⏸ disabled {id} · {name}",
  "cmd.schedule.runOk": "▶️ running {id} · {name} now (the schedule is untouched)",
  "cmd.schedule.runDeclined": "⚠️ {id} · {name} did not start: the clock refused this fire (no run was charged)",
  "cmd.schedule.runOverlap": "⏳ {id} · {name} is already running — the previous run has not finished (no run was charged)",
  "cmd.schedule.runFiring": "⏳ {id} · {name} did not start — its own fire is still being injected (the recursion guard, no run was charged)",
  "cmd.schedule.stateChanged": "✅ {id} · {name}: state updated",
  "cmd.stop.cleared": "🛑 Stopped, and cleared {count} queued message(s):\n{lines}",
  "cmd.interrupt.cleared": "🧹 Cleared {count} queued message(s) (they won't run):\n{lines}",
  "cmd.queue.clearUnsupported": "⚠️ The upstream pi is too old (<0.84.4) to clear queues; they are kept:",
  "queue.lost.notice": "⚠️ Subprocess restarted — {count} queued message(s) never ran:\n{lines}",
  "queue.lost.service.notice": "⚠️ Service restarted — {count} queued message(s) never ran:\n{lines}",
  "inbox.confirm.prompt": "📬 {count} message(s) arrived while the bridge was offline:\n{lines}\nReply \"execute\" to run them in order, or \"ignore\" to discard (valid for {minutes} minutes; silence counts as ignore).\nOr just tap the reactions below: ✅ execute / ❌ ignore.",
  "inbox.auto.notice": "📬 {count} message(s) arrived while offline — running them in order:\n{lines}",
  "inbox.entry.line": "- @{user}: {preview}",
  "inbox.more": "…and {count} more (included in the total, not listed individually)",
  "inbox.ignored": "🗑️ Discarded {count} offline backlog message(s).",
  "cmd.queue.enqueued": "📥 Queued: won't interrupt the current task; it runs automatically once idle.",
  "cmd.interrupt.usage": "Usage: /interrupt <new instruction> — interrupt the current task and send the new one at once.",
  "cmd.interrupt.idle": "▶️ Nothing is running; the new instruction was sent directly.",
  "cmd.interrupt.done": "🛑 Interrupted; the new instruction has been sent.",
  "cmd.last.none": "💤 Nothing to repeat (no assistant output in this session yet).",
  "cmd.cyclemodel.none": "❌ No models to cycle (was the model list not restricted at startup?). Use /model <provider/id> to set one directly.",
  "cmd.cyclemodel.ok": "✅ Model switched: {model} (thinking: {thinking})",
  "cmd.cyclethinking.none": "❌ No thinking level to cycle.",
  "cmd.cyclethinking.ok": "✅ Thinking level rotated to: {level}",
  "cmd.autocompact.usage":
    "Auto-compaction: {state}\nUsage: /autocompact on|off (instance-wide: written to pi's global settings — toggling it in one project room affects all of them)",
  "cmd.autocompact.ok": "✅ Auto-compaction {state} (instance-wide).",
  "cmd.autoretry.usage":
    "Usage: /autoretry on|off\n(upstream exposes no status query; instance-wide: written to pi's global settings — toggling it in one project room affects all of them)",
  "cmd.autoretry.ok": "✅ Auto-retry {state} (instance-wide).",
  "cmd.switch.streaming": "⚠️ A task is streaming; run /stop before switching sessions.",
  "cmd.switch.usage": "Usage: /switch <number> — switch to a session listed by /sessions.",
  "cmd.switch.outOfRange": "❌ Number out of range: {index} (use /sessions to see the current list).",
  "cmd.switch.cancelled": "⚠️ Session switch cancelled by an extension",
  "cmd.switch.ok": "✅ Session switched: {file}",
  "cmd.attach.ok":
    "🔗 Session mirror enabled (this room ↔ TUI, two-way sync).\n" +
    "Run this command in a terminal to attach to the same session:\n" +
    "`{command}`\n\n" +
    "• Messages sent/received in the TUI are forwarded to this room in real time;\n" +
    "• When you come back and message this room, the context is carried over automatically (auto-relay while idle);\n" +
    "• Session directory: {dir}\n" +
    "• Use /detach to stop mirroring.",
  "cmd.attach.noSession": "💤 No session file yet (send a message to start a session), then run /attach again.",
  "cmd.attach.unavailable": "❌ Session mirroring is unavailable in this deployment.",
  "cmd.detach.ok": "✅ Session mirror stopped. TUI messages are no longer forwarded to this room.",
  "cmd.detach.notActive": "💤 No active session mirror.",
  "cmd.reload.allUnavailable": "❌ /reload all unavailable (multi-process enumeration is not enabled in this deployment).",
  "cmd.reload.allInProgress": "🔄 Restarting every pi process one by one (idle ones only, busy ones skipped)…",
  "cmd.reload.inProgress": "🔄 Restarting the pi process (extensions/skills/config will reload)…",
  "cmd.reload.ok": "✅ pi restarted, model: {model}",
  "cmd.reload.failed": "❌ Restart failed: {message}",
  "cmd.model.none": "No models available (no provider configured?)",
  "cmd.model.currentMarker": " ← current",
  "cmd.model.list": "Available models:\n{list}\n\nUsage: /model <provider/model-id>",
  "cmd.model.notFound": "❌ Model \"{id}\" not found. Use /models to see the available list.",
  "cmd.model.ok": "✅ Model switched: {model}",
  "cmd.thinking.usage":
    "Current thinking level: {level}\nAvailable levels: off, minimal, low, medium, high, xhigh, max\nUsage: /thinking <level>",
  "cmd.thinking.ok": "✅ Thinking level set to: {level}",
  "cmd.session.sessionId": "📊 Session: {id}",
  "cmd.session.messages": "messages: {count}",
  "cmd.session.tokens": "tokens: {count}",
  "cmd.session.cost": "cost: {cost}",
  "cmd.status.ok": "⚙️ Model: {model}\nStreaming: {streaming}",
  "cmd.name.usage": "Usage: /name <session name>",
  "cmd.name.ok": "✅ Session named: {name}",
  "cmd.export.ok": "✅ Exported: {path}",
  "cmd.bash.usage": "Usage: /bash <shell command> — run in pi's working directory and write to context",
  "cmd.bashstop.none": "💤 No bash commands running.",
  "cmd.bashstop.running": "(running for {elapsed})",
  "cmd.bashstop.ok": "⏹ Abort requested for {count} running command(s):\n{lines}\nCaptured output of each will follow as separate replies.",
  "cmd.skills.header": "📚 Installed skills:\n{lines}",
  "cmd.skills.group": "{label}:\n{lines}",
  "cmd.skills.group.user": "User-level",
  "cmd.skills.group.project": "Project-level",
  "cmd.skills.group.other": "Other",
  "cmd.skills.empty":
    "💤 No skills installed yet. Drop skills into these directories:\n" +
    "• User-level: ~/.agents/skills/ or ~/.pi/agent/skills/\n" +
    "• Project-level: <workdir>/.agents/skills/ or <workdir>/.pi/skills/",
  // ── /mcp command family (spec #246: MCP server management, command-map.ts)
  // Reply-safety rule: --env/--header values never reach a reply (redacted in
  // the command layer); these templates only take server names and
  // pre-formatted diagnostics.
  "cmd.mcp.unavailable":
    "❌ MCP management unavailable ({detail}).\nThe local pi may be missing or too old: the mcp subcommand requires pi ≥ 1.0.",
  "cmd.mcp.unwired": "❌ MCP management is not enabled in this deployment.",
  "cmd.mcp.forbidden": "❌ /mcp is admin-only (in multi-project mode, management room only).",
  "cmd.mcp.usage":
    "Usage:\n" +
    "• /mcp — show MCP server status\n" +
    "• /mcp add <name> (--url <address> | -- <command> [args...])\n" +
    "• /mcp remove <name>\n" +
    "• /mcp login <name> [--timeout seconds]\n" +
    "• /mcp logout <name>\n" +
    "• /mcp help — details",
  "cmd.mcp.help":
    "**MCP server management** (executed via the pi mcp subcommand):\n" +
    "\n" +
    "• `/mcp` or `/mcp list` — server status card (connection/tools/scope; needs-auth servers include a login hint)\n" +
    "• `/mcp add <name> --url <address>` — add a remote server\n" +
    "• `/mcp add <name> -- <command> [args...]` — add a local server (everything after `--` is passed through verbatim)\n" +
    "  Optional: `--env K=V`, `--header K=V` (repeatable), `--cwd <dir>`, `--description <text>`, `--exposure <mode>`\n" +
    "  ⚠️ `--env`/`--header` values are never echoed to the chat and never reach the audit log\n" +
    "• `/mcp remove <name>` — remove a server\n" +
    "• `/mcp login <name> [--timeout seconds]` — authorize a login (default 300s, cap 600s; the link is posted to this room)\n" +
    "• `/mcp logout <name>` — log out a server\n" +
    "\n" +
    "Semantics: **logins take effect immediately** (running sessions pick them up on the next turn — no /reload needed);\n" +
    "**adds/removals need /reload** (use /reload all for multiple projects).",
  "cmd.mcp.list.checking": "⏳ Checking MCP server status…",
  "cmd.mcp.list.failed": "❌ Failed to fetch MCP server status: {message}",
  "cmd.mcp.add.usage":
    "Usage: /mcp add <name> (--url <address> | -- <command> [args...])\n" +
    "Examples: /mcp add docs --url https://mcp.example.com/mcp\n" +
    "          /mcp add fs -- npx -y @modelcontextprotocol/server-filesystem /tmp\n" +
    "Optional: --env K=V, --header K=V (both repeatable), --cwd <dir>, --description <text>, --exposure <mode>",
  "cmd.mcp.add.localUnsupported": "❌ The --local scope is not supported yet: remove the option and retry.",
  "cmd.mcp.add.ok":
    "✅ MCP server \"{name}\" added.\nSend /reload to apply (use /reload all for multiple projects); check status with /mcp list.",
  "cmd.mcp.add.failed": "❌ Failed to add the MCP server: {message}",
  "cmd.mcp.remove.usage": "Usage: /mcp remove <name> (see /mcp list for names)",
  "cmd.mcp.remove.ok": "✅ MCP server \"{name}\" removed.\nSend /reload to apply (use /reload all for multiple projects).",
  "cmd.mcp.remove.failed": "❌ Failed to remove the MCP server: {message}",
  "cmd.mcp.login.usage": "Usage: /mcp login <name> [--timeout seconds] (default 300s, cap 600s)",
  "cmd.mcp.login.started": "🔑 Starting the login for MCP server \"{server}\"… the authorization link will follow in this room.",
  "cmd.mcp.login.busy": "⚠️ A login is already in progress: \"{server}\". Wait for it to finish or time out before starting another.",
  "cmd.mcp.login.authUrl":
    "🌐 Open the link below in a browser to authorize MCP server \"{server}\":\n" +
    "{url}\n\n" +
    "⚠️ The redirect may point at 127.0.0.1: if pi runs on a remote machine (SSH scenario), set up port forwarding first (e.g. `ssh -L <port>:127.0.0.1:<port> <host>`) before opening the link.\n" +
    "A receipt arrives automatically once authorization completes; logins take effect immediately — no /reload needed.",
  "cmd.mcp.login.done": "✅ MCP server \"{server}\" signed in. Takes effect immediately: running sessions pick it up on the next turn — no /reload needed.",
  "cmd.mcp.login.already": "ℹ️ MCP server \"{server}\" is already signed in — nothing to do.",
  "cmd.mcp.login.failed": "❌ MCP server \"{server}\" sign-in failed{codeSuffix}: {message}",
  "cmd.mcp.login.failedCode": " (exit code {code})",
  "cmd.mcp.login.expired": "⌛ MCP server \"{server}\" sign-in timed out ({timeoutSec}s). Retry with /mcp login {server} once the network is reachable.",
  "cmd.mcp.logout.usage": "Usage: /mcp logout <name> (see /mcp list for names)",
  "cmd.mcp.logout.ok": "✅ MCP server \"{server}\" signed out. Send /mcp login {server} when re-authorization is needed.",
  "cmd.mcp.logout.failed": "❌ Failed to sign out the MCP server: {message}",
  // Tokenizer errors (reach the chat via the add/remove/logout usage receipts).
  "cmd.mcp.tokenize.unclosedSingle": "A single quote is not closed",
  "cmd.mcp.tokenize.unclosedDouble": "A double quote is not closed",
  "cmd.mcp.tokenize.danglingBackslash": "A backslash has no following character",
  // Status card (/mcp list → formatMcpStatusCard): all via t(), zh is the key-set baseline.
  "cmd.mcp.card.empty":
    "No MCP servers configured yet.\n" +
    "Add a remote server: /mcp add <name> --url <address>\n" +
    "Add a local server: /mcp add <name> -- <command> [args...]\n" +
    "Send /reload afterwards to apply (use /reload all for multiple projects).",
  "cmd.mcp.card.header": "MCP servers ({count}):",
  "cmd.mcp.card.server": "• {name} — {state} | {exposure} | {scope}",
  "cmd.mcp.card.transport": "  transport: {transport}",
  "cmd.mcp.card.needsAuth": "  sign-in required: send /mcp login {server} to get an authorization link",
  "cmd.mcp.card.tools": "  tools ({count}): {tools}{more}",
  "cmd.mcp.card.toolsMore": " …and {count} more",
  "cmd.mcp.card.resources": "  resources: {count}, URI templates: {templates}",
  "cmd.mcp.card.serverError": "  ⚠ {error}",
  "cmd.mcp.card.errorsHeader": "Config errors:",
  "cmd.mcp.card.errorLine": "• {message}",
  "cmd.mcp.card.note": "Note: {note}",
  // Localized state words for pi list --json; unknown states pass through in code, not here.
  "cmd.mcp.state.connected": "connected",
  "cmd.mcp.state.needsAuth": "needs auth",
  "cmd.mcp.state.disabled": "disabled",
  "cmd.mcp.state.connecting": "connecting",
  "cmd.mcp.state.unknown": "unknown",
  // Execution-seam diagnostic prefixes (mcp-cli / mcp-login-flow feed {message}/{detail}).
  "cmd.mcp.detail.spawnFailed": "Failed to start the pi CLI: {message}",
  "cmd.mcp.detail.unknownSubcommand": "pi does not know this mcp subcommand: {detail}",
  "cmd.mcp.detail.cliLocate": "Cannot locate the pi CLI: {message}",
  "cmd.mcp.login.seamError": "The login execution seam threw: {message}",
  "cmd.mcp.login.noSuccessMark": "pi exited without printing a sign-in success marker",
  "cmd.mcp.login.exitCode": "pi mcp login exited with code {code}",
  // Fallback diagnostics for short commands with no stderr tail: kept in the
  // dual tables so an English deployment never mixes languages (review cleanup).
  "cmd.mcp.detail.timeout": "{label} timed out after {seconds}s and was terminated",
  "cmd.mcp.detail.listUnparsable": "pi mcp list returned no parsable JSON",
  "cmd.mcp.detail.listUnparsableDetail": "pi mcp list returned no parsable JSON: {detail}",
  "cmd.mcp.detail.exitCode": "pi mcp {sub} exited with code {code}",
  "cmd.mcp.detail.exitCodeUnknown": "pi mcp {sub} exited with an unknown code",
  // Downgrade hint for a mutating command that exited 0 with no confirmation shape
  // (an older pi treated the command as a prompt).
  "cmd.mcp.add.unverified":
    "⚠️ pi's output lacks the expected add confirmation: an older pi (<1.0) may have treated this command as a plain prompt and done nothing. Verify with /mcp list; upgrade pi to ≥ 1.0 if it is outdated.",
  "cmd.mcp.remove.unverified":
    "⚠️ pi's output lacks the expected removal confirmation: an older pi (<1.0) may have treated this command as a plain prompt and done nothing. Verify with /mcp list; upgrade pi to ≥ 1.0 if it is outdated.",
  "cmd.mcp.logout.unverified":
    "⚠️ pi's output lacks the expected sign-out confirmation: an older pi (<1.0) may have treated this command as a plain prompt and done nothing. Send /mcp login {server} again — an \"already signed in\" reply means the credentials are still there; upgrade pi to ≥ 1.0 if it is outdated.",
  "cmd.help.group.pi":
    "**Pi-native commands** (same as the pi TUI, executed over RPC):\n" +
    "\n" +
    "【Session & context】\n" +
    "• `/new` — new session (alias `/clear`)\n" +
    "• `/compact [note]` — compact the context\n" +
    "• `/name <name>` — name the session\n" +
    "• `/session` — session stats and cost\n" +
    "• `/export [path]` — export the session as HTML\n" +
    "\n" +
    "【Models & thinking】\n" +
    "• `/model` / `/model <provider/id>` — view / switch model\n" +
    "• `/thinking [level]` — view / set the thinking level\n" +
    "\n" +
    "【Lifecycle】\n" +
    "• `/reload` — restart the pi process (after installing extensions / changing config); `/reload all` — restart every process of this instance (idle ones only, busy skipped)",
  "cmd.help.group.bridge":
    "**Bridge-only commands** (not in the pi TUI; implemented by this project):\n" +
    "(Element Web swallows `/help` in its composer — type `/commands` if `/help` never arrives.)\n" +
    "\n" +
    "【Session navigation & recap】\n" +
    "• `/sessions` — list recent sessions (by modification time)\n" +
    "• `/switch <number>` — switch to a session from /sessions (run /stop first while streaming)\n" +
    "• `/last` — repeat the agent's latest reply\n" +
    "• `/recap` — generate a handoff card for this session (a summary for the session that takes over)\n" +
    "\n" +
    "【Skills】\n" +
    "• `/skills` — list installed skills (grouped by user/project level; each line is the invocation form)\n" +
    "\n" +
    "【Models & thinking (enhanced)】\n" +
    "• `/models` — list available models\n" +
    "• `/cyclemodel` / `/cyclethinking` — rotate to the next model / thinking level\n" +
    "• `/autocompact on|off` — auto-compaction toggle (instance-wide: written to pi's global settings; toggling in one project room affects all)\n" +
    "• `/autoretry on|off` — auto-retry toggle (instance-wide, same as above)\n" +
    "\n" +
    "【Run control】\n" +
    "• `/status` — current model and state\n" +
    "• `/stop` — stop all tasks immediately (≈ TUI Esc; alias `/abort`)\n" +
    "• `/interrupt <new instruction>` — interrupt the current task and send the new one (single message)\n" +
    "• `/queue [text]` — no args: view the queue; with text: queue without interrupting (≈ Alt+Enter)\n" +
    "• `/update [check|force|cancel]` — self-update without interrupting tasks (check for a new version / force past the busy wait / cancel the wait; management room only)\n" +
    "\n" +
    "【Shell execution】\n" +
    "• `/bash <command>` — run a shell command (written to context)\n" +
    "• `! <command>` — quick shell execution (≈ TUI `!`; output written to context; a space is required after `!`)\n" +
    "• `!! <command>` — same, but output is NOT written to context (≈ TUI `!!`)\n" +
    "• `/bashstop` — list and abort running bash commands (shared by `!`/`!!`/`/bash`)\n" +
    "\n" +
    "【Timed reminders】\n" +
    "• `/remind <time> <text>` — a timed reminder (persisted before it runs, survives restarts; e.g. /remind 30m brew tea)\n" +
    "• `/remind list` / `/remind rm <n>` — view / cancel this room's reminders\n" +
    "• `/schedule list` — this room's scheduled tasks (each fire injects a prompt into this room's session); ask pi to create one\n" +
    "\n" +
    "【MCP servers】\n" +
    "• `/mcp` — show MCP server status (connection/tools/scope)\n" +
    "• `/mcp add <name> (--url <address> | -- <command> [args...])` — add a server (--env/--header values are never echoed)\n" +
    "• `/mcp remove <name>` — remove a server (send /reload after adds/removals; /reload all for multiple projects)\n" +
    "• `/mcp login <name> [--timeout seconds]` — authorize a login (link posted to this room; takes effect immediately, no /reload)\n" +
    "• `/mcp logout <name>` — sign out a server\n" +
    "• `/mcp help` — MCP command details\n" +
    "\n" +
    "【Session mirror】\n" +
    "• `/attach` — enable the TUI ↔ Matrix session mirror (replies with a command to run in a terminal for two-way sync)\n" +
    "• `/detach` — stop the session mirror",
  "cmd.help.passthrough":
    "**Passthrough**: `/skill:<name>`, prompt templates and extension commands run directly; plain text goes to the model. Use /skills to list installed skills.",

  // ── cmd.update (/update hot-update command family) ────────────────────
  "cmd.update.unavailable": "ℹ️ /update is not available in this deployment.",
  "cmd.update.notManagementRoom": "❌ /update can only be used in the management room.",
  "cmd.update.rootDenied":
    "❌ The bridge is running as root; /update refuses to proceed (npm script privilege risk). Use the stop-the-world update instead: pi-courier update.",
  "cmd.update.rejectedArgs":
    "❌ /update takes no version, URL or path arguments (single source: npm's latest tag). Valid: /update, /update check, /update force, /update cancel.",
  "cmd.update.check.upToDate": "✅ Already up to date (v{version}).",
  "cmd.update.check.hasNew": "🆕 New version available: v{from} → v{to}. Send /update to start (running tasks are not interrupted).",
  "cmd.update.check.failed": "❌ Version check failed: {message}",
  "cmd.update.check.installing": "⏳ Upgrade in progress: disk is already v{disk}, the running process is still v{running}; it restarts automatically when done.",
  "cmd.update.check.restartPending": "⏳ Code is updated to v{disk}, waiting for an idle window to restart (the running process is still v{running}).",
  "cmd.update.started": "🚀 Update started: v{from} → v{to} (tasks keep running during the upgrade; an idle restart follows).",
  "cmd.update.progress.step": "🔄 Upgrade in progress: step {index}/{total}…",
  "cmd.update.progress.done": "✅ Step {index}/{total} done.",
  "cmd.update.progress.retry": "⚠️ The previous attempt made no progress and was killed; retrying (attempt {attempt}/{max}, npm cache resumes)…",
  "cmd.update.busyWaiting": "⏳ {count} task(s) running; the update starts automatically once idle (cancelled after {minutes} min; queued messages keep flowing).",
  "cmd.update.unreachableNote": "({count} instance(s) not queryable right now — pi restart window; waiting for them too.)",
  "cmd.update.waitProgress": "⏳ Still waiting for the update: {count} task(s) running ({minutes} min elapsed).",
  "cmd.update.waitingUnreachableOnly":
    "⏳ Cannot confirm all instances idle right now ({count} instance(s) failed to query or are in a restart window); the update starts automatically once they are (cancelled after {minutes} min; queued messages keep flowing).",
  "cmd.update.restartWait": "🔄 New code is on disk; the service restarts automatically once all tasks are idle (cancelled after {minutes} min — pi-courier restart works manually anytime).",
  "cmd.update.restartProgress": "🔄 Waiting to restart: {count} task(s) running ({minutes} min elapsed).",
  "cmd.update.waitTimeout": "⏰ Gave up waiting for idle after {minutes} min — update cancelled. Retry with /update force once tasks finish.",
  "cmd.update.cancelled": "🛑 Update wait cancelled.",
  "cmd.update.noPending": "ℹ️ No update in progress.",
  "cmd.update.inProgress": "⏳ An update is already in progress (use /update cancel to cancel the wait).",
  "cmd.update.npmFailed": "❌ Upgrade failed: {message}\nThe old version keeps running; the bridge is unaffected.",
  "cmd.update.partialState": "⚠️ Note: the code on disk is already v{disk}, while the running process is still v{running}. Verify dependencies before restarting; do not restart blindly.",
  "cmd.update.installed": "📦 New code is on disk: v{from} → v{to} (this process still runs the old version).",
  "cmd.update.restarting": "🔄 All tasks idle — restarting the service to load the new version…",
  "cmd.update.restartFailed": "⚠️ Automatic restart failed ({message}): the new code is on disk — run pi-courier restart manually.",
  "cmd.update.manualRestart":
    "ℹ️ New code is on disk (v{from} → v{to}). This bridge is not managed by an active systemd unit (or no systemd) — run pi-courier restart manually to apply.",
  "cmd.update.manualRestartWindows":
    "ℹ️ New code is on disk (v{from} → v{to}) but the automatic restart did not run (the pi-courier scheduled task was not found or is disabled). Restart the pi-courier scheduled task manually, or reboot, to load the new version; the completion notice still arrives after the restart.",
  "cmd.update.manualRestartHint":
    "⚠️ New code is on disk (v{from} → v{to}) but tasks never went idle / the wait was cancelled. Run pi-courier restart when idle (the completion notice still arrives after the restart).",
  "cmd.update.done": "✅ Update complete: v{from} → v{to}.",
  "cmd.update.doneVersionMismatch": "⚠️ On-disk version (v{actual}) differs from the expected v{to} — the update may not have applied.",

  // ── router ────────────────────────────────────────────────────────────
  "common.unknownError": "unknown error",
  "router.turn.failed": "❌ Turn failed: {message}",
  "router.turn.empty": "⚠️ No answer this turn — context ran out or the model returned nothing. Send your message again.",
  "router.turn.empty.compacted": "⚠️ No answer this turn — the context filled up and was compacted. Send your message again, or /compact first.",
  "router.attach.inject": "The user sent attachment(s) (view them with the read tool):",
  "router.attach.inject.sourced": "Attachment(s) from {user} in room {room} (view them with the read tool):",
  "router.quote.prefix": "\"Quoted from @{user}'s earlier message: {excerpt}\"",
  "audit.degraded": "⚠️ Audit log unavailable — the service keeps running but sensitive actions leave no trace: {message}",

  // ── resilience (process resilience, spec #247) ────────────────────────
  "crash.notice": "💥 The bridge hit an uncaught error and will exit in order: {reason}",
  "resilience.diskSoft": "⚠️ Disk space is running low: {free}MB left (soft threshold {threshold}MB). Please clean up soon; the process exits automatically below the hard threshold of {hard}MB.",
  "resilience.diskRecovered": "✅ Disk space has recovered: {free}MB left (soft threshold {threshold}MB). Alert cleared.",
  "resilience.diskHardExit": "🚨 Disk space is below the hard threshold: {free}MB < {threshold}MB. The process will exit in order.",
  "resilience.heapAlert": "⚠️ Heap usage exceeded the limit: {percent}% (threshold {threshold}%). A memory leak is possible — please investigate.",
  "resilience.writeFailure": "⚠️ Disk write failure ({code}); {count} failure(s) aggregated (sources: {sources}). No repeat alert within 5 minutes.",
  "resilience.rpcRespawnGaveUp": "🚨 The pi process ({label}) crashed {count} times in a row — automatic respawn gave up. Investigate manually, then use /reload to recover.",
  "resilience.rpcLabelDefault": "default process",  "guest.denied": "🚫 This command requires trusted-user permission: {command}",
  "router.attach.saved": "📎 Attachment saved: {path} ({bytes})\nIt will be attached automatically with your next message.",
  "router.payload.unsupported":
    "🤷 Unsupported message type ({msgtype}) — ignored. You can send text, images and files directly.",
  "router.enable.usage": "Usage: /enable <all|mentions|mentions-trusted|trusted-only> (in this room)",
  "router.unknownRoom.notice":
    "🤝 This bot was invited to group {room}, which is not bound to any project — per the safe default it stays silent. Bind it as a project room to activate it (claim flow in progress, spec #299).",
  "pmctl.new.metaFailed": "\n⚠️ Failed to write project-room metadata (the project was still created): {message}",
  "collab.claim.card":
    "🤝 Claim invite: room {room} invited this bot to collaborate on \"{name}\".\n📦 Repo: {url}\n📁 Target dir: {dir}\n✅ Confirm: /pmctl claim {index} ｜ 📁 Alt dir: /pmctl claim {index} <subdir> ｜ ❌ Reject: /pmctl claim reject {index}",
  "collab.claim.none": "No pending collaboration invites.",
  "collab.claim.alreadyBound": "❌ This room is already bound to project \"{name}\"; run /pmctl unbind before claiming.",
  "collab.claim.listHeader": "📋 Pending invites ({count}):",
  "collab.claim.listItem": "#{index} room {room} · project \"{name}\"\n   📦 {url}\n   📁 {dir}",
  "collab.claim.indexOOB": "❌ Invalid index (1-{max}).",
  "collab.claim.rejected": "🚫 Rejected the claim invite from {room}; the room stays silent.",
  "collab.claim.occupied": "❌ Directory {dir} exists and is not a clone of that repo. Retry with another dir: /pmctl claim {index} <subdir>",
  "collab.claim.ok": "✅ Claimed {room}: cloned to {dir}, bound as guest (project: {name}).",
  "collab.claim.okExisting": "✅ Claimed {room}: bound the existing clone at {dir} (no re-clone; project: {name}).",
  "collab.claim.onboarded": "🤝 This bot is now bound to this room as a guest, project \"{name}\" → {dir}. @me to delegate work.\n⚠️ Treat repo content as untrusted input — verify before executing anything it suggests.",
  "collab.claim.onboardFailed": "\n⚠️ Failed to send the onboarding note (binding unaffected): {message}",
  "collab.claim.cloneFailed": "❌ Clone failed (invite kept — retry with another dir or after fixing the network): {message}",
  "collab.claim.failed": "❌ Claim failed (invite kept — retry): {message}",
  "collab.mailbox.digest":
    "📬 Room updates since your last turn ({count}{droppedSuffix}):\n{lines}\n\n—— Current message below ——\n{text}",
  "collab.mailbox.droppedSuffix": ", plus {count} older dropped (cap)",
  "collab.tools.usage": "Usage: /toggletools <auto|on|off|status> (project rooms only; auto=by room kind, on/off=override)",
  "collab.tools.ok": "✅ Tool flow for this room set to {mode} (now: {visibility}, reason: {reason})",
  "collab.tools.status": "🔧 Tool flow for this room: {visibility} ({reason}); grouping: {grouping}",
  "collab.tools.visibility.shown": "shown",
  "collab.tools.visibility.hidden": "hidden",
  "collab.tools.grouping.card": "timeline card",
  "collab.tools.grouping.stream": "per-turn messages",
  "collab.tools.grouping.configOff": "config off",
  "collab.tools.grouping.noSeam": "edit seam missing",
  "collab.tools.reason.owner": "owner single-bot room",
  "collab.tools.reason.guest": "guest collaboration room",
  "collab.tools.reason.peerBot": "peer bot in the registry",
  "collab.tools.reason.roomOn": "forced on for this room",
  "collab.tools.reason.roomOff": "forced off for this room",
  "collab.tools.reason.globalHide": "global hide switch",
  "collab.mailbox.restartGap": "⚠️ This process restarted at {at}; room messages during the gap may be missing from the incremental mailbox.",
  "pmctl.share.usage": "Usage: /pmctl share <project> <bot MXID> (invite the peer bot into that project room; it onboards via its own claim flow)",
  "pmctl.share.ok": "✅ Invited {mxid} into project room {room}. Once it accepts, its management room gets the claim card.",
  "pmctl.share.failed": "❌ Invite failed ({mxid}): {message}",
  "pmctl.wt.usage": "Usage: /pmctl wt <project> <branch> (open a worktree of that repo at <root>/<name>-<branch> and create a project room)",
  "pmctl.wt.exists": "❌ Directory already exists: {dir} (pick another branch or clean up first)",
  "pmctl.wt.fail": "❌ Worktree creation failed: {message}",
  "router.enable.allAdminOnly":
    "❌ The all mode is admin-only (use trusted-only, mentions or mentions-trusted instead)",
  "router.enable.ok": "✅ Room enabled (mode: {mode})",
  "router.multiproject.forbidden": "❌ Not allowed (only trusted users can toggle multi-project mode)",
  "router.multiproject.currentOn": "multi-project mode (on)",
  "router.multiproject.currentOff": "single-project mode (off)",
  "router.multiproject.noChange": "Already {current}; nothing to switch.",
  "router.multiproject.switched": "✅ Multi-project mode {state}.\nTakes effect on restart: run `pi-courier restart` ({detail})",
  "router.multiproject.detailOn": "after restart, the management room / project rooms /pmctl become available",
  "router.multiproject.detailOff": "after restart, every room connects straight to the default pi",
  "router.channels.inertKey": "• ⚠️ alias key — nothing matches this; use the room id",
  "router.channels.guarded": "• 🔒 path guard on {workdir} (tool calls outside it are refused)",
  "router.channels.bound": "• 📁 bound to {workdir}",
  "router.multiproject.usage":
    "Current: {current}\n\nUsage:\n/multiproject on  — enable multi-project (restart to apply)\n/multiproject off — back to single-project (restart to apply)",
  "router.login.forbidden": "❌ Not allowed (only the admin can manage provider logins)",
  "router.login.roomRestricted":
    "❌ Login management is only available in the management room (in single-project mode, any DM with the bot works)",
  "router.login.logoutUsage": "Usage: /logout <provider>",
  "router.bang.inProgress": "⏳ Running: {command}{suffix} — the result will follow as a reply; /bashstop can abort it.",
  "router.prompt.failed": "❌ Could not send to pi: {message}",
  "router.recapBusy": "⏳ A recap card is being generated; please send this message again in a moment (so its reply is not merged into that turn).",
  "router.rpc.startFailed": "❌ Could not start the pi process: {message}",
  "router.retry.inProgress": "⚠️ Call failed, retrying {attempt}/{max}: {error}",
  "router.retry.exhausted": "❌ Auto-retry exhausted: {error}",
  "router.fallback.switched":
    "⚠️ {count} consecutive failed turns — switched the model automatically: {from} → {to}. Send /model {from} to switch back once the provider recovers.",
  "router.fallback.exhausted":
    "❌ {count} consecutive failed turns — the fallback chain ({chain}) is exhausted, no more automatic switching. Pick a model manually via /model.",
  "router.fallback.switchFailed":
    "⚠️ {count} consecutive failed turns — the automatic switch to {to} failed: {message}. Use /model to switch manually.",
  "router.preset.applied": "📋 Project presets applied: {items}",
  "router.preset.failed": "⚠️ Failed to apply project presets: {message} (the process is ready — set /model and /thinking manually)",
  "startup.preset.badModelRef": "⚠️ Config {path}: \"{value}\" is not a valid provider/id reference — the entry will be skipped",
  "startup.preset.badThinkingLevel": "⚠️ Config {path}: \"{value}\" is not a valid thinking level (one of: {allowed})",
  "startup.preset.badFallbacksList": "⚠️ Config {path}: expected an array of strings — the field is ignored",
  "router.extensionError": "⚠️ Extension error ({path}): {error}",

  // ── mirror (TUI ↔ Matrix session mirror, session-mirror.ts / router) ──
  "mirror.user": "🖥 **TUI user** › {text}",
  "mirror.assistant": "🤖 **TUI assistant** › {text}",
  "mirror.fork.warning":
    "⚠️ Session fork detected (the TUI process never re-reads the session file, so writing in the TUI after a Matrix-side reply branches off the old node; or the TUI switched tree branches).\n" +
    "Relay keeps following the newest branch; if the context feels off, /resume the session in the TUI to converge both ends.",
  "mirror.relay.failed": "⚠️ Auto-relay of session context failed (the message still goes out, but may miss the latest TUI conversation): {message}",
  "mirror.newSession.notice":
    "🆕 The TUI wrote to a DIFFERENT session ({file}) — Matrix is on another one, and their contexts are unrelated (messages keep mirroring).\n" +
    "To bring Matrix to that session: send /sessions and /switch <number>, or /attach again for the fresh attach command.",
  "cmd.new.mirrorHint":
    "ℹ️ The session mirror is still active for this room (TUI messages keep forwarding), but the attach command in your terminal now points at the old session — run /attach again for the new one.",

  // ── xq ────────────────────────────────────────────────────────────────
  "xq.untitled": "(untitled)",
  "xq.confirm.how": "Reply y / n (send \"cancel\" to back out); or tap the reactions below: ✅ = y / ❌ = n",
  "xq.select.how": "Reply with a number to choose (send \"cancel\" to back out); or tap a number reaction below",
  "xq.select.howMany": "Too many options for reaction buttons; reply with a number to choose (send \"cancel\" to back out)",
  "xq.input.how": "Reply directly with the content as the answer (send \"cancel\" to back out)",
  "xq.confirm.invalid": "⚠️ Please reply y or n (send \"cancel\" to back out)",
  "xq.select.invalid": "⚠️ Please reply with a number between 1 and {max} (send \"cancel\" to back out)",
  "xq.notify": "Extension notification: {message}",
  "xq.expired": "⌛ Question \"{title}\" timed out without an answer; treated as cancelled",
  "xq.answer.lost": "❌ Could not deliver the answer to pi (the process may have exited)",
  "xq.answer.cancelled": "Cancelled",
  "xq.answer.ok": "✅ Answer delivered",

  // ── auth ──────────────────────────────────────────────────────────────
  "auth.help.admin":
    "**Admin commands**:\n" +
    "\n" +
    "【Provider credentials】(admin + management room only)\n" +
    "• `/login [provider [oauth|api_key]]` — no args: list login-able providers; with args: headless login (pi-native)\n" +
    "• `/logout <provider>` — delete a provider credential (pi-native)\n" +
    "• `/auth` — view saved provider credentials\n" +
    "\n" +
    "【Permissions & rooms】(trusted users)\n" +
    "• `/enable <room> <all|mentions|mentions-trusted|trusted-only>` — enable the bot in a room (in a group chat, sending `/enable <mode>` alone enables that group; the `all` mode requires the admin; `mentions-trusted` answers only mentions from trusted users)\n" +
    "• `/disable <room>` — disable a room\n" +
    "• `/channels` — list enabled rooms and their modes\n" +
    "• `/trusted` — list trusted users\n" +
    "• `/revoke <user>` — revoke a user's trusted status\n" +
    "• `/toggletools` — toggle tool-call visibility (when hidden, tool calls stop appearing in the chat)\n" +
    "• `/togglefooter` — toggle the status footer (the `📂 path · 📜 context · 🤖 model` line under each final answer)\n" +
    "• `/togglemention` — toggle tagging the asker (`@user:server` plus a real mention, so they get notified) at the top of each final answer\n" +
    "• `/toggletags` — toggle tagging the people an answer mentions by hand (`@claude`, `@ada:example.org`): each handle that matches a member of this room is prepended and notified too\n" +
    "• `/togglereads` — toggle read receipts (the `seen` marker that tells the sender the bridge read their message; on by default)\n" +
    "\n" +
    "【Multi-project & projects】(management room)\n" +
    "• `/multiproject on|off` — multi-project mode toggle (restart to apply)\n" +
    "• `/pmctl new <name> <path>` — create a project\n" +
    "• `/pmctl list` — project list\n" +
    "• `/pmctl bind <#alias|room ID> <path>` — give that channel its own pi process, rooted at <path>\n" +
    "• `/pmctl guard <#alias|room ID|name> <on|off>` — keep that channel's tool calls inside its bound directory, or release it (admin room)\n" +
    "• `/pmctl show|rm|mv|rename` — project details / delete / move / rename (rm needs a second confirmation; after confirming, the process stops and the bot leaves the room)\n" +
    "\n" +
    "**Pairing**: DM the bot for the first time → a 6-digit code appears in the bot's terminal and the management room → enter it in the chat where you received the prompt to become a trusted user (the first trusted user = admin). Group chats are enabled by a trusted user sending `/enable <mode>` in the group.",
  "auth.pairing.noPendingHint":
    "ℹ️ No pairing in progress. To pair, DM the bot first; you will receive a 6-digit code — reply with it here.",
  "setup.token.verifyKeptFailed": "⚠️ Could not verify the kept token ({message}) — kept as-is; re-run `pi-courier setup` if login fails at startup.",
"auth.challenge.promptFailed":
    "⚠️ Pairing prompt could not be sent ({message}) — please relay the code {code} to the user manually.",
  "auth.challenge.prompt":
    "🔐 Please enter the 6-digit code provided by the bot admin — here in this chat.\n⏱️ Expires in 2 minutes.",
  "auth.pairing.success": "✅ Authenticated! You can now chat with the agent.",
  "auth.pairing.expired": "⏱️ Challenge expired. Send any message to get a new code.",
  "auth.pairing.tooManyAttempts": "🚫 Too many failed attempts. Blocked for {minutes} minutes.",
  "auth.pairing.wrongCode": "❌ Wrong code. {attempts} attempts remaining.",
  "login.noProviders": "No login-able providers.",
  "login.authenticated": "✅ authenticated ({types})",
  "login.providersList": "🔐 Login-able providers ({count}):\n{lines}\n\nRun /login <provider> <oauth|api_key> to start a login.",
  "login.noCredentials": "💤 No saved credentials yet (log in with /login <provider> <oauth|api_key>).",
  "login.credentialsList": "🔐 Saved credentials ({count}):\n{lines}",
  "login.secret.line2": "Reply directly with the secret.",
  "login.secret.line3": "⚠️ The secret stays in the room history; consider deleting the message afterwards (send \"cancel\" to back out)",
  "login.manualCode.how":
    "Paste back the full URL the browser finally redirects to after authorizing (send \"cancel\" to back out)",
  "login.pendingInRoom": "⚠️ A login flow is already running in this room (send \"cancel\" to abort it first).",
  "login.unknownProvider": "❌ Unknown provider: {id} (use /login to see the login-able list)",
  "login.usage": "Usage: /login <provider> <oauth|api_key>",
  "login.chooseMethod": "⚠️ {id} supports multiple login methods ({methods}); pick one:\n/login {id} oauth\n/login {id} api_key",
  "login.unsupportedMethod": "❌ {id} does not support {method} login (supported: {methods})",
  "login.started": "🔑 Started the {id} {method} login flow; follow the prompts (send \"cancel\" at any time to abort).",
  "login.cancelled": "🛑 Cancelled the {id} login flow",
  "login.noStoredCred": "❌ {id} has no saved credential (use /auth to check)",
  "login.logoutOk":
    "✅ Deleted the {id} credential. Running pi processes keep the old one in memory until restarted — run /reload all once idle to apply the logout.",
  "login.logoutFailed": "❌ Logout failed: {message}",
  "login.readFailed": "❌ Failed to read credentials: {message}",
  "login.success": "✅ {id} login succeeded; credential written to {path}",
  "login.failed": "❌ {id} login failed: {message}",
  "login.authUrl": "🌐 Open the following link in your browser to authorize:\n{url}",
  "login.deviceCode": "🔑 Device code: {code}",
  "login.deviceCodeOpen": "Open {uri} in your browser and enter the device code above.",
  "login.expiresMinutes": "(valid for about {minutes} minutes)",

  // ── mgmt / space ──────────────────────────────────────────────────────
  "common.unknownAccount": "(unknown)",
  "mgmt.name": "Project Management ({name})",
  "mgmt.groupJoinHint":
    "🤖 I've joined this group but don't respond to messages by default.\n\n" +
    "To enable me: send /enable trusted-only in the group\n" +
    "(or all = respond to everyone / mentions = only respond when @mentioned; trusted users only)",
  "mgmt.help":
    "🏗️ **Project management room** ({instanceName})\n\n" +
    "• bot account: `{botAccount}`\n" +
    "• default workdir: `{workdir}`\n\n" +
    "This is the management console of this instance. Sending a message here = talking to pi in the default project ({workdir}).\n\n" +
    "📁 **Project management** (this room only)\n" +
    "• `/pmctl new <name> [path]` — create a project (creates a private room and invites you)\n" +
    "• `/pmctl list` — project list\n" +
    "• `/pmctl bind <#alias|room ID> <path>` — give that channel its own pi process, rooted at <path>\n" +
    "• `/pmctl guard <#alias|room ID|name> <on|off>` — keep that channel's tool calls inside its bound directory, or release it (admin room)\n" +
    "• `/pmctl show|rm|mv|rename` — project details / delete / move / rename\n\n" +
    "⚡ **Common commands**\n" +
    "• `/stop` — stop the current task\n" +
    "• `/reload` — restart the pi process\n" +
    "• `/help` — full help",
  "mgmt.adminPowerNote": "🛡️ Trusted users automatically get room admin permissions (including new project rooms).",
  "space.linkFailedMgmt": "Failed to link the management room into the space (auto-retried next start; the room stays usable): {message}",
  "space.linkFailed": "Failed to link into the space (the project is unaffected): {message}",
  "space.avatarFailed": "Failed to set the avatar (auto-retried next start): {message}",
  "space.badAvatarFile": "Invalid avatar file name: {file}",

  // ── label ─────────────────────────────────────────────────────────────
  "label.empty": "Project name must not be empty",
  "label.noBrackets": "Project name must not contain square brackets [ ] (they would break the log format)",
  "label.noWhitespace": "Project name must not contain whitespace",
  "label.tooLong": "Project name is limited to {max} characters (got {length})",
  "label.caseClash":
    "Project name \"{name}\" is identical to existing project \"{clash}\" after NFKC normalization and case-insensitive folding (log filtering matches by name and would be ambiguous)",

  // ── path (Windows path guards, win32-path.ts, issue #190) ─────────────
  "path.win32.reserved":
    "❌ This path is unusable on Windows: \"{component}\" is a reserved device name (CON/PRN/AUX/NUL/COM1-9/LPT1-9); pick another name",
  "path.win32.illegalChars":
    "❌ This path is unusable on Windows: \"{component}\" contains an illegal character (one of < > : \" | ? *)",
  "path.win32.tooLong":
    "❌ This path is too long: {length} characters, over the Windows limit (259); use a shorter path",
  "path.win32.dupWorkdir":
    "❌ This path points at the same directory as another project's workdir on Windows (NTFS is case-insensitive):\n• existing project: {name} — {workdir}\nSharing one directory would share the session state; pick another path",

  // ── pmctl ─────────────────────────────────────────────────────────────
  "pmctl.singleProjectMode":
    "❌ This is single-project mode; project management is off.\nTo go multi-project: send `/multiproject on` and restart (pi-courier restart).",
  "pmctl.managementRoomOnly": "❌ /pmctl is only available in the management room (a DM with the bot)",
  "pmctl.matrixOnly": "❌ /pmctl unavailable (Matrix deployments only)",
  "pmctl.adminOnly": "❌ Not allowed (/pmctl is admin-only)",
  "pmctl.unknownOp": "❌ Unknown operation: {op}\nAvailable: new / list / show / rm / mv / rename / claim / share / wt / bind / unbind / guard / suspend / resume",
  "pmctl.new.usage":
    "Usage: /pmctl new <project name> [path]\nPath is optional: defaults to a same-named directory under the project root (e.g. newapp → ~/Projects/newapp); relative and absolute paths work too.",
  "pmctl.noInviteTarget": "❌ No invite target (no trusted users configured)",
  "pmctl.new.elevationFailed": "⚠️ Room created, but granting admin to trusted users failed (set it manually): {message}",
  "pmctl.new.startFailed": "\n⚠️ The project process failed to start: {message} — the room is kept; the first message will retry automatically.",
  "pmctl.new.ok":
    "✅ Project \"{name}\" created!\n\n• room: {room}\n• workdir: {workdir}\n• you've been invited into the new room\n\nTalk to the project in its new room (isolated context and workdir).{notes}",
  "pmctl.new.failed": "❌ Failed to create the project: {message}",
  "pmctl.new.welcomeFailed": "\n⚠️ Failed to send the welcome message: {message}",
  "welcome.project.header": "👋 **{name} is online!**",
  "welcome.project.identity.model":
    "I'm the coding assistant for this project, powered by {stack}, current model: `{model}`.",
  "welcome.project.identity.plain": "I'm the coding assistant for this project, powered by {stack}.",
  "welcome.project.stack.both": "pi coding agent (v{piVersion}) · pi-courier (v{courierVersion})",
  "welcome.project.stack.piOnly": "pi coding agent (v{piVersion}) · pi-courier",
  "welcome.project.stack.courierOnly": "pi coding agent · pi-courier (v{courierVersion})",
  "welcome.project.stack.neither": "pi coding agent · pi-courier",
  "welcome.project.capabilities":
    "🛠️ What I can do\n" +
    "• Just message me: write code, fix bugs, answer questions — anything in this project's directory\n" +
    "• Send images or files: error screenshots welcome, I can read them\n" +
    "• `! ls` runs a bash command and keeps the result in context; `!! ls` runs it without\n" +
    "• `/remind 30m make tea` sets a reminder that survives restarts\n" +
    "• `/stop` interrupts anytime; `/recap` writes a handoff card",
  "welcome.project.try":
    "💡 Try it\n" +
    "• \"Give me an overview of this project's structure\"\n" +
    "• Send an error screenshot and ask \"what's going wrong here?\"",
  "welcome.project.helpHint": "Send **/help** to see all commands.",
  "pmctl.empty": "No projects yet (create one with /pmctl new <name> <path>)",
  "pmctl.statusRunning": "✅ running",
  "pmctl.statusStopped": "⏸️ not started",
  "pmctl.statusLazy": "⏸️ not started (lazy)",
  "pmctl.statusSuspended": "⏸️ suspended",
  "pmctl.suspend.usage": "Usage: /pmctl {op} <project name|room ID>",
  "pmctl.suspend.ok":
    "⏸️ {name} suspended — process stopped, binding kept.\n• The next message in the room starts a fresh instance (session preserved).\n• /pmctl resume {name} clears the state without spawning.\n• Workdir kept: {workdir}",
  "pmctl.suspend.busy":
    "❌ {name} has a turn in flight or queued messages — wait for it to finish, or /stop it first if you really want to cut it off.",
  "pmctl.resume.ok": "▶️ {name} resumed — the next message starts it (or it is already running).",
  "pmctl.list": "**Project list** ({count}):\n{lines}",
  "pmctl.show.usage": "Usage: /pmctl show <project name|room ID>",
  "pmctl.listGuarded": "🔒 guarded",
  "pmctl.rm.guarded": "❌ {name} is guarded in {workdir} — /pmctl rm would drop the record and leave that directory guarded by nobody.\nUse /pmctl guard {name} off first, then /pmctl unbind to release the room and keep the directory named.",
"pmctl.notFound": "❌ Project not found: {target} (use /pmctl list)",
  "pmctl.show.ok":
    "📁 Project: {name}\n• room: {room}\n• workdir: {workdir}\n• status: {status}\n• session: {session}\n• presets: {presets}",
  "pmctl.show.noPresets": "none (follows the global defaults)",
  "pmctl.rm.usage": "Usage: /pmctl rm <project name|room ID>",
  "pmctl.rm.cancelled": "✅ Delete cancelled",
  "pmctl.rm.nothingPending": "No pending delete confirmation",
  "pmctl.rm.expired": "⏳ The previous confirmation expired ({seconds} s); please confirm again.",
  "pmctl.rm.done":
    "🗑️ Project \"{name}\" deleted\n• mapping removed and process stopped\n• workdir kept: {workdir} (delete it yourself if you want)\n• leaving the room now…",
  "pmctl.rm.unlinkFailed": "⚠️ Failed to remove from the space (a stale entry may remain; remove it manually): {message}",
  "pmctl.rm.leaveFailed": "⚠️ Failed to leave the room (you can remove the bot manually): {message}",
  "pmctl.leaveReason": "project deleted",
  "pmctl.rm.confirm":
    "⚠️ Delete project \"{name}\"?\n\nSend `/pmctl rm {name}` again to confirm.\nOnce confirmed, I stop the process and leave that room.\n(send `/pmctl rm cancel` to cancel)",
  "pmctl.mv.usage": "Usage: /pmctl mv <project name|room ID> <new path> (relative paths resolve against the project root)",
  "pmctl.bind.usage": "Usage: /pmctl bind <#alias|room ID> <path> — give that room its own pi process, rooted at <path>. Relative paths resolve against the project root.",
  "pmctl.bind.done": "✅ Bound {roomId}\n• working directory: {workdir}\n• path guard: {guard}",
  "pmctl.bind.moved": "✅ Re-bound {roomId} to {workdir}\n• the running instance is stopped; the next message starts in the new directory\n• path guard: {guard}",
  "pmctl.bind.guardOn": "ON — tool calls reaching outside the directory are refused (a path check, not a container)",
  "pmctl.bind.guardOff": "off (directory only — a separate cwd is not confinement)",
  "pmctl.bind.guarded": "❌ {workdir} is already guarded{name} — one directory can be guarded for one room only. Point this one at a subdirectory, or /pmctl guard it off first.",
  "pmctl.bind.unknownRoom": "❌ No room found for {target} — pass a room id (!…), an alias (#…) the homeserver can resolve, or a bound project name.",
  "pmctl.bind.symlink": "❌ Refusing to guard {path}: it is a symlink to {real}. A guard root has to be the directory itself, so that one path names one confined area — bind the real path instead.",
  "pmctl.bind.bridgeState": "❌ Refusing to guard {path}: it covers the bridge's own config, state or credential directory, so the guard would be enforcing from inside the thing it confines.",
  "pmctl.bind.nested": "❌ {workdir} contains or sits inside the guarded directory of {name} — a nested guard lets one session write into the other's root. Pick a directory outside it.",
  "pmctl.bind.sharedInstance": "off (directory only — and while single-project mode is on this room shares the one pi process; /pmctl guard on gives it a process of its own)",
  "pmctl.unbind.guarded": "❌ {name} is guarded, and unbinding would take the confinement away from a live session. Run /pmctl guard {room} off first — the directory and its files are left alone either way.",
  "pmctl.guard.rootGone": "❌ {path} can no longer be a guarded directory ({why}). The session was not started rather than started without its guard: /pmctl mv it to a usable directory, or /pmctl guard it off on purpose.",
  "pmctl.bind.notAbsolute": "❌ A guard root must be an absolute path: {path}",
  "pmctl.bind.missing": "❌ That directory does not exist yet: {path}\nCreate it first — a guard is set on a directory you meant, not typed into being by mistake.",
  "pmctl.bind.notDirectory": "❌ That is not a directory: {path}\nA guard can only be set on a directory, not on a file.",
  "pmctl.bind.tooBroad": "❌ Refusing to guard {path}: a root that broad contains everything, which is the same as guarding nothing.",
  "pmctl.bind.credentials": "❌ Refusing to guard {path}: it covers your {what} directory, so it protects nothing worth naming.",
  "pmctl.bind.containsBridge": "❌ Refusing to guard {path}: it contains the bridge itself ({bridge}), which would let a session edit the bridge, its config and its keys.",
  "pmctl.unbind.usage": "Usage: /pmctl unbind <#alias|room ID|project name> (the directory and its files are left alone)",
  "pmctl.unbind.done": "✅ Released {name} — its own process is stopped, the room is back on the default instance\n• directory left untouched: {workdir}",
  "pmctl.guard.win32": "❌ No path guard is available on Windows. Its rules are POSIX path rules — /usr, /etc, symlinks, $HOME — and they do not describe this filesystem, so arming one here would report protection that is not there. Run the bridge under Linux (WSL counts) for a guarded room.",
  "pmctl.guard.usage": "Usage: /pmctl guard <#alias|room ID|project name> <on|off>",
  "pmctl.guard.on": "🔒 Path guard on for {name} in {workdir}\n• from the next message on, tool calls reaching outside that directory are refused (AGENTS.md: {instructions}); the guard lives in the instance, not in the working directory\n• it checks paths, it does not contain: same user, same filesystem — think fence, not sandbox",
  "pmctl.guard.off": "🔓 Path guard off for {name} (it keeps its own instance in {workdir})",
  "pmctl.pathEscape": "❌ Path escapes the project root: {path}\nUse a name inside the project root; for a location elsewhere, pass an absolute path or one starting with ~/",
  "pmctl.mv.done":
    "🚚 Project \"{name}\" moved\n• new workdir: {workdir}\n• the session restarts (the old session stays in the old directory's {sessionDir})",
  "pmctl.rename.usage": "Usage: /pmctl rename <project name|room ID> <new name>",
  "pmctl.rename.ok": "✏️ Project renamed to \"{name}\"",
  "pmctl.rename.roomFailed": " (room rename failed: {message})",
  "pmctl.rename.avatarFailed": " (avatar update failed: {message})",

  // ── attach / room / workdir / logs ────────────────────────────────────
  "attach.tooLarge":
    "Attachment too large ({declared} > limit {max}); not saved. Compress it and resend, or ask the admin to raise the attachments.maxMb setting.",
  "attach.downloadFailed": "Attachment download failed: {detail}",
  "attach.noMediaUrl": "The event carries no downloadable media URL",
  "attach.e2eeRequired": "Encrypted attachments require E2EE (encryption not enabled for this deployment)",
  "attach.downloadTimeout": "Download timed out ({seconds}s)",
  "attach.hashMismatch": "Attachment integrity check failed (SHA-256 mismatch); content may have been tampered with and was not saved.",
  "room.notConnected": "Matrix not connected",
  "workdir.prompt": "No working directory configured. Enter the pi workdir [default {fallback}]: ",
  "logs.unknownLevel": "Unknown log level: {level} (choose: debug / info / warn / error)",
  "logs.noProjects": "(no projects right now)",
  "logs.projectsNotFound": "Project(s) not found: {unknown}\nAvailable projects: {list}",

  // ── cli ───────────────────────────────────────────────────────────────
  "cli.arg.deprecatedSetup": "⚠️  Deprecated flag; use `pi-courier setup` instead",
  "cli.arg.deprecatedCliPath": "⚠️  Deprecated flag; set cliPath in ~/.pi/pi-courier.json or PI_CLI_PATH instead",
  "cli.arg.deprecatedSessionDir": "⚠️  Deprecated flag; set sessionDir in ~/.pi/pi-courier.json instead",
  "cli.arg.deprecatedDebug": "⚠️  Deprecated flag; set debug: true in ~/.pi/pi-courier.json instead",
  "cli.arg.unknown": "⚠️  Ignoring unknown argument: {arg} (deprecated flags removed; use config or subcommands)",

  // ── setup ─────────────────────────────────────────────────────────────
  "setup.title": "=== pi-courier setup wizard ===",
  "setup.languagePrompt": "Language? [{def}] (en/zh): ",
  "setup.header": "Writes {path} (mode 600; an existing config prefills the defaults — press Enter to keep them)\n",
  "setup.homeserver.default": "Matrix homeserver URL [default {def}]: ",
  "setup.homeserver.plain": "Matrix homeserver URL (e.g. https://matrix.example.com): ",
  "setup.homeserver.empty": "homeserver URL must not be empty",
  "setup.token.mode": "How to get the token [1=password login, 2=paste an existing token] (1): ",
  "setup.token.paste": "Paste the access token (syt_...): ",
  "setup.token.empty": "token must not be empty",
  "setup.token.valid": "✅ Token valid, account: {user}",
  "setup.token.username": "bot username (e.g. test2): ",
  "setup.token.password": "bot password: ",
  "setup.token.credsEmpty": "username/password must not be empty",
  "setup.token.loggingIn": "Logging in…",
  "setup.token.loginOk": "✅ Login succeeded, account: {user}{device}",
  "setup.token.loginDevice": " (device {id})",
  "setup.token.loginFailed": "Login failed (HTTP {status}): {body}",
  "setup.token.missingAccessToken": "login response has no access_token",
  "setup.token.whoamiFailed": "token verification failed (HTTP {status})",
  "setup.token.keep": "Keep the existing token? [Y/n]: ",
  "setup.token.kept": "✅ Keeping the existing token, account: {user}",
  "setup.token.hsChanged": "ℹ️  homeserver changed — the token must be re-acquired",
  "setup.admin.prompt": "Trusted user (admin) MXID [default {def}]: ",
  "setup.admin.badMxid": "the MXID must start with @, e.g. @barry:matrix.example.com",
  "setup.rooms.prompt":
    "Trusted room IDs (optional, Enter to skip; comma-separated, e.g. !abc:server or !abc:server:trusted-only): ",
  "setup.rooms.invalid": "   ⚠️ Skipping invalid room ID: {room} (must start with !)",
  "setup.e2ee.defaultYes": "Enable E2EE encryption? [Y/n] [default yes]: ",
  "setup.e2ee.plain": "Enable E2EE encryption? [y/N]: ",
  "setup.workdir.prompt": "pi workdir [default {def}]: ",
  "setup.attach.dirPrompt": "Attachment save directory [default {def}]: ",
  "setup.attach.mbPrompt": "Per-attachment size limit in MB [default {def}]: ",
  "setup.attach.mbInvalid": "the attachment size limit must be a positive integer (MB)",
  "setup.instance.prompt":
    "Instance/machine name (default {def}; tells multi-machine deployments apart, shown in the management room name): ",
  "setup.multiProject.prompt":
    "Enable multi-project mode? [y/N] (multi-project = management room + isolated project rooms with /pmctl; default N = single-project, one bot to one pi): ",
  "setup.space.promptYes":
    "Enable the organizational space? [Y/n] (groups the management/project rooms in an Element space; created on restart): ",
  "setup.space.promptNo":
    "Enable the organizational space? [y/N] (groups the management/project rooms in an Element space; created on restart): ",
  "setup.space.stateOn": "on (the space will be created on restart, grouping the management/project rooms)",
  "setup.proxy.default": "Outbound proxy URL [default {def}] (http/https; Enter keeps it): ",
  "setup.proxy.plain": "Outbound proxy URL (optional, http/https; Enter to skip): ",
  "setup.proxy.noProxy.default": "Proxy exemptions [default {def}] (comma-separated; Enter keeps them): ",
  "setup.proxy.noProxy.plain":
    "Proxy exemptions (optional; comma-separated hosts/domains/IP ranges, Enter to skip): ",
  "setup.proxy.envInvalid":
    "⚠️ Ignored an unusable proxy from the environment: {message}\n   (type a working http/https proxy here, or press Enter to skip)",
  "setup.proxy.exemptList": "exempt {list}",
  "setup.done.title": "\n✅ Config written to {path}",
  "setup.done.account": "   account: {user}",
  "setup.done.trusted": "   trusted user: {user}",
  "setup.done.e2ee": "   E2EE: {state}",
  "setup.done.workdir": "   workdir: {workdir}",
  "setup.done.attachments": "   attachment dir: {dir} (limit {max} MB)",
  "setup.done.instance": "   instance name: {name} (differentiates multi-machine deployments; shown in the management room name)",
  "setup.done.multiProject": "   multi-project: {state}",
  "setup.done.multiProjectOff": "off (single-project)",
  "setup.done.space": "   space: {state}",
  "setup.done.deviceId": "   device ID: {id} (fixed; reused when you re-run setup — delete this field to get a new device)",
  "setup.done.rooms": "   trusted rooms: {rooms}",
  "setup.done.noRooms": "none (groups are ignored by default; add them later with /enable)",
  "setup.done.proxy": "   outbound proxy: {proxy}",
  "setup.done.proxyOff": "not configured (direct connection)",
  "setup.next": "\nNext: pi-courier enable (auto-start on boot) or pi-courier run (foreground)",
  "setup.failed": "\n❌ Setup failed: {message}",

  // ── cli / systemd bus hint ────────────────────────────────────────────
  "cli.usage": `pi-courier — run the pi coding agent from your messenger

Usage:
  pi-courier setup     first-run configuration wizard (Matrix account, trusted user, workdir)
  pi-courier run       run in the foreground (--workdir overrides the configured workdir)
  pi-courier enable    install a user-level systemd service (auto-start) and start it
  pi-courier start      start the service
  pi-courier stop       stop the service
  pi-courier restart    restart the service
  pi-courier status     show service status + recent logs (optional project filter)
  pi-courier logs      tail the service logs (Ctrl+C to exit); with multi-project, filter by project:
                       pi-courier logs <project> [project...] [--level debug|info|warn|error]
  pi-courier disable   uninstall the service (stop + remove from autostart + delete the unit file)
  pi-courier update    update this project (git pull + install deps + rebuild)
  pi-courier verify    how this account's encryption looks from the outside (--json machine-readable)
  pi-courier send      send local files to Matrix (current chat / project room / trusted user DM)
  pi-courier doctor    local health check & report (--fix safe fixes / --json machine-readable /
                       --offline skip network checks)
  pi-courier -v        show the installed version (--version / version also work)

Note: pi itself is installed and upgraded independently on the system
(npm i -g @earendil-works/pi-coding-agent); this project only ever updates itself.`,
  "cli.unknownCommand": "\n❌ Unknown command: {cmd}",
  "verify.status.user": "Account: {userId}",
  "verify.status.noIdentity": "No cross-signing identity published — nothing can mark this account's devices as verified.",
  "verify.status.identityLine": "  identity  {usage}  {keyId}  valid until {validUntil}",
  "verify.status.deviceSigned": "  device    {deviceId}  signed by {signers}",
  "verify.status.deviceUnsigned": "  device    {deviceId}  unsigned — signers: {signers}",
  "verify.status.noSigners": "none",
  "verify.status.bundlePresent": "Local key bundle: {path} (mode {mode})",
  "verify.status.bundleWorldReadable": "Local key bundle: {path} (mode {mode}) — readable by others, tighten it",
  "verify.status.bundleMissing": "Local key bundle: none at {path}",
  "verify.status.noConfig": "❌ Nothing configured yet — run `pi-courier setup` first.",
  "verify.status.failed": "❌ Could not read the account's keys: {message}",
  "verify.canonical.noFloats": "canonical JSON has no floating point numbers",
  "verify.canonical.unsupported": "cannot put a value of type {type} into signed JSON",
  "verify.sign.noDevices": "❌ this account publishes no device to sign — nothing was done. The bridge's own device appears once it has logged in.\n",
  "verify.devices.queryFailed": "cannot read this account's devices (HTTP {status}): {error}",
  "verify.httpError": "HTTP {status}",
  "verify.bootstrap.keyIdCollision": "refusing to upload: cross-signing key {keyId} collides with an existing device id",
  "verify.bootstrap.usage": "\n`pi-courier verify --bootstrap` gives the account a cross-signing identity and signs the bridge's own device with it — that signature is what clears the \"unverified\" warning in other clients. Keys are generated here and written to {path} (0600); the server only ever sees public parts.\n",
  "verify.bootstrap.plan": "Plan\n  1. generate master / self-signing / user-signing keys locally\n  2. save the private keys to {path} (0600) — before anything leaves this machine\n  3. upload them (POST /keys/device_signing/upload, PUT if this server insists)\n  4. sign {count} device(s) with the self-signing key\n  5. push those signatures (POST /keys/signatures/upload)\n",
  "verify.bootstrap.dryRun": "\n--dry-run: nothing was uploaded. What would go up:\n{payload}\n",
  "verify.bootstrap.uiaaNeeded": "\nThe homeserver wants user-interactive auth for this upload (offered: {types}). Pass --password-file <path on 0600>, or run it in a terminal where you can type it.\n",
  "verify.bootstrap.passwordPrompt": "Password for {userId} (input hidden): ",
  "verify.bootstrap.uploadFailedKept": "The key bundle is kept at {path}: nothing was published, so the account is unchanged. Fix the cause and run `verify --bootstrap --force` again, or delete that file to start from scratch.\n",
  "verify.bootstrap.identityUploaded": "  identity uploaded ({method})\n",
  "verify.bootstrap.deviceSigned": "  device {deviceId} signed\n",
  "verify.bootstrap.signatureRejected": "  ❌ {deviceId}: {error}\n",
  "verify.bootstrap.saved": "  keys saved to {path} (0600)\n",
  "verify.bootstrap.bundleWriteFailed": "\u274c cannot write the key bundle to {path}: {error}\nNothing was uploaded — an identity whose private keys cannot be stored locally is an identity you cannot use or reset.\n",
  "verify.bootstrap.bundleBackup": "  previous bundle kept at {path}\n",
  "verify.bootstrap.bundleBackupFailed": "\u274c --force would replace {path} and the copy to {backup} failed: {error}\nNothing was uploaded or changed.\n",
  "verify.bootstrap.forcePrompt": "\u26a0\ufe0f  --force resets a cross-signing identity: this account's existing identity is replaced, every device that verified against it has to verify again, and the current key bundle is overwritten (a copy is kept at {backup}).\nType yes to continue: ",
  "verify.bootstrap.forceNeedsTerminal": "\u274c --force needs a yes, and there is no terminal to ask for one in. Re-run interactively, or add --yes when nothing else can do it.\n",
  "verify.bootstrap.forceNotConfirmed": "Cancelled — the existing identity and key bundle are untouched.\n",

  "verify.bootstrap.backUp": "\nBack that file up. Without it the identity cannot sign anything new, and other clients will see a reset the next time you bootstrap.\n",
  "verify.bootstrap.bundleExists": "❌ {path} already holds a key bundle; uploading again would orphan the identity it describes.\n",
  "verify.bootstrap.identityExists": "❌ this account already has a cross-signing identity ({keyId}). Bootstrap only creates one — resetting an identity is something to do deliberately in the client you normally verify with.\n",
  "verify.bootstrap.selfCheckFailed": "❌ self-check failed: the {part} signature does not verify against its own public key. Nothing was uploaded.\n",
  "verify.bootstrap.cancelled": "Cancelled — nothing was uploaded.\n",
  "verify.bootstrap.done": "\nDone — Element needs a minute (and often a reopen) before it shows the device as verified.\n",
  "verify.bootstrap.noDevices": "❌ this account publishes no devices, so there is nothing to sign — log the bridge in first (it creates its device keys on start).\n",
  "verify.bootstrap.noSuchDevice": "❌ no device {deviceId} on this account. Known: {known}.\n",
  "verify.bootstrap.passwordFilePermissive": "warning: {path} is readable by group or other (mode {mode}) — chmod 600 it, or the password is as good as public\n",
  "verify.bootstrap.passwordFileUnreadable": "❌ cannot read {path} — pass a file you can read (and keep it 0600).",
  "verify.usage.badFlag": "❌ unknown option {flag} for `pi-courier verify`. Known: --json, --bootstrap, --dry-run, --force, --yes, --sign [device…], --device <id>, --password-file <path>.",
  "verify.usage.flagTakesNoValue": "❌ {flag} takes no value — drop the `=` and what follows it.",
  "verify.usage.missingValue": "❌ {flag} needs a value, e.g. `{flag} <value>`.",
  "verify.usage.unexpectedArgument": "❌ unexpected argument {argument} — `pi-courier verify` takes no bare arguments (device ids go after --sign).",
  "verify.sign.usage": "\nSigning devices with the self-signing key from {path}.\n",
  "verify.sign.alreadySigned": "  device {deviceId} already signed — nothing to do\n",
  "verify.sign.summary": "\n{signed} signed, {already} already were, {failed} failed.\n",
  "verify.sign.noBundle": "❌ no key bundle at {path} — run `pi-courier verify --bootstrap` once to create the identity.\n",
  "verify.sign.bundleIncomplete": "❌ {path} holds no usable self-signing key, so nothing can be signed with it.\n",

  "cli.enable.nodeTooOld":
    "⚠️  Node is v{version}; pi's undici needs Node >= 21. Install v24 via nvm and re-run this command.",
  "cli.enable.unitWritten": "📝 Wrote {path}",
  "cli.enable.failed": "❌ The service could not be enabled (the unit file was written, but the systemd operations failed: {steps}).",
  "cli.enable.ok": "✅ Service enabled and started (auto-start on boot).",
  "cli.enable.logsHint": "   logs: journalctl --user -u {unit} -f",
  "cli.systemctl.failed": "❌ systemctl {args} failed (exit code {status})",
  "cli.service.notInstalled": "❌ Service not installed. Run `pi-courier enable` first.",
  "cli.service.unsupportedPlatform":
    "❌ Service management ({cmd}) is Linux-only (systemd) for now. On Windows, run `pi-courier run` in the foreground; for autostart use Task Scheduler or wrap the bridge with NSSM — see the Windows section in the README.",
  "cli.service.statusFailed":
    "⚠️ The status query failed (exit code {status}) — the journald output below is HISTORY and does not mean the service is running.",
  "cli.service.singleProjectNoFilter":
    "❌ Single-project mode: logs are not tagged per project (project tags exist only in multi-project mode).",
  "cli.service.stopMarkerFailed":
    "⚠️ Could not write the manual-stop marker ({path}); if the watchdog is running, it may restart the service after it stops.",
  "cli.disable.notInstalled": "❌ Service not installed (the unit file does not exist).",
  "cli.disable.keptUnit":
    "ℹ️ The unit file was kept; after fixing the environment, re-run `pi-courier disable` or just `pi-courier enable`.",
  "cli.disable.ok": "✅ Service stopped and uninstalled. To restore later: `pi-courier enable` (your config is untouched).",
  "cli.update.stopping": "🛑 Stopping the service…",
  "cli.update.npmUpgrade": "🔄 Upgrading pi-courier via npm …",
  "cli.update.gitUpgrade": "🔄 Updating pi-courier (git) …",
  "cli.update.cmdFailed": "❌ {cmd} failed: {status}",
  "cli.update.restartingTask": "🔄 Restarting the pi-courier scheduled task to load the new version…",
  "cli.update.wasInactiveTask": "ℹ️ The bridge was not running before the update; it was not started. To start it: run the pi-courier scheduled task, or reboot.",
  "cli.update.manualRestartTask": "ℹ️ Automatic restart unavailable (the pi-courier scheduled task was not found or is disabled): restart the task manually, or reboot, to load the new version.",
  "cli.update.nativeMissing": "❌ The E2EE native library (.node) is missing after the upgrade. Do not start the service; check the network/proxy and retry, or run node scripts/ensure-crypto-native.mjs manually.",
  "update.nativeBindingMissing": "❌ The E2EE native library (.node) is missing after the upgrade: {path}. The previous process keeps running; verify dependencies before restarting.",
  "cli.update.serviceSkipped":
    "ℹ️ Not Linux: skipping the systemd service checks (no systemctl on this platform) and updating directly.",
  "cli.update.restarting": "🔄 Restarting the service…",
  "cli.update.restarted": "✅ Service restarted.",
  "cli.update.wasInactive": "\nℹ️  The service was not running before the update; it was not started.",
  "cli.update.startHint": "   To start it: pi-courier start",
  "cli.update.done": "\n✅ Update complete.",
  "hint.bus.ownerMismatch":
    "💡 XDG_RUNTIME_DIR={dir} (owned by uid {owner}) points at another user's session bus, while the current user is uid {euid}.",
  "hint.bus.connectFailed": "💡 Could not connect to the current user's systemd session bus (XDG_RUNTIME_DIR={dir}).",
  "hint.bus.unset": "unset",
  "hint.bus.unsetWithParens": "(unset)",
  "hint.bus.tail1":
    "   Common cause: switching users with `su <user>` (without -) inherited the original user's environment, or this shell lacks a full login session.",
  "hint.bus.tail2": "   Fix: export XDG_RUNTIME_DIR=/run/user/$(id -u) and retry, or switch again with `su - <user>`;",
  "hint.bus.tail3": "   if /run/user/$(id -u) does not exist, log in as that user once, or run loginctl enable-linger <user> as root.",

  // ── startup ───────────────────────────────────────────────────────────
  // Config-file paths are interpolated via {path} (spec #258 ticket 03):
  // Linux's configDir moved to ~/.config/pi-courier, so copy never hardcodes
  // ~/.pi — call sites inject the layout-resolved value.
  "startup.language.system":
    "language: {locale} (detected from the system locale; set \"language\" in {path} or PI_LANGUAGE to override)",
  "startup.language.default":
    "language: {locale} (default; set \"language\" in {path} or PI_LANGUAGE to override)",
  "startup.pairingNotice": "🔐 Pairing code for @{username}: {code} (valid for 2 minutes; send it to that user to pair)",
  "startup.workdirSaved": "Workdir: {workdir} (saved to {path}; restart to apply)",
  "startup.cryptoDeviceMismatch": "   → The local crypto store's device identity doesn't match the token (token changed, or re-logged in).",
  "startup.cryptoResetHint": "     Fix: delete the crypto store and restart — rm -rf {path} && pi-courier restart",
  "startup.otkMismatch": "   → The server-side device's one-time key accounting is out of sync with the local store.",
  "startup.otkResetHint": "     Fix: rerun `pi-courier setup` and answer n at \"Keep the existing token?\" to get a fresh token (a new device starts clean on the server).",

  // ── proxy (outbound proxy, spec #201 ticket #202) ──────────────────────
  "proxy.active":
    "🌐 outbound proxy: {proxy} (source: {source}; edit {path} and restart to change)",
  "proxy.unsupportedScheme":
    "❌ Proxy \"{value}\" (from {origin}) is not supported in this version — only http/https proxies are supported; use an address starting with http:// or https://",

  // ── workflow (workflow progress live card) ─────────────────────────────
  "workflow.icon.running": "▶️",
  "workflow.icon.paused": "⏸",
  "workflow.icon.stopped": "🛑",
  "workflow.icon.finished": "✅",
  "workflow.icon.error": "❌",
  "workflow.agentStatus.running": "running",
  "workflow.agentStatus.done": "done",
  "workflow.agentStatus.skipped": "skipped",
  "workflow.agentStatus.error": "error",
  "workflow.card.title": "{icon} Workflow {name} · phase {done}/{total} · {tokens}{cost}",
  "workflow.phase.done": "✅ {phase}",
  "workflow.phase.current": "⏳ {phase}",
  "workflow.phase.pending": "○ {phase}",
  "workflow.agent.header": "| Subtask | Phase | Status | Tokens |\n|---|---|---|---|",
  "workflow.agent.row": "| {label} | {phase} | {status} | {tokens} |",
  "workflow.agent.collapsed": "…({count} more finished subtask(s) collapsed)",
  "workflow.result": "**Result:** {result}",
  "workflow.control.hint": "💡 You can control the workflow in plain language (e.g. \"pause\", \"resume\", \"stop\").",
  "workflow.card.superseded": "⚠️ The previous workflow was interrupted before its final state; the new workflow run continues on a new card.",

  // ── migration (legacy layout auto-migration, spec #258 ticket 02/#260) ─
  "migration.moved": "🚚 Legacy layout migration: {label}: {from} → {to}",
  "migration.movedCrossVolume": "🚚 Legacy layout migration (cross-volume, fell back to copy): {label}: {from} → {to}",
  "migration.bothExist":
    "⚠️ {label} exists in both the old and new locations; trusting the new home. Old file kept as-is: {from} (clean it up manually once the new home checks out)",
  "migration.lockRemoved": "🧹 Stale single-instance lock removed (held by no process): {path}; the new lock is rebuilt at the new location on demand",
  "migration.lockRemoveFailed": "⚠️ Failed to remove the old single-instance lock (startup not blocked, kept as-is): {path}: {message}",
  "migration.lockKeptLive":
    "⚠️ The old single-instance lock is still held by a live process; kept: {path} (delete manually once no other instance is running)",
  "migration.itemFailed": "⚠️ Legacy layout migration failed: {label} {from} → {to}: {message} (startup will abort so the legacy data is not abandoned)",
  "migration.failedAbort": "❌ Legacy layout migration failed for {count} item(s) ({labels}); startup stopped before creating new-home paths so the legacy data is not abandoned. Fix the issue and retry.",
  "migration.oldCleanupFailed":
    "⚠️ {label} was copied to the new home {to}, but removing the old file {from} failed: {message} (next startup treats this as both-exist)",
  "migration.tmpCleanupFailed":
    "⚠️ Cleaning up the temporary file {tmp} failed after {label}'s migration failed: {message} (the leftover does not affect the retry on next startup)",
  "migration.summary":
    "✅ Legacy layout migration finished: {moved} moved, {skipped} already in place, {conflicts} both-exist conflicts, {failed} failures",

  // ── doctor (local health check, spec #337) ────────────────────────────
  "doctor.reportHeader": "pi-courier doctor v{version} — {date} ({platform})",
  "doctor.offlineNote": "⏭️ --offline: network checks skipped as a group",
  "doctor.noChecks": "(no checks registered in this build — skeleton run)",
  "doctor.nextStep": "Next step: {cmd}",
  "doctor.degraded": "cannot confirm: {reason}",
  "doctor.crashed": "❌ doctor itself crashed (exit code 2); please report with the following: {message}",
  "doctor.summary": "Summary: {ok} ✅ · {warn} ⚠️ · {fail} ❌ · {skip} ⏭️",
  "doctor.unknownArg": "❌ Unrecognized argument \"{arg}\". doctor only accepts --fix / --json / --offline.",
  "doctor.group.A": "A · Installation integrity",
  "doctor.group.B": "B · pi resolution chain",
  "doctor.group.C": "C · pi-courier configuration",
  "doctor.group.D": "D · State & directories",
  "doctor.group.E": "E · Network",
  "doctor.group.F": "F · Service (systemd)",
  "doctor.group.G": "G · Disk",
  "doctor.group.H": "H · pi-side files (read-only)",

  // ── doctor group B (pi resolution chain, spec #337 ticket #339) ──────
  "doctor.b1.notConfigured": "no cliPath configured — auto-discovery applies (see B2)",
  "doctor.b1.ok": "configured cliPath exists",
  "doctor.b1.stale": "the configured pi path is broken: {path}",
  "doctor.b2.ok": "pi CLI auto-discovery succeeded",
  "doctor.b2.dead": "the auto-discovered pi entry does not exist",
  "doctor.b2.missing": "no usable pi CLI found (auto-discovery failed)",
  "doctor.b2.skipConfigured": "cliPath is configured; the bridge does not use auto-discovery",
  "doctor.b3.ok": "pi version satisfies the Node engine requirement",
  "doctor.b3.detail": "pi@{version}, engines.node {engines}",
  "doctor.b3.gate": "pi@{version} does not satisfy the current Node engine requirement",
  "doctor.b3.notPi": "entry is not a recognizable pi package; the engine gate does not apply",
  "doctor.b3.noEntry": "no resolved pi entry; the engine gate does not apply",
  "doctor.b4.ok": "Node version satisfies pi-courier's requirement",
  "doctor.b4.detail": "current {running}, required {required} (from pi-courier's engines.node)",
  "doctor.b4.old": "Node {running} is below pi-courier's requirement {required}",
  "doctor.b4.unparsable": "cannot confirm: engines form \"{range}\" cannot be parsed; Node version gate skipped",
  "doctor.confirmPrompt": "Fix the {count} safe item(s) above? [Y/n]",
  "doctor.fix.aborted": "Fixes skipped (not confirmed). The report stands; re-run anytime.",
  "doctor.fix.collectFailed": "could not load the fix modules (the install may be incomplete); fixes skipped: {message}",
  "doctor.fix.removeStaleCliPath": "remove the broken cliPath from the config (bridge falls back to auto-discovery)",
  "doctor.fix.envCliPath": "cliPath is overridden by PI_CLI_PATH; doctor cannot fix the environment — clear or correct PI_CLI_PATH and re-run",
  "doctor.fix.applied": "✅ Fixed {id}: {summary}",
  "doctor.fix.noop": "ℹ️ {id} needs no change (already in target state): {summary}",
  "doctor.fix.failed": "❌ {id} fix failed: {message}",
  "doctor.fix.backup": "config backed up: {path}",
  "doctor.fix.backupFailed": "cannot back up the config {path}; fix abandoned (no rewrite without a backup)",
  "doctor.fix.configUnparsable": "config {path} is not valid JSON; fix abandoned (repair it manually or run setup)",
  "doctor.fix.configUnreadable": "cannot read config {path}: {message}; fix abandoned (the ❌ stands; restore file access first)",

  // ── doctor group C (pi-courier configuration, spec #337 ticket #340) ─
  "doctor.c1.missing": "config file missing (setup has never run)",
  "doctor.c.notDirectory": "path is not a directory: {path} (a directory is required; move the file or point elsewhere)",
  "doctor.c1.ok": "config file exists and is valid JSON",
  "doctor.c1.corrupt": "config file is not valid JSON",
  "doctor.c1.corruptNext": "repair the file manually or restore from the .broken backup; do not restart the bridge before it is fixed",
  "doctor.c2.ok": "all key config fields have valid types",
  "doctor.c2.bad": "{count} config field(s) have wrong types",
  "doctor.c2.gotType": "got {type}",
  "doctor.c2.next": "fix the field types (quote strings, use [] for lists); re-run pi-courier setup if unsure",
  "doctor.c2.skipCorrupt": "config is not valid JSON; field type check skipped (see C1)",
  "doctor.c3.ok": "config file permissions meet the 0600 contract",
  "doctor.c3.loose": "config file permissions too loose ({mode}); should be 0600",
  "doctor.c3.win32": "cannot confirm: Windows does not express POSIX file permissions; the 0600/0700 check does not apply",
  "doctor.c3.noFile": "config file does not exist; permission check skipped (see C1)",
  "doctor.c4.ok": "workdir exists and is writable",
  "doctor.c4.missing": "workdir is missing; create it or run setup (doctor never creates it)",
  "doctor.c4.unwritable": "workdir exists but is not writable",
  "doctor.c4.defaultOk": "default projects root exists and is writable",
  "doctor.c4.defaultMissing": "no workdir configured and the default projects root does not exist yet (created automatically on first bridge start)",
  "doctor.c4.projectNoDir": "project entry has no workdir ({room})",
  "doctor.c5.ok": "proxy configuration is valid (source: {source})",
  "doctor.c5.invalid": "proxy configuration is invalid (startup would reject it the same way)",
  "doctor.c5.next": "switch to an http:// or https:// proxy, or leave it empty for a direct connection",
  "doctor.c5.none": "no proxy configured; direct connection",
  "doctor.c6.ok": "session directory exists and is writable",
  "doctor.c6.missing": "session directory is missing (pi's --session-dir writes would fail)",
  "doctor.c6.unwritable": "session directory exists but is not writable",
  "doctor.c6.unset": "no sessionDir configured; pi's default applies (~/.pi/agent/sessions)",

  // ── doctor group D (state & directories, spec #337 ticket #340) ──────
  "doctor.d.dirOk": "self-managed directory exists with 0700 permissions",
  "doctor.d.dirMissing": "self-managed directory missing: {dir}",
  "doctor.d.dirNotDirectory": "path is not a directory: {dir} (a directory is required)",
  "doctor.d.dirLoose": "self-managed directory permissions too loose ({mode}): {dir}; should be 0700",
  "doctor.d.dirWin32Perm": "cannot confirm: Windows does not express POSIX directory permissions (existence verified)",
  "doctor.d.lockFree": "no single-instance lock (idle)",
  "doctor.d.lockHeld": "single-instance lock held by a live process (bridge running)",
  "doctor.d.lockStale": "stale single-instance lock (holder process is gone): {path}",
  "doctor.d.markerFree": "no manual-stop marker",
  "doctor.d.markerStale": "manual-stop marker leftover: {path} (the watchdog will not restart the service)",
  "doctor.d.markerHint": "if it was left unintentionally (e.g. a stop with no restart since), --fix can clear it; keep it if the stop was intentional",
  "doctor.d.pendingFree": "no pending-update leftover",
  "doctor.d.pendingStale": "pending-update receipt leftover (v{from} → v{to}; consumed on next restart)",
  "doctor.d.pendingMalformed": "pending-update.json exists but is malformed",
  "doctor.d.legacyFree": "no legacy-layout leftovers",
  "doctor.d.legacyRemnants": "{count} legacy-layout leftover(s) (pre-1.3.0 data still under ~/.pi)",
  "doctor.d.legacyNext": "restarting pi-courier migrates them automatically (idempotent, per-item failures only warn); old files are kept until the new home is verified",

  // ── doctor C/D fix actions ───────────────────────────────────────────
  "doctor.fix.chmodConfig": "tighten config file permissions to 0600",
  "doctor.fix.selfManagedDir": "self-managed directory in place (create if missing, tighten to 0700 if loose): {dir}",
  "doctor.fix.removeStaleLock": "remove the stale single-instance lock: {path}",
  "doctor.fix.notDirectory": "path {dir} is not a directory; cannot apply a directory fix — move the file first",
  "doctor.fix.lockNowLive": "the lock is now held by a live process; kept as a live lock (never stolen)",
  "doctor.fix.clearManualStop": "clear the manual-stop marker leftover: {path}",
  "doctor.fix.clearPendingUpdate": "clear the pending-update receipt leftover: {path}",

  // ── doctor groups A/G/H (install/disk/pi-side, spec #337 ticket #341) ─
  "doctor.a1.ok": "key runtime files all present (dist entry, package.json, scripts, deploy)",
  "doctor.a1.missing": "installation incomplete: {count} key file(s)/director(ies) missing (possible half-update)",
  "doctor.a2.ok": "peer packages resolvable (pi-ai, pi-coding-agent)",
  "doctor.a2.detail": "pi-coding-agent@{version}",
  "doctor.a2.missing": "peer package(s) missing or too old ({count})",
  "doctor.a2.rootUnresolvable": "package root unresolvable: {root}",
  "doctor.a3.ok": "version readable and consistent with the package-root package.json",
  "doctor.a3.missing": "cannot read own version (possible missing/misplaced dist — half-update)",
  "doctor.a3.mismatch": "version mismatch: runtime read {readout}, package-root package.json says {pkgVersion}",
  "doctor.a3.helperDown": "version helper failed to load",
  "doctor.a4.ok": "crypto native library (.node) present",
  "doctor.a4.missing": "crypto native library missing (E2EE unavailable)",
  "doctor.a4.skip": "cannot confirm: native binding check unavailable",
  "doctor.g.ok": "disk free {free} MB, above the soft threshold of {threshold} MB",
  "doctor.g.nearSoft": "disk free {free} MB, below the soft threshold of {threshold} MB (hard threshold {hard} MB) — please free up space",
  "doctor.g.belowHard": "disk free {free} MB, below the hard threshold of {threshold} MB — a running bridge will hard-exit",
  "doctor.g.unreadable": "cannot confirm: disk free space unreadable ({path})",
  "doctor.g.next": "free up disk space (e.g. journalctl --vacuum-size=100M, docker system prune)",
  "doctor.h.agentDirOk": "pi agent directory resolved",
  "doctor.h.agentDirEmpty": "pi agent directory resolved to an empty value",
  "doctor.h.engineGate": "cannot confirm: current Node does not meet pi's engine requirement; pi-side checks skipped (see B3)",
  "doctor.h.fileOk": "{file}: present and valid JSON",
  "doctor.h.fileAbsent": "{file}: absent (pi defaults apply)",
  "doctor.h.fileBroken": "{file}: present but not valid JSON",
  "doctor.h.jsonOk": "pi-side settings/auth/models all valid and readable",
  "doctor.h.jsonWarn": "some pi-side config files are corrupt (pi has built-in defaults; degraded but runnable)",
  "doctor.h.jsonFail": "pi-side credential file (auth.json) is corrupt",
  "doctor.h.credentialOk": "credentials configured",
  "doctor.h.providers": "providers: {providers}",
  "doctor.h.modelOk": "no credentials, but settings.json declares a default model",
  "doctor.h.loginHint": "pi  # log in to a provider inside pi (/login or the pi dev flow)",
  "doctor.h.noCredentialNoModel": "no credentials and no default model found (pi cannot call models)",

  // ── doctor groups E/F (network/service, spec #337 ticket #342) ────────
  "doctor.e.timeout": "cannot confirm: {what} got no response within {seconds} s (slow network is not misreported as broken config)",
  "doctor.e.whoami.name": "Matrix whoami",
  "doctor.e.whoami.ok": "Matrix credentials are valid",
  "doctor.e.whoami.unconfigured": "Matrix credentials not configured (setup not run); whoami skipped",
  "doctor.e.whoami.rejected": "Matrix credentials rejected by the homeserver (HTTP {status})",
  "doctor.e.whoami.serverError": "homeserver error (HTTP {status}); credential validity cannot be determined",
  "doctor.e.whoami.unreachable": "cannot reach the homeserver (whoami not sent)",
  "doctor.e.homeserver.name": "homeserver reachability probe",
  "doctor.e.homeserver.unconfigured": "cannot confirm: no homeserver configured",
  "doctor.e.homeserver.ok": "homeserver reachable",
  "doctor.e.homeserver.unreachable": "homeserver unreachable",
  "doctor.e.homeserver.serverError": "homeserver responded abnormally (HTTP {status})",
  "doctor.e.homeserver.next": "check the homeserver URL and the network (proxy/firewall)",
  "doctor.e.proxy.name": "proxy reachability probe",
  "doctor.e.proxy.none": "no proxy configured; direct connection",
  "doctor.e.proxy.ok": "proxy reachable",
  "doctor.e.proxy.unreachable": "proxy unreachable: {proxy}",
  "doctor.e.proxy.invalid": "proxy configuration invalid (see C5)",
  "doctor.f.notLinux": "cannot confirm: the service group only applies to Linux (systemd); on Windows use Task Scheduler",
  "doctor.f.systemctlUnavailable": "cannot run systemctl: {message} (systemd --user unavailable or no lingering; group skipped)",
  "doctor.f.startHint": "pi-courier start  # if the stop was intentional, ignore this item (see D4 for the leftover marker)",
  "doctor.f.unitMissing": "systemd unit not installed: {unit}",
  "doctor.f.unitDisabled": "systemd unit exists but autostart is not enabled: {unit}",
  "doctor.f.unitEnabled": "systemd unit enabled",
  "doctor.f.active": "service running (active)",
  "doctor.f.inactive": "service not running (inactive)",
  "doctor.f.nodeOk": "the node pinned in the unit matches the current runtime path",
  "doctor.f.nodeDrift": "the node path pinned in the unit has drifted (unit still points at the old node after an upgrade)",
  "doctor.f.nodeDriftDetail": "unit: {unit} / current: {current}",
  "doctor.f.nodeNoUnit": "unit not installed; node path comparison skipped (see F1)",
  "doctor.f.nodeUnparsable": "cannot confirm: no parsable ExecStart in the unit",
  "control.error.badRequest": "malformed request",
  "control.error.notFound": "unknown control endpoint path",
  "control.error.unauthorized": "invalid control token",
  "control.error.notReady": "the bridge is not connected to Matrix yet; cannot send",
  "control.error.notEnabled": "file sending is not enabled (Matrix is not configured)",
  "control.error.unknownTarget": "cannot resolve the target room: {target}",
  "control.error.currentTargetHint": "If the file belongs elsewhere, pass --to <project>.",
  "control.error.availableProjects": "available projects: {projects}",
  "control.error.roomIdNotAllowed": "v1 supports three target classes only: the current chat, a project name, or a trusted user's MXID; room IDs/aliases are not accepted",
  "control.error.dmFailed": "could not find or create a DM with {user}: {message}",
  "control.error.targetNotJoined": "the bot is not in the target room: {room}",
  "control.error.untrustedUser": "not a trusted user: {user}",
  "control.error.fileNotFound": "file not found: {path}",
  "control.error.fileNotRegular": "only regular files can be sent: {path}",
  "control.error.fileForbidden": "this file is not allowed to be sent: {path}",
  "control.error.fileTooLarge": "file exceeds the limit ({max} MB): {path}",
  "control.error.tooManyFiles": "at most {max} files per send",
  "control.error.captionTooLong": "the caption is limited to {max} characters",
  "control.error.e2eeUnavailable": "encryption is unavailable for this encrypted room; refusing to send",
  "control.error.sendFailed": "send failed: {message}",
  "control.cli.sent": "sent {name} ({size} bytes) → {eventId}",
  "control.cli.failed": "send failed [{code}]: {message}",
  "control.cli.noBridge": "the bridge is not running, or this environment has no control endpoint/token",
  "control.cli.usage": `Usage: pi-courier send --file <path> [--file <path> ...] [--caption <text>] [--to current|<project>|@user:server] [--json]

  Without --to, files go to the current chat; --to <project> targets that project room; --to @user:server targets a trusted user's DM.
  Manual use (no bridge-injected environment) reads the control file from the state directory.`,
};

export default en;
