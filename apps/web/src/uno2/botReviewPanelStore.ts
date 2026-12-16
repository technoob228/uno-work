/**
 * Calm Focus ("Разгон") ↔ Review ("Приёмка") right-panel toggle state.
 *
 * Opening Review overlays the right panel with the Cross-Bot Shared Board
 * without closing or resetting any artifact/doc/file tab underneath, so one
 * click ("← Разгон") returns cleanly to what the person was working on.
 *
 * @module uno2/botReviewPanelStore
 */
import { create } from "zustand";

interface BotReviewPanelState {
  readonly open: boolean;
  /** True when clicking the pill opened a previously-closed right panel. */
  readonly openedPaneWithReview: boolean;
  readonly openReview: (options?: { readonly openedPane?: boolean }) => void;
  readonly closeReview: () => void;
  readonly reset: () => void;
}

export const useBotReviewPanelStore = create<BotReviewPanelState>((set) => ({
  open: false,
  openedPaneWithReview: false,
  openReview: (options) =>
    set((state) => ({
      open: true,
      openedPaneWithReview: options?.openedPane ?? state.openedPaneWithReview,
    })),
  closeReview: () => set({ open: false, openedPaneWithReview: false }),
  reset: () => set({ open: false, openedPaneWithReview: false }),
}));
