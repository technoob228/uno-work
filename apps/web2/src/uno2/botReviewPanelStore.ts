/**
 * Right-panel state of Tasks: the list of all bots' tasks or one task's page
 * (and, behind the `proactivity` flag, the Ready shelf).
 *
 * Opening Tasks or Deliverables overlays the right panel without closing or
 * resetting any artifact/doc/file tab underneath, so one click ("← Back")
 * returns cleanly to what the person was working on.
 *
 * @module uno2/botReviewPanelStore
 */
import { create } from "zustand";

export type BotReviewPanelTab = "review" | "deliverables";

export type BotReviewScope = "bot" | "all";

export interface TaskLocation {
  readonly botId: string;
  readonly taskId: string;
}

/** The bot's talks with others, in the place of its tasks. */
export interface TalksLocation {
  readonly botId: string;
  /** null: the list. */
  readonly talkId: string | null;
  /** The message that brought the person here. */
  readonly seq: number | null;
}

interface BotReviewPanelState {
  readonly open: boolean;
  /** The task whose page is shown; null shows the list. */
  readonly task: TaskLocation | null;
  readonly tab: BotReviewPanelTab;
  /** Whether Tasks/Results shows the current bot or all 2-5 bots together. */
  readonly scope: BotReviewScope;
  readonly talks: TalksLocation | null;
  readonly showTalks: (talks: TalksLocation | null) => void;
  readonly setScope: (scope: BotReviewScope) => void;
  /** True when clicking the pill opened a previously-closed right panel. */
  readonly openedPaneWithReview: boolean;
  /** `keepTalks`: the panel itself says that it is on screen, nobody asked for the tasks. */
  readonly openReview: (options?: {
    readonly openedPane?: boolean;
    readonly keepTalks?: boolean;
    readonly scope?: BotReviewScope;
  }) => void;
  readonly openTask: (task: TaskLocation, options?: { readonly openedPane?: boolean }) => void;
  /** Move between the list and a task inside the open panel. */
  readonly showTask: (task: TaskLocation | null) => void;
  readonly openDeliverables: (options?: {
    readonly openedPane?: boolean;
    readonly scope?: BotReviewScope;
  }) => void;
  readonly setTab: (tab: BotReviewPanelTab) => void;
  readonly closeReview: () => void;
  readonly reset: () => void;
}

export const useBotReviewPanelStore = create<BotReviewPanelState>((set) => ({
  open: false,
  task: null,
  tab: "review",
  scope: "bot",
  talks: null,
  showTalks: (talks) => set({ talks, task: null }),
  setScope: (scope) => set({ scope }),
  openedPaneWithReview: false,
  openReview: (options) =>
    set((state) => ({
      open: true,
      task: null,
      talks: options?.keepTalks ? state.talks : null,
      tab: "review",
      scope: options?.scope ?? state.scope,
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  openTask: (task, options) =>
    set((state) => ({
      open: true,
      task,
      talks: null,
      tab: "review",
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  showTask: (task) => set({ task, talks: null }),
  openDeliverables: (options) =>
    set((state) => ({
      open: true,
      talks: null,
      tab: "deliverables",
      scope: options?.scope ?? state.scope,
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  setTab: (tab) => set({ tab, task: null, talks: null }),
  closeReview: () => set({ open: false, task: null, talks: null, openedPaneWithReview: false }),
  reset: () =>
    set({
      open: false,
      task: null,
      talks: null,
      tab: "review",
      scope: "bot",
      openedPaneWithReview: false,
    }),
}));
