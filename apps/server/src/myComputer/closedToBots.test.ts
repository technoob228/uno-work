import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import list from "./closed-to-bots.json" with { type: "json" };
import { closedToBots } from "./closedToBots.ts";
import { judgePath } from "./trust/pathPolicy.ts";

const HOME = "/Users/someone";
const full = (path: string) => path.replace(/^~/, HOME);

describe("closedToBots", () => {
  it("the shared examples: what is closed and what stays readable", () => {
    expect(list.examples.closed.filter((path) => closedToBots(full(path), HOME) === null)).toEqual(
      [],
    );
    expect(list.examples.open.filter((path) => closedToBots(full(path), HOME) !== null)).toEqual(
      [],
    );
    expect(list.examples.closed.length).toBeGreaterThan(50);
    expect(list.examples.open.length).toBeGreaterThan(30);
  });

  // By custom an example lives in git and names settings without their values. A
  // value forgotten there is masked on the way out, like in any other text.
  it(".env.example is open on purpose, .env.example.local isn't", () => {
    expect(closedToBots(full("~/projects/a/.env.example"), HOME)).toBeNull();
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
      "a5efee579cb243c4f492b0fbea3fa8a1e30e2bc66673d52b71dfbc62616f2a94",
    );
  });
});
