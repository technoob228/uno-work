/**
 * What the 2.0 screens keep in this browser: the last bot, drafts, messages
 * that wait, the layout, the Quick Bar's memory. They ask for it here and never
 * for `window.localStorage` (`ownStorage.test.ts` checks), because with
 * `?demo=1` the bots are made up: what is done to them lives in the memory of
 * the tab, and the person's own stays as it was, neither read nor written.
 *
 * @module uno2/ownStorage
 */
import { samplesOnly } from "./sampleData";

export type OwnStorageKind = "localStorage" | "sessionStorage";

class TabMemory implements Storage {
  readonly #data = new Map<string, string>();
  get length(): number {
    return this.#data.size;
  }
  key(index: number): string | null {
    return [...this.#data.keys()][index] ?? null;
  }
  getItem(key: string): string | null {
    return this.#data.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.#data.set(key, value);
  }
  removeItem(key: string): void {
    this.#data.delete(key);
  }
  clear(): void {
    this.#data.clear();
  }
}

const ofSamples = { localStorage: new TabMemory(), sessionStorage: new TabMemory() };

/** Null where the browser gives none (private mode, tests without a page). */
export function ownStorage(kind: OwnStorageKind = "localStorage"): Storage | null {
  if (samplesOnly()) return ofSamples[kind];
  try {
    const page: Partial<Record<OwnStorageKind, Storage>> =
      typeof window === "undefined" ? globalThis : window;
    return page[kind] ?? null;
  } catch {
    return null;
  }
}
