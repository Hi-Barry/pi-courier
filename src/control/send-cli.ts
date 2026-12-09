/**
 * `pi-courier send` — the CLI half of the outbound channel (spec #393).
 *
 * Deliberately dumb: parse flags, find the bridge (env first, state file for
 * manual use), POST, print. Every policy decision belongs to the bridge; this
 * command only turns a chat instruction into one request.
 */
import * as fs from "node:fs";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import type { SendFilesFailure, SendFilesSuccess } from "./protocol.js";

export interface SendCliDeps {
  env?: NodeJS.ProcessEnv;
  /** control.json written by the running bridge. */
  stateFile: string;
  fetch?: typeof fetch;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
  readFile?: (path: string) => string;
}

interface ParsedArgs {
  files: string[];
  caption?: string;
  to?: string;
  json: boolean;
  help: boolean;
}

function parseArgs(args: string[]): { ok: true; value: ParsedArgs } | { ok: false } {
  const value: ParsedArgs = { files: [], json: false, help: false };
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    const [flag, inline] = arg.includes("=") ? [arg.slice(0, arg.indexOf("=")), arg.slice(arg.indexOf("=") + 1)] : [arg, undefined];
    const next = () => inline ?? args[++index];
    switch (flag) {
      case "--file": {
        const file = next();
        if (!file) return { ok: false };
        value.files.push(file);
        break;
      }
      case "--caption": {
        const caption = next();
        if (caption === undefined) return { ok: false };
        value.caption = caption;
        break;
      }
      case "--to": {
        const to = next();
        if (!to) return { ok: false };
        value.to = to;
        break;
      }
      case "--json":
        value.json = true;
        break;
      case "--help":
      case "-h":
        value.help = true;
        break;
      default:
        return { ok: false };
    }
  }
  return { ok: true, value };
}

interface Endpoint {
  url: string;
  token: string;
}

function readEndpoint(deps: SendCliDeps): Endpoint | undefined {
  const env = deps.env ?? process.env;
  const envUrl = env.PI_COURIER_CONTROL_URL;
  const envToken = env.PI_COURIER_CONTROL_TOKEN;
  if (envUrl && envToken) return { url: envUrl.replace(/\/+$/, ""), token: envToken };

  try {
    const raw = (deps.readFile ?? ((file: string) => fs.readFileSync(file, "utf8")))(deps.stateFile);
    const parsed = JSON.parse(raw) as { url?: unknown; token?: unknown };
    if (typeof parsed.url === "string" && typeof parsed.token === "string" && parsed.url && parsed.token) {
      return { url: parsed.url.replace(/\/+$/, ""), token: parsed.token };
    }
  } catch {
    // no state file / unreadable / stale JSON → the caller gets the no-bridge message
  }
  return undefined;
}

function isSuccessBody(body: unknown): body is SendFilesSuccess {
  return typeof body === "object" && body !== null && (body as { ok?: unknown }).ok === true;
}

function isFailureBody(body: unknown): body is SendFilesFailure {
  return (
    typeof body === "object" &&
    body !== null &&
    (body as { ok?: unknown }).ok === false &&
    typeof (body as { error?: { message?: unknown } }).error?.message === "string"
  );
}

export async function runSendCommand(args: string[], deps: SendCliDeps): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => console.log(line));
  const stderr = deps.stderr ?? ((line: string) => console.error(line));
  const parsed = parseArgs(args);
  if (!parsed.ok) {
    stderr(t("control.cli.usage"));
    return 2;
  }
  if (parsed.value.help) {
    stdout(t("control.cli.usage"));
    return 0;
  }
  if (parsed.value.files.length === 0) {
    stderr(t("control.cli.usage"));
    return 2;
  }

  const endpoint = readEndpoint(deps);
  if (!endpoint) {
    stderr(t("control.cli.noBridge"));
    return 1;
  }

  const fetchImpl = deps.fetch ?? fetch;
  const payload = {
    files: parsed.value.files,
    ...(parsed.value.caption !== undefined ? { caption: parsed.value.caption } : {}),
    ...(parsed.value.to !== undefined ? { to: parsed.value.to } : {}),
  };

  let response: Response;
  let body: unknown;
  try {
    response = await fetchImpl(`${endpoint.url}/v1/send-files`, {
      method: "POST",
      headers: { authorization: `Bearer ${endpoint.token}`, "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    body = await response.json().catch(() => undefined);
  } catch (err) {
    stderr(`${t("control.cli.noBridge")} (${errorMessage(err)})`);
    return 1;
  }

  if (parsed.value.json) {
    stdout(JSON.stringify(body ?? { ok: false, error: { code: "send_failed", message: `HTTP ${response.status}` } }));
  }

  if (response.ok && isSuccessBody(body)) {
    if (!parsed.value.json) {
      for (const sent of body.sent) {
        stdout(t("control.cli.sent", { name: sent.name, size: sent.size, eventId: sent.eventId }));
      }
    }
    return 0;
  }

  if (!parsed.value.json) {
    const message = isFailureBody(body) ? body.error.message : `HTTP ${response.status}`;
    stderr(message);
  }
  return 1;
}
