/**
 * How the chat list looks on this device — filters, folds, the order of the
 * status sections. The sidebar reads these from `localStorage`, which belongs
 * to one page address: the desktop app serves itself from a local port, and
 * when an update comes back on another port the storage is empty. Each value is
 * therefore mirrored into client settings (a file on the desktop), and put
 * back from there on start.
 */
export const VIEW_STATE_KEYS = [
  "uno-work:sidebar:project-filter",
  "uno-work:sidebar:computer-filter",
  "uno-work:sidebar:project-scope",
  "uno-work:sidebar:folded-projects",
  "uno-work:sidebar:uno-folded",
  "uno-work:sidebar:status-order",
  "uno-work:sidebar:settled-expanded",
  "uno-work:sidebar:snoozed-expanded",
  "uno-work:sidebar:agents-expanded",
  "uno-work:sidebar:inline-agent-threads",
  "uno-work:sidebar:inline-subagents",
] as const;

/** A value the person cleared (the key is absent from storage). */
const CLEARED = "null";

type ViewStorage = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function isViewStateKey(key: string): boolean {
  return (VIEW_STATE_KEYS as ReadonlyArray<string>).includes(key);
}

export function readViewValue(storage: ViewStorage, key: string): string {
  return storage.getItem(key) ?? CLEARED;
}

/**
 * Brings storage and the saved copy together. The saved copy wins; a value only
 * storage has (saved by a version before the copy existed, or a key added since)
 * is adopted. Keys in `fresh` were changed before the copy was loaded: the
 * person's latest choice wins over it.
 */
export function reconcileViewState(
  saved: Readonly<Record<string, string>>,
  storage: ViewStorage,
  fresh: ReadonlySet<string> = new Set(),
): { next: Record<string, string>; changed: boolean; restored: string[] } {
  const next: Record<string, string> = { ...saved };
  const restored: string[] = [];
  let changed = false;
  for (const key of VIEW_STATE_KEYS) {
    const current = storage.getItem(key);
    const kept = saved[key];
    if (fresh.has(key) || kept === undefined) {
      if (!fresh.has(key) && current === null) continue;
      const value = current ?? CLEARED;
      if (value !== kept) {
        next[key] = value;
        changed = true;
      }
      continue;
    }
    if (kept === (current ?? CLEARED)) continue;
    try {
      if (kept === CLEARED) storage.removeItem(key);
      else storage.setItem(key, kept);
    } catch {
      // Storage is full: this filter stays as it is, the other settings load.
      continue;
    }
    restored.push(key);
  }
  return { next, changed, restored };
}
