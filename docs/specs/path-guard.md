# Path guard: keeping a channel's tool calls inside one directory

Requested 2026-11-25: every channel the bridge joins should be able to say which
directory its pi session may work in, so a channel shared with other people cannot
walk the bridge through the rest of the machine.

**What it is.** A check the bridge runs on every tool call, comparing the resolved
path against one directory. **What it is not.** A sandbox, a container, or a
permission boundary: the session runs as the same user on the same filesystem, so
this stops a wrong path, not a determined process. The threat model is below, and it
is the honest version.

## The shape that was built

No new command family and no second config store. The guard is **a project binding
with the guard flag switched on**, on top of the instance model that already existed:
`ProjectManager.getRpcForRoom()` gives a bound room its own pi process, its own `cwd`
and its own session directory.

| Command | Room | What it does |
|---|---|---|
| `/pmctl bind <#alias\|room ID> <path>` | admin room | give that room its own pi process, rooted at `<path>` |
| `/pmctl guard <#alias\|room ID> <on\|off>` | admin room | the guard switch on that binding |
| `/pmctl unbind <#alias\|room ID>` | admin room | release the room; refused while guarded (see below); the directory is named in the reply and left alone |
| `/pmctl list` | admin room | shows `🔒 guarded` beside the directory it covers |

Gated on the admin room on purpose: whoever can guard a channel is whoever owns the
bridge, and a channel member can never widen their own sandbox. In multi-project mode
the admin room is the management room; in single-project mode it is the admin's DM —
the same reading `/login` and `/update` already use. The binding verbs work in
single-project mode, because guarding one channel should not ask the operator to switch
the whole bridge into multi-project mode.

`/pmctl rm` refuses a guarded project: dropping the record would stop the instance and
leave the directory named as guarded by nobody, which is worse than an ordinary binding
because it looks like a guard. `guard off`, then `unbind`. `/pmctl unbind` refuses while
the guard is on for the same reason in reverse: unbinding deletes the record the
confinement is written on, so taking a fence off a running session takes two deliberate
steps.

## Two properties the model had to gain

**A guarded room never shares a process.** The guard lives in the child process, so a
guarded room running on the shared instance would execute its tools under somebody
else's root — the one configuration that looks confined and is not. `getRpcForRoom()`
therefore treats a guarded entry as authoritative even when `multiProject` is off, and
`labelForRoom()` follows suit so the logs attribute the work correctly.

**Addresses are stored as ids.** Operators paste what the client shows them, so `#alias:server`
is accepted, resolved through the homeserver (`RoomOps.resolveRoomId`, over the SDK's
`resolveRoom`) and stored as `!opaque:server`. An alias that does not resolve is reported
and nothing is written. This mattered because channel lookups are exact-match on the raw
`chatId` (`channelAuth.get(chatId)`), so an alias key can never match an incoming event —
a bug `/enable` still has, and one the guard must not inherit.

## Threat model

Read this before relying on it.

| Adversary or accident | Does the guard stop it? |
|---|---|
| A guest or a confused model edits `~/secrets`, `../other-repo`, `/etc/ssh/ssh_config` | Yes — the path is refused and the reason is logged. |
| An injected instruction coaxes the session into reading a credential file by path | Yes for the paths outside the root, including `~/.ssh`, pi's agent directory, and the bridge's own config and state. |
| The session writes into pi's agent directory or `~/.pi/extensions/` (host code execution at the next pi start) | Yes — the read-only set names the resources pi loads (`skills`, `prompts`, `AGENTS.md`), never the directory that holds `auth.json` and `extensions/`; `--no-approve` keeps project resources out too. |
| The session inherits the bridge's secrets through the environment | Yes — the child gets an allow-listed environment, because pi composes `{...process.env, ...opts.env}` and cannot be told to omit a key. |
| A command whose path is built at runtime: `$(printf … \| base64 -d)/etc/passwd`, brace expansion, a variable the guard cannot expand | Partly. Bash is judged on the path shapes a command names; brace expansion is refused outright; a computed string defeats any token scan and is out of scope. |
| A hostile channel member with a shell inside the root and no interest in paths | No. The process is not contained: same user, same network, same kernel, any file that user can reach that the guard does not name. |
| Anything the guard's own host exposes (open ports as that user, `/proc` of other processes, the bridge's socket) | No. |

So the guard is a fence, and the container is the wall. The container design (stdio
shim over `podman run -i --rm`, one quadlet unit per guarded room, no docker socket
inside, provider credentials handled out of band) is written up separately and is not
implemented; until then, a room that needs real containment should not be trusted with
a bridge on a machine it should not be able to reach.

## What the guard refuses at bind time

| Rule | Why |
|---|---|
| absolute path, and it must already exist | a guard belongs on a directory you meant, not one typed into being |
| not `/`, not `$HOME` | a root that broad contains everything, i.e. it confines nothing |
| not over `~/.ssh` or `~/.pi`, either direction | a guard covering the credential folders protects nothing worth naming |
| not over the bridge's config, state or data directory, nor pi's agent directory | the guard would be enforcing from inside the area it confines |
| not containing the bridge's own workdir | from there the session edits the bridge, its config and its access token |
| not a symlink | two callers disagree about which directory is confined, and two rooms can share one real directory behind two spellings |
| one directory, one guarded room, and no nesting | a guard whose root is another room's working directory confines nothing; nested guards are one area with two fences |

Danger is checked before existence, so the answer does not depend on what happens to be
on disk while the command is typed. A guard *inside* the bridge's tree is allowed — that
is where guards usually live — and unguarded rooms may still share a checkout, which is
what `/pmctl wt` and sibling rooms are for.

The same rules are re-checked when a guarded room is moved (`/pmctl mv`) and again by
the spawn itself. A binding can rot after it was saved — config edited by hand, checkout
moved, directory replaced by a link — and a room whose entry still says `guard: true`
then fails loudly in the room instead of starting with the fence quietly gone.

## The guard is POSIX-only

Its rules are POSIX path rules: the read-only set is `/usr`, `/etc`, `/bin`, the walk
follows POSIX symlinks, the child is handed a POSIX-looking `$HOME`. None of that
describes the filesystem pi walks on Windows, so `/pmctl guard on` is refused there with
the reason instead of reporting protection that is not there. A guarded binding that
arrives on Windows anyway (a config copied over) does not start. `guard off` always
works, so a binding made on Linux can be cleaned up wherever it is found.

## What is confined, and what is not

Switching the guard on restarts the instance, and from the next message that process is
confined: `ProjectManager` spawns a guarded binding with `-e <package>/guard/extension.js`,
`--no-approve`, and a guarded environment.

| Piece | Value | Why exactly this |
|---|---|---|
| Extension | `-e …/dist/guard/extension.js` | Loaded from the *package*, never from the guarded directory — configuration the confined party can write is not configuration. |
| Project resources | `--no-approve` | pi reads `.pi/extensions/` and `.pi/skills/` from the working directory when project trust is on, and trust is a global setting. A room whose occupant can author the extension that loads next run is not confined. |
| `$HOME` | `<stateDir>/guards/<room>/home`, mode 0700 | Bridge-owned and outside the root, so the session cannot write its own `~/.ssh/config` or `~/.gitconfig`. Inside a guarded room, `~/.ssh` does not exist. |
| `PI_CODING_AGENT_DIR` | the real `<piHome>/agent`, read-only at `skills/`, `prompts/`, `AGENTS.md` | pi needs its settings, skills and `AGENTS.md`; that directory also holds `auth.json`, `mcp-auth.json`, `sessions/` and `extensions/`, which is why it is not offered as a whole. |
| `~/.agents` | read-only, when present | The other place skills are kept. Refusing it would only make the agent worse. |
| Attachment directory | read-only | An image sent to the room is what the session is being asked about; refusing it would make attachments unusable in guarded rooms. |
| Environment | allow-list, every other key blanked | pi composes `{...process.env, ...opts.env}`, so the bridge cannot withhold a key by leaving it out — the ones it holds (Matrix access token and friends) are passed as empty strings. |
| `PI_COURIER_GUARD_ROOT` | the bound directory | Set by the bridge; the guard falls back to its own working directory, which the bridge sets to the same value, so root and binding cannot disagree. |
| `AGENTS.md` | written when arming if absent, never overwritten | Context-file discovery walks parent directories and needs no trust, so a guard under `/srv` inherits `/srv/AGENTS.md`. Arming gives the room instructions of its own. |

Three files split by concern: `rules.ts` decides (pure, unit-tested), `extension.ts`
adapts pi's `tool_call` event to that decision, `spawn.ts` builds the environment. The
guard refuses a path below the root, the guard home, or the read-only set — resolved
first: `~` against the *guard* home (and against the real `$HOME` too, so a lost rewrite
cannot make `~/.ssh` look harmless), `@` and `file://` the way pi resolves them, `..`
applied to the directory the walk has actually reached, symlinks followed with
`realpath`, a path that does not exist yet judged at its nearest existing ancestor.
Writes go to the root and the guard home only, and a shell command is judged on where it
writes as well as what it reads: redirects, `of=`, and the destinations of `rm`, `cp`,
`mv`, `install`, `ln`, `rsync`, `tee`, `truncate` and `sed -i`.

The read-only system set is deliberately not `/etc`, `/proc` and `/sys` wholesale. It
names what tools need (`resolv.conf`, certificates, `/dev/null`) because `/etc/ssh/ssh_config`
is recon and `/proc/<pid>/environ` is where the bridge's own access token sits.

## Where the root comes from

The root is the instance's working directory, captured when the extension loads;
`PI_COURIER_GUARD_ROOT` makes it explicit and is namespaced so it cannot be mistaken for
a pi variable — pi defines no variable of its own for this at all: no root, sandbox
or path variable (checked against its
environment-variable list, its documentation tree and its CLI surface).

- the bridge sets that directory when spawning, so the enforced root and the bound
  directory are one value by construction;
- capturing at load matters: a `bash` tool running `cd /etc` moves its own subprocess,
  not the extension host, and pi has no `/cd`;
- the extension loads with `-e <path>`, never from the guarded directory.

## Proof the guard is live

Rules and wiring are unit-tested; against a real pi (v1.27+) the extension loads and
announces itself on stderr, which the bridge forwards to its log:

```console
$ PI_COURIER_GUARD_ROOT=/tmp/guardproof PI_COURIER_GUARD_HOME=/tmp/guardhome \
    pi --mode rpc -e dist/guard/extension.js --no-approve
[pi-courier guard] guarding /tmp/guardproof (home /tmp/guardhome)
```

A refusal is logged the same way, with the reason the model is given:

```console
[pi-courier guard] blocked read: /home/you/.ssh/id_rsa is outside the guard root (/home/you/.ssh/id_rsa)
```

## Keys that events can match

Authorisation reads channels by exact key — `channelAuth.get(chatId)` with the room id
from the event. A config key written as `#alias:server` therefore matched nothing: the
room stayed disabled while the config, and `/channels`, both said it was enabled. Two
repairs, both in `src/auth/channel-keys.ts`:

- **at startup**, alias keys in `auth.channels` are resolved and rewritten to the room
  id, once the homeserver is reachable and before any message is routed. A room entered
  twice (once by alias, once by id) keeps the **id** entry — it is the one that has been
  governing events, and overwriting its mode would be an unasked-for change. An alias
  that does not resolve is left exactly as it was: a transient lookup failure must not
  delete an operator's decision.
- **at write time**, `/enable` and `/disable` resolve a `#alias` argument first, so
  typing what Element copied stores the key that governs.

`/channels` marks an alias key it could not repair, because a listing that hides a dead
entry is how this bug survived this long.

## Test anchors

| Anchor | What it pins |
|---|---|
| `tests/project-manager.test.ts` — `gives a guarded room its own process in single-project mode` | the routing rule, and the `cwd` it spawns with |
| same — `refuses to start a guarded room whose directory stopped being usable` | the spawn re-check, and that it fails rather than runs free |
| same — `keeps an unguarded room on the shared instance` | nothing changed for ordinary bindings |
| `tests/pmctl-controller.test.ts` — `binds a channel in single-project mode from the admin DM` | the binding verbs survive single-project mode, and say what the room actually got |
| same — `refuses to bind outside the admin room`, `refuses to bind for a non-admin` | the gate moved, it did not widen |
| same — `stores the resolved room id, never the alias that was typed`, `refuses an alias that does not resolve` | keys that events can match |
| same — the `refuses a …` cases, `refuses a second guarded room over one directory`, `refuses to move a guarded room …`, `refuses to move … inside another guarded directory` | the directory rules, at every door |
| same — `refuses to unbind a guarded room`, `refuses /pmctl rm on a guarded project` | a fence is not removed by one mistyped address |
| same — `guard on is refused on win32, guard off is not` | the platform declaration |
| `tests/config.test.ts` — `keeps a guarded project binding across save and reload` | a guard that survives a restart |
| `tests/channel-keys.test.ts` | alias → id rewrite, the double-entry conflict keeping the id, an unresolvable alias left alone, `/enable` argument normalisation |
| `tests/router-projects.test.ts` — `DM /enable #alias stores the room id, not the alias` | the key that gets written is the key events carry |
| `tests/guard-rules.test.ts` | traversal, symlink then `..`, `@` and `file://`, `~` against both homes, brace expansion, write targets in a command, the sensitive half of `/etc` refused, the unknown tool judged at any depth |
| `tests/guard-spawn.test.ts` | `-e` + `--no-approve` + guarded environment, secrets blanked, agent directory narrowed to its resources, an unguarded spawn byte-identical, one home per room |
| `tests/guard-extension.test.ts` | the compiled extension blocks an outside read, allows inside work, keeps the agent directory unreadable, and still blocks an unknown tool |
| `tests/pmctl-controller.test.ts` — `guard on flips the flag and writes a starting AGENTS.md`, `never overwrites an AGENTS.md someone already wrote` | a guarded room gets instructions of its own without clobbering anyone's |
