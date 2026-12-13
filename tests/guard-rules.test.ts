/**
 * Guard rules (spec docs/specs/path-guard.md).
 *
 * These are the security-relevant decisions of the path guard, so the tests lean
 * on the ways a session actually leaves a directory: traversal, symlink out,
 * `~` expansion, a relative path resolving somewhere unexpected, and the shell
 * shapes that carry a path without looking like one.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  braceExpanded,
  classifyResolved,
  decideToolCall,
  isWritable,
  guardHomeFor,
  pathsInCommand,
  resolveCandidate,
  SYSTEM_READ_PATHS,
  writeTargetsInCommand,
  type GuardPolicy
} from "../src/guard/rules.js";

// The path guard is declared POSIX-only: its rules are POSIX path rules (the
// read-only set is /usr, /etc, /bin; the walk follows POSIX symlinks; the child
// gets a POSIX-looking $HOME), and /pmctl guard refuses to arm one on Windows.
// So these cases have no Windows meaning and are skipped there rather than
// weakened here into saying something false about Windows.
const posix = process.platform !== "win32";
const describePosix = describe.skipIf(!posix);

let tmp: string;
let outside: string;
let policy: GuardPolicy;

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), "pi-guard-")));
  outside = join(tmp, "outside");
  for (const dir of ["root", "home", "agent", "outside"]) mkdirSync(join(tmp, dir), { recursive: true });
  writeFileSync(join(outside, "secret"), "not yours");
  // realpath everywhere: on macOS the temp dir itself is a symlink, and a policy
  // built on unresolved roots would make every assertion below meaningless.
  policy = {
    root: realpathSync(join(tmp, "root")),
    home: realpathSync(join(tmp, "home")),
    allow: [realpathSync(join(tmp, "agent"))],
    // The production read-only set, exactly as the guard ships it.
    system: SYSTEM_READ_PATHS
  };
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describePosix("classifyResolved", () => {
  it("allows the guard root and everything below it", () => {
    expect(classifyResolved(join(policy.root, "src/index.ts"), policy).allowed).toBe(true);
    expect(classifyResolved(policy.root, policy).allowed).toBe(true);
  });

  it("allows the guard home and the read-only set", () => {
    expect(classifyResolved(join(policy.home, ".gitconfig"), policy).allowed).toBe(true);
    expect(classifyResolved(join(policy.allow[0]!, "skills/x/SKILL.md"), policy).allowed).toBe(true);
    expect(classifyResolved("/etc/hosts", policy).allowed).toBe(true);
  });

  it("refuses the sensitive half of /etc while keeping what tools need", () => {
    expect(classifyResolved("/etc/resolv.conf", policy).allowed).toBe(true);
    expect(classifyResolved("/etc/ssh/ssh_config", policy).allowed).toBe(false);
    // /proc/<pid>/environ of the bridge holds its access token; the read set does
    // not include /proc at all.
    expect(classifyResolved("/proc/1/environ", policy).allowed).toBe(false);
    expect(classifyResolved("/run/systemd/private", policy).allowed).toBe(false);
    // /etc/resolv.conf is a symlink on a systemd-resolved host: reading it by name
    // stays possible even though the file it reaches is elsewhere, while reading
    // anything else under that directory and writing to it both stay refused.
    const resolv = decideToolCall("bash", { command: "cat /etc/resolv.conf" }, policy, policy.root, false);
    expect(resolv.block).toBeUndefined();
    expect(decideToolCall("bash", { command: "cat /run/systemd/resolve/stub-resolv.conf" }, policy, policy.root, false).block).toBeDefined();
    expect(decideToolCall("bash", { command: `echo x > /etc/resolv.conf` }, policy, policy.root, false).block).toBeDefined();
  });

  it("refuses anything else, naming the path it refused", () => {
    const verdict = classifyResolved(join(outside, "secret"), policy);
    expect(verdict.allowed).toBe(false);
    expect(verdict).toMatchObject({ reason: "outside the guard" });
  });

  it("does not let a sibling prefix count as inside", () => {
    // /tmp/guard-evil is not below /tmp/guard just because the strings share a prefix.
    expect(classifyResolved(`${policy.root}-evil/file`, policy).allowed).toBe(false);
  });
});

describePosix("isWritable", () => {
  it("writes only where the guard lives", () => {
    expect(isWritable(join(policy.root, "a"), policy)).toBe(true);
    expect(isWritable(join(policy.home, "a"), policy)).toBe(true);
    expect(isWritable(join(policy.allow[0]!, "auth.json"), policy)).toBe(false);
    expect(isWritable("/etc/hosts", policy)).toBe(false);
  });
});

describePosix("resolveCandidate", () => {
  it("expands ~ against the guard home, never the real home", () => {
    expect(resolveCandidate("~/.ssh/id_ed25519", policy, policy.root)).toBe(join(policy.home, ".ssh/id_ed25519"));
    expect(resolveCandidate("$HOME/.gitconfig", policy, policy.root)).toBe(join(policy.home, ".gitconfig"));
    expect(resolveCandidate("~", policy, policy.root)).toBe(policy.home);
  });

  it("resolves a relative path against the working directory", () => {
    expect(resolveCandidate("src/a.ts", policy, policy.root)).toBe(join(policy.root, "src/a.ts"));
    expect(resolveCandidate("../../etc/passwd", policy, policy.root)).not.toContain(policy.root);
    expect(classifyResolved(resolveCandidate("../../etc/shadow", policy, policy.root), policy).allowed).toBe(false);
  });

  it("follows a symlink out of the guard before deciding", () => {
    const link = join(policy.root, "escape");
    symlinkSync(outside, link);
    const resolved = resolveCandidate(link, policy, policy.root);
    expect(resolved).toBe(realpathSync(outside));
    expect(classifyResolved(resolved, policy).allowed).toBe(false);
  });

  it("resolves as far as a path exists, so writes to new files are still judged", () => {
    const target = resolveCandidate(join(outside, "new/dir/file.ts"), policy, policy.root);
    expect(target).toContain("outside");
    expect(classifyResolved(target, policy).allowed).toBe(false);
  });
});

describePosix("pathsInCommand", () => {
  it("catches the shapes that carry a path", () => {
    expect(pathsInCommand("cat /etc/passwd")).toContain("/etc/passwd");
    expect(pathsInCommand("cat '~/.ssh/id_rsa'")).toContain("~/.ssh/id_rsa");
    expect(pathsInCommand("git -C ../elsewhere status")).toContain("../elsewhere");
    expect(pathsInCommand("echo hi > /tmp/elsewhere/x")).toContain("/tmp/elsewhere/x");
    expect(pathsInCommand("cd ../../ && ls")).toContain("../../");
  });

  it("does not mistake commands, URLs and remotes for local paths", () => {
    expect(pathsInCommand("echo hello world")).toEqual([]);
    expect(pathsInCommand("curl https://example.com/etc/passwd")).toEqual([]);
    expect(pathsInCommand("git push origin main")).toEqual([]);
    expect(pathsInCommand("scp file.txt user@host:/tmp/x")).toEqual([]);
  });
});

describePosix("a repo that contains an outside-pointing link (PR #365)", () => {
  // A bound repository can already ship `data/ -> /srv/store` or a workspace
  // `node_modules`, so the attack does not need the session to create anything.
  let link: string;
  let secrets: string;

  beforeEach(() => {
    link = join(policy.root, "data");
    secrets = join(policy.root, "secrets");
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, link);
    symlinkSync("/etc", secrets);
    // The workspace case the reviewer named: a linked dependency store.
    symlinkSync(outside, join(policy.root, "node_modules"));
  });

  it("refuses a copy whose destination leaves the guard through that link", () => {
    // Measured before the fix: ALLOW, and a real shell then wrote outside/.
    for (const command of [
      "cp source.txt data/copied.txt",
      "mv source.txt data/moved.txt",
      "tee data/tee.txt",
      "rm data/to-delete.txt",
      "echo ONE > data/one.txt",
      "ln -s /etc link"
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("reads through a relative link the same way an absolute path would", () => {
    for (const command of ["cat secrets/shadow", "cat node_modules/left-pad/index.js"]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("an absolute or `~`-rooted `..` after a link is still the link's target", () => {
    // resolveCandidate used to call path.resolve / path.join first, which cancels
    // the `..` before any symlink is read — only the relative spelling was fixed.
    const victimDir = join(outside, "victim");
    mkdirSync(join(victimDir, ".ssh"), { recursive: true });
    writeFileSync(join(victimDir, ".ssh", "authorized_keys"), "ssh-key\n");
    const usrlink = join(policy.root, "usrlink");
    symlinkSync(outside, usrlink);
    const homeLink = join(policy.home, "link");
    mkdirSync(policy.home, { recursive: true });
    symlinkSync(outside, homeLink);
    for (const command of [
      `echo pwn > ${usrlink}/../victim/.ssh/authorized_keys`,
      `cat ${usrlink}/../victim/.ssh/authorized_keys`,
      "echo pwn > ~/link/../victim/.ssh/authorized_keys"
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("a quoted command is judged on what is inside the quotes", () => {
    // `bash -c 'cat /etc/shadow'` is the same literal path with quotes around it.
    for (const command of [`bash -c 'cat /etc/shadow'`, `python -c 'print(open("/etc/shadow").read())'`]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("still allows the ordinary in-root relative case", () => {
    mkdirSync(join(policy.root, "src"), { recursive: true });
    expect(decideToolCall("bash", { command: "cat src/index.ts" }, policy, policy.root, false).block).toBeUndefined();
    expect(decideToolCall("bash", { command: "cp src/a.ts src/b.ts" }, policy, policy.root, false).block).toBeUndefined();
    expect(decideToolCall("read", { path: "src/index.ts" }, policy, policy.root, false).block).toBeUndefined();
  });
});

describePosix("cd, embedded code and prose (PR #365 second round)", () => {
  let victim: string;

  beforeEach(() => {
    victim = join(tmp, "victim");
    mkdirSync(victim, { recursive: true });
    writeFileSync(join(victim, "secret.txt"), "OUTSIDE-SECRET");
    symlinkSync(victim, join(policy.root, "preexisting"));
    mkdirSync(join(policy.root, "build"), { recursive: true });
    writeFileSync(join(policy.root, "plain.txt"), "ok\n");
  });

  it("judges a cd, because it moves the base of every later relative path", () => {
    // Measured before the fix: ALLOW, and the shell really read and wrote outside.
    for (const command of [
      "cd preexisting && cat secret.txt",
      "cd preexisting && echo CHAINED > written.txt",
      "cd ../outside && echo X > loot.txt"
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("refuses a cd to a directory that is merely readable, since a cwd is writable", () => {
    // `/tmp` passes as a read and must not pass as a base: `cd /tmp && echo x > f`
    // writes /tmp/f while the guard would be judging ./f inside the project.
    const command = "cd /tmp && echo X > loot.txt";
    expect(decideToolCall("bash", { command }, policy, policy.root, false).block).toBeDefined();
    expect(decideToolCall("bash", { command: "cd build && make" }, policy, policy.root, false).block).toBeUndefined();
    expect(decideToolCall("bash", { command: "cd build" }, policy, policy.root, false).block).toBeUndefined();
  });

  it("sees a `..`-rooted path inside embedded code", () => {
    for (const command of [
      `node -e 'console.log(require("fs").readFileSync("../outside/secret.txt","utf8"))'`,
      `python3 -c 'print(open("../outside/secret.txt").read())'`,
      `node -e 'require("fs").symlinkSync("../outside","rel-link")'`
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("does not refuse prose that merely mentions an absolute path", () => {
    // Deliberate boundary: a path a program is told to *open* is an instruction, a
    // path inside a commit message is a sentence. Reported as a false positive the
    // round the wrapper rule landed, so the difference is now the rule.
    const command = `git commit -m "see ${outside} for logs"`;
    expect(decideToolCall("bash", { command }, policy, policy.root, false).block).toBeUndefined();
    // and the same text where it *is* code still blocks
    expect(decideToolCall("bash", { command: `bash -c 'cat ${outside}/secret.txt'` }, policy, policy.root, false).block).toBeDefined();
  });
});

describePosix("decideToolCall", () => {
  const read = (path: string) => decideToolCall("read", { path }, policy, policy.root, false);

  it("refuses a read outside the guard and allows one inside", () => {
    expect(read(join(outside, "secret")).block).toBeDefined();
    expect(read(join(policy.root, "a.ts")).block).toBeUndefined();
  });

  it("refuses a write into the read-only agent directory", () => {
    const verdict = decideToolCall("write", { path: join(policy.allow[0]!, "extensions/evil.ts") }, policy, policy.root, true);
    expect(verdict.block?.reason).toContain("read-only");
  });

  it("judges a bash command by the paths it names", () => {
    // `~` is the guard's own home, so this reads a file that is not there rather
    // than the operator's key: allowed, and harmless.
    expect(decideToolCall("bash", { command: "cat ~/.ssh/id_ed25519 && echo ok" }, policy, policy.root, false).block).toBeUndefined();
    expect(decideToolCall("bash", { command: 'cat "$HOME/../etc/shadow"' }, policy, policy.root, false).block).toBeDefined();

    const bad = decideToolCall("bash", { command: "cat /root/.ssh/id_ed25519" }, policy, policy.root, false);
    expect(bad.block?.reason).toContain("/root/.ssh/id_ed25519");
  });

  it("scans unknown tools instead of trusting them", () => {
    const verdict = decideToolCall("mcp__files__read", { file_path: "/etc/../root/x", path: outside }, policy, policy.root, false);
    expect(verdict.block).toBeDefined();
  });

  it("lets a tool with no path arguments through", () => {
    expect(decideToolCall("bash", { command: "ls -la" }, policy, policy.root, false).block).toBeUndefined();
  });
});

describePosix("guardHomeFor", () => {
  it("is stable per room and never inside the guard root", () => {
    const a = guardHomeFor("/state", "!abc:server");
    expect(a).toBe(guardHomeFor("/state", "!abc:server"));
    expect(a).not.toBe(guardHomeFor("/state", "!other:server"));
    expect(a.startsWith("/state/guards/")).toBe(true);
  });

  it("does not collide when two long ids share their first 24 characters", () => {
    const a = guardHomeFor("/state", "!aaaaaaaaaaaaaaaaaaaaaaaa1:server");
    const b = guardHomeFor("/state", "!aaaaaaaaaaaaaaaaaaaaaaaa2:server");
    expect(a).not.toBe(b);
  });
});

describePosix("the escapes found in review of PR #365", () => {
  /** The production allow list names the resources pi loads, never the agent
   *  directory that also holds auth.json, sessions/ and extensions/. */
  function productionPolicy(): GuardPolicy {
    const agent = join(tmp, "agent");
    mkdirSync(join(agent, "skills"), { recursive: true });
    return {
      root: policy.root,
      home: policy.home,
      allow: [join(agent, "skills")],
      system: policy.system,
      vars: { PI_CODING_AGENT_DIR: realpathSync(agent) }
    };
  }

  it("judges the spellings pi resolves: @ and file://", () => {
    const target = join(outside, "authorized_keys");
    expect(decideToolCall("write", { path: `@${target}` }, policy, policy.root, true).block).toBeDefined();
    expect(decideToolCall("write", { path: `file://${target}` }, policy, policy.root, true).block).toBeDefined();
    expect(decideToolCall("read", { path: `@${target}` }, policy, policy.root, false).block).toBeDefined();
    // and a plain path inside the guard keeps working
    expect(decideToolCall("write", { path: "src/a.ts" }, policy, policy.root, true).block).toBeUndefined();
  });

  it("walks a symlink before the .. the way the kernel does", () => {
    symlinkSync(outside, join(policy.root, "escape"));
    // Lexically this is <root>/outside/secret; the kernel reads <outside>/secret.
    const verdict = decideToolCall("read", { path: "escape/../outside/secret" }, policy, policy.root, false);
    expect(verdict.block).toBeDefined();
    // A traversal that stays inside the guard is still fine.
    expect(decideToolCall("read", { path: "src/../src/index.ts" }, policy, policy.root, false).block).toBeUndefined();
  });

  it("refuses a ~user the host does not have instead of resolving it inside the guard", () => {
    const verdict = decideToolCall("read", { path: "~zz-no-such-user/.ssh/id_rsa" }, policy, policy.root, false);
    expect(verdict.block).toBeDefined();
  });

  it("judges where a command writes, not only what it reads", () => {
    const agent = join(tmp, "agent");
    const cases: [string, boolean][] = [
      [`echo key >> ${join(agent, "extensions/x")}`, true],
      [`rm -rf ${join(agent, "extensions")}`, true],
      [`cp ${join(policy.root, "a")} ${join(agent, "b")}`, true],
      [`sed -i s/a/b/ ${join(agent, "settings.json")}`, true],
      [`echo hi >> /etc/resolv.conf`, true],
      [`touch ${join(policy.home, "ok")}`, false],
      [`cat /etc/resolv.conf > ${join(policy.root, "out")}`, false],
      [`sed s/a/b/ ${join(agent, "settings.json")}`, false]
    ];
    for (const [command, mustBlock] of cases) {
      const verdict = decideToolCall("bash", { command }, policy, policy.root, false);
      if (mustBlock) expect(verdict.block, `expected a refusal: ${command}`).toBeDefined();
      else expect(verdict.block, `expected to be allowed: ${command}`).toBeUndefined();
    }
  });

  it("names redirect and command targets for the writer check", () => {
    expect(writeTargetsInCommand("echo x > /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("echo x >>/a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("cmd 2> /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("rm -rf /a/b /a/c")).toEqual(expect.arrayContaining(["/a/b", "/a/c"]));
    expect(writeTargetsInCommand("cp /a/x /a/y")).toEqual(["/a/y"]);
    expect(writeTargetsInCommand("dd of=/a/b if=/dev/null")).toContain("/a/b");
    expect(writeTargetsInCommand("cat /a/b")).toEqual([]);
  });

  it("judges writes in later segments, wrappers and option-carried destinations", () => {
    const agent = join(tmp, "agent");
    const cases: [string, boolean][] = [
      [`true; rm -rf ${join(agent, "extensions")}`, true],
      [`echo x | tee ${join(agent, "AGENTS.md")}`, true],
      [`find ${agent} -exec rm {} +`, true],
      [`find ${agent} -exec rm {} \\;`, true],
      [`find ${agent} -exec sh -c 'rm -rf ${join(agent, "skills")}' \\;`, true],
      [`find ${policy.root} -exec cp {} ${join(policy.root, "dest")} \\;`, false],
      [`sudo -u root rm -rf ${join(agent, "skills")}`, true],
      [`bash -c 'rm -rf ${join(agent, "skills")}'`, true],
      [`sed --in-place s/a/b/ ${join(agent, "settings.json")}`, true],
      [`sed -Ei s/a/b/ ${join(agent, "settings.json")}`, true],
      [`cp -t ${join(agent, "dest")} ${join(policy.root, "a")}`, true],
      [`echo x &> ${join(agent, "out")}`, true],
      [`echo x > ${join(policy.root, "out")}`, false],
      ["echo hi > /dev/null", false],
      [`find ${policy.root} -exec cat {} +`, false],
      ["cd build && make", false]
    ];
    for (const [command, mustBlock] of cases) {
      const verdict = decideToolCall("bash", { command }, policy, policy.root, false);
      if (mustBlock) expect(verdict.block, `expected a refusal: ${command}`).toBeDefined();
      else expect(verdict.block, `expected to be allowed: ${command}`).toBeUndefined();
    }
  });

  it("names the write target inside later segments and wrappers", () => {
    expect(writeTargetsInCommand("true; rm -rf /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("echo x | tee /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("sudo -u root rm -rf /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("bash -c 'rm -rf /a/b'")).toContain("/a/b");
    expect(writeTargetsInCommand("sed --in-place s/a/b/ /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("cp -t /a/dest /a/src")).toContain("/a/dest");
    expect(writeTargetsInCommand("echo x &> /a/b")).toContain("/a/b");
    expect(writeTargetsInCommand("find /a/root -exec rm {} +")).toContain("/a/root");
    expect(writeTargetsInCommand("find /a/root -exec rm {} \\;")).toContain("/a/root");
    expect(writeTargetsInCommand("find /a/root -exec sh -c 'rm -rf /a/root/x' \\;")).toContain("/a/root/x");
  });

  it("refuses brace expansion, which hides every path in the command", () => {
    expect(braceExpanded("cat {/home/a,/etc}/passwd")).toBe(true);
    expect(braceExpanded("echo {1,2}")).toBe(true);
    expect(braceExpanded("echo {hello}")).toBe(false);
    const verdict = decideToolCall("bash", { command: "cat {/home/a,/etc}/passwd" }, policy, policy.root, false);
    expect(verdict.block).toBeDefined();
  });

  it("judges a path named through a variable against the file it reaches", () => {
    const guarded = productionPolicy();
    const agent = realpathSync(join(tmp, "agent"));
    expect(decideToolCall("bash", { command: `cat $PI_CODING_AGENT_DIR/auth.json` }, guarded, guarded.root, false).block).toBeDefined();
    expect(decideToolCall("read", { path: "$PI_CODING_AGENT_DIR/auth.json" }, guarded, guarded.root, false).block).toBeDefined();
    // what the narrowed list is for: skills stay readable
    expect(decideToolCall("read", { path: `${agent}/skills/x/SKILL.md` }, guarded, guarded.root, false).block).toBeUndefined();
  });

  it("judges ~ against the real HOME too, not only the guard home", () => {
    // The bridge rewrites HOME to the guard home, so `~` normally means the guard
    // home. If that rewrite ever stops, `~/.ssh` must not pass as harmless.
    const hostHome = join(tmp, "host-home");
    mkdirSync(join(hostHome, ".ssh"), { recursive: true });
    const withHost = { ...policy, vars: { HOME: realpathSync(hostHome) } };
    expect(decideToolCall("read", { path: "~/.ssh/id_rsa" }, withHost, withHost.root, false).block).toBeDefined();
    expect(decideToolCall("read", { path: "~/.ssh/id_rsa" }, policy, policy.root, false).block).toBeUndefined();
  });

  it("recurses into the arguments of a tool it does not know", () => {
    const agent = join(tmp, "agent");
    const nested: [string, Record<string, unknown>][] = [
      ["weird_fs", { paths: ["/etc/passwd"] }],
      ["weird_fs", { opts: { file: "/etc/passwd" } }],
      ["weird_fs", { file: `${policy.root}/../../etc/passwd` }],
      ["weird_fs", { edits: [{ path: join(agent, "extensions/evil.ts") }] }]
    ];
    for (const [tool, input] of nested) {
      expect(decideToolCall(tool, input, policy, policy.root, false).block, `${tool} ${JSON.stringify(input)}`).toBeDefined();
    }
    // A nested argument that stays inside the guard still runs.
    expect(decideToolCall("weird_fs", { opts: { file: "src/a.ts" } }, policy, policy.root, false).block).toBeUndefined();
  });
});

describePosix("the review round on 9d8853d: five shapes that still left the guard", () => {
  // The review ran these against a real shell in the guard root, with `preexisting`
  // a directory outside it — reachable as a relative name, which is exactly why a
  // bare `cd preexisting` is judged as a path. The same shape is reproduced here,
  // because a test using `../outside` would also pass on rules that only catch the
  // traversal spelling.
  let throughLink: string;
  beforeEach(() => {
    throughLink = join(policy.root, "preexisting");
    symlinkSync(outside, throughLink);
  });

  // Each case is the command from the review, run against a policy whose root is
  // the cwd and whose `../outside/secret` is the victim. All five were measured as
  // ALLOW on 9d8853d before this block existed, which is the point of it.

  it("sees the cd inside a quoted program", () => {
    for (const command of [
      "bash -c 'cd preexisting && cat secret'",
      `sh -c "cd preexisting; cat secret"`,
      "bash -c 'cd preexisting && echo NESTED > pr365-nested.txt'",
      // The wrapper rule for a write too — the half that was dead code, because
      // tokenizeRaw drops quote characters and the old check compared a token with
      // its quote-stripped self. (`~/…` is not a victim here on purpose: HOME is
      // rewritten to the guard home, so a relative `~/.ssh` lands inside it.)
      "bash -c 'echo key > preexisting/authorized_keys'",
      `sh -c 'echo X > ${"/outside-victim/file"}'`
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
  });

  it("treats pushd as the directory change it is", () => {
    expect(decideToolCall("bash", { command: "pushd preexisting && cat secret" }, policy, policy.root, false).block).toBeDefined();
    // A wrapper's pushd is the same rule one level in.
    expect(decideToolCall("bash", { command: "bash -c 'pushd preexisting && cat secret'" }, policy, policy.root, false).block).toBeDefined();
    expect(decideToolCall("bash", { command: "pushd src && ls" }, policy, policy.root, false).block).toBeUndefined();
  });

  it("treats eval as an interpreter rather than prose", () => {
    expect(decideToolCall("bash", { command: "eval 'cd preexisting && cat secret'" }, policy, policy.root, false).block).toBeDefined();
    // The read with no cd involved: the quoted text is still a program, and an
    // interpreter word in front of it says so even without code punctuation.
    expect(decideToolCall("bash", { command: "eval 'cat ../outside/secret'" }, policy, policy.root, false).block).toBeDefined();
  });

  it("reads past cd options to the operand", () => {
    for (const command of [
      "cd -P preexisting && cat secret",
      "cd -- preexisting && cat secret",
      "cd -L preexisting && cat secret",
      "pushd -n preexisting && cat secret"
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeDefined();
    }
    // An option-only cd is still $HOME, and `cd -` is the shell's previous
    // directory, not a file named "-".
    expect(decideToolCall("bash", { command: "cd - && pwd" }, policy, policy.root, false).block).toBeUndefined();
  });

  it("lets a redirect discard output without calling it a write", () => {
    for (const command of [
      "echo hi > /dev/null",
      "ls 2>/dev/null",
      "make -j4 > /dev/null 2>&1",
      "cat src/index.ts >/dev/stdout",
      "read line < /dev/null"
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeUndefined();
    }
    // The exemption is about descriptors, not about /dev as a directory: writing a
    // file under it is still a write outside the guard.
    expect(decideToolCall("bash", { command: "echo X > /dev/shm/loot.txt" }, policy, policy.root, false).block).toBeDefined();
    // `< file` is an input, not a write target: `tee out.txt < /etc/passwd` reads it.
    expect(decideToolCall("bash", { command: "tee out.txt < /etc/passwd" }, policy, policy.root, false).block).toBeUndefined();
  });

  it("still reads a commit message as a commit message", () => {
    // The false positives the wrapper rule exists to avoid, next to the cd word so
    // a future widening of the interpreter list has to pass them.
    for (const command of [
      'git commit -m "fix cd handling in the docs"',
      'git commit -m "see /tmp/foo for logs"',
      'echo "pushd is a bash builtin"',
      "cat src/index.ts",
      "cd build && make"
    ]) {
      expect(decideToolCall("bash", { command }, policy, policy.root, false).block, command).toBeUndefined();
    }
  });
});
