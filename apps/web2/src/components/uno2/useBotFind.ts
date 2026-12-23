/**
 * Find in a bot's chat (⌘F), with the same bar and rules as in a direct chat.
 * A bot's chat keeps its loaded messages on the page, so the page itself is
 * searched: what is counted is what is painted. While the bar is open, earlier
 * messages load by themselves.
 */
import { MessageId, type OrchestrationThreadFindEntry } from "@t3tools/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useCallback, useEffect, useRef, useState } from "react";

import { useCommandPaletteStore } from "../../commandPaletteStore";
import { resolveShortcutCommand } from "../../keybindings";
import { useServerKeybindings } from "../../rpc/serverState";
import { useThreadFindStore } from "../../threadFindStore";
import { withAppShortcutDefaults } from "../appShortcuts.logic";
import {
  matchAtIndex,
  startingFindIndex,
  stepThreadFindIndex,
  type ThreadFindMatch,
  threadFindOwnsShortcut,
} from "../chat/threadFind";
import { collectThreadFindRanges, useThreadFindHighlights } from "../chat/threadFindHighlights";
import { readVisibleMessageIds } from "../chat/useThreadFind";

const FIND_DEBOUNCE_MS = 150;
/** The find bar floats over the top of the chat. */
const FIND_BAR_CLEARANCE = 56;
/** A very long history is searched this many pages back. */
const MAX_EARLIER_PAGES = 40;

interface Found {
  readonly query: string;
  readonly entries: readonly OrchestrationThreadFindEntry[];
  readonly total: number;
}
const NOTHING: Found = { query: "", entries: [], total: 0 };

export function findInPage(container: HTMLElement, query: string): Found {
  const entries: OrchestrationThreadFindEntry[] = [];
  let total = 0;
  for (const row of container.querySelectorAll<HTMLElement>("[data-message-id]")) {
    const count = collectThreadFindRanges(row, query).length;
    if (count === 0) continue;
    const messageId = MessageId.make(row.getAttribute("data-message-id")!);
    entries.push({ messageId, count, startIndex: total });
    total += count;
  }
  return { query, entries, total };
}

function indexOfMatch(entries: Found["entries"], match: ThreadFindMatch | null): number | null {
  const entry = match && entries.find((item) => item.messageId === match.messageId);
  return entry && match.occurrence < entry.count ? entry.startIndex + match.occurrence : null;
}

export function useBotFind(input: {
  readonly botId: string | null;
  readonly container: HTMLElement | null;
  /** The messages on the page: found again when they change. */
  readonly messages: readonly unknown[];
  readonly hasEarlier: boolean;
  readonly loadingEarlier: boolean;
  readonly loadEarlier: () => void;
}) {
  const { container, messages, hasEarlier, loadingEarlier } = input;
  const key = input.botId ? `bot:${input.botId}` : null;
  const open = useThreadFindStore((store) => key !== null && store.threadKey === key);
  const query = useThreadFindStore((store) => (open ? store.query : ""));
  const focusRequestId = useThreadFindStore((store) => store.focusRequestId);
  const [debounced] = useDebouncedValue(query.trim(), { wait: FIND_DEBOUNCE_MS });
  const searched = open ? debounced : "";

  const [found, setFound] = useState<Found>(NOTHING);
  const [match, setMatch] = useState<ThreadFindMatch | null>(null);
  const [navigationId, setNavigationId] = useState(0);

  useEffect(() => {
    if (!container || searched.length === 0) {
      setFound(NOTHING);
      setMatch(null);
      return;
    }
    const next = findInPage(container, searched);
    setFound(next);
    setMatch((current) => {
      // The same words: stay on the match, earlier messages only come in above it.
      if (found.query === searched && indexOfMatch(next.entries, current) !== null) return current;
      setNavigationId((id) => id + 1);
      const start = startingFindIndex(next.entries, { visible: readVisibleMessageIds(container) });
      return matchAtIndex(next.entries, start);
    });
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- `found` is this effect's own result
  }, [container, messages, searched]);

  // The rest of the history joins the search while the bar is open.
  const pagesRef = useRef(0);
  const loadEarlierRef = useRef(input.loadEarlier);
  loadEarlierRef.current = input.loadEarlier;
  const wantsEarlier = searched.length > 0 && hasEarlier;
  useEffect(() => {
    if (!open) pagesRef.current = 0;
    if (!wantsEarlier || loadingEarlier || pagesRef.current >= MAX_EARLIER_PAGES) return;
    pagesRef.current += 1;
    loadEarlierRef.current();
  }, [loadingEarlier, open, wantsEarlier]);

  const activeRangeRef = useRef<Range | null>(null);
  useThreadFindHighlights({
    container: open ? container : null,
    query: searched,
    activeMessageId: match?.messageId ?? null,
    activeOccurrence: match?.occurrence ?? 0,
    onActiveRange: (range) => {
      activeRangeRef.current = range;
    },
  });
  useEffect(() => {
    const range = activeRangeRef.current;
    if (navigationId === 0 || !container || !range) return;
    const rect = range.getBoundingClientRect();
    const view = container.getBoundingClientRect();
    if (rect.top >= view.top + FIND_BAR_CLEARANCE && rect.bottom <= view.bottom - 24) return;
    container.scrollTop += rect.top - view.top - view.height / 3;
  }, [container, navigationId]);

  const activeIndex = indexOfMatch(found.entries, match) ?? 0;
  const step = useCallback(
    (delta: number) => {
      setMatch(
        matchAtIndex(found.entries, stepThreadFindIndex(activeIndex, found.total, delta)),
      );
      setNavigationId((id) => id + 1);
    },
    [activeIndex, found],
  );

  const openFind = useCallback(() => {
    if (key) useThreadFindStore.getState().open(key);
  }, [key]);
  const keybindings = useServerKeybindings();
  useEffect(() => {
    if (!key) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || useCommandPaletteStore.getState().open) return;
      const command = resolveShortcutCommand(event, withAppShortcutDefaults(keybindings));
      if (command !== "chat.find" || !threadFindOwnsShortcut(document.activeElement)) return;
      event.preventDefault();
      event.stopPropagation();
      openFind();
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [key, keybindings, openFind]);

  return {
    openFind,
    /** Props of the find bar; null while it is closed. */
    bar: open
      ? {
          query,
          matchCount: found.total,
          activeIndex,
          status:
            query.trim() !== found.query || (wantsEarlier && loadingEarlier && found.total === 0)
              ? ("loading" as const)
              : null,
          focusRequestId,
          onQueryChange: useThreadFindStore.getState().setQuery,
          onOlder: () => step(-1),
          onNewer: () => step(1),
          onRetry: () => undefined,
          onClose: useThreadFindStore.getState().close,
        }
      : null,
  };
}
