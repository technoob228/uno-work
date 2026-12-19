/**
 * Ephemeral store for Side Reply entries shown at the bottom of a chat feed
 * while the main agent turn is running (2.0).
 *
 * Pure read-only overlay: never mutates orchestration events. Entries for a
 * thread can be dismissed individually or cleared once the user moves on.
 *
 * @module lib/sideReplyStore
 */
import { create } from "zustand";

import type { SideReplyAction, SideReplyFactsSummary, SideReplyResponse } from "./sideReplyApi";
import { randomUUID } from "./utils";

export type { SideReplyAction, SideReplyFactsSummary, SideReplyResponse };

export interface SideReplyEntry {
  readonly id: string;
  readonly userText: string;
  readonly createdAt: string;
  readonly status: "pending" | "resolved";
  readonly action?: SideReplyAction;
  readonly reply?: string;
  readonly badge?: string;
  readonly needsMainWork?: boolean;
  readonly factsSummary?: SideReplyFactsSummary;
  readonly passedToMainWork?: boolean;
}

interface SideReplyStoreState {
  readonly entriesByThreadKey: Readonly<Record<string, ReadonlyArray<SideReplyEntry>>>;
  addPending: (threadKey: string, userText: string) => SideReplyEntry;
  resolveEntry: (threadKey: string, id: string, response: SideReplyResponse) => void;
  markPassedToMainWork: (threadKey: string, id: string) => void;
  removeEntry: (threadKey: string, id: string) => void;
  clearThread: (threadKey: string) => void;
}

const EMPTY_ENTRIES: ReadonlyArray<SideReplyEntry> = [];
const MAX_ENTRIES_PER_THREAD = 12;

function withEntries(
  map: Readonly<Record<string, ReadonlyArray<SideReplyEntry>>>,
  threadKey: string,
  entries: ReadonlyArray<SideReplyEntry>,
): Readonly<Record<string, ReadonlyArray<SideReplyEntry>>> {
  const next = { ...map };
  if (entries.length === 0) delete next[threadKey];
  else next[threadKey] = entries.slice(-MAX_ENTRIES_PER_THREAD);
  return next;
}

export const useSideReplyStore = create<SideReplyStoreState>((set) => ({
  entriesByThreadKey: {},
  addPending: (threadKey, userText) => {
    const entry: SideReplyEntry = {
      id: randomUUID(),
      userText,
      createdAt: new Date().toISOString(),
      status: "pending",
    };
    set((state) => ({
      entriesByThreadKey: withEntries(state.entriesByThreadKey, threadKey, [
        ...(state.entriesByThreadKey[threadKey] ?? EMPTY_ENTRIES),
        entry,
      ]),
    }));
    return entry;
  },
  resolveEntry: (threadKey, id, response) => {
    set((state) => {
      const existing = state.entriesByThreadKey[threadKey];
      if (!existing) return state;
      return {
        entriesByThreadKey: withEntries(
          state.entriesByThreadKey,
          threadKey,
          existing.map((entry) =>
            entry.id === id
              ? {
                  ...entry,
                  status: "resolved" as const,
                  action: response.action,
                  reply: response.reply,
                  badge: response.badge,
                  needsMainWork: response.needsMainWork,
                  factsSummary: response.factsSummary,
                }
              : entry,
          ),
        ),
      };
    });
  },
  markPassedToMainWork: (threadKey, id) => {
    set((state) => {
      const existing = state.entriesByThreadKey[threadKey];
      if (!existing) return state;
      return {
        entriesByThreadKey: withEntries(
          state.entriesByThreadKey,
          threadKey,
          existing.map((entry) =>
            entry.id === id ? { ...entry, passedToMainWork: true } : entry,
          ),
        ),
      };
    });
  },
  removeEntry: (threadKey, id) => {
    set((state) => {
      const existing = state.entriesByThreadKey[threadKey];
      if (!existing) return state;
      return {
        entriesByThreadKey: withEntries(
          state.entriesByThreadKey,
          threadKey,
          existing.filter((entry) => entry.id !== id),
        ),
      };
    });
  },
  clearThread: (threadKey) => {
    set((state) => {
      if (!state.entriesByThreadKey[threadKey]) return state;
      return {
        entriesByThreadKey: withEntries(state.entriesByThreadKey, threadKey, EMPTY_ENTRIES),
      };
    });
  },
}));

export function useSideReplyEntries(threadKey: string | null): ReadonlyArray<SideReplyEntry> {
  return useSideReplyStore((state) =>
    threadKey ? (state.entriesByThreadKey[threadKey] ?? EMPTY_ENTRIES) : EMPTY_ENTRIES,
  );
}

/**
 * Orchestrates one mid-turn Side Reply submission in the client:
 * - `answer` → displays reply with badge, does NOT enqueue;
 * - `enqueue` → displays confirmation with badge AND enqueues exact text;
 * - `stop` → displays stop badge AND triggers real interrupt;
 * - failure / unavailable → removes pending spinner and falls back to enqueue
 *   so the user's message is never dropped.
 */
export async function dispatchMidTurnSideReply(input: {
  readonly threadKey: string;
  readonly text: string;
  readonly request: (message: string) => Promise<SideReplyResponse>;
  readonly onEnqueue: (text: string) => void;
  readonly onStop: () => Promise<void> | void;
}): Promise<SideReplyResponse | null> {
  const store = useSideReplyStore.getState();
  const pending = store.addPending(input.threadKey, input.text);

  try {
    const response = await input.request(input.text);
    if (response.action === "enqueue") {
      // Always enqueue exact text when main work must see it.
      const toQueue = response.enqueueText?.trim() || input.text;
      input.onEnqueue(toQueue);
      if (response.fallback) {
        // Silent degradation to normal "Up next" when side model is unavailable.
        useSideReplyStore.getState().removeEntry(input.threadKey, pending.id);
        return response;
      }
      useSideReplyStore.getState().resolveEntry(input.threadKey, pending.id, response);
      return response;
    }

    if (response.action === "stop") {
      useSideReplyStore.getState().resolveEntry(input.threadKey, pending.id, response);
      await input.onStop();
      return response;
    }

    // action === "answer"
    useSideReplyStore.getState().resolveEntry(input.threadKey, pending.id, response);
    return response;
  } catch {
    useSideReplyStore.getState().removeEntry(input.threadKey, pending.id);
    input.onEnqueue(input.text);
    return null;
  }
}
