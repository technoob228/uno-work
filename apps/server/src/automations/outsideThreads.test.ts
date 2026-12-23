import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  carryLetters,
  makeOutsideThreads,
  OUTSIDE_THREADS_FILE,
  parseOutsideThreads,
  readOutsideMark,
} from "./outsideThreads.ts";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const file = () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "outside-threads-"));
  dirs.push(dir);
  return path.join(dir, "marks.json");
};

describe("chats holding a stranger's text", () => {
  it("survive a restart: a run cut in half doesn't open the gate", async () => {
    const at = file();
    await Effect.runPromise(
      Effect.gen(function* () {
        const marks = yield* makeOutsideThreads(at);
        expect(yield* marks.has("t1")).toBe(false);
        yield* marks.mark("t1");
        expect(yield* marks.has("t1")).toBe(true);
      }),
    );
    const again = await Effect.runPromise(makeOutsideThreads(at));
    expect(await Effect.runPromise(again.has("t1"))).toBe(true);
    expect(statSync(at).mode & 0o777).toBe(0o600);
  });

  it("read from the file by code below the service: whose words, and fail-closed", async () => {
    const dir = path.dirname(file());
    const at = path.join(dir, OUTSIDE_THREADS_FILE);
    expect(await readOutsideMark(dir, "form")).toBe(null);
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    await Effect.runPromise(marks.mark("form"));
    await Effect.runPromise(marks.markMembers("group"));
    expect(await Effect.runPromise(marks.has("group"))).toBe(true);
    expect(await readOutsideMark(dir, "form")).toBe("text");
    expect(await readOutsideMark(dir, "group")).toBe("members");
    expect(await readOutsideMark(dir, "other")).toBe(null);
    // A chat marked before the update gets the second mark with the next message.
    await Effect.runPromise(marks.markMembers("form"));
    expect(await readOutsideMark(dir, "form")).toBe("members");
    // "Trust this chat" lifts both.
    await Effect.runPromise(marks.unmark("group"));
    expect(await readOutsideMark(dir, "group")).toBe(null);
    for (const broken of ["{ not json", "[]", "null"]) {
      writeFileSync(at, broken);
      expect(await readOutsideMark(dir, "other"), broken).toBe("text");
    }
  });

  it("a letter's mark is its own: it doesn't close the chat, goes along, and Trust lifts it", async () => {
    const dir = path.dirname(file());
    const at = path.join(dir, OUTSIDE_THREADS_FILE);
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    await Effect.runPromise(marks.markLetters("t1"));
    expect(await Effect.runPromise(marks.hasLetters("t1"))).toBe(true);
    expect(await Effect.runPromise(marks.has("t1"))).toBe(false);
    expect(await readOutsideMark(dir, "t1")).toBe(null);
    // Work handed on takes the mark; from a chat without one nothing goes.
    await Effect.runPromise(carryLetters(marks, "t1", "t2"));
    await Effect.runPromise(carryLetters(marks, "clean", "t3"));
    const again = await Effect.runPromise(makeOutsideThreads(at));
    expect(await Effect.runPromise(again.hasLetters("t2"))).toBe(true);
    expect(await Effect.runPromise(again.hasLetters("t3"))).toBe(false);
    // Trust lifts it alone or together with the wider mark.
    await Effect.runPromise(again.unmark("t1"));
    expect(await Effect.runPromise(again.hasLetters("t1"))).toBe(false);
    await Effect.runPromise(again.mark("t2"));
    await Effect.runPromise(again.unmark("t2"));
    expect(await Effect.runPromise(again.hasLetters("t2"))).toBe(false);
    expect(await Effect.runPromise(again.has("t2"))).toBe(false);
    writeFileSync(at, "{ not json");
    const broken = await Effect.runPromise(makeOutsideThreads(at));
    expect(await Effect.runPromise(broken.hasLetters("any"))).toBe(true);
  });

  it("knows whether any chat here holds a letter's mark", async () => {
    const at = file();
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    await Effect.runPromise(marks.mark("form"));
    expect(await Effect.runPromise(marks.anyLetters ?? Effect.succeed(false))).toBe(false);
    await Effect.runPromise(marks.markLetters("t1"));
    expect(await Effect.runPromise(marks.anyLetters ?? Effect.succeed(false))).toBe(true);
    await Effect.runPromise(marks.unmark("t1"));
    expect(await Effect.runPromise(marks.anyLetters ?? Effect.succeed(false))).toBe(false);
    writeFileSync(at, "{ not json");
    const broken = await Effect.runPromise(makeOutsideThreads(at));
    expect(await Effect.runPromise(broken.anyLetters ?? Effect.succeed(false))).toBe(true);
  });

  it("fails closed: a file it can't read gates every chat and stays for repair", async () => {
    const at = file();
    writeFileSync(at, "{ not json");
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    expect(await Effect.runPromise(marks.has("any"))).toBe(true);
    await Effect.runPromise(marks.mark("t1"));
    expect(await Effect.runPromise(marks.has("any"))).toBe(true);
    expect(readFileSync(at, "utf8")).toBe("{ not json");
  });

  it("a mark that can't be written stops the run", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "outside-threads-"));
    dirs.push(dir);
    const marks = await Effect.runPromise(
      makeOutsideThreads(path.join(dir, "later", "marks.json")),
    );
    // The folder can't be made once the daemon runs: a file took its name.
    writeFileSync(path.join(dir, "later"), "");
    await expect(Effect.runPromise(marks.mark("t1"))).rejects.toThrow();
    // Not marked, so a retry writes again instead of passing as done.
    expect(await Effect.runPromise(marks.has("t1"))).toBe(false);
  });

  it("the person trusts a chat again: the mark goes, and stays gone after a restart", async () => {
    const at = file();
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    await Effect.runPromise(Effect.all([marks.mark("t1"), marks.mark("t2")]));
    await Effect.runPromise(marks.unmark("t1"));
    expect(await Effect.runPromise(marks.has("t1"))).toBe(false);
    expect(await Effect.runPromise(marks.has("t2"))).toBe(true);
    const again = await Effect.runPromise(makeOutsideThreads(at));
    expect(await Effect.runPromise(again.has("t1"))).toBe(false);
    expect(await Effect.runPromise(again.has("t2"))).toBe(true);
    expect(statSync(at).mode & 0o777).toBe(0o600);
    // A new stranger's text marks it again.
    await Effect.runPromise(again.mark("t1"));
    expect(await Effect.runPromise(again.has("t1"))).toBe(true);
  });

  it("trusting can't open a file it can't read: every chat keeps asking", async () => {
    const at = file();
    writeFileSync(at, "{ not json");
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    await Effect.runPromise(marks.unmark("t1"));
    expect(await Effect.runPromise(marks.has("t1"))).toBe(true);
    expect(readFileSync(at, "utf8")).toBe("{ not json");
  });

  it("a trust that can't be written keeps the mark", async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), "outside-threads-"));
    dirs.push(dir);
    const at = path.join(dir, "later", "marks.json");
    const marks = await Effect.runPromise(makeOutsideThreads(at));
    await Effect.runPromise(marks.mark("t1"));
    rmSync(path.join(dir, "later"), { recursive: true });
    writeFileSync(path.join(dir, "later"), "");
    await expect(Effect.runPromise(marks.unmark("t1"))).rejects.toThrow();
    expect(await Effect.runPromise(marks.has("t1"))).toBe(true);
  });

  it("keeps the last N and ignores junk", async () => {
    expect(parseOutsideThreads({ threads: ["a", 1, "", "b"] })).toEqual(["a", "b"]);
    expect(parseOutsideThreads(null)).toEqual([]);
    const marks = await Effect.runPromise(makeOutsideThreads(file(), 2));
    await Effect.runPromise(Effect.all([marks.mark("a"), marks.mark("b"), marks.mark("c")]));
    expect(await Effect.runPromise(marks.has("a"))).toBe(false);
    expect(await Effect.runPromise(marks.has("c"))).toBe(true);
  });
});
