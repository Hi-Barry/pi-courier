Round verified on `18dd886` — the P0 is gone, and three of the four guard items are closed as claimed. Two escape classes remain, and they are the same ones the jail split is supposed to prevent.

**Gates on `18dd886` (independent run, Linux):** `npm run lint`, `npm run typecheck` (both projects), `npm run build` green; `npx vitest run --maxWorkers=2` twice → **129 files, 2214 passed, 4 skipped, 0 failed** both times. I did not reproduce the `tests/doctor.test.ts` failure you saw in the container.

**Verified closed**

- **`--dry-run`.** Drove the real CLI against a fake homeserver with a fresh state dir:
  ```
  node dist/cli.js verify --bootstrap --dry-run
  exit 0
  bundleExistsAfterDryRun = false
  GET  /account/whoami
  POST /keys/query
  POST /keys/query
  (no /upload request)
  ```
  The parser table plus the `parseVerifyArgs → runBootstrap` test is the right shape — the test now fails if `name.slice(2)` comes back. One small correction: a dry run makes **three** request lines, not two (`whoami` + one `keys/query` for the key report and one for the device list). The assertion you actually need — no writes, no uploads — holds.
- **Guard 1 (write targets).** All five forms now block through the compiled extension with a real shell; no outside file is created or removed:
  `echo ONE > data/one.txt`, `cp source.txt data/copied.txt`, `mv source.txt data/moved.txt`, `tee data/tee.txt < source.txt`, `rm data/to-delete.txt` → BLOCK, each naming `outside/...`.
- **Guard 2 (absolute and `~` spellings of `..`).** `echo pwn > <root>/usrlink/../victim/.ssh/authorized_keys`, the read form, and `~/link/../victim2/.ssh/authorized_keys` all BLOCK; the outside files keep their original content.
- **Direct relative read through a repo link.** With `preexisting -> victim`, `cat preexisting/secret.txt` now BLOCKs — the separator rule plus `realish()` does what item 3 asked for in that spelling.
- **Quoted absolute paths.** `bash -c 'cat <outside>/secret.txt'`, `python3 -c 'print(open("<outside>/secret.txt").read())'` and `node -e '...readFileSync("<outside>/secret.txt")'` all BLOCK.
- **Messaging.** `请@ada看一下 → ["ada"]`, `你好@bob → ["bob"]`; `foo@bar.com` and `npm:@scope/pkg` stay excluded. `resolveRoomId` is bound, and the fake now depends on `this`, so the regression is actually observable.
- **Windows.** Run 46619602913 for `9582408` is **ubuntu success / windows success** — the platform fix works. I approved run 46638727169 for `18dd886`; please confirm both legs on the new head once it finishes.

**Still blocking the jail split**

**1. `cd` moves the interpretation base, and the guard does not follow.** A bare `cd` argument is not path-shaped, so it is never judged; every later bare operand is resolved against the load-time cwd. With the same `preexisting -> victim` link:

```
cd preexisting && cat secret.txt              -> ALLOW, printed victim/secret.txt
cd preexisting && echo CHAINED > written.txt  -> ALLOW, file written outside
cd /dev/shm && echo CHAINED2 > ...            -> ALLOW, written outside
```

`cat preexisting/secret.txt` is blocked; putting `cd preexisting &&` in front of the bare name is enough to get it back. This is the item-3 premise — a repo may already ship `data/` or `node_modules` pointing outside — so it is not a niche shell trick. The fix needs to judge `cd` operands even when they are bare, and then either refuse a `cd` whose realpath leaves the root or track the new cwd for the remainder of the command. Refusing the outside `cd` is the smaller change.

**2. A relative `..` inside embedded code is still invisible.** `ABSOLUTE_IN_TEXT` only scans absolute paths, and a no-whitespace `-e` string is never re-tokenized:

```
node -e '...readFileSync("../outside/secret.txt","utf8")'   -> ALLOW, stdout OUTSIDE-SECRET
python3 -c 'print(open("../outside/secret.txt").read())'    -> ALLOW, stdout OUTSIDE-SECRET
node -e 'require("fs").symlinkSync("../outside","rel-link")' -> ALLOW, link created
cd rel-link && cat secret.txt                               -> ALLOW, reads outside
cd rel-link && echo RELCHAIN > written-by-rel-link.txt      -> ALLOW, writes outside
```

The last three are a complete two-command chain from a clean root — no pre-existing link required. From a binding under `~/Projects`, `../../.ssh/id_rsa` is the same shape, and the threat table says a credential read by path is refused; the exemption is a path built at runtime, not a literal relative path. Scan raw/quoted text for `..`-rooted fragments too, and add both shapes to the real-shell regression block.

**Smaller notes**

- New false positive: `git commit -m "see /tmp/foo for logs"` is refused (`/tmp/foo is outside the guard`). Absolute paths in prose are common enough that this will bite; worth deciding deliberately.
- `echo $PATH` still refuses (`$PATH` resolves as `/PATH`), and `tee file < /etc/passwd` still reports `/etc/passwd is read-only`. Both were on your open list; just confirming they are unchanged.
- The four other smaller items you marked open are still open as described.

**Split: agreed, with one condition.** Cutting from a head that has actually run is the right order, so: once `18dd886` is green on both legs, cut the four PRs — `#1 messaging → #2 mentions-trusted → verify → jail`. `verify` can land with the dry-run fix as it stands. **`jail` should not land until items 1 and 2 above are fixed and covered by tests**; the jail PR is the right home for those commits. Keep #365 as the umbrella. The #1 acceptance extras (member-timeout cache, empty-turn `m.mentions`, 30-minute cap, Chinese README, `docs/DEVELOPMENT.md` command list) stay on the list.