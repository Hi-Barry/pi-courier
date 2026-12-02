// PR #365 review: `parseVerifyArgs` mapped boolean flags with `name.slice(2)`,
// so `--dry-run` wrote `args["dry-run"]` and left `args.dryRun` false. The CLI
// passes `dryRun: flags.dryRun`, which made the documented safe path
// (`verify --bootstrap --dry-run`, "uploads nothing") perform a real bootstrap.
// A unit test that calls `runBootstrap({ dryRun: true })` cannot see that, so
// one of these tests drives parse -> runBootstrap exactly as `src/cli.ts` does.
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { generateKeyPairSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { parseVerifyArgs } from "../src/verify/cli-flags.js";
import { runBootstrap } from "../src/verify/bootstrap-runner.js";

function pkcs8B64(curve: "ed25519"): string {
  const { privateKey } = generateKeyPairSync(curve, {
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  return Buffer.from(privateKey, "utf8")
    .toString("base64")
    .replace(/=/g, "");
}

describe("verify flag parser (PR #365: --dry-run must reach dryRun)", () => {
  it("maps --dry-run to args.dryRun and invents no key", async () => {
    const parsed = parseVerifyArgs(["--bootstrap", "--dry-run"]);
    if (!parsed.ok) throw new Error(`parser rejected a valid call: ${parsed.error.key}`);
    expect(parsed.args.dryRun).toBe(true);
    expect(parsed.args.bootstrap).toBe(true);
    // The old mapping produced exactly this stray key.
    expect(Object.keys(parsed.args).sort()).toEqual(
      ["bootstrap", "device", "deviceIds", "dryRun", "force", "json", "passwordFile", "sign", "yes"].sort()
    );
  });

  it("maps every boolean flag to its declared field", async () => {
    const parsed = parseVerifyArgs(["--json", "--bootstrap", "--dry-run", "--force", "--yes"]);
    if (!parsed.ok) throw new Error(`parser rejected a valid call: ${parsed.error.key}`);
    expect([parsed.args.json, parsed.args.bootstrap, parsed.args.dryRun, parsed.args.force, parsed.args.yes]).toEqual(
      [true, true, true, true, true]
    );
  });

  it("`verify --bootstrap --dry-run` uploads nothing and writes no bundle", async () => {
    const dir = await mkdtemp(join(tmpdir(), "picourier-cli-dryrun-"));
    try {
      const keyPath = join(dir, "ssss.key");
      await writeFile(
        keyPath,
        JSON.stringify({
          "m.cross_signing.master": pkcs8B64("ed25519"),
          "m.cross_signing.user_signing": pkcs8B64("ed25519")
        })
      );
      const passwordFile = join(dir, "pw.txt");
      await writeFile(passwordFile, "correct horse\n", { mode: 0o600 });

      // One account, one device, no identity yet: the state in which a bootstrap
      // would upload. A dry run must stop before any write.
      const deviceKey = "ABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHIJABCDEFGHI";
      const seen: string[] = [];
      const fetchImpl = (async (url: string, init?: { method?: string }) => {
        seen.push(`${init?.method ?? "GET"} ${String(url).replace("https://hs.example", "")}`);
        const body = {
          user_id: "@e2ee:example",
          device_id: "DEVICEID",
          device_keys: {
            "@e2ee:example": {
              DEVICEID: {
                user_id: "@e2ee:example",
                device_id: "DEVICEID",
                algorithms: ["m.olm.v1.curve25519-aes-sha2", "m.megolm.v1.aes-sha2"],
                keys: { [`ed25519:${deviceKey}`]: deviceKey },
                signatures: { "@e2ee:example": { [`ed25519:${deviceKey}`]: "self-sig" } }
              }
            }
          },
          user_devices: {},
          master_keys: {},
          self_signing_keys: {},
          user_signing_keys: {},
          remaining_auth: []
        };
        return { ok: true, status: 200, headers: new Headers(), json: async () => body, text: async () => JSON.stringify(body) };
      }) as unknown as typeof fetch;

      // Exactly the vector `cmdVerify` parses and the option shape it then builds:
      // credentials come from the bridge config, argv carries only flags.
      const parsed = parseVerifyArgs(["--device", "DEVICEID", "--password-file", passwordFile, "--bootstrap", "--dry-run"]);
      if (!parsed.ok) throw new Error(`parser rejected a valid call: ${parsed.error.key}`);

      const bundlePath = join(dir, "cross-signing.json");
      const exitCode = await runBootstrap({
        fetch: fetchImpl,
        homeserver: "https://hs.example",
        accessToken: "syt_test",
        bundlePath,
        dryRun: parsed.args.dryRun,
        force: parsed.args.force,
        deviceFilter: parsed.args.device,
        passwordFile: parsed.args.passwordFile,
        assumeYes: parsed.args.yes,
        log: () => {},
        warn: () => {}
      });

      expect(exitCode).toBe(0);
      // A dry run still reads: whoami and the key report are how it decides what
      // it *would* do. What it must never do is write, or leave a key bundle.
      expect(seen.filter((line) => line.includes("/upload"))).toEqual([]);
      expect(existsSync(bundlePath)).toBe(false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});
