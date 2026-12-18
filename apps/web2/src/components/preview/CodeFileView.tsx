/**
 * High-performance virtualized code viewer with minified single-line guard
 * and progressive viewport-first syntax highlighting.
 *
 * - Frame 1 renders in <16ms: plain virtualized lines mount immediately without
 *   waiting on Shiki WASM/JS grammar parsing.
 * - Fixed-height line windowing renders ~80 visible lines even for 20,000-line files.
 * - Minified files (any line > 2,000 chars) fall back to wrapped plain text immediately.
 * - Shared LRU cache + off-main-thread worker highlight visible chunks first.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";

import { useTheme } from "../../hooks/useTheme";
import { resolveDiffThemeName } from "../../lib/diffRendering";
import {
  analyzeCodeForHighlight,
  getCachedHighlightedLines,
  highlightCodeChunkLines,
  shikiLanguageForFileName,
} from "../../lib/codeHighlighter";
import { attachScrollMemory } from "./previewScrollArea";

export const CODE_LINE_HEIGHT_PX = 20;
const VIRTUALIZE_THRESHOLD_LINES = 120;
const OVERSCAN_LINES = 30;
const HIGHLIGHT_CHUNK_LINES = 100;
const DEFAULT_VIEWPORT_HEIGHT = 600;
const EMPTY_CHUNKS: Readonly<Record<number, ReadonlyArray<string>>> = {};

function MinifiedPlainCode({ content, maxLineLength }: { content: string; maxLineLength: number }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div
        data-testid="code-minified-banner"
        className="shrink-0 border-b border-border bg-muted/50 px-3 py-1.5 text-2xs text-muted-foreground"
      >
        Long line detected ({maxLineLength.toLocaleString()} chars) — showing wrapped plain text for
        speed.
      </div>
      <pre className="min-h-0 flex-1 overflow-auto whitespace-pre-wrap break-all px-4 py-3 font-mono text-xs leading-5 text-foreground">
        {content}
      </pre>
    </div>
  );
}

export function CodeFileView({
  fileId,
  fileName,
  content,
  language,
}: {
  fileId: string;
  fileName: string;
  content: string;
  language?: string | undefined;
}) {
  const { resolvedTheme } = useTheme();
  const themeName = resolveDiffThemeName(resolvedTheme);
  const resolvedLanguage = language ?? shikiLanguageForFileName(fileName);

  const analysis = useMemo(() => analyzeCodeForHighlight(content), [content]);
  const lines = useMemo(
    () => (analysis.reason === "minified-line" ? [] : content.split(/\r?\n/)),
    [analysis.reason, content],
  );
  const shouldHighlight = resolvedLanguage !== "text" && !analysis.plainOnly;

  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [viewport, setViewport] = useState({ scrollTop: 0, height: DEFAULT_VIEWPORT_HEIGHT });
  const rafRef = useRef<number | null>(null);

  // Restore & persist scroll position + track scrollTop in rAF.
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const detachMemory = attachScrollMemory(el, fileId);
    const updateHeight = () => {
      const h = el.clientHeight || DEFAULT_VIEWPORT_HEIGHT;
      setViewport((prev) =>
        prev.height === h && prev.scrollTop === el.scrollTop
          ? prev
          : { scrollTop: el.scrollTop, height: h },
      );
    };
    updateHeight();

    const onScroll = () => {
      if (rafRef.current !== null) return;
      rafRef.current = requestAnimationFrame(() => {
        rafRef.current = null;
        const nextTop = el.scrollTop;
        const nextHeight = el.clientHeight || DEFAULT_VIEWPORT_HEIGHT;
        setViewport((prev) =>
          prev.scrollTop === nextTop && prev.height === nextHeight
            ? prev
            : { scrollTop: nextTop, height: nextHeight },
        );
      });
    };
    el.addEventListener("scroll", onScroll, { passive: true });

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== "undefined") {
      resizeObserver = new ResizeObserver(updateHeight);
      resizeObserver.observe(el);
    }

    return () => {
      detachMemory();
      el.removeEventListener("scroll", onScroll);
      resizeObserver?.disconnect();
      if (rafRef.current !== null) {
        cancelAnimationFrame(rafRef.current);
        rafRef.current = null;
      }
    };
  }, [fileId]);

  const totalLines = lines.length;
  const virtualized = totalLines > VIRTUALIZE_THRESHOLD_LINES;
  const startLine = virtualized
    ? Math.max(0, Math.floor(viewport.scrollTop / CODE_LINE_HEIGHT_PX) - OVERSCAN_LINES)
    : 0;
  const visibleCount = virtualized
    ? Math.ceil(viewport.height / CODE_LINE_HEIGHT_PX) + OVERSCAN_LINES * 2
    : totalLines;
  const endLine = virtualized ? Math.min(totalLines, startLine + visibleCount) : totalLines;

  const firstChunk = Math.floor(startLine / HIGHLIGHT_CHUNK_LINES);
  const lastChunk = Math.floor(Math.max(0, endLine - 1) / HIGHLIGHT_CHUNK_LINES);

  // Per-chunk highlighted line HTML map, auto-scoped by content/language/theme identity.
  const chunkIdentity = `${themeName}::${resolvedLanguage}::${content.length}::${content.slice(0, 64)}`;
  const [highlightedState, setHighlightedState] = useState<{
    readonly identity: string;
    readonly chunks: Readonly<Record<number, ReadonlyArray<string>>>;
  }>(() => ({ identity: chunkIdentity, chunks: EMPTY_CHUNKS }));
  const highlightedChunks =
    highlightedState.identity === chunkIdentity ? highlightedState.chunks : EMPTY_CHUNKS;

  // Highlight ONLY visible chunks first (off-main-thread worker + LRU cache).
  useEffect(() => {
    if (!shouldHighlight || totalLines === 0) return;
    let cancelled = false;

    const needed: Array<{ chunkIndex: number; text: string }> = [];
    const immediateHits: Record<number, ReadonlyArray<string>> = {};

    for (let chunkIndex = firstChunk; chunkIndex <= lastChunk; chunkIndex += 1) {
      if (highlightedChunks[chunkIndex]) continue;
      const from = chunkIndex * HIGHLIGHT_CHUNK_LINES;
      const to = Math.min(totalLines, from + HIGHLIGHT_CHUNK_LINES);
      const text = lines.slice(from, to).join("\n");
      const cached = getCachedHighlightedLines(text, resolvedLanguage, themeName);
      if (cached) {
        immediateHits[chunkIndex] = cached;
      } else {
        needed.push({ chunkIndex, text });
      }
    }

    if (Object.keys(immediateHits).length > 0) {
      setHighlightedState((prev) => ({
        identity: chunkIdentity,
        chunks:
          prev.identity === chunkIdentity ? { ...prev.chunks, ...immediateHits } : immediateHits,
      }));
    }

    for (const item of needed) {
      void highlightCodeChunkLines(item.text, resolvedLanguage, themeName)
        .then((chunkLines) => {
          if (cancelled) return;
          setHighlightedState((prev) => {
            const base = prev.identity === chunkIdentity ? prev.chunks : EMPTY_CHUNKS;
            if (base[item.chunkIndex]) return prev;
            return {
              identity: chunkIdentity,
              chunks: { ...base, [item.chunkIndex]: chunkLines },
            };
          });
        })
        .catch(() => {
          // Keep plain text gracefully on highlight failure.
        });
    }

    return () => {
      cancelled = true;
    };
  }, [
    chunkIdentity,
    firstChunk,
    highlightedChunks,
    lastChunk,
    lines,
    resolvedLanguage,
    shouldHighlight,
    themeName,
    totalLines,
  ]);

  if (analysis.reason === "minified-line") {
    return <MinifiedPlainCode content={content} maxLineLength={analysis.maxLineLength} />;
  }

  const gutterWidthCh = Math.max(3, String(totalLines).length + 1);
  const totalHeight = totalLines * CODE_LINE_HEIGHT_PX;
  const visibleSlice = lines.slice(startLine, endLine);

  return (
    <div className="flex h-full min-h-0 flex-col">
      {analysis.plainOnly && analysis.reason ? (
        <div
          data-testid="code-large-banner"
          className="shrink-0 border-b border-border bg-muted/50 px-3 py-1.5 text-2xs text-muted-foreground"
        >
          Large file ({totalLines.toLocaleString()} lines) — plain virtualized view for speed.
        </div>
      ) : null}
      <div
        ref={scrollRef}
        data-testid="code-file-view"
        data-virtualized={virtualized ? "true" : "false"}
        data-total-lines={totalLines}
        className="preview-code-shiki min-h-0 flex-1 overflow-auto bg-background font-mono text-xs"
      >
        <div
          className="relative min-w-max py-3"
          style={virtualized ? { height: `${totalHeight + 24}px` } : undefined}
        >
          <div
            style={
              virtualized
                ? {
                    position: "absolute",
                    top: 12,
                    left: 0,
                    right: 0,
                    transform: `translateY(${startLine * CODE_LINE_HEIGHT_PX}px)`,
                  }
                : undefined
            }
          >
            {visibleSlice.map((lineText, offset) => {
              const lineIndex = startLine + offset;
              const chunkIndex = Math.floor(lineIndex / HIGHLIGHT_CHUNK_LINES);
              const lineInChunk = lineIndex % HIGHLIGHT_CHUNK_LINES;
              const html = shouldHighlight
                ? highlightedChunks[chunkIndex]?.[lineInChunk]
                : undefined;

              return (
                <div
                  key={lineIndex}
                  data-code-line={lineIndex + 1}
                  className="flex whitespace-pre pr-4 leading-5"
                  style={{ height: `${CODE_LINE_HEIGHT_PX}px` }}
                >
                  <span
                    aria-hidden
                    className="shrink-0 select-none pr-3 pl-3 text-right text-muted-foreground/45 tabular-nums"
                    style={{ minWidth: `${gutterWidthCh + 2}ch` }}
                  >
                    {lineIndex + 1}
                  </span>
                  {html !== undefined ? (
                    <span
                      className="min-w-0 flex-1"
                      // Shiki escapes all text and emits only colored token `<span>`s.
                      dangerouslySetInnerHTML={{ __html: html || " " }}
                    />
                  ) : (
                    <span className="min-w-0 flex-1 text-foreground">{lineText || " "}</span>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
