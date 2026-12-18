/**
 * Lightweight fixed-height viewport virtualizer for file lists, Finder columns,
 * icon grids, and spreadsheets. Replaces the previous synchronous timeout dump
 * so 2,000+ file folders only mount the ~30 visible rows.
 */
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";

export interface VirtualWindowInput {
  readonly count: number;
  readonly rowHeight: number;
  readonly scrollTop: number;
  readonly viewportHeight: number;
  readonly overscan?: number;
  /** Initial fallback height before ResizeObserver measures (and during SSR). */
  readonly defaultViewportHeight?: number;
}

export interface VirtualWindow {
  readonly start: number;
  readonly end: number;
  readonly totalHeight: number;
  readonly topPadding: number;
  readonly bottomPadding: number;
}

const DEFAULT_VIEWPORT_HEIGHT = 640;
const DEFAULT_OVERSCAN = 8;

export function computeVirtualWindow(input: VirtualWindowInput): VirtualWindow {
  const { count, rowHeight, scrollTop, viewportHeight } = input;
  if (count <= 0 || rowHeight <= 0) {
    return { start: 0, end: 0, totalHeight: 0, topPadding: 0, bottomPadding: 0 };
  }
  const overscan = input.overscan ?? DEFAULT_OVERSCAN;
  const height =
    viewportHeight > 0 ? viewportHeight : (input.defaultViewportHeight ?? DEFAULT_VIEWPORT_HEIGHT);
  const clampedScroll = Math.max(0, scrollTop);
  const start = Math.max(0, Math.floor(clampedScroll / rowHeight) - overscan);
  const end = Math.min(count, Math.ceil((clampedScroll + height) / rowHeight) + overscan);
  const totalHeight = count * rowHeight;
  const topPadding = start * rowHeight;
  const bottomPadding = Math.max(0, (count - end) * rowHeight);
  return { start, end, totalHeight, topPadding, bottomPadding };
}

export interface UseVirtualWindowOptions {
  readonly count: number;
  readonly rowHeight: number;
  readonly overscan?: number;
  /** Extra sticky header height inside the scroller, subtracted when scrolling an index into view. */
  readonly headerOffset?: number;
  readonly defaultViewportHeight?: number;
}

export interface UseVirtualWindowResult extends VirtualWindow {
  readonly scrollToIndex: (index: number) => void;
}

/**
 * Tracks a scroll container's visible row window at 60-120fps: scroll events are
 * coalesced via requestAnimationFrame and state only updates when [start, end]
 * actually changes.
 */
export function useVirtualWindow(
  scrollRef: RefObject<HTMLElement | null>,
  options: UseVirtualWindowOptions,
): UseVirtualWindowResult {
  const {
    count,
    rowHeight,
    overscan = DEFAULT_OVERSCAN,
    headerOffset = 0,
    defaultViewportHeight = DEFAULT_VIEWPORT_HEIGHT,
  } = options;
  const [metrics, setMetrics] = useState<{ scrollTop: number; viewportHeight: number }>({
    scrollTop: 0,
    viewportHeight: 0,
  });
  const rangeRef = useRef<{ start: number; end: number }>({ start: 0, end: 0 });
  const optionsRef = useRef({ count, rowHeight, overscan, defaultViewportHeight });
  optionsRef.current = { count, rowHeight, overscan, defaultViewportHeight };

  const windowSlice = computeVirtualWindow({
    count,
    rowHeight,
    scrollTop: metrics.scrollTop,
    viewportHeight: metrics.viewportHeight,
    overscan,
    defaultViewportHeight,
  });
  rangeRef.current = { start: windowSlice.start, end: windowSlice.end };

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const sync = () => {
      const nextScroll = element.scrollTop;
      const nextHeight = element.clientHeight;
      const current = optionsRef.current;
      const next = computeVirtualWindow({
        count: current.count,
        rowHeight: current.rowHeight,
        scrollTop: nextScroll,
        viewportHeight: nextHeight,
        overscan: current.overscan,
        defaultViewportHeight: current.defaultViewportHeight,
      });
      setMetrics((previous) => {
        if (
          previous.viewportHeight === nextHeight &&
          rangeRef.current.start === next.start &&
          rangeRef.current.end === next.end
        ) {
          return previous;
        }
        return { scrollTop: nextScroll, viewportHeight: nextHeight };
      });
    };

    sync();

    let rafId = 0;
    const onScroll = () => {
      if (rafId !== 0) return;
      rafId = window.requestAnimationFrame(() => {
        rafId = 0;
        sync();
      });
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      observer = new ResizeObserver(() => sync());
      observer.observe(element);
    }
    return () => {
      element.removeEventListener("scroll", onScroll);
      if (rafId !== 0) window.cancelAnimationFrame(rafId);
      observer?.disconnect();
    };
  }, [scrollRef]);

  // Clamp scroll metrics when list shrinks so we never stay stranded past the bottom.
  useEffect(() => {
    const element = scrollRef.current;
    if (!element) return;
    const maxScroll = Math.max(0, count * rowHeight - element.clientHeight);
    if (element.scrollTop > maxScroll && maxScroll >= 0) {
      element.scrollTop = maxScroll;
      setMetrics((previous) => ({
        scrollTop: maxScroll,
        viewportHeight: element.clientHeight || previous.viewportHeight,
      }));
    }
  }, [count, rowHeight, scrollRef]);

  const scrollToIndex = useCallback(
    (index: number) => {
      const element = scrollRef.current;
      if (!element || index < 0 || index >= count) return;
      const itemTop = index * rowHeight;
      const itemBottom = itemTop + rowHeight;
      const visibleTop = element.scrollTop;
      const visibleHeight = Math.max(rowHeight, element.clientHeight - headerOffset);
      const visibleBottom = visibleTop + visibleHeight;
      if (itemTop < visibleTop) {
        element.scrollTop = itemTop;
      } else if (itemBottom > visibleBottom) {
        element.scrollTop = Math.max(0, itemBottom - visibleHeight);
      }
    },
    [count, headerOffset, rowHeight, scrollRef],
  );

  return { ...windowSlice, scrollToIndex };
}
