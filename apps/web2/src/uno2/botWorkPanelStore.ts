/**
 * Per-bot right panel state for Variant B:
 * - Default view is always `"tasks"` (pinned first tab next to artifact/report tabs)
 * - Maps opened artifact/report tabs back to their originating `task_id`
 * - Tracks whether the person is actively typing/reading in the panel so bot
 *   `panel_action` opens quietly in the background without stealing focus
 * - Holds transient background-open notices (`Scout opened "Pricing report" [Open]`)
 * - Tracks resolved showcase approvals in demo mode
 *
 * @module uno2/botWorkPanelStore
 */
import { create } from "zustand";

import type { TaskLocation } from "./botReviewPanelStore";

export type BotPanelView = "tasks" | "tab";

export interface TabTaskLink {
  readonly taskId: string;
  readonly taskTitle: string;
  readonly kind: "report" | "deliverable";
}

export interface PendingAgentTabNotice {
  readonly id: string;
  readonly botId: string;
  readonly title: string;
  readonly kind: "task" | "report" | "doc" | "url";
  readonly tabId?: string;
  readonly taskId?: string;
}

export function taskReportTabId(botId: string, taskId: string): string {
  return `taskreport:${botId}:${taskId}`;
}

export function parseTaskReportTabId(
  id: string,
): { readonly botId: string; readonly taskId: string } | null {
  if (!id.startsWith("taskreport:")) return null;
  const rest = id.slice("taskreport:".length);
  const sep = rest.indexOf(":");
  if (sep <= 0) return null;
  return { botId: rest.slice(0, sep), taskId: rest.slice(sep + 1) };
}

interface BotWorkPanelStoreState {
  readonly viewByBot: Readonly<Record<string, BotPanelView>>;
  readonly selectedTaskByBot: Readonly<Record<string, TaskLocation | null>>;
  readonly tabTaskLinkById: Readonly<Record<string, TabTaskLink>>;
  readonly typingInPanelByBot: Readonly<Record<string, boolean>>;
  readonly pendingNoticeByBot: Readonly<Record<string, PendingAgentTabNotice | null>>;
  /** Title of the currently open task per bot (for composer context). */
  readonly activeTaskTitleByBot: Readonly<Record<string, string>>;
  /** Resolved `needs_you.id` keys for immediate optimistic UI feedback. */
  readonly resolvedNeedsYouIds: Readonly<Record<string, boolean>>;
  readonly setView: (botId: string, view: BotPanelView) => void;
  readonly setSelectedTask: (botId: string, task: TaskLocation | null) => void;
  readonly linkTabToTask: (tabId: string, link: TabTaskLink) => void;
  readonly setTypingInPanel: (botId: string, typing: boolean) => void;
  readonly setPendingNotice: (botId: string, notice: PendingAgentTabNotice | null) => void;
  readonly setActiveTaskTitle: (botId: string, title: string) => void;
  readonly markNeedsYouResolved: (key: string, resolved: boolean) => void;
  readonly reset: () => void;
}

export const useBotWorkPanelStore = create<BotWorkPanelStoreState>((set) => ({
  viewByBot: {},
  selectedTaskByBot: {},
  tabTaskLinkById: {},
  typingInPanelByBot: {},
  pendingNoticeByBot: {},
  activeTaskTitleByBot: {},
  resolvedNeedsYouIds: {},
  setView: (botId, view) =>
    set((state) => ({
      viewByBot: { ...state.viewByBot, [botId]: view },
    })),
  setSelectedTask: (botId, task) =>
    set((state) => ({
      selectedTaskByBot: { ...state.selectedTaskByBot, [botId]: task },
    })),
  linkTabToTask: (tabId, link) =>
    set((state) => ({
      tabTaskLinkById: { ...state.tabTaskLinkById, [tabId]: link },
    })),
  setTypingInPanel: (botId, typing) =>
    set((state) => ({
      typingInPanelByBot: { ...state.typingInPanelByBot, [botId]: typing },
    })),
  setPendingNotice: (botId, notice) =>
    set((state) => ({
      pendingNoticeByBot: { ...state.pendingNoticeByBot, [botId]: notice },
    })),
  setActiveTaskTitle: (botId, title) =>
    set((state) => ({
      activeTaskTitleByBot: { ...state.activeTaskTitleByBot, [botId]: title },
    })),
  markNeedsYouResolved: (key, resolved) =>
    set((state) => ({
      resolvedNeedsYouIds: { ...state.resolvedNeedsYouIds, [key]: resolved },
    })),
  reset: () =>
    set({
      viewByBot: {},
      selectedTaskByBot: {},
      tabTaskLinkById: {},
      typingInPanelByBot: {},
      pendingNoticeByBot: {},
      activeTaskTitleByBot: {},
      resolvedNeedsYouIds: {},
    }),
}));
