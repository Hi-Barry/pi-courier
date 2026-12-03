#!/usr/bin/env node
/**
 * CI config sentinel (retro hardening; see docs/specs/retro-test-env-hardening.md).
 *
 * The v1.9.0 test suite overwrote the developer's real
 * `~/.config/pi-courier/pi-courier.json` with fixture data, and CI stayed
 * green because the runner's HOME is disposable. This script makes that class
 * of failure visible: seed a sentinel at the exact path the app resolves,
 * run the suite, then verify the bytes are untouched.
 *
 * Usage (from repo root, after `npm run build`):
 *   node scripts/ci-config-sentinel.mjs seed
 *   npm test
 *   node scripts/ci-config-sentinel.mjs verify
 *
 * Failure output intentionally omits the file content: CI logs for a public
 * repo must not leak a real config (token/auth) if something overwrote it.
 */
import { createHash } from "node:crypto";
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";

const SENTINEL_CONTENT = `${JSON.stringify({ __pi_courier_ci_sentinel__: "must-survive" }, null, 2)}\n`;
const STATE_PATH = join(tmpdir(), "pi-courier-ci-config-sentinel.json");

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

async function resolveConfigPath() {
  try {
    const { resolveLayout } = await import("../dist/paths.js");
    return resolveLayout({
      platform: process.platform,
      homedir: homedir(),
      env: process.env,
    }).configPath;
  } catch (err) {
    console.error(`[sentinel] cannot load ../dist/paths.js (${err.message}) — run \`npm run build\` first`);
    process.exit(2);
  }
}

function seed(target) {
  // Never destroy a real config: seed is only allowed to create a new file or
  // refresh a file that is already our sentinel. A developer running this
  // locally must point HOME/USERPROFILE at a disposable dir instead.
  if (existsSync(target)) {
    const existing = readFileSync(target, "utf-8");
    if (existing !== SENTINEL_CONTENT) {
      console.error(`[sentinel] refusing to overwrite existing config: ${target}`);
      console.error(
        "[sentinel] seed a disposable home instead (POSIX: HOME=$(mktemp -d); Windows: point USERPROFILE at a temp dir)",
      );
      process.exit(1);
    }
  }
  if (existsSync(STATE_PATH) && !lstatSync(STATE_PATH).isFile()) {
    console.error(`[sentinel] refusing to use non-regular state file: ${STATE_PATH}`);
    process.exit(1);
  }
  mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
  writeFileSync(target, SENTINEL_CONTENT, { mode: 0o600 });
  // mode only applies when the file is created; enforce 0600/0700 explicitly.
  try {
    chmodSync(target, 0o600);
    chmodSync(dirname(target), 0o700);
  } catch {
    // Windows: libuv cannot express POSIX modes; harmless.
  }
  writeFileSync(STATE_PATH, JSON.stringify({ target, sha256: sha256(SENTINEL_CONTENT) }, null, 2), {
    mode: 0o600,
  });
  console.log(`[sentinel] seeded ${target}`);
}

function verify(expectedTarget) {
  if (!existsSync(STATE_PATH)) {
    console.error(`[sentinel] no seed state at ${STATE_PATH} — run \`seed\` before the test suite`);
    process.exit(1);
  }
  if (!lstatSync(STATE_PATH).isFile()) {
    console.error(`[sentinel] refusing to read non-regular state file: ${STATE_PATH}`);
    process.exit(1);
  }
  const state = JSON.parse(readFileSync(STATE_PATH, "utf-8"));
  if (state.target !== expectedTarget) {
    console.error(`[sentinel] FAIL state target mismatch: seeded ${state.target}, resolved ${expectedTarget}`);
    process.exit(1);
  }
  if (!existsSync(state.target)) {
    console.error(`[sentinel] FAIL config file disappeared: ${state.target}`);
    process.exit(1);
  }
  const actual = readFileSync(state.target);
  const actualHash = sha256(actual);
  if (actualHash !== state.sha256) {
    console.error(`[sentinel] FAIL config file changed: ${state.target}`);
    console.error(`[sentinel] expected sha256 ${state.sha256}`);
    console.error(`[sentinel] actual   sha256 ${actualHash} (${actual.length} bytes)`);
    console.error("[sentinel] inspect the file locally; content is not printed to avoid leaking credentials");
    process.exit(1);
  }
  console.log(`[sentinel] OK ${state.target} unchanged`);
}

const mode = process.argv[2];
if (mode !== "seed" && mode !== "verify") {
  console.error("usage: node scripts/ci-config-sentinel.mjs <seed|verify>");
  process.exit(2);
}

const target = await resolveConfigPath();
if (mode === "seed") seed(target);
else verify(target);