/**
 * The bell's list: open or not (one list, whichever bell, row or "N more"
 * opened it) and when it was last looked at — the quiet dot is about news
 * since then, not about every unread line of the last weeks.
 */
import { create } from "zustand";

import { ownStorage } from "../uno2/ownStorage";

const SEEN_KEY = "uno-work:inbox-seen-at";

function readSeenAt(): number {
  try {
    const at = Number(ownStorage()?.getItem(SEEN_KEY));
    return Number.isFinite(at) ? at : 0;
  } catch {
    return 0;
  }
}

interface InboxBellState {
  readonly open: boolean;
  readonly seenAtMs: number;
  readonly setOpen: (open: boolean) => void;
}

export const useInboxBellStore = create<InboxBellState>((set) => ({
  open: false,
  seenAtMs: readSeenAt(),
  // Seen both when it opens and when it closes: news can arrive in between.
  setOpen: (open) => {
    const seenAtMs = Date.now();
    try {
      ownStorage()?.setItem(SEEN_KEY, String(seenAtMs));
    } catch {
      // Private window: the dot comes back after a reload, nothing else.
    }
    set({ open, seenAtMs });
  },
}));
