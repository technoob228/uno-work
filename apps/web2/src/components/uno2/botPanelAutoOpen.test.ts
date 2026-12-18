import { describe, expect, it } from "vitest";

import type { BotMessage } from "../../uno2/types";
import {
  collectNewPanelActions,
  hasNewWorkspaceChange,
  type LastSeenSeqByBot,
} from "./botPanelAutoOpen";

const msg = (seq: number, panel_action?: BotMessage["panel_action"]) => ({
  seq,
  ...(panel_action ? { panel_action } : {}),
});

const OPEN_PLAN = { action: "open", doc_id: "doc_launch_plan", title: "Launch Plan.md" } as const;
const OPEN_SITE = { action: "open", url: "https://shop.uno4.me", title: "Shop" } as const;

describe("collectNewPanelActions", () => {
  it("never opens anything from the history a bot loads with", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    expect(collectNewPanelActions(lastSeen, "cooper", [msg(1), msg(2, OPEN_PLAN)])).toEqual([]);
    expect(lastSeen.get("cooper")).toBe(2);
    // The same history again (a refetch) — still nothing.
    expect(collectNewPanelActions(lastSeen, "cooper", [msg(1), msg(2, OPEN_PLAN)])).toEqual([]);
  });

  it("an empty history hydrates to 0, then the first reply opens", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    expect(collectNewPanelActions(lastSeen, "seersite", [])).toEqual([]);
    expect(lastSeen.get("seersite")).toBe(0);
    expect(collectNewPanelActions(lastSeen, "seersite", [msg(1), msg(2, OPEN_SITE)])).toEqual([
      OPEN_SITE,
    ]);
  });

  it("opens a doc or an address from a reply that arrives now, once", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    collectNewPanelActions(lastSeen, "cooper", [msg(1), msg(2)]);
    const next = [msg(1), msg(2), msg(3), msg(4, OPEN_PLAN)];
    expect(collectNewPanelActions(lastSeen, "cooper", next)).toEqual([OPEN_PLAN]);
    expect(collectNewPanelActions(lastSeen, "cooper", next)).toEqual([]);
    expect(collectNewPanelActions(lastSeen, "cooper", [...next, msg(5, OPEN_SITE)])).toEqual([
      OPEN_SITE,
    ]);
  });

  it("switching bots opens nothing: each bot's first stream is its history", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    collectNewPanelActions(lastSeen, "cooper", [msg(1)]);
    expect(collectNewPanelActions(lastSeen, "uno", [msg(7, OPEN_SITE)])).toEqual([]);
    // Back to Cooper with nothing new — still nothing.
    expect(collectNewPanelActions(lastSeen, "cooper", [msg(1)])).toEqual([]);
  });

  it("ignores panel actions that point nowhere", () => {
    const lastSeen: LastSeenSeqByBot = new Map([["cooper", 1]]);
    expect(
      collectNewPanelActions(lastSeen, "cooper", [msg(2, { action: "open", title: "Nothing" })]),
    ).toEqual([]);
  });
});

describe("hasNewWorkspaceChange", () => {
  const CHANGE = {
    kind: "workspace_change",
    id: "wc1",
    summary: "Sidebar tinted",
    version: 4,
    changes: ["Sidebar: tinted"],
  } as const;
  const withBlocks = (seq: number, blocks?: BotMessage["blocks"]) => ({
    seq,
    ...(blocks ? { blocks } : {}),
  });

  it("ignores a change already in the history a bot loads with", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    expect(hasNewWorkspaceChange(lastSeen, "cooper", [withBlocks(1, [CHANGE])])).toBe(false);
    expect(hasNewWorkspaceChange(lastSeen, "cooper", [withBlocks(1, [CHANGE])])).toBe(false);
  });

  it("reports a change in a reply that arrives now, once", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    hasNewWorkspaceChange(lastSeen, "cooper", [withBlocks(1)]);
    const next = [withBlocks(1), withBlocks(2, [CHANGE])];
    expect(hasNewWorkspaceChange(lastSeen, "cooper", next)).toBe(true);
    expect(hasNewWorkspaceChange(lastSeen, "cooper", next)).toBe(false);
    expect(hasNewWorkspaceChange(lastSeen, "cooper", [...next, withBlocks(3)])).toBe(false);
  });
});
