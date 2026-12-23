import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import list from "./closed-to-bots.json" with { type: "json" };
import { closedToBots, notReadableByBots } from "./closedToBots.ts";
import { judgePath } from "./trust/pathPolicy.ts";

const HOME = "/Users/someone";
const full = (path: string) => path.replace(/^~/, HOME);

type Reads = Parameters<typeof notReadableByBots>[0];
const readable = (what: Reads, path: string) => notReadableByBots(what, full(path), HOME) === null;

describe("closedToBots", () => {
  it("the shared examples: what is closed and what stays readable", () => {
    const { closed, open, folders, chats, listed } = list.examples;
    for (const [what, shut, free] of [
      ["file", closed, open],
      ["folder", folders.closed, folders.open],
      ["chat", [...chats.closed, ...open], chats.open],
    ] as const) {
      expect([what, shut.filter((path) => readable(what, path))]).toEqual([what, []]);
      expect([what, free.filter((path) => !readable(what, path))]).toEqual([what, []]);
    }
    // The second layer holds these by itself.
    expect(listed.filter((path) => closedToBots(full(path), HOME) === null)).toEqual([]);
    expect(closed.length).toBeGreaterThan(100);
    expect(open.length).toBeGreaterThan(30);
  });

  // By custom an example lives in git and names settings without their values. A
  // value forgotten there is masked on the way out, like in any other text.
  it(".env.example is open on purpose, .env.example.local isn't", () => {
    expect(readable("file", "~/projects/a/.env.example")).toBe(true);
    expect(closedToBots(full("~/projects/a/.env.example.local"), HOME)).not.toBeNull();
  });

  it("nothing open to bots is closed to the person's own agents", () => {
    const ctx = { home: HOME, allowed: [HOME, "/Volumes"], caseInsensitive: true };
    for (const path of list.examples.open) {
      expect([path, judgePath(full(path), "read", ctx).tier]).toEqual([path, "free"]);
    }
  });

  it("a path that isn't absolute is closed", () => {
    expect(closedToBots("projects/a", HOME)).not.toBeNull();
  });

  // The helper on the computer carries the same file. Changed the list: copy it to
  // the helper's repository too and put the new sum into both tests.
  it("is the list the helper has", () => {
    const file = readFileSync(new URL("./closed-to-bots.json", import.meta.url));
    expect(createHash("sha256").update(file).digest("hex")).toBe(
      "078a297ded2f29bd0329a103e1dda83ced4f1dedbb4052fd7d33ceb39515169c",
    );
  });
});
