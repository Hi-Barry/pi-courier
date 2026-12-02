Thanks — this round is a real improvement, and most of the list is verifiably closed.

**What I re-ran on `d06881d` (Linux, local):** `npm run lint`, `npm run typecheck` (both `tsconfig.json` and `tsconfig.test.json`), `npm run build` green; `npx vitest run --maxWorkers=2` → **2202 passed, 4 skipped, 0 failed**, twice. I also drove the compiled guard with a real `bash` and the real CLI against a fake homeserver, so the findings below are end-to-end, not just unit-level.

**Verified closed:** `@`/`file://`; path-shaped bash write targets (`> <agent>/auth.json`, `rm -rf <agent>/extensions`); the environment allowlist (`PI_MATRIX_ACCESS_TOKEN` is `""` in the child); `~user`; brace expansion; nested unknown tools with absolute paths; `/pmctl mv`/`unbind`/nested roots/state dirs; attachments; save-before-upload and the kept-bundle messages; `--force` confirmation + 0600 `.bak`; `--sign=ID` / `--bootstrap=1` usage errors; `fetchOwnDevices` status; bare-405 PUT; UIA flow choice; `readKeyQuery` without `usage`; `typing=false` on restart; asker-at-turn-start; DM `all` admin; `/toggletags` registration. Thank you for the load-bearing-test discipline — it shows.

**One new P0 in `verify`, introduced by the flag parser.** `parseVerifyArgs` maps booleans with `name.slice(2)` (`src/verify/cli-flags.ts:75`), so `--dry-run` writes `args["dry-run"] = true` and leaves `args.dryRun` false. The dispatcher passes `dryRun: flags.dryRun`, so `verify --bootstrap --dry-run` now performs a real bootstrap. Measured with the real CLI against a fake homeserver, fresh account and state dir:

```
node dist/cli.js verify --bootstrap --dry-run
exit 0
state/pi-courier/cross-signing.json exists (0600)
POST /keys/device_signing/upload   CHECK bundleAtUpload=true
POST /keys/signatures/upload       CHECK bundleAtUpload=true
```

`README.md:708` and `README.zh-CN.md:693` both say “upload nothing”. That is worse than the silent-ignore this parser replaced: the user follows the documented safe path and publishes an identity. The suite misses it because the dry-run unit test calls `runBootstrap({ dryRun: true })` directly, bypassing the parser, and the parser test never asserts `args.dryRun`. Fix the mapping (`--dry-run` → `dryRun`, or a name→key table) and add a parser assertion plus a CLI-level test that `--bootstrap --dry-run` makes zero requests and writes no file.

**Four guard escapes still block the jail split.** Items 1–3 are the write/`..`/unknown-tool shapes the review asked about; item 4 is the scanner’s quoted-token limit.

**1. A write target that is not path-shaped is collected and then never judged.** `decideToolCall` adds bash write targets to `writes` (`rules.ts:522`), but the verdict loop only walks `candidates` (`:544`); `writes` matters only when a candidate happens to equal it (`:559`). `operandPaths()` (`:376-386`) also drops bare relative operands, so `cp`/`mv`/`rm`/`tee` targets never reach `writes` at all. With a pre-existing `data -> <outside>` in the project, one command writes outside — no `..`, no quoting:

```
echo ONE > data/one.txt        -> ALLOW, wrote <outside>/one.txt
cp source.txt data/copied.txt  -> ALLOW, wrote <outside>/copied.txt
mv source.txt data/moved.txt   -> ALLOW, moved to <outside>/moved.txt
tee data/tee.txt < source.txt  -> ALLOW, wrote <outside>/tee.txt
rm data/to-delete.txt          -> ALLOW (would delete outside)
```

I ran the first four through the compiled guard and a real shell; the outside files exist. Fix: after collecting `writes`, classify every entry (`classifyResolved` + `isWritable`), not just candidates; and stop filtering operands through `isPathShaped()`.

**2. `..` after a symlink still escapes when the path is absolute or `~`-rooted.** Your `realish()` is right, but the input is normalised before it sees it:

- `src/guard/rules.ts:176` — absolute paths go through `path.resolve(text)`, which cancels `usr/..`.
- `src/guard/rules.ts:150` and `:167` — `~/` and `$HOME/` go through `path.join(...)`, same collapse.

With `<root>/usrlink -> /tmp/victim`:

```
echo pwn > <root>/usrlink/../victim/.ssh/authorized_keys   -> ALLOW
cat      <root>/usrlink/../victim/.ssh/authorized_keys     -> ALLOW
echo pwn > ~/link/../victim/.ssh/authorized_keys           -> ALLOW
```

`decideToolCall` judges `<root>/victim/...`; the kernel reads `<victim>/...`. The relative spelling (`escape/../outside/secret`) is fixed and tested; the absolute and `~` spellings are not. `usrlink` does not have to be created by the session — a bound repo can already contain an outside-pointing link (a linked `data/` directory or a workspace `node_modules`). Fix: don't call `path.resolve`/`path.join` before `realish()`; concatenate raw (`home + "/" + rest`, and pass absolute text through) and let the component walk apply `..`. Add both spellings to the symlink test.

**3. A bare relative token is never scanned**, so a pre-existing outside-pointing symlink in the bound repo is a read path:

```
cat node_modules/<pkg>/file      # node_modules -> a store outside the root
cat secrets/shadow               # secrets -> /etc
```

`pathsInCommand()` returns `[]` for these because `isPathShaped()` (`rules.ts:291-306`) requires `/`, `..`, `~`, `$`, a drive letter, etc. Unknown tools have the same hole: `{opts:{file:"secrets/shadow"}}` is allowed. Judging every token that contains `/` closes it; a bare word resolves inside the root, so the noise is small.

**4. Quoted shell text is invisible to the scanner:**

```
cat /etc/shadow                                -> BLOCK
bash -c 'cat /etc/shadow'                      -> ALLOW
python -c 'print(open("/etc/shadow").read())'  -> ALLOW
```

`tokenize()` makes the quoted text one token, so `isPathShaped()` is false. The threat model says an injected instruction that reads a credential by path is stopped; this is the same literal path with quotes around it. At minimum scan quoted tokens for path-shaped content, or move that row to “partly” and say why.

These chain: `node -e 'require("fs").symlinkSync("<outside>","secrets-out")'` and `bash -c 'ln -s <outside> secrets-bash'` are both ALLOW, then `cat secrets-out/secret.txt` and `echo CHAINED > secrets-out/written.txt` are ALLOW. So even with no pre-existing symlink, two commands give arbitrary read/write outside the root. I verified the Node and bash variants through the compiled guard and a real shell.

**Smaller, same feature**

- `guardRootProblem()`’s return type includes `"bridge"` (`spawn.ts:137`) but no branch returns it. The pmctl surface refuses a root that contains the bridge; the spawn re-check does not, so a hand-edited `guard:true` on the bridge’s own tree can rewrite `dist/guard/extension.js` for the next spawn.
- `guardPathProblem()` accepts an existing regular file (no `isDirectory`); spawn then refuses to start, after the reply said “guard on”.
- `guardHomeFor()` still truncates the room id to 24 characters (`rules.ts:120-123`); two long ids can share one home.
- `echo $PATH` is refused (an unknown `$VAR` is judged as a root-level path), while `$HOME` works. `PATH`/`TMPDIR`/`TERM` are in the child allow list but unusable in commands — a false positive worth fixing while you are in the file.

**Messaging**

- `HANDLE_RE` still misses no-space Chinese: `extractHandles("请@ada看一下")` and `"你好@bob"` → `[]`. Both boundaries use `\p{L}`, so a CJK letter next to the handle kills the match. The test uses `請 @ada` (with a space), not the review’s `请@ada看一下`. ASCII localpart boundaries (`(?<![A-Za-z0-9._%+-])` plus an ASCII tail) fix it and keep the e-mail/npm exclusions.
- `message-router.ts:968` passes `roomOps.resolveRoomId` unbound; `normalizeChannelArgument` calls it as a function, `this` is lost, the `TypeError` is swallowed and `/enable #alias:server all` still stores the alias verbatim. Bind it (`roomOps.resolveRoomId.bind(roomOps)`) or make `resolveRoomId` an arrow property. The guard alias path in the same file is correct, which is why the tests pass.

**Split: split now.** Four PRs in the order `#1 messaging → #2 mentions-trusted → verify → jail`, jail last. The four branches still point at the pre-fix commits (`cd8c961`, `5b9cc83`, `91ff14d`, `856db5c`); the new fixes exist only on `d06881d`, so this is the rebase you described — with one wrinkle: `79cd801` mixes router (#1) and verify (#4), and `206213c` spans #1/#2 and guard-file imports, so those need hunk-level splitting. Keep #365 as the umbrella if useful, but we will not merge it as one PR; each split needs its own gates and rollback. `verify` should not land until the `--dry-run` fix is in — it is a one-line parser change plus a test.

**CI.** The runs for `9974e1c` and `d06881d` are `action_required` (fork approval), so neither Ubuntu nor Windows has executed on the new head, and the last executed run (`856db5c`) was the old Windows failure. The runs need a maintainer’s approval before they execute; once approved, please make both legs green — the POSIX-only skip is the right shape for Windows.

The rest of your “still open” list is fine to carry into the split PRs. Note that #1’s acceptance list still includes the member-timeout cache, the empty-turn `m.mentions`, the 30-minute cap, the Chinese README section and the `docs/DEVELOPMENT.md` command list, so it is not done by that checklist yet.
