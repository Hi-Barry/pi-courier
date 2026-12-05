/**
 * The request channel (spec #401 T05): the rules that make a child's word a hint
 * and the bridge's word the decision. Room comes from the file name, an old
 * request is debris rather than a command, a duplicate uuid is applied once, and
 * everything refused is written down with its reason instead of vanishing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setLocale } from "../src/i18n";
import { ScheduleInbox } from "../src/schedule/schedule-inbox";
import { instanceInboxFile, schedulePaths } from "../src/schedule/schedule-paths";
import { TaskStore, type ScheduledTask } from "../src/schedule/task-store";
import { ScheduleClock } from "../src/schedule/schedule-clock";
import { JsonStateFile } from "../src/state/json-file";

const BASE = new Date(2026, 11, 2, 8, 0, 0, 0).getTime();
const MIN = 60_000;
const ROOM = "!room:server";
const ADMIN = "!admin:server";

describe("ScheduleInbox (spec #401)", () => {
  let dir: string;
  let paths: ReturnType<typeof schedulePaths>;
  let store: TaskStore;
  let inbox: ScheduleInbox;
  let injected: string[];
  let serving: string | undefined;
  let admin = ADMIN;
  let guest = false;
  // The guest stub records whose identity it was asked about: the rule judges the
  // stored requester, never a claim inside the request (review #387 nit).
  let guestVerdicts: string[] = [];

  const deps = () => ({
    inboxDir: paths.inboxDir,
    ackFile: paths.ackFile,
    rejectFile: paths.rejectFile,
    seen: new JsonStateFile<string[]>(paths.seenFile, []),
    store,
    clock: new ScheduleClock(
      store,
      async (task) => {
        injected.push(task.command);
        return true;
      },
      () => {},
      { now: () => Date.now() }
    ),
    roomOfInstance: (key: string) => (key === "default" ? undefined : { chatId: key, transport: "matrix" }),
    claimsRoomFor: (_key: string, chatId: string) => serving === chatId,
    transportOf: () => "matrix",
    isAdminRoom: (chatId: string) => chatId === admin,
    // Two rooms, two different people: an add through `channel` has to keep the
    // identity of the one who asked, and that is only visible when the target
    // room's last speaker is somebody else (review #387).
    requesterOf: (chatId: string) =>
      chatId === ROOM
        ? { userId: "matrix:@barry:server", username: "barry" }
        : chatId === ADMIN
          ? { userId: "matrix:@admin-person:server", username: "admin-person" }
          : undefined,
    isGuestRequester: (userId: string) => {
      guestVerdicts.push(userId);
      return guest;
    },
    now: () => Date.now()
  });

  beforeEach(() => {
    setLocale("en");
    vi.useFakeTimers();
    vi.setSystemTime(BASE);
    dir = mkdtempSync(join(tmpdir(), "pi-courier-inbox-"));
    paths = schedulePaths(dir);
    mkdirSync(paths.inboxDir, { recursive: true });
    store = new TaskStore(new JsonStateFile<ScheduledTask[]>(paths.storeFile, []));
    store.load();
    injected = [];
    serving = undefined;
    admin = ADMIN;
    guest = false;
    guestVerdicts = [];
    inbox = new ScheduleInbox(deps());
  });

  afterEach(() => {
    setLocale("zh");
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Write a request the way a child would: one JSON line into its own file. */
  function submit(instanceKey: string, payload: Record<string, unknown>): string {
    const uuid = `uuid-${Math.random().toString(36).slice(2, 12)}`;
    const line = JSON.stringify({ uuid, sentAt: Date.now(), ...payload });
    appendFileSync(instanceInboxFile(paths, instanceKey), `${line}\n`);
    inbox.drain();
    return uuid;
  }

  const acks = () =>
    existsSync(paths.ackFile)
      ? readFileSync(paths.ackFile, "utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as { uuid: string; ok: boolean; text: string })
      : [];

  it("creates a task for the room named by the file, not the payload", () => {
    const uuid = submit(ROOM, {
      action: "add",
      command: "summarise the CI failures",
      every: "5m",
      chatId: ADMIN // a hostile claim; the file name wins
    });
    const rows = store.listForRoom(ROOM);
    expect(rows).toHaveLength(1);
    expect(rows[0]!.command).toBe("summarise the CI failures");
    expect(rows[0]!.userId).toContain("@barry");
    expect(store.listForRoom(ADMIN)).toHaveLength(0);
    const ack = acks().find((entry) => entry.uuid === uuid)!;
    expect(ack.ok).toBe(true);
    expect(ack.text).toContain(rows[0]!.id);
    expect(ack.text).toContain("every 5m");
    expect(ack.text).toContain("next");
  });

  it("applies one uuid exactly once", () => {
    const file = instanceInboxFile(paths, ROOM);
    const line = JSON.stringify({ uuid: "same-uuid-1", sentAt: Date.now(), action: "add", command: "x", every: "5m" });
    writeFileSync(file, `${line}\n`);
    inbox.drain();
    // Same uuid again, as after a crash between apply and truncate.
    writeFileSync(file, `${line}\n`);
    inbox.drain();
    expect(store.listForRoom(ROOM)).toHaveLength(1);
  });

  it("rejects a stale request and writes down why", () => {
    submit(ROOM, { action: "add", command: "old news", every: "5m", sentAt: Date.now() - 60 * MIN });
    expect(store.listForRoom(ROOM)).toHaveLength(0);
    expect(acks()).toHaveLength(0);
    expect(readFileSync(paths.rejectFile, "utf8")).toContain("stale");
  });

  it("answers a bad rule with the field to fix, and stores nothing", () => {
    const uuid = submit(ROOM, { action: "add", command: "x", every: "10s" });
    const ack = acks().find((entry) => entry.uuid === uuid)!;
    expect(ack.ok).toBe(false);
    expect(ack.text).toContain("1 minute floor");
    expect(store.listForRoom(ROOM)).toHaveLength(0);
  });

  it("keeps a half-written line for the next drain", () => {
    const file = instanceInboxFile(paths, ROOM);
    const full = JSON.stringify({ uuid: "complete-uuid-1", sentAt: Date.now(), action: "add", command: "first", every: "5m" });
    const nextLine = JSON.stringify({ uuid: "partial-uuid-2", sentAt: Date.now(), action: "add", command: "second", every: "5m" });
    // A child mid-append: the tail has no newline yet, so it is not published.
    writeFileSync(file, `${full}\n${nextLine.slice(0, 20)}`);
    inbox.drain();
    expect(store.listForRoom(ROOM)).toHaveLength(1);
    expect(readFileSync(file, "utf8")).toContain("partial-uui");
    expect(store.listForRoom(ROOM).map((row) => row.command)).toEqual(["first"]);
    appendFileSync(file, `${nextLine.slice(20)}\n`);
    inbox.drain();
    expect(store.listForRoom(ROOM)).toHaveLength(2);
  });

  it("resolves a shared instance only when the bridge agrees on the room", () => {
    submit("default", { action: "add", command: "who owns this", every: "5m", chatId: ROOM });
    expect(store.listForRoom(ROOM)).toHaveLength(0);
    expect(acks()[0]!.text).toContain("not bound to a room");

    serving = ROOM;
    submit("default", { action: "add", command: "who owns this", every: "5m", chatId: ROOM });
    expect(store.listForRoom(ROOM)).toHaveLength(1);
  });

  it("refuses to schedule for another room unless the caller is the admin room", () => {
    submit(ROOM, { action: "add", command: "over there", every: "5m", channel: ADMIN });
    expect(acks()[0]!.ok).toBe(false);
    expect(acks()[0]!.text).toContain("admin room");
    expect(store.listForRoom(ADMIN)).toHaveLength(0);

    submit(ADMIN, { action: "add", command: "for the project room", every: "5m", channel: ROOM });
    expect(store.listForRoom(ROOM)).toHaveLength(1);
  });

  it("files a channel task under the person who asked, not the target room's last speaker", () => {
    // 评审 #387:`channel` 换的是任务落在哪个房间,不是它顶着谁的身份。先前
    // `applyAdd` 按目标房再取一次 requester,于是管理员代为安排的任务以目标房最
    // 后发言人的身份落盘:那人不受信时每次触发都被 authorizationGate 拦停,受信
    // 时触发就带着他的权限跑 —— 与「任务永远不越过发起人」正好相反。
    submit(ADMIN, { action: "add", command: "for the project room", every: "5m", channel: ROOM });
    const task = store.listForRoom(ROOM)[0]!;
    expect(task.userId).toBe("matrix:@admin-person:server");
    expect(task.username).toBe("admin-person");
    expect(task.transport).toBe("matrix");

    // The guest rule guards that same person, so naming another room cannot get
    // a guest past it: the refusal arrives before anything is filed.
    guest = true;
    submit(ADMIN, { action: "add", command: "guest through the side door", every: "5m", channel: ROOM });
    expect(acks().at(-1)!.ok).toBe(false);
    expect(store.listForRoom(ROOM)).toHaveLength(1);
  });

  it("lists, silences, disables and removes rows by number or id", () => {
    submit(ROOM, { action: "add", command: "first", every: "5m" });
    submit(ROOM, { action: "add", command: "second", every: "1h" });

    submit(ROOM, { action: "list" });
    const listing = acks().at(-1)!;
    expect(listing.text).toContain("1.");
    expect(listing.text).toContain("2.");

    submit(ROOM, { action: "silent", index: 1, value: true });
    expect(store.listForRoom(ROOM)[0]!.silent).toBe(true);

    submit(ROOM, { action: "disable", index: 2 });
    expect(store.listForRoom(ROOM)[1]!.enabled).toBe(false);

    const shown = acks().at(-1)!;
    expect(shown.ok).toBe(true);

    submit(ROOM, { action: "rm", index: 1 });
    expect(store.listForRoom(ROOM)).toHaveLength(1);
  });

  it("refuses to guess a target", () => {
    submit(ROOM, { action: "remove" });
    expect(acks()[0]!.ok).toBe(false);
    expect(acks()[0]!.text).toContain("id");
  });

  it("runs a task now through the clock", async () => {
    submit(ROOM, { action: "add", command: "run me now", every: "1h" });
    submit(ROOM, { action: "run", index: 1 });
    expect(acks().at(-1)!.text).toContain("running");
    // The fire itself is not awaited by the drain (a run is long, a drain is not),
    // so the assertion waits for the injection instead of racing it.
    await vi.waitFor(() => expect(injected).toContain("run me now"));
  });

  it("refuses a guest, however the request is phrased", () => {
    // Parity with the guest-blocked `/schedule` command and `/remind`: the tool
    // path must not be the way round the rule.
    guest = true;
    inbox = new ScheduleInbox(deps());
    submit(ROOM, { action: "add", command: "spam every minute", every: "1m" });
    expect(acks()[0]!.ok).toBe(false);
    expect(acks()[0]!.text).toContain("trusted-user");
    expect(guestVerdicts).toContain("matrix:@barry:server");
    expect(store.listForRoom(ROOM)).toHaveLength(0);
  });

  it("rejects an unknown action without creating anything", () => {
    submit(ROOM, { action: "self-destruct" });
    expect(store.listForRoom(ROOM)).toHaveLength(0);
    expect(readFileSync(paths.rejectFile, "utf8")).toContain("self-destruct");
  });

  it("applies a request the child appended while this drain was already running", () => {
    // The child writes with O_APPEND while the bridge reads and rewrites the same file.
    // A line landing between the read and the rewrite is in neither the content read nor
    // the tail, and it used to vanish: no row, no ack, no rejection (review #387, r6).
    // Plant it where the race happens — inside the apply of the first request.
    const file = instanceInboxFile(paths, ROOM);
    const line = (uuid: string, command: string) =>
      JSON.stringify({ uuid, sentAt: Date.now(), action: "add", command, every: "5m" });
    writeFileSync(file, `${line("racy-req-1", "first")}\n`, "utf8");

    const realAdd = store.add.bind(store);
    let planted = false;
    store.add = (input) => {
      const row = realAdd(input);
      if (!planted && row) {
        planted = true;
        appendFileSync(file, `${line("racy-req-2", "second")}\n`, "utf8");
      }
      return row;
    };
    inbox.drain();
    store.add = realAdd;

    expect(store.listForRoom(ROOM).map((row) => row.command).sort()).toEqual(["first", "second"]);
    expect(acks().map((entry) => entry.uuid).sort()).toEqual(["racy-req-1", "racy-req-2"]);
    // The rewrite dropped only what was consumed.
    expect(readFileSync(file, "utf8")).toBe("");
  });

  it("re-derives a stale fire when a paused row is enabled through the tool", () => {
    const created = store.add({
      name: "morning",
      chatId: ROOM,
      transport: "matrix",
      userId: "matrix:@barry:server",
      username: "barry",
      command: "standup notes",
      schedule: { kind: "interval", every: "1h", everyMs: 3_600_000 },
      times: 0,
      silent: false,
      nextDueAt: BASE - 10 * MIN // paused across its own interval
    })!;
    store.update(created.id, (row) => {
      row.enabled = false;
    });

    submit(ROOM, { action: "enable", id: created.id });

    // Missed fires are skipped, never delivered late: enabling restarts from now.
    expect(store.byId(created.id)!.nextDueAt).toBeGreaterThan(BASE);
  });

  it("leaves an unrelated file in the inbox alone", () => {
    writeFileSync(join(paths.inboxDir, "notes.txt"), "not jsonl");
    expect(() => inbox.drain()).not.toThrow();
  });
});
