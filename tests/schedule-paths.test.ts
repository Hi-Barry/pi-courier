/**
 * Inbox file names (spec #401): the file name is the instance identity, so it has
 * to be expressible on every platform the CI matrix runs. A Matrix room id carries
 * `!` and `:`, and `:` is not legal in a Windows file name at all — that is how
 * every dedicated-room scheduler request disappeared on windows-latest.
 */
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { instanceFileName, instanceInboxFile, instanceKeyOfFileName, schedulePaths } from "../src/schedule/schedule-paths";

/** Characters Windows refuses in a file name. */
const WINDOWS_ILLEGAL = /[<>:"/\\|?*]/;

describe("schedule inbox file names (spec #401)", () => {
  const paths = schedulePaths(join(".", "state"));

  it("leaves an already-safe key alone, so default.jsonl keeps its name", () => {
    expect(instanceFileName("default")).toBe("default");
    expect(instanceKeyOfFileName("default.jsonl")).toBe("default");
    expect(instanceInboxFile(paths, "default")).toBe(join(paths.inboxDir, "default.jsonl"));
  });

  it("names a Matrix room without any character Windows forbids", () => {
    const room = "!LO2--kth5awJ2ZAWnmxpIFjGJXDOXZYkEwnP3lhnqBE:cluephone.org";
    const name = instanceFileName(room);
    expect(WINDOWS_ILLEGAL.test(name)).toBe(false);
    expect(name.startsWith("_LO2--kth5awJ2ZAWnm")).toBe(true);
    expect(instanceKeyOfFileName(`${name}.jsonl`)).toBe(room);
  });

  it("round-trips every key shape the bridge can hand it", () => {
    for (const key of ["default", "!room:server", "!room:server".toUpperCase(), "abc-def", "cafe-dead", "房间:桥"]) {
      expect(instanceKeyOfFileName(`${instanceFileName(key)}.jsonl`)).toBe(key);
    }
  });

  it("never collides on punctuation-only differences", () => {
    const a = instanceFileName("!room:server");
    const b = instanceFileName("!room.server");
    const c = instanceFileName("_room_server");
    expect(new Set([a, b, c]).size).toBe(3);
  });
});
