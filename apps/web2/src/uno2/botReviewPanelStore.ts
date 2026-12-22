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

export interface TaskLocation {
  readonly botId: string;
  readonly taskId: string;
}

interface BotReviewPanelState {
  readonly open: boolean;
  /** The task whose page is shown; null shows the list. */
  readonly task: TaskLocation | null;
  readonly tab: BotReviewPanelTab;
  /** True when clicking the pill opened a previously-closed right panel. */
  readonly openedPaneWithReview: boolean;
  readonly openReview: (options?: { readonly openedPane?: boolean }) => void;
  readonly openTask: (task: TaskLocation, options?: { readonly openedPane?: boolean }) => void;
  /** Move between the list and a task inside the open panel. */
  readonly showTask: (task: TaskLocation | null) => void;
  readonly openDeliverables: (options?: { readonly openedPane?: boolean }) => void;
  readonly setTab: (tab: BotReviewPanelTab) => void;
  readonly closeReview: () => void;
  readonly reset: () => void;
}

export const useBotReviewPanelStore = create<BotReviewPanelState>((set) => ({
  open: false,
  task: null,
  tab: "review",
  openedPaneWithReview: false,
  openReview: (options) =>
    set((state) => ({
      open: true,
      task: null,
      tab: "review",
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  openTask: (task, options) =>
    set((state) => ({
      open: true,
      task,
      tab: "review",
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  showTask: (task) => set({ task }),
  openDeliverables: (options) =>
    set((state) => ({
      open: true,
      tab: "deliverables",
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  setTab: (tab) => set({ tab, task: null }),
  closeReview: () => set({ open: false, task: null, openedPaneWithReview: false }),
  reset: () => set({ open: false, task: null, tab: "review", openedPaneWithReview: false }),
}));
