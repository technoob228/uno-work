/**
 * Several files at once in Files 2.0, as in Finder: ⌘-click adds, ⇧-click takes
 * the run between, ⌘A takes the folder. While something is marked, a plain
 * click marks too, and nothing opens by accident; Esc or × ends it.
 * Only what is on screen can be marked: another search or view starts over.
 */
import { type MouseEvent, useCallback, useMemo, useState } from "react";

import type { FinderItem } from "./useFinderData";

type FsItem = FinderItem & { readonly target: { readonly type: "fs" } };
export type MarkedMap = ReadonlyMap<string, FsItem>;

interface Marks {
  /** The open folder; elsewhere the marks are gone. */
  readonly place: string;
  /** What of the folder was shown: see `useMarkedItems`. */
  readonly view: string;
  /** The column they are in; null in Icons and List. */
  readonly list: number | null;
  readonly items: MarkedMap;
  readonly anchor: string | null;
}

/** Files and folders on a computer: what can be moved, downloaded and deleted together. */
export const canMark = (item: FinderItem): item is FsItem => item.target.type === "fs";

const NONE: MarkedMap = new Map();
const environmentOf = (items: MarkedMap) => [...items.values()][0]?.target.environmentId;

/** The items from one to the other, in the order on screen. */
export function runBetween(
  ordered: readonly FinderItem[],
  from: string | null,
  to: string,
): readonly FinderItem[] {
  const end = ordered.findIndex((item) => item.id === to);
  const start = from === null ? end : ordered.findIndex((item) => item.id === from);
  if (end < 0) return [];
  return ordered.slice(Math.min(start < 0 ? end : start, end), Math.max(start, end) + 1);
}

/** `view`: the search and whatever else hides a part of the open folder. */
export function useMarkedItems(place: string, view: string) {
  const [marks, setMarks] = useState<Marks | null>(null);
  const here = marks?.place === place && marks.view === view ? marks : null;
  // Dropped for good, not hidden: erasing the search must not bring them back.
  if (marks?.place === place && marks.view !== view) setMarks(null);
  const items = here?.items ?? NONE;

  const put = useCallback(
    (list: number | null, next: Iterable<FsItem>, anchor: string | null) => {
      const map = new Map<string, FsItem>();
      for (const item of next) map.set(item.id, item);
      setMarks(map.size > 0 ? { place, view, list, items: map, anchor } : null);
    },
    [place, view],
  );
  const clear = useCallback(() => setMarks(null), []);

  /** True when the click was about marking, so it opens nothing. */
  const click = (
    item: FinderItem,
    event: Pick<MouseEvent, "metaKey" | "ctrlKey" | "shiftKey">,
    from: {
      readonly list: number | null;
      readonly ordered: readonly FinderItem[];
      /** The one picked before with a plain click: it joins, as in Finder. */
      readonly picked: string | null;
    },
  ): boolean => {
    const on = items.size > 0;
    const adds = event.metaKey || event.ctrlKey;
    if (!on && !adds && !event.shiftKey) return false;
    if (!canMark(item)) return on;
    const sameList =
      on && here?.list === from.list && environmentOf(items) === item.target.environmentId;
    const picked = from.ordered.find((entry) => entry.id === from.picked);
    const before: readonly FsItem[] = sameList
      ? [...items.values()]
      : picked && canMark(picked) && picked.target.environmentId === item.target.environmentId
        ? [picked]
        : [];
    if (event.shiftKey) {
      const anchor = sameList ? (here?.anchor ?? null) : (before[0]?.id ?? null);
      const run = runBetween(from.ordered, anchor, item.id)
        .filter(canMark)
        .filter((entry) => entry.target.environmentId === item.target.environmentId);
      put(from.list, [...before, ...run], anchor ?? item.id);
      return true;
    }
    const marked = before.some((entry) => entry.id === item.id) && (sameList || !adds);
    put(
      from.list,
      marked ? before.filter((entry) => entry.id !== item.id) : [...before, item],
      item.id,
    );
    return true;
  };

  const markAll = (list: number | null, ordered: readonly FinderItem[]) => {
    const able = ordered.filter(canMark);
    const environment = able[0]?.target.environmentId;
    put(
      list,
      able.filter((item) => item.target.environmentId === environment),
      able[0]?.id ?? null,
    );
  };

  const entries = useMemo(() => [...items.values()].map((item) => item.target.entry), [items]);
  return {
    items,
    entries,
    environmentId: environmentOf(items) ?? null,
    on: items.size > 0,
    click,
    mark: (item: FinderItem, list: number | null) =>
      canMark(item) ? put(list, [item], item.id) : undefined,
    markAll,
    clear,
  };
}
