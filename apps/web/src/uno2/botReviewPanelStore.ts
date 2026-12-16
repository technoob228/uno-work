/**
 * Calm Focus ("Разгон") ↔ Review ("Приёмка") / Deliverables ("Готовое")
 * right-panel toggle state.
 *
 * Opening Review or Deliverables overlays the right panel without closing or
 * resetting any artifact/doc/file tab underneath, so one click ("← Разгон")
 * returns cleanly to what the person was working on.
 *
 * @module uno2/botReviewPanelStore
 */
import { create } from "zustand";

export type BotReviewPanelTab = "review" | "deliverables";

interface BotReviewPanelState {
  readonly open: boolean;
  readonly tab: BotReviewPanelTab;
  /** True when clicking the pill opened a previously-closed right panel. */
  readonly openedPaneWithReview: boolean;
  readonly openReview: (options?: { readonly openedPane?: boolean }) => void;
  readonly openDeliverables: (options?: { readonly openedPane?: boolean }) => void;
  readonly setTab: (tab: BotReviewPanelTab) => void;
  readonly closeReview: () => void;
  readonly reset: () => void;
}

export const useBotReviewPanelStore = create<BotReviewPanelState>((set) => ({
  open: false,
  tab: "review",
  openedPaneWithReview: false,
  openReview: (options) =>
    set((state) => ({
      open: true,
      tab: "review",
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  openDeliverables: (options) =>
    set((state) => ({
      open: true,
      tab: "deliverables",
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  setTab: (tab) => set({ tab }),
  closeReview: () => set({ open: false, openedPaneWithReview: false }),
  reset: () => set({ open: false, tab: "review", openedPaneWithReview: false }),
}));
