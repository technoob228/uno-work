import { describe, expect, it } from "vitest";

import { pickupNote } from "./pickupNote";
import type { LiveChat } from "./pickupPlan";

const chat = (over: Partial<LiveChat> = {}): LiveChat => ({
  key: "env:a",
  environmentId: "env",
  computerId: "computer:7",
  computerName: "Cloud",
  threadId: "a",
  title: "Spring menu",
  project: "shop",
  projectTitle: "Shop",
  reason: "working",
  createdAt: "",
  lastActiveAt: "",
  ...over,
});
const started = (id: string, over = {}) => ({
  threadId: id,
  environmentId: "env",
  computerName: "Cloud",
  title: `Chat ${id}`,
  reason: "working" as const,
  ...over,
});

describe("what a bot is told of a chat it gets", () => {
  it("what was asked, how far it is, what it waits for, who works for it, where it lies", () => {
    expect(
      pickupNote(
        chat({
          goal: "A new menu\nfor the site",
          started: [
            started("b"),
            started("c", { environmentId: "mac", computerName: "Laptop", reason: "allow" }),
          ],
          state: {
            folder: "/home/ann/wt/menu",
            branch: "menu",
            lastWords: "Photos are being made.",
            pullRequests: ["#7 Menu (open)"],
          },
        }),
      ),
    ).toBe(`Asked for: A new menu for the site
Its last words: Photos are being made.
Waits for: the chats it has started
Where the work is: folder /home/ann/wt/menu, branch menu, on Cloud
Pull requests: #7 Menu (open)
Chats it has started and leads itself:
- Chat b (working)
- Chat c (needs the person's permission, on Laptop)`);
  });

  it("says less when less is known", () => {
    expect(pickupNote(chat({ reason: "asks", question: "Which address?" }))).toBe(
      "Waits for: an answer: Which address?\nWhere the work is: on Cloud",
    );
  });

  it("never outgrows what the service keeps, and keeps the end of the last words", () => {
    const long = pickupNote(
      chat({
        goal: "g".repeat(5_000),
        started: Array.from({ length: 60 }, (_, at) => started(`${at} ${"t".repeat(300)}`)),
        state: { folder: "/f", lastWords: `${"w ".repeat(3_000)}so it is ready` },
      }),
    );
    expect(long.length).toBeLessThanOrEqual(2_900);
    expect(long).toContain("so it is ready");
    expect(long).toContain("- and 48 more");
  });
});
