import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { carryWindowStorage, type StoragePlaces, UNSENT_MESSAGES_KEYS } from "./carryStorage.ts";
import type { PageStorage } from "./pageStorage.ts";

const USUAL = 3773;
const OTHER = 3774;

/** The browser's storage per port; a missing port was never opened. */
let browser: Map<number, { words: string; unsent?: string; unfinished?: boolean }>;
let broken: { read?: number; write?: number; forget?: number };
let free: Set<number>;
let directory: string;
let recordPath: string;
const log = vi.fn();

const OUTBOX = "uno.outbox.v1";
const places: StoragePlaces = {
  read: async (port): Promise<PageStorage> => {
    if (broken.read === port) throw new Error("took too long");
    const place = browser.get(port);
    const local = [
      ...(place?.words ? [["draft", place.words]] : []),
      ...(place?.unsent ? [[OUTBOX, place.unsent]] : []),
    ];
    return {
      text: JSON.stringify({ local, databases: [] }),
      empty: local.length === 0,
      skipped: 0,
      unfinished: place?.unfinished === true,
    };
  },
  write: async (port, storage) => {
    if (broken.write === port) {
      delete broken.write;
      browser.set(port, { words: "half", unfinished: true });
      throw new Error("disk full");
    }
    const local = new Map((JSON.parse(storage.text) as { local: [string, string][] }).local);
    const unsent = local.get(OUTBOX);
    browser.set(port, { words: local.get("draft") ?? "", ...(unsent ? { unsent } : {}) });
  },
  forget: async (port, keys) => {
    if (broken.forget === port) throw new Error("took too long");
    const place = browser.get(port);
    if (place && keys.includes(OUTBOX)) delete place.unsent;
  },
};
/** One launch: the port the app would take → the port it lives at. */
const launch = (port: number) =>
  carryWindowStorage({
    places,
    recordPath,
    port,
    usualPort: USUAL,
    toSend: UNSENT_MESSAGES_KEYS,
    canUse: async (candidate) => free.has(candidate),
    log,
  });
const words = (port: number) => browser.get(port)?.words;
const write = (port: number, text: string) => browser.set(port, { words: text });

beforeEach(() => {
  browser = new Map();
  broken = {};
  free = new Set();
  directory = FS.mkdtempSync(Path.join(OS.tmpdir(), "uno-carry-"));
  recordPath = Path.join(directory, "window-storage.json");
  log.mockClear();
});
afterEach(() => FS.rmSync(directory, { recursive: true, force: true }));

describe("carryWindowStorage", () => {
  it("does nothing at the usual address", async () => {
    const read = vi.spyOn(places, "read");
    write(USUAL, "draft");
    expect(await launch(USUAL)).toBe(USUAL);
    expect(await launch(USUAL)).toBe(USUAL);
    expect(read).not.toHaveBeenCalled();
    read.mockRestore();
  });

  it("goes along to another port and back, the newest words each time", async () => {
    write(USUAL, "monday");
    expect(await launch(OTHER)).toBe(OTHER);
    expect(words(OTHER)).toBe("monday");
    write(OTHER, "tuesday");
    expect(await launch(USUAL)).toBe(USUAL);
    expect(words(USUAL)).toBe("tuesday");
    write(USUAL, "wednesday");
    expect(await launch(OTHER)).toBe(OTHER);
    expect(words(OTHER)).toBe("wednesday");
  });

  it("does not bring back what was deleted on the other port", async () => {
    write(USUAL, "draft, message to send");
    await launch(OTHER);
    write(OTHER, "draft");
    await launch(USUAL);
    expect(words(USUAL)).toBe("draft");
  });

  it("everything deleted is something of one's own too", async () => {
    write(USUAL, "draft");
    await launch(OTHER);
    browser.delete(OTHER);
    // Nothing there to carry: the person starts clean, nothing is overwritten.
    expect(await launch(USUAL)).toBe(USUAL);
    expect(words(USUAL)).toBe("draft");
  });

  it("never overwrites words that are not a copy: stays at the old port when it can", async () => {
    write(USUAL, "mine");
    await launch(USUAL);
    write(OTHER, "written there without the switch");
    free.add(USUAL);
    expect(await launch(OTHER)).toBe(USUAL);
    expect(words(OTHER)).toBe("written there without the switch");
    expect(words(USUAL)).toBe("mine");
  });

  it("…and leaves both alone when it can't, still knowing where the person's place is", async () => {
    write(USUAL, "mine");
    await launch(USUAL);
    write(OTHER, "also mine");
    expect(await launch(OTHER)).toBe(OTHER);
    expect([words(USUAL), words(OTHER)]).toEqual(["mine", "also mine"]);
    expect(await launch(USUAL)).toBe(USUAL);
    expect([words(USUAL), words(OTHER)]).toEqual(["mine", "also mine"]);
  });

  it("the old copy changed since we left it: it is not ours to replace", async () => {
    write(USUAL, "monday");
    await launch(OTHER);
    write(OTHER, "tuesday");
    write(USUAL, "written with the switch off");
    free.add(OTHER);
    expect(await launch(USUAL)).toBe(OTHER);
    expect([words(USUAL), words(OTHER)]).toEqual(["written with the switch off", "tuesday"]);
  });

  it("could not read is not nothing there", async () => {
    write(USUAL, "draft");
    await launch(USUAL);
    broken.read = USUAL;
    expect(await launch(OTHER)).toBe(OTHER);
    expect(browser.has(OTHER)).toBe(false);
    delete broken.read;
    // Still known where the draft is: it comes along the next time.
    expect(await launch(OTHER)).toBe(OTHER);
    expect(words(OTHER)).toBe("draft");
  });

  it("a copy that broke in the middle is taken away, the draft is still at home", async () => {
    write(USUAL, "draft");
    await launch(USUAL);
    broken.write = OTHER;
    expect(await launch(OTHER)).toBe(OTHER);
    expect(browser.get(OTHER)).toEqual({ words: "" });
    expect(words(USUAL)).toBe("draft");
    expect(await launch(OTHER)).toBe(OTHER);
    expect(words(OTHER)).toBe("draft");
  });

  it("an unfinished copy from a launch that was cut off is written anew", async () => {
    write(USUAL, "draft");
    browser.set(OTHER, { words: "dra", unfinished: true });
    expect(await launch(OTHER)).toBe(OTHER);
    expect(browser.get(OTHER)).toEqual({ words: "draft" });
  });

  it("the very first time too: what could not come along is still at the usual address", async () => {
    write(USUAL, "draft");
    broken.read = USUAL;
    expect(await launch(OTHER)).toBe(OTHER);
    write(OTHER, "a theme");
    delete broken.read;
    free = new Set([USUAL, OTHER]);
    expect(await launch(USUAL)).toBe(USUAL);
    expect(words(USUAL)).toBe("draft");
  });

  it("…and when the other address has something of its own", async () => {
    write(USUAL, "draft");
    write(OTHER, "a theme");
    expect(await launch(OTHER)).toBe(OTHER);
    free = new Set([USUAL, OTHER]);
    expect(await launch(USUAL)).toBe(USUAL);
    expect([words(USUAL), words(OTHER)]).toEqual(["draft", "a theme"]);
  });

  it("messages that wait to be sent are in one place only", async () => {
    browser.set(USUAL, { words: "draft", unsent: "hello" });
    expect(await launch(OTHER)).toBe(OTHER);
    expect(browser.get(OTHER)).toEqual({ words: "draft", unsent: "hello" });
    expect(browser.get(USUAL)).toEqual({ words: "draft" });
    // Deleted there; back home it must not go out, and the way home is still open.
    write(OTHER, "draft two");
    expect(await launch(USUAL)).toBe(USUAL);
    expect(browser.get(USUAL)).toEqual({ words: "draft two" });
  });

  it("…never in none, whatever breaks", async () => {
    browser.set(USUAL, { words: "draft", unsent: "hello" });
    broken = { write: OTHER, forget: USUAL };
    await launch(OTHER);
    expect(browser.get(USUAL)?.unsent).toBe("hello");
    await launch(OTHER);
    expect(browser.get(OTHER)?.unsent).toBe("hello");
    expect(await launch(OTHER)).toBe(OTHER);
  });

  it("knows the names the interface gives them", () => {
    const web = Path.resolve(import.meta.dirname, "../../../web2/src");
    const [outbox, queued] = ["outbox/outboxStore.ts", "queuedMessageStore.ts"].map((file) =>
      FS.readFileSync(Path.join(web, file), "utf8"),
    );
    expect(outbox).toContain(`OUTBOX_STORAGE_KEY = "${UNSENT_MESSAGES_KEYS[0]}"`);
    expect(queued).toContain(`QUEUED_MESSAGES_STORAGE_KEY = "${UNSENT_MESSAGES_KEYS[1]}"`);
  });

  it("a damaged record means the usual address, not a loss", async () => {
    write(USUAL, "draft");
    FS.writeFileSync(recordPath, '{"home":');
    expect(await launch(OTHER)).toBe(OTHER);
    expect(words(OTHER)).toBe("draft");
  });
});
