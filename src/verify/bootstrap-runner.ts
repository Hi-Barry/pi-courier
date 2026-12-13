/**
 * `pi-courier verify --bootstrap` 的编排层(spec:verify-device.md)。
 *
 * 顺序是固定的,因为每一步都可能停:本地生成 → 自检 → 上传身份 → 签自己的设备
 * → 私钥落盘。自检在上传之前 —— 一把验不过自己公钥的密钥绝不进服务端。
 *
 * 密码只在需要 UIA 时才问,且只活在这一次请求里:不进命令行、不进日志、不进
 * Matrix 房间(桥会把收到的消息原文写进 journald)。
 */
import * as fs from "node:fs";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import {
  assertNoKeyIdCollision,
  buildIdentity,
  documentIsSigned,
  fetchOwnDevices,
  identityUploadPayload,
  type JsonSigner,
  saveKeyBundle,
  signDeviceDoc,
  uploadDeviceSignature,
  uploadIdentity,
} from "./bootstrap.js";
import { fetchKeyReport, readKeyBundle } from "./cross-signing.js";

export interface BootstrapOptions {
  fetch: typeof fetch;
  homeserver: string;
  accessToken: string;
  bundlePath: string;
  dryRun: boolean;
  force: boolean;
  deviceFilter: string | null;
  passwordFile: string | null;
  /** `--yes`:承认 `--force` 的后果,不再追问(无人值守用)。 */
  assumeYes?: boolean;
  /** 覆盖提问方式(测试用)。返回 null 表示用户取消,空串表示「没有密码」。 */
  askSecret?: (prompt: string) => Promise<string | null>;
  /** 明文提问(`--force` 的确认)。null = 用户取消。 */
  askLine?: (prompt: string) => Promise<string | null>;
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

/** 退出码:0 成功;1 有任何一步没成(原因已经打在屏幕上)。 */
export async function runBootstrap(options: BootstrapOptions): Promise<number> {
  const log = options.log ?? ((line) => console.log(line));
  const warn = options.warn ?? ((line) => console.error(line));

  const bundleExisted = fs.existsSync(options.bundlePath);
  if (bundleExisted && !options.force) {
    warn(t("verify.bootstrap.bundleExists", { path: options.bundlePath }));
    return 1;
  }

  const report = await fetchKeyReport({ fetch: options.fetch, homeserver: options.homeserver, accessToken: options.accessToken });
  const existing = report.crossSigning.find((key) => (key.usage ?? []).includes("master"));
  if (existing && !options.force) {
    warn(t("verify.bootstrap.identityExists", { keyId: existing.ed25519KeyId }));
    return 1;
  }

  let devices: Record<string, Record<string, unknown>>;
  try {
    devices = await fetchOwnDevices({ fetch: options.fetch, homeserver: options.homeserver, accessToken: options.accessToken, userId: report.userId });
  } catch (err) {
    // 设备清单读不到就没有可签的对象;把它报成一句人话,而不是「没有设备」。
    warn(`❌ ${errorMessage(err)}`);
    return 1;
  }
  let deviceIds = Object.keys(devices)
    .filter((id) => typeof devices[id]?.device_id === "string")
    .sort();
  if (options.deviceFilter) {
    if (!deviceIds.includes(options.deviceFilter)) {
      warn(t("verify.bootstrap.noSuchDevice", { deviceId: options.deviceFilter, known: deviceIds.join(", ") || "-" }));
      return 1;
    }
    deviceIds = [options.deviceFilter];
  }
  if (deviceIds.length === 0) {
    warn(t("verify.bootstrap.noDevices"));
    return 1;
  }

  const bundle = buildIdentity(report.userId);
  try {
    assertNoKeyIdCollision(bundle, deviceIds);
  } catch (err) {
    warn(String((err as Error).message));
    return 1;
  }

  // 自检:每份公开文档对签它的那把公钥验一遍。签名规则错在上传之后没人会提醒你。
  const checks: [string, Record<string, unknown>, "master" | "selfSigning" | "userSigning"][] = [
    ["master", bundle.master.doc, "master"],
    ["self_signing", bundle.selfSigning.doc, "master"],
    ["user_signing", bundle.userSigning.doc, "master"],
  ];
  for (const [part, doc, by] of checks) {
    if (!documentIsSigned(doc, bundle[by].signer)) {
      warn(t("verify.bootstrap.selfCheckFailed", { part }));
      return 1;
    }
  }

  log(t("verify.bootstrap.usage", { path: options.bundlePath }));
  log(t("verify.bootstrap.plan", { count: String(deviceIds.length), path: options.bundlePath }));
  if (options.dryRun) {
    log(t("verify.bootstrap.dryRun", { payload: JSON.stringify(identityUploadPayload(bundle), null, 2) }));
    return 0;
  }

  // `--force` 不是一个「绕过检查」的开关,它是一次重置:服务端已发布的身份被换掉,
  // 所有认过旧身份的设备都要重新验证。所以要么有人当面说 yes,要么显式 --yes。
  if (options.force && (bundleExisted || existing) && !(await confirmReset(options, bundlePathBackup(options.bundlePath)))) {
    return 1;
  }

  // 私钥先落盘,再上传。反过来做就是这次的事故窗口:身份已经发布、私钥还没写盘
  // 时被打断,账号就带着一个本地无密的身份停在那里,而下次 --bootstrap 会因为
  // 身份已存在而拒绝。落盘失败因此必须在碰服务端之前停下。
  if (bundleExisted && !(await backupBundle(options, bundleExisted))) {
    return 1;
  }
  try {
    saveKeyBundle(options.bundlePath, bundle);
  } catch (err) {
    warn(t("verify.bootstrap.bundleWriteFailed", { path: options.bundlePath, error: errorMessage(err) }));
    return 1;
  }
  log(t("verify.bootstrap.saved", { path: options.bundlePath }));

  // 先按 MSC3967 直接传:首次上传不要 UIA,不打扰任何人。要了再问密码。
  const request = { fetch: options.fetch, homeserver: options.homeserver, accessToken: options.accessToken, bundle };
  let uploaded = await uploadIdentity(request);
  if (!uploaded.ok && uploaded.uiaaTypes.length > 0) {
    const password = await resolvePassword(options, report.userId);
    if (password === null) {
      warn(t("verify.bootstrap.cancelled"));
      warn(t("verify.bootstrap.uploadFailedKept", { path: options.bundlePath }));
      return 1;
    }
    if (!password) {
      warn(t("verify.bootstrap.uiaaNeeded", { types: uploaded.uiaaTypes.join(", ") }));
      warn(t("verify.bootstrap.uploadFailedKept", { path: options.bundlePath }));
      return 1;
    }
    uploaded = await uploadIdentity({ ...request, password });
  }
  if (!uploaded.ok) {
    warn(`❌ ${uploaded.error ?? t("verify.httpError", { status: String(uploaded.status) })}`);
    warn(t("verify.bootstrap.uploadFailedKept", { path: options.bundlePath }));
    return 1;
  }
  log(t("verify.bootstrap.identityUploaded", { method: uploaded.method ?? "POST" }));

  let signed = 0;
  for (const deviceId of deviceIds) {
    const doc = signDeviceDoc(devices[deviceId], bundle.selfSigning.signer, report.userId);
    const result = await uploadDeviceSignature({
      fetch: options.fetch,
      homeserver: options.homeserver,
      accessToken: options.accessToken,
      userId: report.userId,
      deviceId,
      signedDoc: doc,
    });
    if (result.ok) {
      signed += 1;
      log(t("verify.bootstrap.deviceSigned", { deviceId }));
    } else {
      warn(t("verify.bootstrap.signatureRejected", { deviceId, error: result.error ?? t("verify.httpError", { status: String(result.status) }) }));
    }
  }

  // The bundle is the only private-key copy even when every device signature
  // failed: always tell the operator to back it up before returning failure.
  log(t("verify.bootstrap.backUp"));
  if (signed === 0) return 1;
  log(t("verify.bootstrap.done", { }));
  return 0;
}


/** 旧密钥包的留底路径(`--force` 之前必读的那一份)。 */
function bundlePathBackup(bundlePath: string): string {
  return `${bundlePath}.bak`;
}

/**
 * `--force` 的当面确认。
 *
 * 有 `--yes` 就跳过(无人值守);有终端就问一句;两者都没有则直接拒绝 ——
 * 悄悄重置一个已发布的身份,是这条命令最不该发生的事。
 */
async function confirmReset(options: BootstrapOptions, backup: string): Promise<boolean> {
  const log = options.log ?? ((line) => console.log(line));
  const warn = options.warn ?? ((line) => console.error(line));
  if (options.assumeYes) return true;
  const ask = options.askLine ?? askVisibleLine;
  const answer = await ask(t("verify.bootstrap.forcePrompt", { backup }));
  if (answer === null) {
    warn(t("verify.bootstrap.forceNotConfirmed"));
    return false;
  }
  if (answer.trim().toLowerCase() !== "yes") {
    log(t("verify.bootstrap.forceNotConfirmed"));
    return false;
  }
  return true;
}

/** 覆盖前把旧包复制成 `.bak`(0600)。复制不动就什么都不做。 */
async function backupBundle(options: BootstrapOptions, existed: boolean): Promise<boolean> {
  const warn = options.warn ?? ((line) => console.error(line));
  const log = options.log ?? ((line) => console.log(line));
  if (!existed) return true;
  const backup = bundlePathBackup(options.bundlePath);
  try {
    fs.copyFileSync(options.bundlePath, backup);
    fs.chmodSync(backup, 0o600);
  } catch (err) {
    warn(t("verify.bootstrap.bundleBackupFailed", { path: options.bundlePath, backup, error: errorMessage(err) }));
    return false;
  }
  log(t("verify.bootstrap.bundleBackup", { path: backup }));
  return true;
}

/** 明文的读一行(确认用,不是密码)。无终端返回 null,让调用方去拒绝。 */
async function askVisibleLine(prompt: string): Promise<string | null> {
  const stdin = process.stdin;
  if (!stdin.isTTY) return null;
  process.stdout.write(prompt);
  stdin.resume();
  return new Promise<string | null>((resolve) => {
    let buffer = "";
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      const done = (): void => {
        stdin.off("data", onData);
        stdin.pause();
        process.stdout.write("\n");
        resolve(buffer.replace(/\r?\n.*$/s, ""));
      };
      if (buffer.includes("\n") || buffer.includes("\r")) done();
    };
    stdin.on("data", onData);
  });
}

/**
 * 密码来源:文件优先(任何环境都能跑),其次终端隐藏输入。返回 null 只有一
 * 种意思:用户按下了取消 —— 无终端时给空串,让调用方说「需要 UIA,请用
 * --password-file」。
 */
async function resolvePassword(options: BootstrapOptions, userId: string): Promise<string | null> {
  if (options.passwordFile) {
    try {
      // 权限不查就是白丢:这条路径存在的意义是「密码不落进 shell 历史」,而一个
      // 全局可读的密码文件让它落进任何同机进程手里。警告着继续 —— 直接拒会把
      // 唯一能跑通的路也堵上。
      if ((fs.statSync(options.passwordFile).mode & 0o077) !== 0) {
        const mode = (fs.statSync(options.passwordFile).mode & 0o777).toString(8);
        console.error(t("verify.bootstrap.passwordFilePermissive", { path: options.passwordFile, mode }));
      }
      return fs.readFileSync(options.passwordFile, "utf8").replace(/\r?\n$/, "");
    } catch {
      console.error(t("verify.bootstrap.passwordFileUnreadable", { path: options.passwordFile }));
      return "";
    }
  }
  const ask = options.askSecret ?? askHiddenLine;
  return await ask(t("verify.bootstrap.passwordPrompt", { userId }));
}

/**
 * 隐藏输入的读一行。raw mode 在每个出口都关回去 —— 终端留在 raw 模式比密码
 * 泄露更难收拾。无终端(systemd、管道)返回空串「没有密码」;null 只留给
 * Ctrl-C / Esc,那才是取消。
 */
async function askHiddenLine(prompt: string): Promise<string | null> {
  const stdin = process.stdin;
  if (!stdin.isTTY || !stdin.setRawMode) return "";
  process.stdout.write(prompt);
  stdin.setRawMode(true);
  stdin.resume();
  return new Promise<string | null>((resolve) => {
    const bytes: number[] = [];
    const done = (value: string | null): void => {
      stdin.setRawMode(false);
      stdin.pause();
      stdin.off("data", onData);
      process.stdout.write("\n");
      resolve(value);
    };
    const onData = (chunk: Buffer): void => {
      for (const byte of chunk) {
        if (byte === 13 || byte === 10) {
          done(Buffer.from(bytes).toString("utf8"));
          return;
        }
        if (byte === 3 || byte === 27) {
          done(null); // Ctrl-C / Esc
          return;
        }
        if (byte === 127 || byte === 8) bytes.pop();
        else bytes.push(byte);
      }
    };
    stdin.on("data", onData);
  });
}


// ---------- --sign:用已有的身份再签设备 ----------

export interface SignOptions {
  fetch: typeof fetch;
  homeserver: string;
  accessToken: string;
  bundlePath: string;
  /** 要签的设备 id;空数组 = 账号名下所有设备。 */
  deviceIds: string[];
  log?: (line: string) => void;
  warn?: (line: string) => void;
}

/**
 * 用磁盘上密钥包里的 self-signing key 再签(几台)设备 —— bootstrap 之后来了
 * 新设备就走这条路,绝不另起一份身份。
 */
export async function runSignDevices(options: SignOptions): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const warn = options.warn ?? ((line: string) => console.error(line));

  const raw = readKeyBundle(options.bundlePath);
  if (!raw) {
    warn(t("verify.sign.noBundle", { path: options.bundlePath }));
    return 1;
  }
  const userId = typeof raw.userId === "string" ? raw.userId : "";
  const stored = raw.selfSigning as { keyId?: string; publicKey?: string; privateKey?: string } | undefined;
  if (!userId || !stored?.privateKey || !stored.publicKey || !stored.keyId) {
    warn(t("verify.sign.bundleIncomplete", { path: options.bundlePath }));
    return 1;
  }
  const signer: JsonSigner = { userId, keyId: stored.keyId, publicKey: stored.publicKey, privateKey: stored.privateKey };

  let devices: Record<string, Record<string, unknown>>;
  try {
    devices = await fetchOwnDevices({ fetch: options.fetch, homeserver: options.homeserver, accessToken: options.accessToken, userId });
  } catch (err) {
    warn(`❌ ${errorMessage(err)}`);
    return 1;
  }
  // 有的服务端把身份密钥也混在同一个映射里:只认带 device_id 的那些。
  const known = Object.keys(devices).filter((id) => typeof devices[id].device_id === "string").sort();
  const targets = options.deviceIds.length > 0 ? options.deviceIds : known;
  // 一台都没有时不能就这么 return 1:退出码 1 不带一句话,运维只知道「失败」,
  // 而真相是「没东西可签」——两件事差着一次重新登录。
  if (targets.length === 0) {
    warn(t("verify.sign.noDevices"));
    return 1;
  }
  const missing = targets.filter((id) => !known.includes(id));
  for (const id of missing) warn(t("verify.bootstrap.noSuchDevice", { deviceId: id, known: known.join(", ") || "-" }));
  if (missing.length === targets.length) return 1;

  log(t("verify.sign.usage", { path: options.bundlePath }));
  let signed = 0;
  let already = 0;
  let failed = 0;
  for (const deviceId of targets.filter((id) => known.includes(id))) {
    const doc = devices[deviceId];
    const existing = ((doc.signatures ?? {}) as Record<string, Record<string, string>>)[userId]?.[signer.keyId];
    if (existing) {
      already += 1;
      log(t("verify.sign.alreadySigned", { deviceId }));
      continue;
    }
    const result = await uploadDeviceSignature({
      fetch: options.fetch,
      homeserver: options.homeserver,
      accessToken: options.accessToken,
      userId,
      deviceId,
      signedDoc: signDeviceDoc(doc, signer, userId),
    });
    if (result.ok) {
      signed += 1;
      log(t("verify.bootstrap.deviceSigned", { deviceId }));
    } else {
      failed += 1;
      warn(t("verify.bootstrap.signatureRejected", { deviceId, error: result.error ?? t("verify.httpError", { status: String(result.status) }) }));
    }
  }
  log(t("verify.sign.summary", { signed: String(signed), already: String(already), failed: String(failed) }));
  return failed > 0 ? 1 : 0;
}
