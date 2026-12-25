/**
 * When a bot's reply asks to show something on the right (`panel_action`),
 * the panel opens — but only for messages that arrive while the person is in
 * the conversation (BOT_WORKSPACE_CANVAS_SPEC §3). Loading the history, or
 * switching to a bot, never opens anything: the first stream seen for a bot
 * only records how far it goes.
 *
 * @module components/uno2/botPanelAutoOpen
 */
import { useEffect, useEffectEvent, useRef } from "react";

import type { BotMessage, BotPanelAction } from "../../uno2/types";

/** The newest message seen per bot; a bot not in the map has not loaded yet. */
export type LastSeenSeqByBot = Map<string, number>;

function maxSeq(messages: readonly Pick<BotMessage, "seq">[]): number {
  let max = 0;
  for (const message of messages) if (message.seq > max) max = message.seq;
  return max;
}

/** Something the panel can show: a bot doc, an address, a task or a task report. */
export function isOpenablePanelAction(
  action: BotPanelAction | undefined,
): action is BotPanelAction &
  ({ readonly doc_id: string } | { readonly url: string } | { readonly task_id: string }) {
  return action?.action === "open" && Boolean(action.doc_id || action.url || action.task_id);
}

export type AgentPanelDecision = "already_open" | "focus" | "notify";

/**
 * Decides how to handle a newly arrived agent `panel_action`:
 * - `"already_open"`: that exact doc/tab/task is already visible in front of the person (refresh quietly, no banner).
 * - `"focus"`: the panel is closed or idle on the Tasks list and nothing is being edited: open and focus it.
 * - `"notify"`: the person is typing, editing, or reading another tab or a task: open quietly in the background and offer it.
 */
export function decideAgentPanelAction(state: {
  readonly panelOpen: boolean;
  readonly activeView: "tasks" | "tab";
  readonly activeTabId: string | null;
  readonly activeTaskId: string | null;
  readonly incomingTabId: string | null;
  readonly incomingTaskId: string | null;
  readonly userTypingInPanel: boolean;
  readonly hasDirtyActiveEditor: boolean;
}): AgentPanelDecision {
  if (
    state.panelOpen &&
    state.activeView === "tab" &&
    state.incomingTabId !== null &&
    state.activeTabId === state.incomingTabId
  ) {
    return "already_open";
  }
  if (
    state.panelOpen &&
    state.activeView === "tasks" &&
    state.incomingTaskId !== null &&
    state.incomingTabId === null &&
    state.activeTaskId === state.incomingTaskId
  ) {
    return "already_open";
  }
  // A task's page is read like a tab is.
  if (state.panelOpen && state.activeView === "tasks" && state.activeTaskId !== null) {
    return "notify";
  }
  return shouldAutoFocusAgentTab({
    panelOpen: state.panelOpen,
    activeView: state.activeView,
    userTypingInPanel: state.userTypingInPanel,
    hasDirtyActiveEditor: state.hasDirtyActiveEditor,
  })
    ? "focus"
    : "notify";
}

/**
 * Decides whether a newly arrived agent `panel_action` may take focus right now,
 * or should open quietly in the background with a calm banner instead.
 * Never steals focus when the person is typing/editing in the panel or reading
 * another artifact/report tab.
 */
export function shouldAutoFocusAgentTab(state: {
  readonly panelOpen: boolean;
  readonly activeView: "tasks" | "tab";
  readonly userTypingInPanel: boolean;
  readonly hasDirtyActiveEditor: boolean;
}): boolean {
  if (state.userTypingInPanel || state.hasDirtyActiveEditor) return false;
  if (state.panelOpen && state.activeView === "tab") return false;
  return true;
}

/**
 * The panel actions of messages newer than the last seen for `botId`, and the
 * new mark. The first call for a bot (its history) returns none.
 */
export function collectNewPanelActions(
  lastSeen: LastSeenSeqByBot,
  botId: string,
  messages: readonly Pick<BotMessage, "seq" | "panel_action">[],
): readonly BotPanelAction[] {
  const newest = maxSeq(messages);
  const previous = lastSeen.get(botId);
  if (previous === undefined) {
    lastSeen.set(botId, newest);
    return [];
  }
  if (newest <= previous) return [];
  lastSeen.set(botId, newest);
  return messages
    .filter((message) => message.seq > previous)
    .toSorted((a, b) => a.seq - b.seq)
    .flatMap((message) =>
      isOpenablePanelAction(message.panel_action) ? [message.panel_action] : [],
    );
}

/**
 * Calls `onAction` for each panel action of a newly arrived message of
 * `botId`. `messages` must be the loaded stream (undefined while loading: a
 * stream not loaded yet is not "empty history").
 */
export function useBotPanelAutoOpen(input: {
  readonly botId: string | null;
  readonly messages: readonly BotMessage[] | undefined;
  readonly onAction: (botId: string, action: BotPanelAction) => void;
}): void {
  const lastSeenRef = useRef<LastSeenSeqByBot>(new Map());
  const onAction = useEffectEvent(input.onAction);
  const { botId, messages } = input;
  useEffect(() => {
    if (!botId || messages === undefined) return;
    for (const action of collectNewPanelActions(lastSeenRef.current, botId, messages)) {
      onAction(botId, action);
    }
  }, [botId, messages]);
}

// ── Workspace changes ────────────────────────────────────────────────────────

/**
 * True when a message newer than the last seen for `botId` carries a
 * `workspace_change` block (the bot just changed the sidebar, Home or look).
 * Advances the mark; the first call for a bot (its history) is always false.
 */
export function hasNewWorkspaceChange(
  lastSeen: LastSeenSeqByBot,
  botId: string,
  messages: readonly Pick<BotMessage, "seq" | "blocks">[],
): boolean {
  const newest = maxSeq(messages);
  const previous = lastSeen.get(botId);
  if (previous === undefined) {
    lastSeen.set(botId, newest);
    return false;
  }
  if (newest <= previous) return false;
  lastSeen.set(botId, newest);
  return messages.some(
    (message) =>
      message.seq > previous &&
      (message.blocks ?? []).some((block) => block.kind === "workspace_change"),
  );
}

/**
 * Calls `onWorkspaceChange` when a newly arrived message of `botId` changed
 * the workspace UI — so the sidebar, Home and look morph live.
 */
export function useBotWorkspaceChangeSync(input: {
  readonly botId: string | null;
  readonly messages: readonly BotMessage[] | undefined;
  readonly onWorkspaceChange: () => void;
}): void {
  const lastSeenRef = useRef<LastSeenSeqByBot>(new Map());
  const onWorkspaceChange = useEffectEvent(input.onWorkspaceChange);
  const { botId, messages } = input;
  useEffect(() => {
    if (!botId || messages === undefined) return;
    if (hasNewWorkspaceChange(lastSeenRef.current, botId, messages)) onWorkspaceChange();
  }, [botId, messages]);
}
