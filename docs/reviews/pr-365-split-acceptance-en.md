# Split-PR acceptance checklist (companion to the review)

Order we suggest: **#1 messaging → #2 mentions-trusted → #4 verify (rebase off the jail stack) → #3 jail (last)**.
The four branches are currently stacked (#1 on master, #2 on #1, #3 on #2, #4 on #3). Please reopen them, retarget each base to `develop` after the previous merge, or rebase them independently.

## Definition of done (every PR)

- [ ] `npm run lint` / `npm run typecheck` / `npm run build` pass with the exact repo commands
- [ ] `npx vitest run --maxWorkers=2` fully green (avoid parallel-timeout noise)
- [ ] CI ubuntu-latest green and windows-latest green
- [ ] PR description reflects what the code actually does (no "all green" / "read-only" claims that are not true)
- [ ] Every behaviour change has a test; "feature off = previous bytes" claims have assertions
- [ ] For anything touching config/identity: the merge notes include a backup/rollback step

---

## #1 — messaging surface

**Must**
- [ ] Register `/toggletags` in `COMMAND_REGISTRY` (`guest:"blocked", stage:"adminCommands"`), update the guest-policy snapshot, README (EN+ZH) and `docs/DEVELOPMENT.md`.
- [ ] `mentionAsker`: capture the asker at prompt/turn start, not the mutable `ReplyTarget`; add a two-sender test (A asks, B interjects, answer still tags A).
- [ ] `HANDLE_RE`: negative look-behind for email-localpart chars; tail boundary accepts full-width punctuation/Markdown; fix MXID truncation (`@ada:example.org，` must not become `ada:example`); table-driven tests for `请@ada看一下`, `辛苦，@ada 看下`, `ping @ada。`, `**@ada**`, `@ada:example.org，`.
- [ ] Member lookup timeout must not cache `[]` for 60s.
- [ ] Restart must stop only that rpc's typing beats and send `typing:false`.
- [ ] Empty-turn notice should reuse the asker calculation and carry `m.mentions` (or document that it deliberately does not).
- [ ] Clarify/fix the 30-minute heartbeat cap (per room vs per turn; long single turn is currently stopped while working, multi-turn loops never cap).
- [ ] Remove the dead `router.turn.empty.compacted` key.
- [ ] Code stripping: multi-backtick spans, unclosed fences to EOF, indented code.
- [ ] Chinese README: add the empty-turn/`notifyEmptyTurn` section from the English README.
- [ ] Gate Windows tests with `skipIf(win32)` or use `path.join`.

**Tests**
- [ ] Chinese/full-width/Markdown handle cases and truncation.
- [ ] Two-sender asker; long answer only first chunk carries mentions.
- [ ] Heartbeat restart and 30-minute boundary; empty-turn mid-loop with `hideToolCalls:true`.

---

## #2 — mentions-trusted

**Must**
- [ ] DM `/enable <room> all`: add the `isAdminUser` gate (or change the docs to "trusted users may enable `all` in DMs").
- [ ] Alias normalisation guard case-insensitive (`/^\/(enable|disable)(\s|$)/i`); tests for `/ENABLE #alias`, `/Disable #alias`.
- [ ] setup: warn/reject a bad mode suffix instead of storing a dead room key.
- [ ] Spec/DEVELOPMENT: change "add a mode in one place" to "validation is single-sourced; help texts need syncing" (6 i18n strings still hard-code the list).
- [ ] Test fixtures: use `ChannelMode` instead of the hand-written three-value union.

**Tests**
- [ ] In-room: stranger mention ignored, trusted without mention ignored, trusted with mention triggers.
- [ ] DM: non-admin `/enable ... all` rejected.
- [ ] Element mention pill (`m.mentions`) equivalent to a typed MXID.
- [ ] setup parsing with a room id containing colons and all four modes.

---

## #4 — verify

**Must**
- [ ] Write the key bundle **before** uploading the identity (generate → self-check → save → upload → sign).
- [ ] If the save fails, print an explicit state ("identity not uploaded" vs "identity uploaded but keys not saved") and a recovery instruction.
- [ ] `--force`: second confirmation (or rename `--reset-identity`), `0600` `.bak` of the old bundle, dedicated warning.
- [ ] Parse all flags as `name=value`: `--sign=ID`, `--bootstrap=1`, `--force=1` must not silently fall back to the read-only report.
- [ ] `--sign=` and missing `--device`/`--password-file` values: usage error.
- [ ] `fetchOwnDevices`: check `response.ok`; distinguish "query failed" from "no devices".
- [ ] Empty account with `--sign`: explicit warning; no silent `0===0` exit 1.
- [ ] Bare 405 (no error body): also try PUT (or switch on errcode).
- [ ] UIA: pick a flow that contains `m.login.password`; report unsupported flows instead of faking `auth.type`.
- [ ] `writeKeyBundle`: unique temp name, fchmod before rename, fsync file+dir, tighten/warn on an existing directory.
- [ ] `--password-file`: check POSIX permissions (reject or warn on 0644).
- [ ] Windows: `skipIf(win32)` the 0600 assertions; `keyBundleStatus` reports "permission model does not apply".
- [ ] README/spec: correct `--force`, `--sign` exit code, `--device` + `--sign` combination.

**Tests**
- [ ] Injected `saveKeyBundle` failure after upload (state visible, recovery hint).
- [ ] `--force` with an existing identity (confirmation/backup/warning).
- [ ] Empty account `--sign`, `--sign=X`, `--bootstrap=1`, bare 405, UIA flows, password-file permissions.

---

## #3 — channel jail (security rework; merge last)

Each blocker needs a regression test that would fail before the fix.

**Blockers**
- [ ] Normalise paths exactly like pi (`@`, `file://`, `~`, Unicode spaces, win32 drive paths); `write`/`edit`/`read` cannot escape.
- [ ] bash: distinguish read/write destinations (redirect targets, `rm/cp/mv/tee/chmod/ln/install/sed -i/dd/touch/mkdir`); destinations outside root/home refused.
- [ ] Jailed child environment allowlist; never pass `PI_MATRIX_ACCESS_TOKEN` (or provider keys not required by pi).
- [ ] Symlink + `..`: do not lexically collapse `..` before realpath; `ln -s /usr usr` + `usr/../…` must be refused.
- [ ] `~user` and brace expansion: at least `~user` resolves to the real home; brace expansion documented/rejected.
- [ ] Unknown/MCP tools: recurse over string values (arrays, nested objects, relative traversal, win32 absolute).
- [ ] `/pmctl mv` on a guarded project: run the same directory rules as bind/guard + one-directory-one-jail.
- [ ] Narrow the allow list: `skills/`, `AGENTS.md` (optional `settings.json`); exclude `auth.json`, `mcp-auth.json`, `sessions/`, `extensions/`.
- [ ] Guarded rooms can read attachments (read-only allow or copy into the jail).
- [ ] `jailPathProblem`: reject overlaps with `runtimeLayout().configDir/stateDir/dataDir` and `piAgentDir()` (realpath, both directions); reject non-directory targets.
- [ ] Single-project unguarded bind: reply/README say "takes effect after `guard on`", or make the binding authoritative.
- [ ] `unbind` while `guard:on`: refuse (or confirm), consistent with `rm`.
- [ ] Parent/child guarded roots, symlinked roots, case-insensitive filesystems: canonicalise with realpath and reject overlaps.
- [ ] spawn layer revalidates `guard:true` config (hand-edited config cannot create a fake jail).
- [ ] `cat $PI_CODING_AGENT_DIR/auth.json` must be refused (narrow allow + scan the variable).
- [ ] Declare jail POSIX-only; `guard on` refuses on win32 (or explicitly says "no protection"); jail tests `skipIf(win32)`.
- [ ] Docs: `channel-jail.md` promises ("writes to root/home only", "cannot install extensions", "config/token protected") must match the implementation.
- [ ] Tests: bash writes to allow/system; `@`/`file://`; symlink+`..`; `~user`; unknown-tool arrays/nesting; `mv` to `/`/`~/.ssh`; attachments; XDG roots; parent/child roots.

**Should**
- [ ] `jailHomeFor`: full room-id hash, no truncation collisions.
- [ ] realpath the policy root/home/allow and `sameWorkdir`/`inside`.
- [ ] Treat `grep/find/ls` as readers.
- [ ] `on()` missing: fail closed or report to the management room.
- [ ] `setProjectGuard`: no process stop when the state is unchanged.
- [ ] `bind` label: run `validateProjectLabel`.
- [ ] `rm` guarded pre-check resolves aliases.
- [ ] `bridgeRoot` matches the startup `--workdir`.
- [ ] `isProjectRoom` returns true for guarded single-project rooms (pinning + queue snapshots).
- [ ] Document that the guard is a path-shape recogniser, not an OS boundary; hostile participants still need a container.

---

## How we will verify

- Re-run lint/typecheck/build and `vitest --maxWorkers=2`; check both CI legs.
- Re-run our reproductions for every P0/P1: `@`/`file://`, bash write, env token, symlink+`..`, verify save failure, `--sign=ID`, `mv`, unbound `this`, XDG roots.
- Spot-check that each new regression test fails on the old commit.
- Merge only after that; #1/#2 first, verify next, jail last.

Thanks — the design work is solid; this checklist is about making the jail's guarantees match its documentation before it reaches a shared channel.
