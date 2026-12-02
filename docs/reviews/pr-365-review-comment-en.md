# PR #365 — review comment (English, ready to post)

Thanks for the design docs, the tests and the clear commit split — the four features are well organised, and on Linux the gates pass: `npm run lint`, `npm run typecheck`, `npm run build`, and `vitest run --maxWorkers=2` (2166 passed, 4 skipped, 0 failed; develop baseline: 2010 passed). The branch is based on the current `develop` HEAD, there are no merge conflicts, no deleted files and no dependency changes.

We did a file-by-file audit of all 60 changed files, plus runtime reproductions against the built artifacts, a fake homeserver for `verify`, and a real pi process for the guard. Unfortunately **this cannot be merged as-is**: the channel jail has several simple escapes, one of which reaches host code execution, and `verify` has an identity-loss window. We'd like to proceed with the four split PRs you prepared, with the fixes below.

## What we verified

- Linux gates: lint / typecheck / build green; full test suite green.
- CI: ubuntu-latest green. **windows-latest red** — 12 failures: 4 are pre-existing on `develop` (`tests/doctor-fix.test.ts`, POSIX 0600 semantics); 8 are added by this PR (jail tests assume `/` separators; verify tests assert 0600 on Windows).
- Guard loads in real pi (`[pi-courier jail] guarding …`).
- `verify` and `verify --bootstrap --force` work end-to-end against a fake homeserver; `--dry-run` writes nothing.
- No textual conflict with `develop`; no `package.json`/lockfile/scripts/deploy/CI changes.

## Must fix — channel jail (P0)

**1. `@...` and `file://` paths are judged differently than pi executes them (arbitrary host write/read).**
`src/jail/rules.ts:99-121` resolves only `~`, `$HOME`, absolute and relative strings. pi's `normalizePath` strips a leading `@` and converts `file://` to an absolute path (`utils/paths.js:59-81`); all built-in tools use `resolveToCwd(..., {stripAtPrefix:true})` (`write.js:31`, `edit.js:94`, `read.js`).

Reproduced with the built guard:

```
write {path:"@/home/user/.ssh/authorized_keys"}       -> guard allows (checked <root>/@/home/...)
write {path:"file:///home/user/.ssh/authorized_keys"} -> guard allows (checked <root>/file:/home/...)
pi resolveToCwd(same input)                           -> /home/user/.ssh/authorized_keys
```

Please normalise with the same rules pi uses (or reuse `normalizePath`/`resolveToCwd`) before judging, and add `@`/`file://` regression tests.

**2. bash is always treated as a reader, so redirects/rm/cp/tee can write the read-only allow and system paths (host code execution).**
`src/jail/guard.ts:74` passes `writing = toolName !== "bash" && toolName !== "read"`; `rules.ts:283-285` only checks `isWritable` when `writing` is true. Reproduced:

```
echo pwn > <agentDir>/auth.json     -> allowed
rm -rf <agentDir>/extensions        -> allowed
echo hi >> /etc/resolv.conf         -> allowed
```

The allow list is the host pi agent directory (`src/jail/spawn.ts:66-70`), which contains `extensions/` and `auth.json`; pi loads extensions on the next start and treats `auth.json` keys prefixed with `!` as commands (`docs/providers.md:73`). This defeats the central "read-only agent directory" promise of `docs/specs/channel-jail.md:73`.

Please distinguish read/write destinations for shell commands (redirect targets, and write forms such as `rm/cp/mv/tee/chmod/ln/install/sed -i/dd/touch/mkdir`), and add a bash-write regression test.

**3. The jailed child inherits the bridge's full environment; `bash env` exposes the Matrix access token.**
`src/rpc/pi-rpc.ts:434-462` overrides only five keys; the upstream `RpcClient` composes `{...process.env, ...options.env}` (`rpc-client.js:44`). `deploy/pi-courier.service:19` supports `EnvironmentFile=-/etc/pi-bridge.env`, which the same file documents as a place for `PI_MATRIX_ACCESS_TOKEN`; `src/config.ts:134-137` reads it. `env` and `cat $PI_CODING_AGENT_DIR/auth.json` are both allowed by the guard.

Please spawn jailed processes with an explicit environment allowlist (PATH/HOME/TERM/LANG/proxy) and never pass the bridge's Matrix token (or provider keys that are not required by pi).

**4. Symlink + `..` escapes the jail because the guard lexically collapses `..` before `realpath`.**
`src/jail/rules.ts:115-139` calls `path.resolve(cwd, text)` first, which cancels `usr/..`; the kernel follows the symlink first and then applies `..`. Reproduced with a real filesystem:

```
ln -s /usr <root>/usr                 # "ln -s /usr usr" is allowed by the guard
guard judges "usr/../etc/hostname"    -> <root>/etc/hostname (allowed)
kernel reads root/usr/../etc/hostname -> /etc/hostname
```

Please do not normalise `..` lexically before resolving symlinks; use the raw string and let the realpath walk follow kernel semantics (or reject paths containing `..` after a symlink). Add a regression test.

**5. `~user` and brace expansion bypass the bash scanner (P1).**
`rules.ts:183-190` only recognises `~`, `~/`, `$HOME`, `/`, `..`. `cat ~barry/.ssh/id_rsa` and `cat {/home/barry,/etc}/...` yield `checked: []` and are allowed. Please treat `~<user>` as a path and document brace expansion as a known limitation (or reject it conservatively).

**6. Unknown/MCP tools only scan top-level strings (P1).**
`rules.ts:269-274` misses arrays, nested objects and relative traversal: `{paths:["/etc/passwd"]}`, `{file:"foo/../../etc/passwd"}`, `{opts:{file:"/etc/passwd"}}` all pass. Please recurse over string values and include `/../` and win32 absolute forms.

**7. `powershell` is not handled (P1; can be resolved by declaring jail POSIX-only).**
pi has a `PowerShellToolCallEvent` (`types.d.ts:903`); the guard only special-cases `bash`. For now we'd prefer the jail to be explicitly POSIX-only: document it, make `guard on` refuse on win32, and `skipIf(win32)` the jail tests. Do not advertise jail protection on Windows.

## Must fix — channel jail (P1)

**8. `/pmctl mv` bypasses every jail directory rule.**
`src/rpc/pmctl-controller.ts:778` only runs `resolveProjectPath`/`win32WorkdirError`, then `updateProjectWorkdir`; `src/rpc/project-manager.ts:386-390` keeps `guard:true` and the next spawn uses the new workdir as the jail root. One `mv` can move a 🔒 room to `/`, `~/.ssh`, or a non-existent directory (spawn creates it). Please run the same `jailPathProblem` + one-directory-one-jail checks whenever the target entry is guarded.

**9. The allow list is the whole agent directory (provider credentials and session history).**
`src/jail/spawn.ts:66-70` allows `piAgentDir()` entirely, including `auth.json` (API keys/OAuth tokens), `mcp-auth.json`, `sessions/` (host pi transcripts of other rooms/projects), `extensions/` and `settings.json`. Please narrow it to what tools actually need (`skills/`, `AGENTS.md`, optional `settings.json`) and exclude credentials/extensions/sessions. Note that pi itself still reads `auth.json`; the guard only filters tool calls.

**10. Guarded rooms cannot read attachments.**
Attachments live under `dataDir/attachments` (`src/paths.ts:123`, `src/config.ts:447-448`), and the router injects absolute paths into the prompt (`message-router.ts:307-315`). `jailSpawnOptions` does not allow that directory, so `read` returns "outside the jail". Please add the room's attachment directory (read-only) to the allow list, or copy attachments into the jail.

**11. `jailPathProblem` does not protect the bridge's config/state/data roots.**
`src/rpc/pmctl-controller.ts:729-752` only checks `/`, `$HOME`, `~/.ssh`, `~/.pi`, and `store.workdir`. On Linux the config lives at `~/.config/pi-courier/pi-courier.json` (contains `matrix.accessToken`), state at `~/.local/state/pi-courier` (audit logs, jail homes), data at `~/.local/share/pi-courier` (matrix crypto store, attachments). All are accepted as jail roots. Please reject overlaps with `runtimeLayout().configDir/stateDir/dataDir` and `piAgentDir()` (realpath), and reject non-directory paths.

**12. Single-project `/pmctl bind` without guard is a no-op, but the reply/README say otherwise.**
`src/rpc/project-manager.ts:133` only gives a room its own process when `multiProject || entry.guard`. In single-project mode with `guard:false` the room still uses the shared process, yet the reply says "only the directory is limited — a separate cwd is not confinement" and README says the room gets its own process. Please either make the reply/README say "takes effect only after `guard on`", or make the binding authoritative in single-project mode.

**13. `/pmctl unbind` skips the guarded check that `/pmctl rm` enforces (P2).**
`pmctl-controller.ts:637-653` removes a guarded project without warning; the result (instance stopped, directory left, guard config gone) is exactly what `rm` refuses. Please refuse `unbind` while `guard` is on and point to `guard off`, or require confirmation.

**14. Parent/child guarded roots and symlinked roots are not checked.**
`sameWorkdir`/`inside` (`pmctl-controller.ts:114-124`) are string comparisons; `/srv` and `/srv/b` can both be guarded, and a symlinked root makes the guard reject all legitimate work (root is not realpath'd while candidates are). Please canonicalise with realpath and reject parent/child overlaps.

## Must fix — verify (P0/P1)

**15. Private keys are written only after the identity is uploaded; an interruption loses the identity.**
`src/verify/bootstrap-runner.ts:102` uploads, `121-138` signs devices, and only `140` calls `saveKeyBundle`. The PR description claims the key file is written `0600` *before* the keys exist, but the code has no such step; `docs/specs/verify-device.md:79-83` also lists the key write as step 5.

Reproduced against a fake homeserver with an unwritable state directory:

```
identity uploaded
device signed
fatal: EACCES ... cross-signing.json.tmp
bundle exists? NO
```

The account is now published with no local private keys; the next `--bootstrap` refuses because the identity exists, and `--force` would reset the identity. Please write the bundle before uploading (after the self-check), and on upload failure keep the file and print a clear recovery hint.

**16. `--force` silently resets a published identity and overwrites the only key bundle.**
`bootstrap-runner.ts:46-56` skips both refusal gates; `saveKeyBundle` replaces the old file; there is no confirmation, no backup and no dedicated warning. Please add a confirmation (or rename to `--reset-identity`), write a `0600` `.bak` of the old bundle, and document the real consequence.

**17. `--sign=ID` / `--bootstrap=1` pass validation but silently do nothing.**
`src/verify/cli-flags.ts:18-20` treats `--sign=ABC` as known by splitting on `=`; `src/cli.ts:417/422` uses `args.includes("--sign")`, so the write branch is skipped and the read-only report is printed with exit 0. Reproduced. Please parse flags as `name=value` consistently for all flags, and reject `--sign=` with a usage error; add dispatch-level tests.

## Must fix — messaging / auth (P1)

**18. `mentionAsker` tags the latest prompter, not the asker of the turn.**
`message-router.ts:1895` reads `target.userId`, but every handled message rebinds `ReplyTarget` (`1649-1653`). In a multi-user room, A starts a task, B sends any accepted message, and A's final answer tags B. Please capture the asker at prompt/turn start and use that for `m.mentions`.

**19. `HANDLE_RE` misses Chinese/full-width/quoted/Markdown handles and can truncate MXIDs.**
`src/mentions/handles.ts:30` only recognises ASCII boundaries. Reproduced: `请@ada看一下`, `辛苦，@ada 看下`, `ping @ada。`, `**@ada**` → `[]`; `cc @ada:example.org，谢谢` → `["ada:example"]`. Please use a negative look-behind for email-localpart characters and a tail boundary that accepts full-width punctuation/Markdown, and add table-driven tests.

**20. `/toggletags` is missing from `COMMAND_REGISTRY`.**
`src/command-registry.ts:88-96` registers the other three toggles but not `/toggletags`; guest policy allows unregistered commands (`guest-policy.ts:34-38`) and the message reaches `rpc.prompt`. README lists it as guest-blocked with audit. Please register it as `{guest:"blocked", stage:"adminCommands"}`, update the guest-policy snapshot and README/DEVELOPMENT.

**21. DM `/enable <room> all` has no admin gate.**
`src/auth/admin-commands.ts:171-184` only requires a trusted user; the `all` + `!isAdminUser` check exists only in the in-room path (`message-router.ts:1069`). The spec/README/help say `all` is admin-only. Please add the gate (or correct the docs).

## Must fix — CI

**22. Windows CI is red because the new tests assume POSIX.**
The failures are in `tests/jail-rules.test.ts:170`, `tests/jail-spawn.test.ts:66/83/109/114`, `tests/verify-bootstrap.test.ts:195/322`, `tests/verify-cross-signing.test.ts:151`. If jail is POSIX-only, `skipIf(win32)` those tests and use `path.join` where appropriate; for verify's 0600 assertions, follow the repo's existing `it.skipIf(process.platform === "win32")` convention. The 4 other Windows failures in `tests/doctor-fix.test.ts` are pre-existing on `develop`, not yours.

## Should fix

The full list is long; the main categories are:

- mention handle timeout cached as an empty member list for 60s (`mentions/outbound.ts:66`);
- typing heartbeat restart stops every room's beat without sending `typing=false` (`message-router.ts:1694-1697`);
- the 30-minute cap is per `turn_start`, so a long single turn is stopped while working and a multi-turn loop never caps;
- the empty-turn notice bypasses `dispatch`, so it carries no `m.mentions`;
- `markRead` is unordered and can regress the read marker;
- encrypted rooms cannot expose `m.mentions` to server push rules (document the E2EE limitation; do not put the mention in plaintext);
- `m.mentions` is MSC3952, not MSC3089;
- canonical JSON sorts by UTF-16 code unit instead of code point;
- `readKeyQuery` throws on a cross-signing document without `usage`;
- `fetchOwnDevices` does not check HTTP status;
- `--sign` with no devices exits 1 silently;
- 405 without an error body does not try PUT;
- UIA flows are flattened;
- password-file permissions are not checked;
- the key bundle uses a fixed `.tmp`, no fsync, and does not tighten an existing directory;
- `/update` has no `isAdminUser` gate (pre-existing, but worth aligning with `/login`/`/pmctl`);
- spec cross-references and test counts need corrections (`mention-handles.md:4`, `asker-mention.md:11/85`, `status-footer-toggle.md:1`, `typing-heartbeat.md:1`, `channel-jail.md:162/164`);
- the Chinese README is missing the empty-turn section and the jail security details from the English version.

## What we'd like to do

1. Reopen the four split PRs and retarget/rebase them so they can land independently (`#1 → #2 → verify → jail` is the order we'd suggest).
2. Fix the P0/P1 items above in the corresponding PRs; add the regression tests listed (especially the jail escapes and the verify key-write window).
3. Make CI green on ubuntu **and** windows (with jail declared POSIX-only).
4. We will re-review each PR and re-run our reproductions before merging. #1/#2 can land first; `verify` after the three fixes; `jail` last, after an independent security pass.

We're happy to review the split branches directly, or to re-review this PR if you prefer to keep it as one. The design work here is good; the security model of the jail just needs to match what the docs promise before it goes into a shared channel.

Thanks!
