/**
 * The connections Work 2.0 makes only to sign an AI plan in at the personal
 * cloud session (`useCloudSession.ts`). They are never computers of the
 * person: every 2.0 list leaves them out. Kept across reloads so one left
 * over mid sign-in is still hidden, and dropped the next time Connect opens.
 *
 * @module uno2/cloudSessionSignIns
 */
import { create } from "zustand";
import { ownStorage } from "./ownStorage";

const STORAGE_KEY = "uno2.cloudSessionSignIns";

function readStoredIds(): readonly string[] {
  try {
    const raw = ownStorage()?.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function writeStoredIds(ids: readonly string[]) {
  try {
    ownStorage()?.setItem(STORAGE_KEY, JSON.stringify(ids));
  } catch {
    // Private mode: the ids live for this tab only.
  }
}

interface CloudSessionSignInsState {
  readonly ids: readonly string[];
  readonly add: (id: string) => void;
  readonly remove: (id: string) => void;
}

/** Connections made only to sign a plan in — kept out of every 2.0 list. */
export const useCloudSessionSignInsStore = create<CloudSessionSignInsState>((set, get) => ({
  ids: readStoredIds(),
  add: (id) => {
    if (get().ids.includes(id)) return;
    const ids = [...get().ids, id];
    writeStoredIds(ids);
    set({ ids });
  },
  remove: (id) => {
    const ids = get().ids.filter((item) => item !== id);
    writeStoredIds(ids);
    set({ ids });
  },
}));

export function useHiddenCloudSessionEnvironmentIds(): readonly string[] {
  return useCloudSessionSignInsStore((state) => state.ids);
}
