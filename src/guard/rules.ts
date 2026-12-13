/**
 * Guard rules — the deciding logic of the path guard
 * (docs/specs/path-guard.md).
 *
 * The guard itself is a pi extension (guard.ts); everything with a judgement in
 * it lives here, as pure functions over strings. Two reasons: a security rule
 * you cannot test in isolation is a rule you cannot trust, and the interesting
 * cases (`..`, `~`, a symlink pointing out of the guard, `git -C ../elsewhere`)
 * need no pi process to pin down.
 *
 * What a verdict means, and what it does not: refusing a tool call keeps that
 * tool call from running. It is not an operating-system boundary — a process
 * that runs a command we failed to recognise can still reach the path. The
 * boundary is the container; this is the fence that stops the accident, the
 * confused guest and the hijacked prompt.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";

export interface GuardPolicy {
  /** The one directory the session may read and write. */
  root: string;
  /** The guard's own home (`$HOME` inside), read-write. Kept outside the root on
   *  purpose: if the session could write its own `~/.ssh/config` or
   *  `~/.gitconfig`, the rules below would be evaluated against a home the
   *  confined party controls. */
  home: string;
  /** Read-only exceptions — the pi agent directory (settings, skills,
   *  AGENTS.md, auth.json) and any configured resource roots. Read-only is the
   *  whole point: the agent directory is also where extensions and credentials
   *  live, so a writable one would let a guarded session install code the host
   *  pi loads later. */
  allow: string[];
  /** Read-only system paths tools fall apart without (name resolution,
   *  certificates, /dev/null). Writes there are refused. */
  system: string[];
  /** Shell variables whose value the guard knows, so `$PI_CODING_AGENT_DIR/…`
   *  is judged against the directory it names instead of being waved through as
   *  an unexpanded word. Optional so a test policy can leave it out. */
  vars?: Record<string, string>;
}

/**
 * Spellings pi resolves but a naive string check does not.
 *
 * `@` is pi's own convention for a path argument (`resolveToCwd(..., {
 * stripAtPrefix: true })` in every built-in file tool), and a `file://` URL is
 * turned into an absolute path before use. A guard that judges `@/home/x` as a
 * relative name inside the root while pi writes it to `/home/x` is not stricter
 * than pi — it is exactly as leaky as ignoring the rule.
 */
function stripSpelling(text: string): string {
  let out = text.replace(/[\u200b-\u200f\ufeff]/g, "").trim();
  const url = /^file:\/\/(\/[^\s]*)$/i.exec(out);
  if (url) return url[1]!;
  // `@` is dropped because pi resolves it itself, and `file://` because a local
  // URL is just a path with a prefix on it. `~` is NOT dropped: resolveCandidate
  // expands it against the real home, and stripping it here would turn
  // `~/.ssh/id_rsa` into `<root>/.ssh/id_rsa` and hand out a false allow.
  if (out.startsWith("@") && out.length > 1) return out.slice(1);
  return out;
}

/**
 * Does this spelling name a read-only system entry directly?
 *
 * The guard walks paths before judging them, which is the right way to catch a
 * symlinked `..`, and the same walk turns a distribution symlink
 * (`/etc/resolv.conf` to `/run/systemd/...`) into a refusal. This is the narrow
 * exception: the caller named an entry from the shipped read-only set itself, so
 * the file it reaches is the file the set already allows.
 */
function readsSystemEntry(spelling: string, policy: GuardPolicy, cwd: string): boolean {
  const text = stripSpelling(spelling);
  if (text === "" || text.startsWith("~")) return false;
  const lexical = path.isAbsolute(text) ? path.normalize(text) : path.resolve(cwd, text);
  return policy.system.some((entry) => under(lexical, entry));
}

export type Verdict = { allowed: true } | { allowed: false; path: string; reason: string };

/**
 * Read-only system paths, kept as narrow as the tools need rather than as broad
 * as `/etc` happens to be.
 *
 * Tools break without name resolution, certificates and `/dev/null`, so those
 * are in. The whole of `/etc` is not: it also holds `ssh/ssh_config`, and a
 * directory of other people's configuration is recon, not a dependency. `/proc`
 * and `/sys` are out for the same reason in the other direction — a same-user
 * process can read `/proc/<pid>/environ`, and the bridge's environment is exactly
 * where its access token lives.
 */
export const SYSTEM_READ_PATHS = [
  "/usr",
  "/bin",
  "/sbin",
  "/lib",
  "/lib64",
  "/opt",
  "/dev",
  "/etc/resolv.conf",
  "/etc/hosts",
  "/etc/nsswitch.conf",
  "/etc/passwd",
  "/etc/group",
  "/etc/protocols",
  "/etc/services",
  "/etc/localtime",
  "/etc/timezone",
  "/etc/mime.types",
  "/etc/ssl",
  "/etc/pki",
  "/etc/ca-certificates",
  "/etc/fonts",
  "/usr/share/ca-certificates"
];

/** The default `HOME` a guard gets: below the bridge's own state directory, so
 *  it is neither the real home nor inside the session's writable root. */
export function guardHomeFor(stateDir: string, roomId: string): string {
  // Hash the whole room id. A 24-character prefix collides for two long ids that
  // share a spelling prefix, and two rooms then share one guard home — which is
  // one room's `~/.ssh` authored by the other.
  const key = createHash("sha256").update(roomId).digest("hex").slice(0, 16);
  return path.join(stateDir, "guards", key, "home");
}

/**
 * Resolve a candidate path to an absolute one without following it into
 * nonexistence.
 *
 * `~` expands against the guard's home, not the caller's: a model that writes
 * `~/.ssh/id_rsa` inside a guard is asking for a file that does not exist there,
 * and it is more honest to let it miss than to hand it the real key. Relative
 * paths resolve against the working directory the tool call would run in.
 *
 * The real-path step is the one that matters for safety: `realpath` stops a
 * symlink inside the guard from naming a file outside it. A path that does not
 * exist yet (the common case for writes) resolves as far as it can — the
 * nearest existing ancestor is what a symlink could have redirected, and the
 * remaining components cannot.
 */
export function resolveCandidate(raw: string, policy: GuardPolicy, cwd: string): string {
  let text = stripSpelling(raw);
  // The braced spelling of $HOME is matched as text, never interpolated, which is
  // exactly what the lint rule about template curly braces warns about.
  // biome-ignore lint/suspicious/noTemplateCurlyInString: a shell variable is matched literally here
  const bracedHome = "${HOME}/";
  if (text === "" || text === "~" || text === "~/" || text === "$HOME" || text === "$HOME/") {
    return policy.home;
  }
  if (text.startsWith("~/")) {
    // Glued, not joined: `path.join` cancels `..` before any symlink is read, and
    // `<home>/link/../victim/.ssh/authorized_keys` is a symlink spelling whose
    // `..` only means anything once the link has been followed.
    text = `${policy.home}/${text.slice(2)}`;
  } else if (text.startsWith("~") && text !== "~") {
    // `~barry/x` is another user's home, not this home plus a directory called
    // barry. Expanding it is what makes the judgement name the real file. A user
    // this host does not have must not fall through to a path *inside* the root:
    // resolving `~barry/x` relative to the working directory would hand out
    // `<root>/~barry/x` as if the expansion had been harmless, so the miss is
    // parked outside the root and refused.
    const expanded = expandUserHome(text, policy);
    if (!expanded) return path.resolve(path.dirname(policy.home), "unknown-user-home", text);
    text = expanded;
  } else if (text.startsWith("$") && !text.startsWith("$HOME") && !text.startsWith(bracedHome)) {
    text = expandKnownVar(text, policy) ?? text;
  } else if (text.startsWith("$HOME/") || text.startsWith(bracedHome)) {
    // The variable form is what a shell command carries literally; expanding it
    // against the guard home is what makes `cat ~/.ssh/id_ed25519` a miss instead
    // of a handover.
    text = `${policy.home}/${text.slice(text.startsWith("$HOME/") ? 6 : bracedHome.length)}`;
  } else if (!path.isAbsolute(text)) {
    // Glued together, never resolved: `path.resolve(cwd, "link/../x")` and
    // `path.join` both cancel the `..` before any symlink is consulted, which is
    // the exact miss the walk below exists to prevent. The walk applies `..` to
    // each directory it has actually reached.
    const base = path.resolve(cwd);
    text = text.startsWith(path.sep) ? base + text : `${base}${path.sep}${text}`;
  } else {
    // Absolute: passed through. `path.resolve` would cancel `usrlink/../victim`,
    // and the walk below is what gives `..` its meaning.
    text = text.replace(/\/\/+/g, path.sep);
  }
  return realish(text);
}

/** `~user` against the homes this host actually has. */
function expandUserHome(text: string, policy: GuardPolicy): string | undefined {
  const m = /^~([^/]+)(\/.*)?$/.exec(text);
  if (!m) return undefined;
  const user = m[1]!;
  const rest = m[2] ?? "";
  const home = process.env.HOME ?? process.env.USERPROFILE;
  if (home && path.basename(path.resolve(home)) === user) return home + rest;
  const roots = (policy.vars?.USER_HOME_ROOTS ?? "/home:/Users").split(path.delimiter);
  if (user === "root" && fs.existsSync("/root")) return "/root" + rest;
  for (const base of roots) {
    const candidate = path.join(base, user);
    if (fs.existsSync(candidate)) return candidate + rest;
  }
  return undefined;
}

/** `$PI_CODING_AGENT_DIR/auth.json` against the directory the variable names. */
function expandKnownVar(text: string, policy: GuardPolicy): string | undefined {
  const m = /^\$\{?([A-Za-z_][A-Za-z0-9_]*)\}?(\/.*)?$/.exec(text);
  if (!m) return undefined;
  const value = policy.vars?.[m[1]!];
  if (!value) return undefined;
  return value + (m[2] ?? "");
}

/**
 * Resolve a path the way the kernel walks one: follow each component's symlink,
 * and only then apply `..`.
 *
 * Collapsing `..` lexically first is the classic miss — with `root/usr` a symlink
 * to `/usr`, `usr/../etc/hostname` *looks* like `root/etc/hostname` while the
 * kernel reads `/etc/hostname`. The previous implementation used `path.resolve`
 * plus a realpath of the longest existing prefix, which does exactly that. Walking
 * component by component costs a stat per component and cannot be argued out of
 * the truth.
 */
function realish(absolute: string): string {
  const root = path.parse(absolute).root || path.sep;
  let current = root;
  for (const component of absolute.slice(root.length).split(path.sep)) {
    if (component === "" || component === ".") continue;
    if (component === "..") {
      const real = readReal(current);
      current = path.dirname(real ?? current);
      continue;
    }
    const next = path.join(current, component);
    current = readReal(next) ?? next;
  }
  return path.resolve(current);
}

function readReal(target: string): string | undefined {
  try {
    return fs.realpathSync(target);
  } catch {
    return undefined;
  }
}

/** Where a resolved path stands relative to the guard. */
export function classifyResolved(resolved: string, policy: GuardPolicy): Verdict {
  if (under(resolved, policy.root)) return { allowed: true };
  if (under(resolved, policy.home)) return { allowed: true };
  if (policy.allow.some((entry) => under(resolved, entry))) return { allowed: true };
  if (policy.system.some((entry) => under(resolved, entry))) return { allowed: true };
  return { allowed: false, path: resolved, reason: "outside the guard" };
}

/** Read-only by rule: everything the guard does not own. */
export function isWritable(resolved: string, policy: GuardPolicy): boolean {
  return under(resolved, policy.root) || under(resolved, policy.home);
}

/**
 * Where a redirect throws output away instead of creating a file.
 *
 * `echo hi > /dev/null` and `some-tool 2>/dev/null` are how a command says "no
 * output", and holding those to the writable rule blocked the quiet form of
 * everyday commands. Nothing lands on disk — the bytes go to the process's own
 * descriptors, which is the opposite of what the write rule exists for.
 */
const DISCARD_TARGETS = /^\/dev\/(?:null|zero|stdout|stderr|fd\/\d+)$/;

/**
 * Whether a *spelling* names a descriptor rather than a file.
 *
 * The check runs before the real-path step, and that order is the rule: on a live
 * process `/dev/stdout` resolves to whatever its own descriptor is — a socket, a
 * pipe, an `/proc/<pid>/fd` entry — so judging the resolved target would either
 * block ordinary output or depend on how the bridge happened to be started.
 */
function isDiscardSpelling(candidate: string): boolean {
  return DISCARD_TARGETS.test(stripSpelling(candidate));
}

function under(candidate: string, root: string): boolean {
  const rel = path.relative(path.resolve(root), candidate);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/**
 * Path-shaped tokens in a shell command.
 *
 * Deliberately a recogniser, not a parser: an adversary who wants to lose the
 * fence will write `$(printf L2V0Yw== | base64 -d)/passwd`, and no token scan
 * catches that. What this catches is the overwhelmingly common case — the
 * absolute path, the `..`, the `~/secrets`, the `git -C ../other-repo` — which
 * is what an accident and a prompted-into-it mistake look like.
 *
 * Bare words are not paths (a command called `etc` is not `/etc`), so anything
 * returned here is either absolute, home- or variable-rooted, or contains a
 * traversal.
 */
export function pathsInCommand(command: string): string[] {
  const out: string[] = [];
  // Tokens, with quotes respected enough that "echo '/etc/passwd'" still shows
  // the path and a URL does not.
  const tokens = tokenize(command);
  for (let i = 0; i < tokens.length; i += 1) {
    const raw = tokens[i]!;
    const token = raw.replace(/^["']+|["']+$/g, "");
    if (!token) continue;
    // A token that still contains whitespace can only have come out of quotes —
    // and quoted shell text is the same instruction with a wrapper on it. Measured
    // before this rule: `cat /etc/shadow` blocked, while `bash -c 'cat /etc/shadow'`
    // and `python -c 'print(open("/etc/shadow").read())'` were allowed.
    if (/\s/.test(token)) {
      // Not every quoted string is a program, though. `git commit -m "see /tmp/foo
      // for logs"` is prose the VCS stores and never executes, and refusing it was
      // reported as a false positive the moment the wrapper rule landed. So the
      // wrapper is opened when it holds code, or when the flag or the word in front
      // of it says "this argument is a program".
      const previous = i > 0 ? tokens[i - 1]!.replace(/^["']+|["']+$/g, "") : "";
      const word = i > 0 ? path.basename(tokens[i - 1]!) : "";
      if (quotedIsProgram(token, previous, word)) out.push(...pathsInCommand(token));
      continue;
    }
    // A `file://` URL names a local file (pi resolves it as one), so it stays a
    // candidate; only remote schemes and scp-style remotes name a host.
    if (/^(https?|ssh|git|ftp|s3|gs|npm|github):\/\//i.test(token)) continue;
    if (/^[A-Za-z0-9._-]+:[^\s/]*$/.test(token) && !token.startsWith("file:")) continue;
    if (isPathShaped(token)) out.push(token);
  }
  // Then the raw text, because a path can sit inside code rather than in a token:
  // `python -c 'print(open("/etc/shadow").read())'` has no whitespace-separated
  // path at all. Absolute paths only — a relative fragment inside a string is
  // usually prose, and an absolute path almost never is.
  for (const pattern of [ABSOLUTE_IN_TEXT, RELATIVE_UP_IN_TEXT]) {
    for (const match of command.matchAll(pattern)) {
      const found = match[1];
      if (found && !out.includes(found)) out.push(found);
    }
  }
  return out;
}

/**
 * Text a program is asked to run, as opposed to text it is asked to print.
 *
 * The difference decides whether a path inside the text is an instruction:
 * `python3 -c 'open("/etc/shadow")'` opens that file, `git commit -m "see
 * /tmp/foo"` records a sentence. Code punctuation is the signal, plus the handful
 * of words that only appear inside a program.
 */
function looksLikeCode(text: string): boolean {
  return /[()<>|;&$`{}\\]/.test(text) || /\b(require|import|open|print|exec|system|spawn|readFileSync|writeFileSync|subprocess|lambda|function)\b/.test(text);
}

/** Flags whose argument is a program: `sh -c`, `python -c`, `node -e`, `find -exec`. */
const INTERPRETER_FLAG = /^(?:-c|-e|--eval|-exec|--exec|--command|-cmd|-E)$/;

/**
 * Words whose argument is a program rather than an operand.
 *
 * `eval` is the one that mattered: it takes no flag, so a quoted program after it
 * read as prose and `eval 'cat /etc/shadow'` ran the read. A word list is enough
 * because the argument it guards is quoted text that already reached this point.
 */
const INTERPRETER_WORDS = new Set([
  "sh", "ash", "dash", "ksh", "zsh", "bash", "fish", "eval", "source",
  "node", "deno", "bun", "python", "python3", "ruby", "perl", "php", "lua", "expect",
]);

/** Is this quoted text a program to run, or a sentence to store? */
function quotedIsProgram(inner: string, previousFlag: string, previousWord: string): boolean {
  return INTERPRETER_FLAG.test(previousFlag) || INTERPRETER_WORDS.has(previousWord) || looksLikeCode(inner);
}

/**
 * The quoted arguments of a command line that are programs.
 *
 * `tokenizeRaw` drops quote characters, so a token that still contains whitespace
 * can only have been quoted — and that is exactly what `sh -c`, `bash -c`,
 * `node -e` and `eval` carry: a whole command line in one argument. Comparing a
 * token against its quote-stripped self, which an earlier version of this rule
 * did, never matched anything and quietly made the wrapper scan a no-op.
 *
 * Not every quoted string is a program: `git commit -m "see /tmp/foo for logs"`
 * is prose a VCS stores, and refusing it was reported as a false positive the
 * moment the wrapper rule landed. So the text is opened when it reads like code,
 * or when the flag or word in front of it says "this argument is a program".
 */
function quotedPrograms(tokens: string[], command: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (!/\s/.test(token) || !command.includes(token)) continue;
    const previous = i > 0 ? tokens[i - 1]! : "";
    if (quotedIsProgram(token, previous, path.basename(previous))) out.push(token);
  }
  return out;
}

/**
 * An absolute path embedded in anything: quotes, parentheses, an argument string.
 * The character before it may not be one that makes it part of a larger token —
 * `https://host/etc/passwd` and `s3://bucket/key` name a remote, `1.2.3.4:/x` names
 * a host — so a scheme or a colon disqualifies the match.
 */
// The character in front has to be code punctuation, not a space: that is what
// separates `open("/etc/shadow")` from a commit message that mentions a directory.
const ABSOLUTE_IN_TEXT =
  /(?:^|["'`>=({[,,;])\s*(\/(?:[^\s"'`)\]},;:|&<>]|(?<=\\)\/)+)/g;
// A `..`-rooted fragment, same reasoning. `../../.ssh/id_rsa` inside `node -e` is
// the same credential read as the absolute spelling, and measured before this rule
// it was allowed: no whitespace token there is a path, so nothing was collected.
const RELATIVE_UP_IN_TEXT =
  /(?:^|["'`>=({[,;])\s*(\.\.(?:\/[^\s"'`)\]},;:|&<>]+)+)/g;

/**
 * Where a command leaves its working directory.
 *
 * `cd` redefines every relative path that follows it in the same command, and a
 * bare `cd preexisting` argument is not path-shaped, so it used to be judged by
 * nothing: `cd preexisting && cat secret.txt` was allowed and printed the file
 * outside, while the same read without the `cd` was refused. Rather than track a
 * shell's cwd, the operand is judged as a path: a `cd` whose target resolves
 * outside the guard is refused, which is the smaller change and cannot drift.
 *
 * Three things about that operand were invisible, each reported on the review with
 * the command that showed it. `pushd` moves the same base and was not a word the
 * rule knew. Options come before the operand, so `cd -P outside` walked past the
 * "starts with a dash, skip" test, and `cd -- outside` walked past it twice. And a
 * wrapper carries its `cd` inside the quotes: `bash -c 'cd outside && cat secret'`
 * is two tokens at the top level, so the extraction never saw the word.
 */
export function cdTargetsInCommand(command: string): string[] {
  const out: string[] = [];
  // A quoted program is scanned as its own command line — but only when it reads
  // like one, because a commit message about `cd` is not a directory change.
  const raw = tokenizeRaw(command);
  const tokens = [...raw];
  for (const inner of quotedPrograms(raw, command)) tokens.push(...tokenizeRaw(inner));
  for (let i = 0; i < tokens.length; i += 1) {
    const word = tokens[i]!;
    if (word !== "cd" && word !== "pushd") continue;
    // Flags come before the operand; `--` ends them and the token after it is the
    // target however it is spelled. A bare `cd` or `pushd` is $HOME, which is in.
    let j = i + 1;
    while (j < tokens.length && tokens[j]!.startsWith("-")) {
      if (tokens[j] === "--") {
        j += 1;
        break;
      }
      j += 1;
    }
    const next = tokens[j];
    if (!next || /^[|&;<>()]+$/.test(next)) continue; // `cd - && pwd`: nothing was named
    out.push(next.replace(/^["']+|["']+$/g, ""));
    i = j;
  }
  return out;
}

/**
 * Absolute, `@`/`file://` spelled, home- or variable-rooted, traversing — or
 * simply a path with a separator in it.
 *
 * The separator case is not optional. A repo may ship a `data/` or `node_modules`
 * entry that points outside itself, and `cat secrets/shadow` through such a link
 * is the same read as `cat /etc/shadow`. Measured before this rule existed:
 * `cp source.txt data/copied.txt` was ALLOW and wrote a real file outside the
 * root, because a relative operand was never collected, so nothing judged it.
 * Judging every separator token is cheap — one that resolves inside the root is
 * allowed on the spot.
 */
export function isPathShaped(token: string): boolean {
  // A URL or an scp-style remote names somewhere else, not a file: judging
  // `https://example.com/etc/passwd` as a local path would resolve it under the
  // root and hide the fact that nothing local is touched. `@/abs` is NOT such a
  // spelling — a leading `@` is how tools prefix a path, and it stays judged.
  if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(token)) return false;
  if (/^[^/@:]+@[^/@:]+:/.test(token)) return false;
  return (
    token.includes("/") ||
    token.startsWith("/") ||
    token.startsWith("@/") ||
    token.startsWith("file://") ||
    token === "~" ||
    token.startsWith("~/") ||
    /^~[^/]+[/$]/.test(token) ||
    token.startsWith("$") ||
    token === ".." ||
    token.startsWith("../") ||
    token.includes("/../") ||
    /^[A-Za-z]:[\\/]/.test(token) ||
    token.startsWith("\\\\")
  );
}

/**
 * Where a shell command wants to write.
 *
 * A command is not one path decision: `echo key >> ~/.pi/agent/x` reads nothing
 * and writes the one file that must stay closed. Judging bash as a reader was the
 * mistake — it let `rm -rf <agentDir>/extensions` through a rule whose whole
 * purpose was that a guarded session cannot install code the host pi loads.
 *
 * Redirects are write targets whatever the command is. For write-shaped commands
 * the operands are write targets too; `cp`/`mv`/`ln`/`install`/`rsync` also name a
 * source, so only their last operand is held to the writable rule, while
 * `rm`/`touch`/`mkdir`/`chmod`/`tee`/`sed -i` have every operand held.
 */
export function writeTargetsInCommand(command: string): string[] {
  const out: string[] = [];
  // Judge every simple command, not just the first word: `true; rm -rf <allow>`
  // and `echo x | tee <allow>/AGENTS.md` write through their later segments.
  // Quotes stay intact here so a `;` inside `sh -c '…'` is not a split point;
  // expandQuoted re-tokenizes the quoted program one level down.
  for (const segment of splitShellSegments(command)) {
    collectWritesFromTokens(expandQuoted(tokenizeRaw(segment), segment), out, 0);
  }
  return [...new Set(out)];
}

/** Break a raw command line into simple-command segments, honouring quotes. */
function splitShellSegments(command: string): string[] {
  const out: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote) {
      current += ch;
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      current += ch;
      continue;
    }
    if (ch === "\\") {
      // Keep the escaped character literal so `\;` in `find -exec` is not a
      // segment boundary. The tokenizer will drop the operator afterwards.
      current += ch;
      if (i + 1 < command.length) {
        current += command[i + 1]!;
        i += 1;
      }
      continue;
    }
    if (ch === "\n" || ch === ";" || ch === "|" || ch === "&" || ch === "(" || ch === ")" || ch === "`") {
      if (current.trim()) out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current.trim()) out.push(current);
  return out;
}

const SHELL_KEYWORDS = new Set([
  "if", "then", "else", "elif", "fi", "while", "until", "do", "done",
  "for", "in", "case", "esac", "select", "function", "!", "{", "}",
]);

/** Shells whose `-c` argument is itself a command. */
const SHELL_COMMANDS = new Set(["bash", "sh", "zsh", "dash", "ksh", "fish", "busybox"]);

/** Wrappers whose remaining argv is the real command. */
const WRAPPER_VALUE_OPTS: Record<string, ReadonlySet<string>> = {
  sudo: new Set(["-u", "-g", "-p", "-C", "-h", "-r", "-t", "-U", "-T", "--user", "--group", "--prompt", "--close-from", "--host", "--role", "--type", "--other-user", "--command-timeout"]),
  doas: new Set(["-u", "-C"]),
  env: new Set(["-u", "--unset", "-C", "--chdir", "-S", "--split-string"]),
  time: new Set(["-f", "-o", "--format", "--output"]),
  nice: new Set(["-n", "--adjustment"]),
  stdbuf: new Set(["-i", "-o", "-e", "--input", "--output", "--error"]),
  timeout: new Set(["-s", "-k", "--signal", "--kill-after"]),
  npx: new Set(["-p", "--package", "-c", "--call"]),
  bunx: new Set(["-p", "--package"]),
  pnpx: new Set(["-p", "--package"]),
  xargs: new Set(["-I", "-n", "-P", "-L", "-s", "-d", "-E", "-a", "--replace", "--max-args", "--max-procs", "--max-lines", "--max-chars", "--delimiter", "--eof", "--arg-file"]),
};

/** Write verbs whose every path operand is a write target. */
const ALL_OPERAND_WRITERS = new Set([
  "rm", "rmdir", "mkdir", "touch", "truncate", "chmod", "chown", "chgrp",
  "tee", "shred", "unlink",
]);

/** Write verbs whose last path operand is the destination. */
const DESTINATION_WRITERS = new Set(["cp", "mv", "install", "ln", "rsync"]);

/** Commands that run a command after their own options. */
const WRAPPERS = new Set([
  "sudo", "doas", "env", "time", "command", "nice", "nohup", "setsid",
  "stdbuf", "timeout", "npx", "bunx", "pnpx", "exec", "builtin",
]);

function isRedirectOp(token: string): boolean {
  return /^\d?&?>+[|&]?$/.test(token) || /^\d?<{1,3}$/.test(token);
}

/** Index of the first word of the real command in a token list. */
function commandStart(tokens: string[]): number | undefined {
  let i = 0;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (isRedirectOp(token)) {
      i += 2;
      continue;
    }
    if (/^\d+$/.test(token) && i + 1 < tokens.length && isRedirectOp(tokens[i + 1]!)) {
      i += 3;
      continue;
    }
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) {
      i += 1;
      continue;
    }
    if (SHELL_KEYWORDS.has(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) {
      i += 1;
      continue;
    }
    return i;
  }
  return undefined;
}

/** Operands that look like paths, skipping flags, assignments and redirects. */
function operandPaths(tokens: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    // `< file` is an input, not an operand the command writes. Without this,
    // `tee out.txt < /etc/passwd` judged /etc/passwd as a read-only write target.
    if (/^\d?<{1,3}$/.test(token)) {
      i += 1;
      continue;
    }
    if (token.startsWith("-")) continue;
    if (isRedirectOp(token)) continue;
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(token)) continue;
    const clean = token.replace(/^["']+|["']+$/g, "");
    if (isPathShaped(clean)) out.push(clean);
  }
  return out;
}

/** Skip a wrapper's options (and their values); returns the index after them. */
function skipOptions(tokens: string[], start: number, valueOpts: ReadonlySet<string>): number {
  let i = start;
  while (i < tokens.length) {
    const token = tokens[i]!;
    if (token === "--") return i + 1;
    if (!token.startsWith("-") || token === "-") return i;
    const eq = token.indexOf("=");
    const name = eq === -1 ? token : token.slice(0, eq);
    if (eq === -1 && valueOpts.has(name)) i += 2;
    else i += 1;
  }
  return i;
}

/** The `-c` script index for a shell, or undefined when it runs a file. */
function shellScriptIndex(tokens: string[], shellIndex: number): number | undefined {
  for (let i = shellIndex + 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "--") return undefined;
    if (token === "-c" || (token.startsWith("-") && !token.startsWith("--") && token.includes("c"))) {
      return i + 1;
    }
    if (!token.startsWith("-")) return undefined;
  }
  return undefined;
}

/** The write target carried by `-t DIR` / `--target-directory[=DIR]`. */
function targetDirectory(tokens: string[]): string | undefined {
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "-t" || token === "--target-directory") return tokens[i + 1]?.replace(/^["']+|["']+$/g, "");
    if (token.startsWith("--target-directory=")) return token.slice("--target-directory=".length).replace(/^["']+|["']+$/g, "");
  }
  return undefined;
}

/** Whether a sed/perl/ruby invocation edits in place. */
function editsInPlace(tokens: string[]): boolean {
  return tokens.some((token) => token === "--in-place" || token.startsWith("--in-place=") || /^-[A-Za-z]*i/.test(token));
}

/** Whether the executed command writes the files it is handed (so find's
 *  search roots are the write targets); destination writers only write their
 *  explicit destination, which the token scan already collects. */
function rootsAreWrites(tokens: string[], start: number): boolean {
  const verb = path.basename(tokens[start]!);
  if (ALL_OPERAND_WRITERS.has(verb)) return true;
  return (verb === "sed" || verb === "perl" || verb === "ruby") && editsInPlace(tokens);
}

/** Collect writes from one simple command's token list. */
function collectWritesFromTokens(tokens: string[], out: string[], depth: number): void {
  if (depth > 4) return;
  // Redirects write whatever the command is. `>` and `>>` arrive as their own
  // token; `&>` is split into `&` + `> target` by splitShellSegments.
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (/^\d?<{1,3}$/.test(token)) {
      i += 1; // input redirect: the next token is read, not written
      continue;
    }
    const redirect = /^\d?&?>>?\|?(.*)$/.exec(token);
    if (redirect) {
      const stuck = redirect[1]?.replace(/^["']+|["']+$/g, "");
      if (stuck) out.push(stuck);
      else {
        const next = tokens[i + 1]?.replace(/^["']+|["']+$/g, "");
        if (next) out.push(next);
        i += 1;
      }
      continue;
    }
    const dd = /^of=(.+)$/.exec(token);
    if (dd?.[1]) out.push(dd[1].replace(/^["']+|["']+$/g, ""));
  }
  const start = commandStart(tokens);
  if (start === undefined) return;
  collectCommandWrites(tokens, start, out, depth);
}

/** Resolve wrappers and nested commands, then collect the real command's writes. */
function collectCommandWrites(tokens: string[], start: number, out: string[], depth: number): void {
  let i = start;
  for (let hops = 0; hops < 8 && i < tokens.length; hops += 1) {
    const verb = path.basename(tokens[i]!);
    if (verb === "eval") {
      collectScript(tokens, i + 1, out, depth);
      return;
    }
    if (verb === "xargs") {
      const next = skipOptions(tokens, i + 1, WRAPPER_VALUE_OPTS.xargs!);
      collectCommandWrites(tokens, next, out, depth + 1);
      return;
    }
    if (verb === "find") {
      collectFindWrites(tokens, i, out, depth);
      return;
    }
    if (SHELL_COMMANDS.has(verb)) {
      const script = shellScriptIndex(tokens, i);
      if (script !== undefined) collectScript(tokens, script, out, depth);
      return;
    }
    if (!WRAPPERS.has(verb)) break;
    const next = skipOptions(tokens, i + 1, WRAPPER_VALUE_OPTS[verb] ?? new Set());
    if (verb === "env") {
      let j = next;
      while (j < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[j]!)) j += 1;
      i = j;
    } else if (verb === "timeout") {
      // `timeout [opts] DURATION command`
      i = /^\d+(\.\d+)?[smhd]?$/.test(tokens[next] ?? "") ? next + 1 : next;
    } else if (verb === "command" && tokens.slice(i + 1, next).some((t) => t === "-v" || t === "-V")) {
      return; // a lookup, not an execution
    } else {
      i = next;
    }
  }
  if (i >= tokens.length) return;
  const verb = path.basename(tokens[i]!);
  if (verb === "dd") return; // `of=` was collected above
  const rest = tokens.slice(i);
  const operands = operandPaths(rest);
  if (ALL_OPERAND_WRITERS.has(verb)) {
    out.push(...operands);
    return;
  }
  if (verb === "sed" || verb === "perl" || verb === "ruby") {
    if (editsInPlace(rest)) out.push(...operands);
    return;
  }
  if (DESTINATION_WRITERS.has(verb)) {
    const dest = targetDirectory(rest) ?? operands.at(-1);
    if (dest) out.push(dest);
  }
}

/** Collect writes from a shell/eval script argument. A quoted script is one
 *  token with whitespace in it; re-splitting it restores its own `;`/`&&`. */
function collectScript(tokens: string[], start: number, out: string[], depth: number): void {
  const first = tokens[start];
  if (first && /\s/.test(first)) {
    for (const segment of splitShellSegments(first)) {
      collectWritesFromTokens(expandQuoted(tokenizeRaw(segment), segment), out, depth + 1);
    }
    return;
  }
  collectWritesFromTokens(tokens.slice(start), out, depth + 1);
}

/** `find ROOTS -exec …`: the roots are writes when the executed command writes. */
function collectFindWrites(tokens: string[], start: number, out: string[], depth: number): void {
  const roots = operandPaths(tokens.slice(start + 1));
  let writeAction = false;
  for (let i = start + 1; i < tokens.length; i += 1) {
    const token = tokens[i]!;
    if (token === "-delete") {
      writeAction = true;
      continue;
    }
    if (token === "-fprint" || token === "-fprint0" || token === "-fls") {
      const target = tokens[i + 1]?.replace(/^["']+|["']+$/g, "");
      if (target) out.push(target);
      writeAction = true;
      i += 1;
      continue;
    }
    if (token !== "-exec" && token !== "-execdir" && token !== "-ok" && token !== "-okdir") continue;
    const sub = tokens.slice(i + 1);
    // `\;` (escaped) and `+` both terminate the exec clause; the tokenizer may
    // leave the escaped semicolon as a bare `\` or `;` token.
    const term = sub.findIndex((candidate) => candidate === "+" || candidate === "\\" || candidate === ";" || candidate === "\\;");
    const cmd = term === -1 ? sub : sub.slice(0, term);
    const subStart = commandStart(cmd);
    if (subStart !== undefined) {
      const subOut: string[] = [];
      collectWritesFromTokens(cmd, subOut, depth + 1);
      if (subOut.length > 0) {
        writeAction = true;
        out.push(...subOut);
      }
      // `rm {}` / `sed -i {}`: the found roots are the files being written.
      if (rootsAreWrites(cmd, subStart)) writeAction = true;
    }
    i += 1 + cmd.length + (term === -1 ? 0 : 1);
  }
  if (writeAction) out.push(...roots);
}

/**
 * Tokens of quoted programs, added to the tokens of the command around them.
 *
 * A token that contains whitespace survived quote-stripping, so it was quoted, so
 * it is a program's argument — and `sh -c`, `python -c` and `find -exec` carry a
 * whole command in there. Re-tokenizing it is what makes a redirect or an operand
 * inside the quotes visible.
 */
function expandQuoted(tokens: string[], command: string): string[] {
  const out = [...tokens];
  for (const inner of quotedPrograms(tokens, command)) out.push(...tokenizeRaw(inner));
  return out;
}

/** Like `tokenize`, but keeps redirect operators as their own tokens. */
function tokenizeRaw(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  const flush = () => {
    if (current) tokens.push(current);
    current = "";
  };
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === ">" || ch === "<") {
      flush();
      let op = ch;
      while (i + 1 < command.length && "=><|&".includes(command[i + 1]!)) {
        op += command[i + 1];
        i += 1;
      }
      tokens.push(op);
      continue;
    }
    // `=` stays inside a token: `dd of=/a/b` and `FOO=bar` are one word to the
    // shell for our purposes, and splitting them would hide the write target.
    if (/\s/.test(ch) || ";|&()`".includes(ch) || ch === "|") {
      flush();
      continue;
    }
    current += ch;
  }
  flush();
  return tokens;
}

/** Brace expansion, the one shell feature that hides a whole path set: `cat
 * {/home/barry,/etc}/passwd` is two reads and no token scan sees either. The
 * guard refuses the command rather than pretend it checked nothing. */
export function braceExpanded(command: string): boolean {
  return /\{[^{}\s]*,[^{}\s]*\}/.test(command);
}

/** Split on whitespace and shell operators, honouring single/double quotes. */
function tokenize(command: string): string[] {
  const tokens: string[] = [];
  let current = "";
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (/\s/.test(ch) || ";|&<>=()`".includes(ch)) {
      if (current) tokens.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  if (current) tokens.push(current);
  return tokens;
}

/** Keys whose values are paths, per built-in tool. Unknown tools are scanned
 *  generically: an MCP tool that takes `file_path` should not be an invisible
 *  way out. */
const PATH_KEYS: Record<string, string[]> = {
  read: ["path"],
  write: ["path"],
  edit: ["path", "file_path"],
  grep: ["path"],
  find: ["path"],
  ls: ["path"],
  glob: ["path"],
};

export interface ToolCallDecision {
  /** Refuse the call, with the reason the model sees. */
  block?: { reason: string };
  /** Debug trace: what was looked at and what was decided. */
  checked: string[];
}

/**
 * The one entry point the extension calls.
 *
 * Writes are held to what the guard owns; reads additionally accept the
 * read-only set. A write that merely *reads* an outside path (`cat /etc/hosts >
 * out`) is caught by the bash scan, which classifies every path it finds, not
 * just the output one.
 */
export function decideToolCall(
  toolName: string,
  input: Record<string, unknown> | undefined,
  policy: GuardPolicy,
  cwd: string,
  writing: boolean
): ToolCallDecision {
  const checked: string[] = [];
  const candidates: string[] = [];
  const keys = PATH_KEYS[toolName];
  /** Resolved paths this call intends to modify. */
  const writes = new Set<string>();
  if (keys && input) {
    for (const key of keys) {
      const value = input[key];
      if (typeof value === "string" && value.trim() !== "") candidates.push(value);
    }
    for (const key of WRITING_PATH_KEYS[toolName] ?? []) {
      const value = input[key];
      if (typeof value === "string" && value.trim() !== "") writes.add(resolveCandidate(value, policy, cwd));
    }
  } else if (toolName === "bash" && input && typeof input.command === "string") {
    const command = input.command;
    if (braceExpanded(command)) {
      return {
        block: { reason: "brace expansion hides the paths a command touches; spell each path out" },
        checked
      };
    }
    candidates.push(...pathsInCommand(command));
    // A `cd` moves the base of every relative path that follows it, so its target
    // is judged even though a bare `cd build` is not path-shaped. It is held to a
    // stricter rule than a read: `/tmp` is a legal *read* and an illegal *cwd*,
    // because `cd /tmp && echo x > loot.txt` writes to `/tmp/loot.txt` while the
    // guard reads `loot.txt` as a file in the project.
    for (const target of cdTargetsInCommand(command)) {
      const resolved = resolveCandidate(target, policy, cwd);
      checked.push(resolved);
      if (!under(resolved, policy.root) && !under(resolved, policy.home)) {
        return { block: { reason: `cd leaves the guard (${resolved}); every relative path after it would be read from there` }, checked };
      }
    }
    // Descriptor spellings are collected as writes by the redirect rule, and they
    // are not writes: `/dev/stdout` resolves to this process's own output, so the
    // spelling has to be excused before anything resolves it.
    for (const target of writeTargetsInCommand(command)) {
      if (!isDiscardSpelling(target)) writes.add(resolveCandidate(target, policy, cwd));
    }
  } else if (input) {
    // Unknown tool (MCP, extension): every string at any depth, because a tool
    // that takes `{paths:["/etc/passwd"]}` or `{opts:{file:"/etc/passwd"}}` is
    // not invisible just because its argument tree is nested. Nothing is known
    // about such a tool, so any path it carries is judged as a write.
    for (const value of stringsIn(input)) {
      if (isPathShaped(value.trim())) candidates.push(value);
    }
    writing = true;
  }

  // `~` names the home this process was given. The bridge rewrites HOME to the
  // guard home, so the two agree in a guarded session; judging the real HOME as
  // well is what keeps the rule honest if that rewrite ever stops happening,
  // when `~/.ssh` would otherwise pass as a file inside the guard home.
  const homeSpelling = (candidate: string): string | undefined => {
    const home = policy.vars?.HOME;
    if (!home || !/^~(?![A-Za-z0-9._-])([\\/]|$)/.test(candidate)) return undefined;
    return home + candidate.slice(1);
  };

  for (const candidate of candidates) {
    // A descriptor is not a file the guard can protect: it is the process's own
    // output, and `/dev/null` is how a command says "throw this away".
    if (isDiscardSpelling(candidate)) continue;
    const spellings = [candidate, homeSpelling(candidate)].filter((x): x is string => x !== undefined);
    for (const spelling of spellings) {
      const resolved = resolveCandidate(spelling, policy, cwd);
      checked.push(resolved);
      const verdict = classifyResolved(resolved, policy);
      if (!verdict.allowed) {
        // A read-only system entry that is a symlink is read through the spelling
        // the caller used: `/etc/resolv.conf` is `/run/systemd/resolve/...` on a
        // systemd-resolved host, and refusing that would cost every tool its
        // name resolution while protecting nothing. Only reads of an entry named
        // literally are excused, never a write and never a traversal through it.
        if (readsSystemEntry(spelling, policy, cwd) && !writing && !writes.has(resolved)) continue;
        return { block: { reason: `${candidate} is ${verdict.reason} (${resolved})` }, checked };
      }
      if ((writing || writes.has(resolved)) && !isWritable(resolved, policy)) {
        return { block: { reason: `${resolved} is read-only inside the guard` }, checked };
      }
    }
  }

  // A write target is judged on its own, not only when it also happens to appear
  // among the candidates. `cp source.txt data/copied.txt` reads a file inside the
  // root and writes through a link that leaves it: reading the source says
  // nothing about where the copy lands.
  for (const target of writes) {
    if (checked.includes(target)) continue;
    checked.push(target);
    const verdict = classifyResolved(target, policy);
    if (!verdict.allowed) {
      return { block: { reason: `${target} is ${verdict.reason} (${target})` }, checked };
    }
    if (!isWritable(target, policy)) {
      return { block: { reason: `${target} is read-only inside the guard` }, checked };
    }
  }
  return { checked };
}

/** Tool keys that name the file a call changes, not merely opens. */
const WRITING_PATH_KEYS: Record<string, string[]> = {
  write: ["path"],
  edit: ["path", "file_path"]
};

/** Every string in a nested argument tree, to a sane depth. */
function stringsIn(value: unknown, depth = 0): string[] {
  if (depth > 6) return [];
  if (typeof value === "string") return [value];
  if (Array.isArray(value)) return value.flatMap((entry) => stringsIn(entry, depth + 1));
  if (value && typeof value === "object") {
    return Object.values(value as Record<string, unknown>).flatMap((entry) => stringsIn(entry, depth + 1));
  }
  return [];
}
