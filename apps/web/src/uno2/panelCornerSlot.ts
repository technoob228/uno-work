/**
 * Work 2.0 right-corner header slot: when the right panel is open beside a
 * bot conversation, `PreviewPane` exposes its top-right corner container here
 * so `FluidBotView` portals its `[ ⋯ ] [ PanelToggle ]` pair into the exact
 * same window-corner coordinates (`h-12`, `pr-4 sm:pr-5`). Classic Work never
 * mounts or claims this slot.
 *
 * @module uno2/panelCornerSlot
 */
import { create } from "zustand";

interface PanelCornerSlotState {
  readonly node: HTMLDivElement | null;
  readonly claimed: boolean;
  readonly setNode: (node: HTMLDivElement | null) => void;
  readonly setClaimed: (claimed: boolean) => void;
}

export const usePanelCornerSlotStore = create<PanelCornerSlotState>((set) => ({
  node: null,
  claimed: false,
  setNode: (node) => set({ node }),
  setClaimed: (claimed) => set({ claimed }),
}));
