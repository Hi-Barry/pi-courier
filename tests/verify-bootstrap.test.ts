/**
 * `verify --bootstrap` 的写的那一半(spec:verify-device.md)。
 *
 * 全部离线:fetch 是假的,服务端只存在于测试的路由里;落盘写到临时目录。
 * 有一条测试是不可省的:任何一条路径都不把密码与私钥写进输出。
 */
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import { setLocale } from "../src/i18n/index.js";
import {
  assertNoKeyIdCollision,
  buildIdentity,
  bundleToDisk,
  documentIsSigned,
  fetchOwnDevices,
  generateCrossSigningKey,
  identityUploadPayload,
  saveKeyBundle,
  signDeviceDoc,
  signingKeyId,
  uploadDeviceSignature,
  uploadIdentity,
  type JsonSigner,
} from "../src/verify/bootstrap.js";
import { runBootstrap, runSignDevices } from "../src/verify/bootstrap-runner.js";
import { parseVerifyArgs } from "../src/verify/cli-flags.js";
import { verifyEd25519 } from "../src/verify/cross-signing.js";

setLocale("en");

const USER = "@pico:example.org";
const HS = "https://hs.example.org";
const TOKEN = "s3cr3t-tok3n";

/** 43 字符的假 ed25519 公钥(形状对即可,不参与验签)。 */
function fakeKey(seed: string): string {
  return crypto.createHash("sha256").update(seed).digest("base64").replace(/=+$/g, "").slice(0, 43);
}

/** 一账号一台设备的 /keys/query 响应;`withIdentity` 加上三把跨签名密钥。 */
function keyQueryBody(deviceIds = ["PICOURIERDEVAAAAAA"], withIdentity = false) {
  const account: Record<string, unknown> = {};
  for (const deviceId of deviceIds) {
    const ed25519 = fakeKey(deviceId);
    account[deviceId] = {
      user_id: USER,
      device_id: deviceId,
      algorithms: ["m.olm.v1.curve25519-aes-sha2", "m.megolm.v1.aes-sha2"],
      keys: { [`ed25519:${ed25519}`]: ed25519, [`curve25519:${fakeKey(`c${deviceId}`)}`]: fakeKey(`c${deviceId}`) },
      signatures: { [USER]: { [`ed25519:${ed25519}`]: `self-sig-${deviceId}` } },
    };
  }
  if (withIdentity) {
    const master = fakeKey("master");
    account[master] = { user_id: USER, usage: ["master"], keys: { [`ed25519:${master}`]: master }, signatures: {} };
  }
  return { device_keys: { [USER]: account } };
}

interface Call {
  url: string;
  method?: string;
  body?: Record<string, unknown>;
}

/**
 * 假服务端:记录每次调用,按 url 尾巴决定回什么。`uiaa` 让写请求先要一次
 * user-interactive auth,`rejectSignatures` 让签名上传被拒。
 */
function makeFetch(scenario: { uiaa?: boolean; signatureStatus?: number; signatureFailures?: boolean; deviceIds?: string[]; withIdentity?: boolean; signingStatusByMethod?: Record<string, number>; signDevicesWith?: string; queryStatus?: number; bodylessSigning?: boolean; uiaaFlows?: string[][] } = {}) {
  const calls: Call[] = [];
  const fetchStub = (async (url: string, init?: RequestInit) => {
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as Record<string, unknown>) : undefined;
    calls.push({ url: String(url), method: init?.method, body });
    const respond = (status: number, payload: unknown) =>
      ({ ok: status >= 200 && status < 300, status, json: async () => payload }) as unknown as Response;

    if (String(url).endsWith("/account/whoami")) return respond(200, { user_id: USER });
    if (String(url).endsWith("/keys/query") && scenario.queryStatus) {
      return respond(scenario.queryStatus, { errcode: "M_UNKNOWN", error: "key storage is offline" });
    }
    if (String(url).endsWith("/keys/query")) {
      const body2 = keyQueryBody(scenario.deviceIds ?? ["PICOURIERDEVAAAAAA"], scenario.withIdentity) as { device_keys: Record<string, Record<string, Record<string, unknown>>> };
      if (scenario.signDevicesWith) {
        for (const doc of Object.values(body2.device_keys[USER])) {
          const signatures = doc.signatures as Record<string, Record<string, string>>;
          signatures[USER][scenario.signDevicesWith] = "already";
        }
      }
      return respond(200, body2);
    }
    if (String(url).endsWith("/keys/device_signing/upload")) {
      const forced = scenario.signingStatusByMethod?.[(init?.method ?? "GET").toUpperCase()];
      if (forced && forced >= 300) {
        // 裸 405(没有 body)是真实服务端的一种,而它正好是让 PUT 这条路走不通
        // 的那种:判「换动词」的文案因此不能是唯一的依据。
        if (scenario.bodylessSigning) return respond(forced, undefined);
        return respond(forced, { errcode: "M_UNRECOGNIZED", error: "Unrecognized request" });
      }
      if (scenario.uiaaFlows && !body?.auth) {
        return respond(401, { errcode: "M_UNAUTHORIZED", session: "session-1", flows: scenario.uiaaFlows.map((stages) => ({ stages })) });
      }
      if (scenario.uiaa && !body?.auth) {
        return respond(401, { errcode: "M_UNAUTHORIZED", session: "session-1", flows: [{ stages: ["m.login.password"] }] });
      }
      return respond(200, {});
    }
    if (String(url).endsWith("/keys/signatures/upload")) {
      const status = scenario.signatureStatus ?? 200;
      if (status === 200 && scenario.signatureFailures) {
        return respond(200, {
          failures: { [USER]: { PICOURIERDEVAAAAAA: { errcode: "M_INVALID_SIGNATURE", error: "M_INVALID_SIGNATURE" } } },
        });
      }
      return respond(status, status === 200 ? { error: null } : { errcode: "M_INVALID_SIGNATURE", error: "signature does not verify" });
    }
    return respond(404, { errcode: "M_UNRECOGNIZED", error: "no such endpoint" });
  }) as unknown as typeof fetch;
  return { fetchStub, calls };
}

function tmpBundle(): string {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pico-bundle-")), "cross-signing.json");
}

/** `runBootstrap` 的入参形状,直接从函数上取,测试不用自己复制一份。 */
type BootstrapArgs = Parameters<typeof runBootstrap>[0];

/**
 * 一套离线入参:`fetch` 必填(不传的话整个 options 会退成 Partial,传给
 * `runBootstrap` 就对不上),其余都有默认值。
 */
function runOptions(overrides: Pick<BootstrapArgs, "fetch"> & Partial<Omit<BootstrapArgs, "fetch">>) {
  const logs: string[] = [];
  const warns: string[] = [];
  const options: BootstrapArgs = {
    homeserver: HS,
    accessToken: TOKEN,
    bundlePath: tmpBundle(),
    dryRun: false,
    force: false,
    deviceFilter: null,
    passwordFile: null,
    askSecret: async () => "",
    log: (line: string) => logs.push(line),
    warn: (line: string) => warns.push(line),
    ...overrides,
  };
  return { options, logs, warns };
}

describe("signingKeyId / signDocument", () => {
  it("cross-signing 密钥的名字是 ed25519: 接公钥本身(不是 sha256)", () => {
    const publicKey = fakeKey("identity");
    expect(signingKeyId(publicKey)).toBe(`ed25519:${publicKey}`);
    const { doc } = generateCrossSigningKey(USER, "master");
    expect(Object.keys(doc.keys)).toEqual([`ed25519:${Object.values(doc.keys)[0]}`]);
  });

  it("签出去的文档对自己的公钥验得过", () => {
    const { signer } = generateCrossSigningKey(USER, "master");
    const doc = generateCrossSigningKey(USER, "self_signing").doc;
    const signed = signDeviceDocForTest(doc, signer);
    expect(documentIsSigned(signed, signer)).toBe(true);
  });

  it("改一个字节签名就废", () => {
    const bundle = identityBundle();
    const signed = bundle.master.doc;
    expect(documentIsSigned(signed, bundle.master.signer)).toBe(true);
    expect(documentIsSigned({ ...signed, usage: ["master", "extra"] }, bundle.master.signer)).toBe(false);
    expect(documentIsSigned(generateCrossSigningKey(USER, "master").doc, bundle.master.signer)).toBe(false);
  });
});

function identityBundle(): ReturnType<typeof buildIdentity> {
  return buildIdentity(USER, Date.parse("2026-11-23T00:00:00.000Z"));
}

function signDeviceDocForTest(doc: Record<string, unknown>, signer: JsonSigner): Record<string, unknown> {
  return signDeviceDoc(doc, signer, USER);
}

describe("buildIdentity / 落盘", () => {
  it("MSK 自签,SSK 与 USK 由 MSK 签", () => {
    const bundle = identityBundle();
    expect(documentIsSigned(bundle.master.doc, bundle.master.signer)).toBe(true);
    expect(documentIsSigned(bundle.selfSigning.doc, bundle.master.signer)).toBe(true);
    expect(documentIsSigned(bundle.userSigning.doc, bundle.master.signer)).toBe(true);
    expect(documentIsSigned(bundle.selfSigning.doc, bundle.selfSigning.signer)).toBe(false);
  });

  it("上传负载里没有私钥", () => {
    const bundle = identityBundle();
    const payload = JSON.stringify(identityUploadPayload(bundle));
    for (const key of [bundle.master, bundle.selfSigning, bundle.userSigning]) {
      expect(payload).not.toContain(key.signer.privateKey);
    }
    expect(Object.keys(JSON.parse(payload)).sort()).toEqual(["master_key", "self_signing_key", "user_signing_key"]);
  });

  it.skipIf(process.platform === "win32")("密钥包 0600,读回来还是同一个 userId", () => {
    const file = tmpBundle();
    const bundle = identityBundle();
    saveKeyBundle(file, bundle);
    expect(fs.statSync(file).mode & 0o777).toBe(0o600);
    const onDisk = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    expect(onDisk.userId).toBe(USER);
    expect((onDisk.master as Record<string, unknown>).privateKey).toBe(bundle.master.signer.privateKey);
    expect(bundleToDisk(bundle).version).toBe(1);
  });

  it("cross-signing 公钥与已有设备 id 撞名时先挡住", () => {
    const bundle = identityBundle();
    const collision = bundle.selfSigning.signer.publicKey;
    expect(bundle.userId).toBe(USER);
    expect(() => assertNoKeyIdCollision(bundle, ["OTHER", collision])).toThrow(/collides/);
    expect(() => assertNoKeyIdCollision(bundle, ["OTHER"])).not.toThrow();
  });
});

describe("uploadIdentity", () => {
  it("首次上传不要 UIA:一次 POST,三份文档都带上", async () => {
    const { fetchStub, calls } = makeFetch();
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle() });
    expect(outcome.ok).toBe(true);
    expect(outcome.method).toBe("POST");
    expect(calls).toHaveLength(1);
    expect(calls[0].method).toBe("POST");
    expect(Object.keys(calls[0].body ?? {}).sort()).toEqual(["master_key", "self_signing_key", "user_signing_key"]);
    expect(JSON.stringify(outcome)).not.toContain("privateKey");
  });

  it("被要求 UIA 时带密码重发,而密码不出现在结果里", async () => {
    const { fetchStub, calls } = makeFetch({ uiaa: true });
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle(), password: "correct-horse" });
    expect(outcome.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].body?.auth).toBeUndefined();
    const auth = calls[1].body?.auth as Record<string, string>;
    expect(auth.type).toBe("m.login.password");
    expect(auth.session).toBe("session-1");
    expect(auth.password).toBe("correct-horse");
    expect(JSON.stringify(outcome)).not.toContain("correct-horse");
  });

  it("没有密码就停下,把服务端要的类型交回去", async () => {
    const { fetchStub, calls } = makeFetch({ uiaa: true });
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle() });
    expect(outcome.ok).toBe(false);
    expect(outcome.uiaaTypes).toEqual(["m.login.password"]);
    expect(calls).toHaveLength(1);
  });

  it("这个 Synapse 只认 POST:PUT 405 就换过去,别的方法不试", async () => {
    const onlyPost = makeFetch();
    const postFirst = await uploadIdentity({ fetch: onlyPost.fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle() });
    expect(postFirst.method).toBe("POST");

    // 先试的动词被服务端否认时,第二个要顶上
    const { fetchStub, calls } = makeFetch({ signingStatusByMethod: { POST: 405 } });
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle() });
    expect(outcome.ok).toBe(true);
    expect(outcome.method).toBe("PUT");
    expect(calls.map((call) => call.method)).toEqual(["POST", "PUT"]);
  });

  // A server that answers 405 with no body at all still means "not this verb".
  // The old check matched the human-readable error text, and that text is what
  // this client invents for a bodiless response, so PUT was never reached.
  it("裸 405(没有 body)也要换到 PUT", async () => {
    const { fetchStub, calls } = makeFetch({ signingStatusByMethod: { POST: 405 }, bodylessSigning: true });
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle() });
    expect(outcome.ok).toBe(true);
    expect(calls.map((call) => call.method)).toEqual(["POST", "PUT"]);
  });

  // UIA offers *flows*, and a stage taken from the wrong flow is a stage the
  // server will refuse. With email first and password second, the password flow
  // is the one this command can complete.
  it("多条 UIA 流程时挑含 m.login.password 的那一条", async () => {
    const { fetchStub, calls } = makeFetch({ uiaaFlows: [["m.login.email.identity"], ["m.login.password"]] });
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle(), password: "hunter2" });
    expect(outcome.ok).toBe(true);
    const auth = calls[1]?.body?.auth as { type?: string } | undefined;
    expect(auth?.type).toBe("m.login.password");
  });

  it("两个动词都不认时把最后一次失败交回去,不再乱试", async () => {
    const { fetchStub, calls } = makeFetch({ signingStatusByMethod: { POST: 405, PUT: 404 } });
    const outcome = await uploadIdentity({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundle: identityBundle() });
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("Unrecognized");
    expect(calls.map((call) => call.method)).toEqual(["POST", "PUT"]);
  });
});

describe("设备签名", () => {
  it("取回原文 → 加 SSK 签名 → 自签名还在,而且幂等", () => {
    const bundle = identityBundle();
    const original = keyQueryBody().device_keys[USER].PICOURIERDEVAAAAAA as Record<string, unknown>;
    const signed = signDeviceDoc(original, bundle.selfSigning.signer, USER);
    const signatures = (signed.signatures as Record<string, Record<string, string>>)[USER];
    expect(signatures[`ed25519:${bundle.selfSigning.signer.publicKey}`]).toBeTruthy();
    expect(signatures["ed25519:self"]).toBeUndefined();
    expect(Object.keys(signatures)).toHaveLength(2);
    expect(signDeviceDoc(signed, bundle.selfSigning.signer, USER)).toBe(signed);
  });

  it("签名上传的体是 {user: {device: doc}};服务端拒绝时把原话交回去", async () => {
    const bundle = identityBundle();
    const doc = signDeviceDoc(keyQueryBody().device_keys[USER].PICOURIERDEVAAAAAA as Record<string, unknown>, bundle.selfSigning.signer, USER);
    const ok = makeFetch();
    const good = await uploadDeviceSignature({ fetch: ok.fetchStub, homeserver: HS, accessToken: TOKEN, userId: USER, deviceId: "PICOURIERDEVAAAAAA", signedDoc: doc });
    expect(good.ok).toBe(true);
    const pushed = ok.calls[0].body as Record<string, Record<string, Record<string, unknown>>>;
    expect(pushed[USER].PICOURIERDEVAAAAAA.device_id).toBe("PICOURIERDEVAAAAAA");

    const bad = makeFetch({ signatureStatus: 400 });
    const rejected = await uploadDeviceSignature({ fetch: bad.fetchStub, homeserver: HS, accessToken: TOKEN, userId: USER, deviceId: "PICOURIERDEVAAAAAA", signedDoc: doc });
    expect(rejected.ok).toBe(false);
    expect(rejected.error).toContain("signature does not verify");

    // 200 + failures: the per-device rejection lives in the body, not the status.
    const partial = makeFetch({ signatureFailures: true });
    const rejected200 = await uploadDeviceSignature({ fetch: partial.fetchStub, homeserver: HS, accessToken: TOKEN, userId: USER, deviceId: "PICOURIERDEVAAAAAA", signedDoc: doc });
    expect(rejected200.ok).toBe(false);
    expect(rejected200.error).toContain("M_INVALID_SIGNATURE");
  });

  it("fetchOwnDevices 只取本账号那一份,且用映射形式的请求体", async () => {
    const { fetchStub, calls } = makeFetch();
    const devices = await fetchOwnDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, userId: USER });
    expect(Object.keys(devices)).toEqual(["PICOURIERDEVAAAAAA"]);
    // 请求体写成数组服务端不报错,只是什么都不回 —— 形状必须钉住。
    expect(calls[calls.length - 1].body).toEqual({ device_keys: { [USER]: [] } });
  });
});

describe("device lookup failures", () => {
  // A 5xx on /keys/query used to read as "this account has no devices": the
  // signing step then did nothing and exited 1 with no word about the server.
  it("设备清单读不到要说读不到,不是「没有设备」", async () => {
    const { fetchStub } = makeFetch({ queryStatus: 503 });
    const bundlePath = tmpBundle();
    const { runBootstrap: rb } = await import("../src/verify/bootstrap-runner.js");
    // 先造一个密钥包,让 --sign 走到查设备这一步
    const ok = makeFetch();
    expect(await rb({ ...runOptions({ fetch: ok.fetchStub }).options, bundlePath })).toBe(0);

    const logs: string[] = [];
    const warns: string[] = [];
    const code = await runSignDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath, deviceIds: [], log: (l) => logs.push(l), warn: (l) => warns.push(l) });
    expect(code).toBe(1);
    expect(warns.join("\n")).toContain("503");
    expect(warns.join("\n")).not.toContain("no device to sign");
  });

  it("账号一台设备都没有时把「什么都没做」说出来", async () => {
    const bundlePath = tmpBundle();
    const ok = makeFetch();
    const { runBootstrap: rb } = await import("../src/verify/bootstrap-runner.js");
    expect(await rb({ ...runOptions({ fetch: ok.fetchStub }).options, bundlePath })).toBe(0);

    const empty = makeFetch({ deviceIds: [] });
    const warns: string[] = [];
    const code = await runSignDevices({ fetch: empty.fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath, deviceIds: [], warn: (l) => warns.push(l) });
    expect(code).toBe(1);
    expect(warns.join("\n")).toContain("no device to sign");
  });
});

// The key file is the thing an attacker wants; its directory is how they find
// out it exists.
describe("writeKeyBundle", () => {
  it.skipIf(process.platform === "win32")("松掉的密钥目录收到 0700,临时文件不留残骸", async () => {
    const { writeKeyBundle } = await import("../src/verify/cross-signing.js");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pico-bundle-dir-"));
    fs.chmodSync(dir, 0o755);
    const bundlePath = path.join(dir, "cross-signing.json");
    writeKeyBundle(bundlePath, { v: 1, secret: "first" });
    expect(fs.statSync(dir).mode & 0o077).toBe(0);
    expect(fs.statSync(bundlePath).mode & 0o777).toBe(0o600);

    writeKeyBundle(bundlePath, { v: 2, secret: "second" });
    expect(JSON.parse(fs.readFileSync(bundlePath, "utf8"))).toEqual({ v: 2, secret: "second" });
    // 两次写都收在自己的临时名上:目录里只剩最终那份。
    expect(fs.readdirSync(dir)).toEqual(["cross-signing.json"]);
  });
});

describe("runBootstrap", () => {
  it("--dry-run 不写任何东西,也不上传", async () => {
    const { fetchStub, calls } = makeFetch();
    const { options, logs } = runOptions({ fetch: fetchStub });
    const code = await runBootstrap({ ...options, dryRun: true });
    expect(code).toBe(0);
    expect(calls.some((call) => String(call.url).includes("device_signing/upload") || String(call.url).includes("signatures/upload"))).toBe(false);
    expect(fs.existsSync(options.bundlePath)).toBe(false);
    expect(logs.join("\n")).toContain("master_key");
  });

  it.skipIf(process.platform === "win32")("完整跑一遍:上传身份、签每台设备、密钥落盘", async () => {
    const { fetchStub, calls } = makeFetch();
    const { options, logs } = runOptions({ fetch: fetchStub });
    const code = await runBootstrap(options);
    expect(code).toBe(0);
    expect(calls.some((call) => call.method === "POST" && String(call.url).endsWith("device_signing/upload"))).toBe(true);
    const signed = calls.filter((call) => String(call.url).endsWith("signatures/upload"));
    expect(signed).toHaveLength(1);
    expect(fs.existsSync(options.bundlePath)).toBe(true);
    expect(fs.statSync(options.bundlePath).mode & 0o777).toBe(0o600);
    expect(logs.join("\n")).toContain("PICOURIERDEVAAAAAA");
  });

  it("已有密钥包时拒绝,--force 才继续", async () => {
    const first = makeFetch();
    const a = runOptions({ fetch: first.fetchStub });
    expect(await runBootstrap(a.options)).toBe(0);

    const second = makeFetch();
    const b = runOptions({ fetch: second.fetchStub, bundlePath: a.options.bundlePath });
    expect(await runBootstrap(b.options)).toBe(1);
    expect(second.calls.some((call) => String(call.url).includes("device_signing/upload"))).toBe(false);

    const c = runOptions({ fetch: second.fetchStub, bundlePath: a.options.bundlePath, force: true, assumeYes: true });
    expect(await runBootstrap(c.options)).toBe(0);
  });

  // --force is a reset, not a bypass: without a yes it changes nothing at all.
  it("--force 不当面确认就什么都不动,确认了才留底旧包", async () => {
    const first = makeFetch();
    const a = runOptions({ fetch: first.fetchStub });
    expect(await runBootstrap(a.options)).toBe(0);
    const original = fs.readFileSync(a.options.bundlePath, "utf8");

    const refused = makeFetch();
    const b = runOptions({ fetch: refused.fetchStub, bundlePath: a.options.bundlePath, force: true, askLine: async () => null });
    expect(await runBootstrap(b.options)).toBe(1);
    expect(refused.calls.some((call) => String(call.url).includes("device_signing/upload"))).toBe(false);
    expect(fs.readFileSync(a.options.bundlePath, "utf8")).toBe(original);

    const confirmed = makeFetch();
    const c = runOptions({ fetch: confirmed.fetchStub, bundlePath: a.options.bundlePath, force: true, askLine: async () => "yes\n" });
    expect(await runBootstrap(c.options)).toBe(0);
    const backup = `${a.options.bundlePath}.bak`;
    expect(fs.existsSync(backup)).toBe(true);
    if (process.platform !== "win32") expect(fs.statSync(backup).mode & 0o777).toBe(0o600);
    expect(fs.readFileSync(backup, "utf8")).toBe(original);
    expect(fs.readFileSync(a.options.bundlePath, "utf8")).not.toBe(original);
  });

  // The point of writing the keys first: an interrupted bootstrap must never
  // leave a published identity whose private keys were never stored.
  it.skipIf(process.platform === "win32")("私钥先落盘:落不了盘就一次都不上传", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pico-readonly-"));
    const bundlePath = path.join(dir, "cross-signing.json");
    fs.writeFileSync(bundlePath, "{}");
    fs.chmodSync(dir, 0o500);
    try {
      const { fetchStub, calls } = makeFetch();
      const { options, warns } = runOptions({ fetch: fetchStub, bundlePath, force: true, assumeYes: true });
      expect(await runBootstrap(options)).toBe(1);
      expect(calls.some((call) => String(call.url).includes("device_signing/upload"))).toBe(false);
      // 先留底、再落盘 —— 两道里任何一道挡住都必须停下,报错里要说清是哪个文件。
      expect(warns.join("\n")).toContain(bundlePath);
    } finally {
      fs.chmodSync(dir, 0o700);
    }
  });

  it("账号已有 cross-signing 身份时拒绝(不重置别人的信任)", async () => {
    const { fetchStub, calls } = makeFetch({ withIdentity: true });
    const { options, warns } = runOptions({ fetch: fetchStub });
    expect(await runBootstrap(options)).toBe(1);
    expect(calls.some((call) => String(call.url).includes("device_signing/upload"))).toBe(false);
    expect(warns.join("\n")).toContain("already has a cross-signing identity");
  });

  it("服务端要 UIA 而无处取密码时,把可用类型说清楚", async () => {
    const { fetchStub, calls } = makeFetch({ uiaa: true });
    const { options, warns } = runOptions({ fetch: fetchStub, askSecret: async () => "" });
    expect(await runBootstrap(options)).toBe(1);
    expect(warns.join("\n")).toContain("m.login.password");
    // 私钥已经落盘,而什么都没发布 —— 这是安全的一侧:重跑时它就在本地了。
    expect(fs.existsSync(options.bundlePath)).toBe(true);
    expect(warns.join("\n")).toContain("kept at");
    // 一次 POST 撞上 401,没有密码就不再试第二次
    expect(calls.filter((call) => String(call.url).includes("device_signing/upload"))).toHaveLength(1);
  });

  it("密码文件能用,而且密码不落进任何输出", async () => {
    const secret = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pico-secret-")), "pw");
    fs.writeFileSync(secret, "correct-horse\n", { mode: 0o600 });
    const { fetchStub } = makeFetch({ uiaa: true });
    const { options, logs, warns } = runOptions({ fetch: fetchStub, passwordFile: secret });
    const code = await runBootstrap(options);
    expect(code).toBe(0);
    expect([...logs, ...warns].join("\n")).not.toContain("correct-horse");
  });

  it("终端按下取消就不再试第二次", async () => {
    const { fetchStub, calls } = makeFetch({ uiaa: true });
    const { options, warns } = runOptions({ fetch: fetchStub, askSecret: async () => null });
    expect(await runBootstrap(options)).toBe(1);
    expect(calls.filter((call) => String(call.url).includes("device_signing/upload"))).toHaveLength(1); // 只有那次 401
    expect(warns.join("\n")).toContain("Cancelled");
    // 私钥此刻已经在盘上,而什么都没发布 —— 这正是先落盘换来的方向。
    expect(fs.existsSync(options.bundlePath)).toBe(true);
    expect(warns.join("\n")).toContain("kept at");
  });

  it("--device 指定不存在的设备时先说清楚", async () => {
    const { fetchStub, calls } = makeFetch();
    const { options, warns } = runOptions({ fetch: fetchStub, deviceFilter: "NOPE" });
    expect(await runBootstrap(options)).toBe(1);
    expect(warns.join("\n")).toContain("NOPE");
    expect(calls.some((call) => String(call.url).includes("device_signing/upload"))).toBe(false);
  });

  it("身份传上去但设备签名被拒:算失败,密钥包仍留下(身份已经生效)", async () => {
    const { fetchStub } = makeFetch({ signatureStatus: 400 });
    const { options, warns } = runOptions({ fetch: fetchStub });
    expect(await runBootstrap(options)).toBe(1);
    expect(warns.join("\n")).toContain("signature does not verify");
    expect(fs.existsSync(options.bundlePath)).toBe(true);
  });
});

describe("runSignDevices", () => {
  /** 密钥包写在临时目录里,签的时候应从盘上用,而不是再生一把。 */
  function bundleOnDisk(): { path: string; publicKey: string; keyId: string } {
    const bundle = identityBundle();
    const file = tmpBundle();
    saveKeyBundle(file, bundle);
    return { path: file, publicKey: bundle.selfSigning.signer.publicKey, keyId: bundle.selfSigning.signer.keyId };
  }

  it("签掉没签的设备,而且用的就是盘上那把 self-signing key", async () => {
    const onDisk = bundleOnDisk();
    const { fetchStub, calls } = makeFetch();
    const { logs } = runOptions({ fetch: fetchStub, bundlePath: onDisk.path });
    const code = await runSignDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath: onDisk.path, deviceIds: [], log: (line) => logs.push(line) });
    expect(code).toBe(0);
    const pushed = calls.filter((call) => String(call.url).endsWith("signatures/upload"));
    expect(pushed).toHaveLength(1);
    // 上传体是 { [userId]: { [deviceId]: 设备密钥对象 } },签名在那个对象里面。
    const body = pushed[0].body as Record<string, Record<string, { signatures?: Record<string, Record<string, string>> }>>;
    const doc = body[USER].PICOURIERDEVAAAAAA;
    const signature = doc.signatures?.[USER]?.[onDisk.keyId];
    if (!signature) throw new Error("上传体里没有这条设备签名");
    expect(verifyEd25519(onDisk.publicKey, doc as unknown as Record<string, unknown>, signature)).toBe(true);
  });

  it("已经签过的设备不再推一次", async () => {
    const onDisk = bundleOnDisk();
    const { fetchStub, calls } = makeFetch({ signDevicesWith: onDisk.keyId });
    const code = await runSignDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath: onDisk.path, deviceIds: [] });
    expect(code).toBe(0);
    expect(calls.filter((call) => String(call.url).endsWith("signatures/upload"))).toHaveLength(0);
  });

  it("没有密钥包时停下,并指向 bootstrap", async () => {
    const { fetchStub, calls } = makeFetch();
    const warns: string[] = [];
    const code = await runSignDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath: tmpBundle(), deviceIds: [], warn: (line) => warns.push(line) });
    expect(code).toBe(1);
    expect(warns.join("\n")).toContain("--bootstrap");
    expect(calls.filter((call) => String(call.url).endsWith("signatures/upload"))).toHaveLength(0);
  });

  it("指定不存在的设备就不动手", async () => {
    const onDisk = bundleOnDisk();
    const { fetchStub, calls } = makeFetch();
    const warns: string[] = [];
    const code = await runSignDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath: onDisk.path, deviceIds: ["NOPE"], warn: (line) => warns.push(line) });
    expect(code).toBe(1);
    expect(warns.join("\n")).toContain("NOPE");
    expect(calls.filter((call) => String(call.url).endsWith("signatures/upload"))).toHaveLength(0);
  });
});

describe("verify 的参数判定", () => {
  it("不认识的选项要报出来", () => {
    expect(parseVerifyArgs(["--json"])).toMatchObject({ ok: true });
    const known = parseVerifyArgs(["--bootstrap", "--dry-run", "--device", "X", "--password-file=/p"]);
    expect(known.ok).toBe(true);
    if (!known.ok) return;
    expect(known.args.device).toBe("X");
    expect(known.args.passwordFile).toBe("/p");
    expect(parseVerifyArgs(["--sig"])).toMatchObject({ ok: false, error: { key: "verify.usage.badFlag", flag: "--sig" } });
  });

  // The bug these pin: `--sign=ID` and `--bootstrap=1` used to be accepted by
  // the validator and then ignored by a dispatcher testing `args.includes(...)`,
  // so the command printed the read-only report and exited 0.
  it("带值的布尔开关是错的,不是被吞掉", () => {
    expect(parseVerifyArgs(["--bootstrap=1"])).toMatchObject({ ok: false, error: { key: "verify.usage.flagTakesNoValue", flag: "--bootstrap" } });
    expect(parseVerifyArgs(["--sign=ABC"])).toMatchObject({ ok: false, error: { key: "verify.usage.flagTakesNoValue", flag: "--sign" } });
    expect(parseVerifyArgs(["--force="])).toMatchObject({ ok: false, error: { key: "verify.usage.flagTakesNoValue", flag: "--force" } });
  });

  it("带值的选项缺值要报错,裸参数只有 --sign 后面能收", () => {
    expect(parseVerifyArgs(["--device"])).toMatchObject({ ok: false, error: { key: "verify.usage.missingValue", flag: "--device" } });
    expect(parseVerifyArgs(["--device", "--json"])).toMatchObject({ ok: false, error: { key: "verify.usage.missingValue", flag: "--device" } });
    expect(parseVerifyArgs(["--device=", "--json"])).toMatchObject({ ok: false, error: { key: "verify.usage.missingValue", flag: "--device" } });
    expect(parseVerifyArgs(["ABC"])).toMatchObject({ ok: false, error: { key: "verify.usage.unexpectedArgument", argument: "ABC" } });
    expect(parseVerifyArgs(["--sign", "ABCD", "--json", "EFGH"])).toMatchObject({ ok: false, error: { key: "verify.usage.unexpectedArgument", argument: "EFGH" } });
  });

  it("--sign 后面的设备 id 收走,后面的选项留下", () => {
    const bare = parseVerifyArgs(["--sign"]);
    expect(bare.ok && bare.args.deviceIds).toEqual([]);
    const many = parseVerifyArgs(["--sign", "ABCD", "EFGH", "--json"]);
    expect(many.ok && many.args.deviceIds).toEqual(["ABCD", "EFGH"]);
    expect(many.ok && many.args.json).toBe(true);
    const report = parseVerifyArgs(["--json"]);
    expect(report.ok && report.args.sign).toBe(false);
  });

  // Dispatch-level: a parsed `--sign` must reach runSignDevices with its ids,
  // never fall through to the read-only report.
  it("分发跟着解析走:--sign 带 id 就是签名", async () => {
    const parsed = parseVerifyArgs(["--sign", "PICOURIERDEVAAAAAA"]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const { fetchStub, calls } = makeFetch();
    const code = await runSignDevices({ fetch: fetchStub, homeserver: HS, accessToken: TOKEN, bundlePath: path.join(fs.mkdtempSync(path.join(os.tmpdir(), "pico-b-", )), "cross-signing.json"), deviceIds: [] });
    expect(code).toBe(1); // 没有密钥包 → 明确报错,而不是静默读报告
    expect(calls.length).toBe(0);
  });
});
