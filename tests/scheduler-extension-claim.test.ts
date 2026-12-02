/**
 * The scheduler extension's serving-room claim (spec #401). The claim file is a
 * hint the bridge re-checks, so the only thing this side may ask of it is that it
 * parses. Age is not a rejection reason: the bridge rewrites the marker only on a
 * room *switch*, so a `updatedAt` older than the conversation is what a single
 * room talking to one shared session for an hour looks like — and refusing it is
 * what made "every 30 minutes" impossible in exactly that session.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { claimedRoom } from "../extensions/scheduler.js";

const ROOM = "!_gz8ylaY6DugKkVh_XWJL-AmRpXotQ-Z9Wkr99ArdXA:cluephone.org";

describe("scheduler extension serving-room claim (spec #401)", () => {
  let dir: string;
  let file: string;

  /** Write a claim in the exact shape standalone.ts writes it. */
  const writeClaim = (body: unknown): void => {
    writeFileSync(file, typeof body === "string" ? body : JSON.stringify(body), "utf8");
  };

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "courier-claim-"));
    file = join(dir, "schedule-serving.json");
    process.env.PI_COURIER_SERVING_ROOM = file;
  });

  afterEach(() => {
    delete process.env.PI_COURIER_SERVING_ROOM;
    rmSync(dir, { recursive: true, force: true });
  });

  it("claims the room the bridge says it is serving", () => {
    writeClaim({ chatId: ROOM, transport: "matrix", updatedAt: Date.now() });
    expect(claimedRoom()).toEqual({ chatId: ROOM });
  });

  it("still claims after the marker stopped being rewritten — a room switch is not a message", () => {
    // 40 minutes old: the old ten-minute cutoff answered `undefined` here, so the
    // tool reported "not bound to a room" in a session the bridge still served.
    writeClaim({ chatId: ROOM, transport: "matrix", updatedAt: Date.now() - 40 * 60_000 });
    expect(claimedRoom()).toEqual({ chatId: ROOM });
  });

  it("claims a day-old marker too, because age is the bridge's business, not ours", () => {
    writeClaim({ chatId: ROOM, transport: "matrix", updatedAt: Date.now() - 24 * 60 * 60_000 });
    expect(claimedRoom()).toEqual({ chatId: ROOM });
  });

  it("claims nothing when the bridge never passed a marker path", () => {
    delete process.env.PI_COURIER_SERVING_ROOM;
    expect(claimedRoom()).toBeUndefined();
  });

  it("claims nothing when the marker was never written", () => {
    expect(claimedRoom()).toBeUndefined();
  });

  it("claims nothing on a marker that is not JSON", () => {
    writeClaim("{ chatId: ,,,");
    expect(claimedRoom()).toBeUndefined();
  });

  it("claims nothing without a string room id, and refuses the empty one", () => {
    for (const chatId of [undefined, 42, ""]) {
      writeClaim({ chatId, transport: "matrix", updatedAt: Date.now() });
      expect(claimedRoom()).toBeUndefined();
    }
  });

  it("claims nothing without a finite updatedAt, the shape the bridge always writes", () => {
    for (const updatedAt of [undefined, "1796242208541", Number.NaN]) {
      writeClaim({ chatId: ROOM, transport: "matrix", updatedAt });
      expect(claimedRoom()).toBeUndefined();
    }
  });
});
