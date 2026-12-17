/**
 * LRU Keep-Alive pool for visited non-browser tabs in PreviewPane.
 *
 * Keeps up to `PREVIEW_KEEP_ALIVE_MAX` (8) recently visited tabs mounted in
 * the DOM (inactive tabs hidden via CSS, matching `BrowserViews`) so switching
 * Chat A ↔ Chat B or Tab A ↔ Tab B completes in <10ms with scroll, cursor, and
 * live editor state 100% preserved. Closed tabs and dropped chats are evicted
 * immediately so watchers and DOM nodes never leak.
 */
import type { PreviewBucketState } from "./previewPanelState";
import { isBrowserTab, type PreviewFile } from "./PreviewPaneContext";

export const PREVIEW_KEEP_ALIVE_MAX = 8;

/**
 * Collects every live non-browser tab across all panel buckets, preferring the
 * currently visible tabs first when the same tab id exists in multiple chats.
 */
export function collectLiveNonBrowserTabs(
  visibleFiles: ReadonlyArray<PreviewFile>,
  statesByScopeKey: Readonly<Record<string, PreviewBucketState>>,
): Map<string, PreviewFile> {
  const map = new Map<string, PreviewFile>();
  for (const file of visibleFiles) {
    if (!isBrowserTab(file)) map.set(file.id, file);
  }
  for (const bucket of Object.values(statesByScopeKey)) {
    for (const file of bucket.files) {
      if (!isBrowserTab(file) && !map.has(file.id)) {
        map.set(file.id, file);
      }
    }
  }
  return map;
}

/**
 * Pure LRU update:
 * - Removes ids that are no longer live (closed tab / dropped chat).
 * - Promotes or inserts `activeTab.id` as most-recently used (at the end).
 * - Evicts oldest entries beyond `maxSize`.
 * - Returns the exact same array reference when nothing changed.
 */
export function updateKeepAlivePool(
  currentIds: ReadonlyArray<string>,
  activeTab: PreviewFile | undefined,
  liveTabs: ReadonlyMap<string, PreviewFile>,
  maxSize = PREVIEW_KEEP_ALIVE_MAX,
): ReadonlyArray<string> {
  const activeId = activeTab && !isBrowserTab(activeTab) ? activeTab.id : null;
  const kept: string[] = [];
  for (const id of currentIds) {
    if (liveTabs.has(id) && id !== activeId) {
      kept.push(id);
    }
  }
  if (activeId && liveTabs.has(activeId)) {
    kept.push(activeId);
  }
  const trimmed = kept.length > maxSize ? kept.slice(kept.length - maxSize) : kept;

  if (trimmed.length === currentIds.length && trimmed.every((id, i) => id === currentIds[i])) {
    return currentIds;
  }
  return trimmed;
}
