import { describe, expect, it } from "vitest";

import {
  askPlace,
  asksFromElsewhere,
  asksOfChildren,
  parsePersonAsks,
  type PersonAsk,
} from "./personAsks.logic";

const NOW = Date.parse("2026-01-10T12:00:00Z");

const raw = (over: Record<string, unknown> = {}) => ({
  id: "ask-1",
  kind: "approval",
  title: "Publish the site",
  detail: "landing.example",
  status: "pending",
  computer: { id: 7, name: "Cloud 1", kind: "cloud" },
  thread: { id: "child", title: "Landing page" },
  parent: { computer_id: null, thread_id: "parent" },
  open_url: "https://work.example/env/child",
  console_url: "https://console.example/asks/ask-1",
  created_at: "2026-01-10T11:50:00Z",
  expires_at: "2026-01-11T11:50:00Z",
  decided_at: null,
  decided_by: null,
  ...over,
});
const one = (over: Record<string, unknown> = {}): PersonAsk =>
  parsePersonAsks({ asks: [raw(over)] })[0]!;

describe("parsePersonAsks", () => {
  it("reads a request of another computer", () => {
    expect(one()).toEqual({
      id: "ask-1",
      kind: "approval",
      title: "Publish the site",
      detail: "landing.example",
      computerName: "Cloud 1",
      threadId: "child",
      threadTitle: "Landing page",
      parentThreadId: "parent",
      openUrl: "https://work.example/env/child",
      consoleUrl: "https://console.example/asks/ask-1",
      createdAt: "2026-01-10T11:50:00Z",
      expiresAt: "2026-01-11T11:50:00Z",
    });
    expect(askPlace(one())).toBe("Landing page · Cloud 1");
  });

  it("leaves out what is answered, unknown or malformed", () => {
    expect(
      parsePersonAsks({
        asks: [
          raw({ status: "allowed" }),
          raw({ kind: "poll" }),
          raw({ thread: {} }),
          raw({ title: " " }),
          null,
          "x",
        ],
      }),
    ).toEqual([]);
    expect(parsePersonAsks(null)).toEqual([]);
    expect(parsePersonAsks({ error: "PERSON_ASKS_DISABLED" })).toEqual([]);
  });

  it("a laptop's chat has no address", () => {
    expect(one({ open_url: null, parent: null })).toMatchObject({
      openUrl: null,
      parentThreadId: null,
    });
  });
});

describe("asksFromElsewhere", () => {
  const nothing = {
    connectedThreadIds: new Set<string>(),
    waitingThreadIds: new Set<string>(),
  };

  it("shows a request of a computer this window isn't connected to", () => {
    expect(asksFromElsewhere([one()], nothing, NOW)).toHaveLength(1);
  });

  it("never lists twice: the chat's own computer speaks for it", () => {
    expect(
      asksFromElsewhere([one()], { ...nothing, connectedThreadIds: new Set(["child"]) }, NOW),
    ).toEqual([]);
    expect(
      asksFromElsewhere([one()], { ...nothing, waitingThreadIds: new Set(["child"]) }, NOW),
    ).toEqual([]);
  });

  it("an expired one goes by itself", () => {
    expect(asksFromElsewhere([one()], nothing, Date.parse("2026-01-11T12:00:00Z"))).toEqual([]);
  });
});

describe("asksOfChildren", () => {
  it("only what this chat started, not its own", () => {
    const asks = [
      one(),
      one({ id: "ask-2", parent: { computer_id: 7, thread_id: "another" } }),
      one({ id: "ask-3", parent: { computer_id: 7, thread_id: "child" } }),
    ];
    expect(asksOfChildren(asks, "parent", NOW).map((ask) => ask.id)).toEqual(["ask-1"]);
    expect(asksOfChildren(asks, "child", NOW)).toEqual([]);
  });
});
