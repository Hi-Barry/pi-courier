/**
 * Loopback control server: the bridge's sanctioned door for a pi child (or a
 * human at the shell) to ask the live Matrix client to send files.
 *
 * Bound to 127.0.0.1 only, authenticated by a per-session bearer token, and
 * deliberately thin: authenticate → parse → hand to the send-files handler.
 * Every policy lives behind that hand-off, so the HTTP edge cannot be reused to
 * skip a rule.
 */
import * as fs from "node:fs";
import * as http from "node:http";
import * as path from "node:path";
import { errorMessage } from "../errors.js";
import { t } from "../i18n/index.js";
import {
  type ControlSession,
  MAX_REQUEST_BYTES,
  type SendFilesFailure,
} from "./protocol.js";
import type { HandlerResult } from "./send-files.js";
import type { ControlSessionRegistry } from "./session-registry.js";

/** Shutdown waits this long for an in-flight send, then cuts the connection. */
const CLOSE_DRAIN_MS = 5_000;

export interface ControlServerOptions {
  registry: ControlSessionRegistry;
  handler: (request: unknown, session: ControlSession) => Promise<HandlerResult>;
  health: () => { ready: boolean; version: string };
  /** Session behind the state-file token: manual CLI use has no room context. */
  operator: ControlSession;
  stateFile?: string;
  version: string;
  host?: string;
  port?: number;
  log?: (line: string) => void;
}

export interface ControlServerHandle {
  url: string;
  port: number;
  close(): Promise<void>;
}

function json(res: http.ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(payload),
    "cache-control": "no-store",
  });
  res.end(payload);
}

function unauthorized(): SendFilesFailure {
  return { ok: false, error: { code: "unauthorized", message: t("control.error.unauthorized") } };
}

function tooLarge(): SendFilesFailure {
  return { ok: false, error: { code: "bad_request", message: t("control.error.badRequest") } };
}

function bearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  return match ? match[1]!.trim() : null;
}

async function readBody(req: http.IncomingMessage): Promise<{ ok: true; text: string } | { ok: false; tooLarge: boolean }> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.byteLength;
    if (total > MAX_REQUEST_BYTES) return { ok: false, tooLarge: true };
    chunks.push(buffer);
  }
  return { ok: true, text: Buffer.concat(chunks).toString("utf8") };
}

export async function startControlServer(opts: ControlServerOptions): Promise<ControlServerHandle> {
  const log = opts.log ?? (() => {});
  const operatorToken = opts.registry.register(opts.operator);
  /** In-flight request handlers, so close() can drain them (bounded) instead of
   *  cutting a send halfway. */
  const inflight = new Set<Promise<unknown>>();

  const server = http.createServer((req, res) => {
    const task = (async () => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");

      if (req.method === "GET" && url.pathname === "/v1/health") {
        const health = opts.health();
        json(res, 200, { ok: true, ready: health.ready, version: health.version, pid: process.pid });
        return;
      }

      if (req.method !== "POST" || url.pathname !== "/v1/send-files") {
        json(res, 404, { ok: false, error: { code: "bad_request", message: t("control.error.notFound") } });
        return;
      }

      const token = bearerToken(req.headers.authorization);
      const session = token ? opts.registry.resolve(token) : undefined;
      if (!session) {
        json(res, 401, unauthorized());
        return;
      }

      const body = await readBody(req);
      if (!body.ok) {
        json(res, 413, tooLarge());
        return;
      }

      let request: unknown;
      try {
        request = JSON.parse(body.text);
      } catch {
        json(res, 400, { ok: false, error: { code: "bad_request", message: t("control.error.badRequest") } });
        return;
      }

      try {
        const result = await opts.handler(request, session);
        json(res, result.status, result.body);
      } catch (err) {
        json(res, 502, {
          ok: false,
          error: { code: "send_failed", message: t("control.error.sendFailed", { message: errorMessage(err) }) },
        } satisfies SendFilesFailure);
      }
    })();
    inflight.add(task);
    void task
      .catch((err: unknown) => {
        log(`control request failed: ${errorMessage(err)}`);
        if (!res.headersSent) json(res, 500, { ok: false, error: { code: "send_failed", message: errorMessage(err) } });
        else res.destroy();
      })
      .finally(() => inflight.delete(task));
  });

  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(opts.port ?? 0, opts.host ?? "127.0.0.1", () => {
      server.removeListener("error", reject);
      resolve();
    });
  });

  const address = server.address();
  if (address === null || typeof address === "string") {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    throw new Error("control server has no TCP address");
  }
  const url = `http://${opts.host ?? "127.0.0.1"}:${address.port}`;

  if (opts.stateFile) {
    try {
      fs.mkdirSync(path.dirname(opts.stateFile), { recursive: true, mode: 0o700 });
      fs.writeFileSync(
        opts.stateFile,
        JSON.stringify({
          url,
          token: operatorToken,
          pid: process.pid,
          version: opts.version,
          startedAt: new Date().toISOString(),
        }),
        { mode: 0o600 }
      );
      fs.chmodSync(opts.stateFile, 0o600);
    } catch (err) {
      log(`control state file write failed: ${errorMessage(err)}`);
    }
  }

  let closing: Promise<void> | undefined;
  return {
    url,
    port: address.port,
    close() {
      if (closing) return closing;
      closing = (async () => {
        // Stop accepting first, then give in-flight sends a bounded window to
        // finish. A hung handler is cut at the deadline rather than holding
        // shutdown forever.
        server.closeIdleConnections?.();
        const closed = new Promise<void>((resolve) => server.close(() => resolve()));
        await Promise.race([
          Promise.allSettled([...inflight]),
          new Promise<void>((resolve) => setTimeout(resolve, CLOSE_DRAIN_MS)),
        ]);
        server.closeAllConnections?.();
        await closed;
        if (opts.stateFile) {
          try {
            // Only remove OUR file: a restart can start the next bridge before
            // this one finishes closing, and the new control.json is that
            // instance's only way to be found.
            const current = JSON.parse(fs.readFileSync(opts.stateFile, "utf8")) as { token?: unknown };
            if (current.token === operatorToken) fs.rmSync(opts.stateFile, { force: true });
          } catch {
            // best effort: a stale file is harmless until the next start rewrites it
          }
        }
      })();
      return closing;
    },
  };
}
