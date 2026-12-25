import { describe, expect, it } from "vitest";

import type { BotMessage } from "../../uno2/types";
import {
  collectNewPanelActions,
  decideAgentPanelAction,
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
    expect(collectNewPanelActions(lastSeen, "scout", [msg(1), msg(2, OPEN_PLAN)])).toEqual([]);
    expect(lastSeen.get("scout")).toBe(2);
    // The same history again (a refetch) — still nothing.
    expect(collectNewPanelActions(lastSeen, "scout", [msg(1), msg(2, OPEN_PLAN)])).toEqual([]);
  });

  it("an empty history hydrates to 0, then the first reply opens", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    expect(collectNewPanelActions(lastSeen, "juniper", [])).toEqual([]);
    expect(lastSeen.get("juniper")).toBe(0);
    expect(collectNewPanelActions(lastSeen, "juniper", [msg(1), msg(2, OPEN_SITE)])).toEqual([
      OPEN_SITE,
    ]);
  });

  it("opens a doc or an address from a reply that arrives now, once", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    collectNewPanelActions(lastSeen, "scout", [msg(1), msg(2)]);
    const next = [msg(1), msg(2), msg(3), msg(4, OPEN_PLAN)];
    expect(collectNewPanelActions(lastSeen, "scout", next)).toEqual([OPEN_PLAN]);
    expect(collectNewPanelActions(lastSeen, "scout", next)).toEqual([]);
    expect(collectNewPanelActions(lastSeen, "scout", [...next, msg(5, OPEN_SITE)])).toEqual([
      OPEN_SITE,
    ]);
  });

  it("switching bots opens nothing: each bot's first stream is its history", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    collectNewPanelActions(lastSeen, "scout", [msg(1)]);
    expect(collectNewPanelActions(lastSeen, "uno", [msg(7, OPEN_SITE)])).toEqual([]);
    // Back to Scout with nothing new — still nothing.
    expect(collectNewPanelActions(lastSeen, "scout", [msg(1)])).toEqual([]);
  });

  it("ignores panel actions that point nowhere", () => {
    const lastSeen: LastSeenSeqByBot = new Map([["scout", 1]]);
    expect(
      collectNewPanelActions(lastSeen, "scout", [msg(2, { action: "open", title: "Nothing" })]),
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
    expect(hasNewWorkspaceChange(lastSeen, "scout", [withBlocks(1, [CHANGE])])).toBe(false);
    expect(hasNewWorkspaceChange(lastSeen, "scout", [withBlocks(1, [CHANGE])])).toBe(false);
  });

  it("reports a change in a reply that arrives now, once", () => {
    const lastSeen: LastSeenSeqByBot = new Map();
    hasNewWorkspaceChange(lastSeen, "scout", [withBlocks(1)]);
    const next = [withBlocks(1), withBlocks(2, [CHANGE])];
    expect(hasNewWorkspaceChange(lastSeen, "scout", next)).toBe(true);
    expect(hasNewWorkspaceChange(lastSeen, "scout", next)).toBe(false);
    expect(hasNewWorkspaceChange(lastSeen, "scout", [...next, withBlocks(3)])).toBe(false);
  });
});

describe("what the bot opens by itself", () => {
  it("waits as a notice while the person reads a task", () => {
    expect(
      decideAgentPanelAction({
        panelOpen: true,
        activeView: "tasks",
        activeTabId: null,
        activeTaskId: "t1",
        incomingTabId: "botdoc:scout:doc_launch_plan",
        incomingTaskId: "t2",
        userTypingInPanel: false,
        hasDirtyActiveEditor: false,
      }),
    ).toBe("notify");
  });

  it("suppresses the notice when the incoming doc is already open in front of the person", () => {
    expect(
      decideAgentPanelAction({
        panelOpen: true,
        activeView: "tab",
        activeTabId: "botdoc:scout:doc_launch_plan",
        activeTaskId: null,
        incomingTabId: "botdoc:scout:doc_launch_plan",
        incomingTaskId: null,
        userTypingInPanel: true,
        hasDirtyActiveEditor: false,
      }),
    ).toBe("already_open");
  });

  it("notifies without stealing focus when a different doc arrives while reading another tab", () => {
    expect(
      decideAgentPanelAction({
        panelOpen: true,
        activeView: "tab",
        activeTabId: "botdoc:scout:doc_launch_plan",
        activeTaskId: null,
        incomingTabId: "botdoc:scout:doc_status_widget",
        incomingTaskId: null,
        userTypingInPanel: false,
        hasDirtyActiveEditor: false,
      }),
    ).toBe("notify");
  });

  it("auto-focuses when the person is idle on the Tasks list", () => {
    expect(
      decideAgentPanelAction({
        panelOpen: true,
        activeView: "tasks",
        activeTabId: null,
        activeTaskId: null,
        incomingTabId: "botdoc:scout:doc_launch_plan",
        incomingTaskId: null,
        userTypingInPanel: false,
        hasDirtyActiveEditor: false,
      }),
    ).toBe("focus");
  });
});
