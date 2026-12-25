/**
 * What a bot's right panel shows, per bot:
 * - Tasks or one of the tabs beside it, and the task open in Tasks
 * - which task an open report or document belongs to
 * - whether the person writes in the panel right now, so that what the bot
 *   shows on its own waits as a notice instead of taking the screen
 * - what was pressed in Needs you and is on its way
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
  /** Needs answered in the sample data, where no service takes the answer. */
  readonly resolvedNeedsYouIds: Readonly<Record<string, boolean>>;
  /** Buttons of Needs you that were pressed, by need: on the way, or taken by the bot. */
  readonly pressedNeeds: Readonly<Record<string, "sending" | "sent">>;
  readonly setView: (botId: string, view: BotPanelView) => void;
  readonly setSelectedTask: (botId: string, task: TaskLocation | null) => void;
  readonly linkTabToTask: (tabId: string, link: TabTaskLink) => void;
  readonly setTypingInPanel: (botId: string, typing: boolean) => void;
  readonly setPendingNotice: (botId: string, notice: PendingAgentTabNotice | null) => void;
  readonly setActiveTaskTitle: (botId: string, title: string) => void;
  readonly markNeedsYouResolved: (key: string, resolved: boolean) => void;
  /** False when that need already has a press on its way: a double click sends once. */
  readonly pressNeed: (key: string) => boolean;
  readonly settleNeed: (key: string, taken: boolean) => void;
  readonly reset: () => void;
}

export const useBotWorkPanelStore = create<BotWorkPanelStoreState>((set, get) => ({
  viewByBot: {},
  selectedTaskByBot: {},
  tabTaskLinkById: {},
  typingInPanelByBot: {},
  pendingNoticeByBot: {},
  activeTaskTitleByBot: {},
  resolvedNeedsYouIds: {},
  pressedNeeds: {},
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
  pressNeed: (key) => {
    if (get().pressedNeeds[key]) return false;
    set((state) => ({ pressedNeeds: { ...state.pressedNeeds, [key]: "sending" } }));
    return true;
  },
  settleNeed: (key, taken) =>
    set((state) => {
      const { [key]: _before, ...others } = state.pressedNeeds;
      return { pressedNeeds: taken ? { ...others, [key]: "sent" } : others };
    }),
  reset: () =>
    set({
      viewByBot: {},
      selectedTaskByBot: {},
      tabTaskLinkById: {},
      typingInPanelByBot: {},
      pendingNoticeByBot: {},
      activeTaskTitleByBot: {},
      resolvedNeedsYouIds: {},
      pressedNeeds: {},
    }),
}));
