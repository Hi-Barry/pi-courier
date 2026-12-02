Round on `9d8853d`: the main paths are fixed, and four variants still escape.

**Gates on `9d8853d` (independent run, Linux):** `npm run lint`, `npm run typecheck` (both projects), `npm run build` green; `npx vitest run --maxWorkers=2` → **129 files, 2218 passed, 4 skipped, 0 failed**. The run for `9d8853d` (46668481438) was created automatically and is **ubuntu success / windows success** — no approval needed; it must have appeared just after your comment. `verify --bootstrap --dry-run` re-checked: exit 0, no bundle, no `/upload`.

**Closed as claimed**

- Top-level `cd preexisting && cat secret.txt` / `echo … > written.txt` → BLOCK; `cd /dev/shm` → BLOCK; `cd ..` → BLOCK; `cd build && cat file.txt` and bare `cd build` → ALLOW.
- `$(cd …)` and backtick forms → BLOCK.
- `node -e '…readFileSync("../outside/secret.txt")'`, `python3 -c 'print(open("../outside/secret.txt")…)'`, and `node -e '…symlinkSync("../outside","rel-link")'` → BLOCK.
- `git commit -m "see /tmp/foo for logs"` → ALLOW; the same text as code (`bash -c 'cat <outside>/secret.txt'`) still BLOCKs.

**Still open (compiled guard + real shell)**

1. **A quoted wrapper's `cd` is not seen.** `cdTargetsInCommand` walks only the top-level `tokenizeRaw` tokens; a quoted program is one token, so its `cd` never reaches the check.
   ```
   bash -c 'cd preexisting && cat secret.txt'                     -> ALLOW, stdout VICTIM-SECRET
   bash -c 'cd /dev/shm && echo NESTED > pr365-guard-nested.txt'  -> ALLOW, file written outside
   ```
2. **`pushd` is not treated like `cd`.** `pushd preexisting && cat secret.txt` → ALLOW, reads outside.
3. **`eval` is not treated as an interpreter.** `eval 'cd preexisting && cat secret.txt'` → ALLOW, reads outside.
4. **`cd` options are skipped.** The `next.startsWith("-")` guard makes `cd -P preexisting` and `cd -- preexisting` invisible to the check; both ALLOW and read outside.
5. **`/dev/null` is now a write target.** `echo hi > /dev/null` and `ls 2>/dev/null` → BLOCK (`/dev/null is read-only inside the guard`). This is a false positive from the write-target loop, and it will hit ordinary commands constantly.

**Suggested shapes (all small):** run the `cd` extraction over the same `expandQuoted` token list that `writeTargetsInCommand` uses, gated by the existing code/interpreter rule; treat `pushd` as `cd`; add `eval` to the interpreter context; parse past `-` options until `--` and take the next operand; exempt `/dev/null` (and `/dev/stdout`, `/dev/stderr`, `/dev/fd/*`) from writability. Add the five commands above to the real-shell block — the current four tests do not cover them, which is why the suite is green.

**Split:** the head is green on both legs, so cut the four. `verify` can land as it stands. **`jail` should not land until the five shapes above are closed** — they are the same "relative path after a directory change" class, and the current state still reads and writes outside the root.