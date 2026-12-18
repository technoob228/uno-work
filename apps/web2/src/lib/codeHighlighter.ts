import {
  type DiffsHighlighter,
  getSharedHighlighter,
  type SupportedLanguages,
} from "@pierre/diffs";

import { fastContentHash } from "../documentBuffer/draftJournal";
import { resolveDiffThemeName, type DiffThemeName } from "./diffRendering";

export const MAX_HIGHLIGHT_CHARS = 500_000;
export const MAX_HIGHLIGHT_LINES = 20_000;
export const MAX_HIGHLIGHT_LINE_LENGTH = 2_000;

const MAX_LRU_ENTRIES = 160;
const MAX_LRU_BYTES = 4 * 1024 * 1024;

const highlighterPromiseCache = new Map<string, Promise<DiffsHighlighter>>();

export function getCodeHighlighterPromise(language: string): Promise<DiffsHighlighter> {
  const cached = highlighterPromiseCache.get(language);
  if (cached) return cached;

  const promise = getSharedHighlighter({
    themes: [resolveDiffThemeName("dark"), resolveDiffThemeName("light")],
    langs: [language as SupportedLanguages],
    preferredHighlighter: "shiki-js",
  }).catch((err) => {
    highlighterPromiseCache.delete(language);
    if (language === "text") {
      // "text" itself failed — Shiki cannot initialize at all, surface the error
      throw err;
    }
    // Language not supported by Shiki — fall back to "text"
    return getCodeHighlighterPromise("text");
  });
  highlighterPromiseCache.set(language, promise);
  return promise;
}

export interface CodeHighlightAnalysis {
  readonly plainOnly: boolean;
  readonly reason: "chars" | "lines" | "minified-line" | null;
  readonly lineCount: number;
  readonly maxLineLength: number;
}

/**
 * Single O(n) pass inspecting size, line count, and single-line minified length.
 * Guards Shiki's TextMate regex engine against 500 KB single-line bundles.
 */
export function analyzeCodeForHighlight(content: string): CodeHighlightAnalysis {
  let lineCount = 1;
  let currentLineLength = 0;
  let maxLineLength = 0;
  for (let i = 0; i < content.length; i += 1) {
    const ch = content.charCodeAt(i);
    if (ch === 10) {
      if (currentLineLength > maxLineLength) maxLineLength = currentLineLength;
      currentLineLength = 0;
      lineCount += 1;
    } else if (ch !== 13) {
      currentLineLength += 1;
    }
  }
  if (currentLineLength > maxLineLength) maxLineLength = currentLineLength;

  if (maxLineLength > MAX_HIGHLIGHT_LINE_LENGTH) {
    return { plainOnly: true, reason: "minified-line", lineCount, maxLineLength };
  }
  if (content.length > MAX_HIGHLIGHT_CHARS) {
    return { plainOnly: true, reason: "chars", lineCount, maxLineLength };
  }
  if (lineCount > MAX_HIGHLIGHT_LINES) {
    return { plainOnly: true, reason: "lines", lineCount, maxLineLength };
  }
  return { plainOnly: false, reason: null, lineCount, maxLineLength };
}

/**
 * Extract per-line inner HTML strings from Shiki's `<pre><code><span class="line">...</span></code></pre>`.
 * Uses balanced `<span>` depth tracking so nested token spans never split a line prematurely.
 */
export function extractShikiLineHtmls(shikiHtml: string): string[] {
  const lines: string[] = [];
  const lineStartMarker = '<span class="line">';
  let searchFrom = 0;
  while (searchFrom < shikiHtml.length) {
    const startIdx = shikiHtml.indexOf(lineStartMarker, searchFrom);
    if (startIdx === -1) break;
    const contentStart = startIdx + lineStartMarker.length;
    let depth = 1;
    let cursor = contentStart;
    while (cursor < shikiHtml.length && depth > 0) {
      const nextOpen = shikiHtml.indexOf("<span", cursor);
      const nextClose = shikiHtml.indexOf("</span>", cursor);
      if (nextClose === -1) {
        cursor = shikiHtml.length;
        break;
      }
      if (nextOpen !== -1 && nextOpen < nextClose) {
        depth += 1;
        cursor = nextOpen + 5;
      } else {
        depth -= 1;
        if (depth === 0) {
          lines.push(shikiHtml.slice(contentStart, nextClose));
          searchFrom = nextClose + 7;
          break;
        }
        cursor = nextClose + 7;
      }
    }
    if (depth > 0) break;
  }
  return lines;
}

// ── Shared LRU Highlight Cache ───────────────────────────────────────────────

interface LruEntry {
  readonly lines: ReadonlyArray<string>;
  readonly approxBytes: number;
}

const highlightLru = new Map<string, LruEntry>();
let highlightLruBytes = 0;
const inFlightChunks = new Map<string, Promise<ReadonlyArray<string>>>();

function chunkCacheKey(code: string, language: string, themeName: DiffThemeName): string {
  return `${themeName}::${language}::${fastContentHash(code)}`;
}

function setLruCache(key: string, lines: ReadonlyArray<string>): void {
  const existing = highlightLru.get(key);
  if (existing) {
    highlightLruBytes -= existing.approxBytes;
    highlightLru.delete(key);
  }
  let approxBytes = 0;
  for (const line of lines) approxBytes += line.length * 2;
  highlightLru.set(key, { lines, approxBytes });
  highlightLruBytes += approxBytes;

  while (highlightLru.size > MAX_LRU_ENTRIES || highlightLruBytes > MAX_LRU_BYTES) {
    const oldest = highlightLru.keys().next();
    if (oldest.done) break;
    const entry = highlightLru.get(oldest.value);
    if (entry) highlightLruBytes -= entry.approxBytes;
    highlightLru.delete(oldest.value);
  }
}

/** Synchronous O(1) LRU lookup for zero-flicker re-renders on tab switches. */
export function getCachedHighlightedLines(
  code: string,
  language: string,
  themeName: DiffThemeName,
): ReadonlyArray<string> | null {
  const key = chunkCacheKey(code, language, themeName);
  const hit = highlightLru.get(key);
  if (!hit) return null;
  // Refresh recency in Map insertion order.
  highlightLru.delete(key);
  highlightLru.set(key, hit);
  return hit.lines;
}

// ── Off-main-thread Worker Manager (with graceful main-thread fallback) ──────

let workerInstance: Worker | null = null;
let workerFailed = false;
let workerRequestId = 0;
const workerPending = new Map<
  number,
  { resolve: (html: string) => void; reject: (error: Error) => void }
>();

function getHighlightWorker(): Worker | null {
  if (workerFailed || typeof Worker === "undefined" || typeof window === "undefined") {
    return null;
  }
  if (workerInstance) return workerInstance;
  try {
    const worker = new Worker(new URL("./shiki.worker.ts", import.meta.url), { type: "module" });
    worker.addEventListener(
      "message",
      (event: MessageEvent<{ id: number; html?: string; error?: string }>) => {
        const pending = workerPending.get(event.data.id);
        if (!pending) return;
        workerPending.delete(event.data.id);
        if (typeof event.data.html === "string") {
          pending.resolve(event.data.html);
        } else {
          pending.reject(new Error(event.data.error ?? "Worker highlight error"));
        }
      },
    );
    worker.addEventListener("error", () => {
      workerFailed = true;
      workerInstance = null;
      for (const pending of workerPending.values()) {
        pending.reject(new Error("Highlight worker crashed"));
      }
      workerPending.clear();
    });
    workerInstance = worker;
    return worker;
  } catch {
    workerFailed = true;
    return null;
  }
}

function highlightViaWorker(
  code: string,
  language: string,
  themeName: DiffThemeName,
): Promise<string> {
  const worker = getHighlightWorker();
  if (!worker) return Promise.reject(new Error("Worker unavailable"));
  const id = ++workerRequestId;
  return new Promise<string>((resolve, reject) => {
    workerPending.set(id, { resolve, reject });
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker.postMessage has no targetOrigin argument
    worker.postMessage({ id, code, language, themeName });
  });
}

async function highlightOnMainThread(
  code: string,
  language: string,
  themeName: DiffThemeName,
): Promise<string> {
  const highlighter = await getCodeHighlighterPromise(language);
  try {
    return highlighter.codeToHtml(code, { lang: language, theme: themeName });
  } catch {
    return highlighter.codeToHtml(code, { lang: "text", theme: themeName });
  }
}

/**
 * Highlight a chunk of lines asynchronously (worker-first with automatic main-thread
 * fallback), backed by the shared LRU cache and in-flight deduplication.
 */
export function highlightCodeChunkLines(
  code: string,
  language: string,
  themeName: DiffThemeName,
): Promise<ReadonlyArray<string>> {
  const cached = getCachedHighlightedLines(code, language, themeName);
  if (cached) return Promise.resolve(cached);

  const key = chunkCacheKey(code, language, themeName);
  const existing = inFlightChunks.get(key);
  if (existing) return existing;

  const task = highlightViaWorker(code, language, themeName)
    .catch(() => highlightOnMainThread(code, language, themeName))
    .then((html) => {
      const lines = extractShikiLineHtmls(html);
      setLruCache(key, lines);
      return lines;
    })
    .finally(() => {
      inFlightChunks.delete(key);
    });

  inFlightChunks.set(key, task);
  return task;
}

export function __clearCodeHighlightCacheForTests(): void {
  highlightLru.clear();
  highlightLruBytes = 0;
  inFlightChunks.clear();
}

// Special files without a meaningful extension
const FILENAME_LANGUAGES: Record<string, string> = {
  dockerfile: "docker",
  makefile: "make",
  gnumakefile: "make",
  "cmakelists.txt": "cmake",
  ".gitignore": "ini",
  ".gitattributes": "ini",
  ".editorconfig": "ini",
  ".npmrc": "ini",
};

// Extensions whose Shiki language id differs from the extension itself.
// Anything not listed is passed through as-is — Shiki aliases cover most
// cases (py, rb, rs, kt, cs, sh, …) and unsupported ids fall back to "text".
const EXT_LANGUAGE_OVERRIDES: Record<string, string> = {
  h: "c",
  hpp: "cpp",
  hxx: "cpp",
  cc: "cpp",
  cxx: "cpp",
  mjs: "js",
  cjs: "js",
  mts: "ts",
  cts: "ts",
  yml: "yaml",
  htm: "html",
  markdown: "md",
  mdx: "md",
  svg: "xml",
  plist: "xml",
  gql: "graphql",
  gitignore: "ini",
  env: "ini",
  cfg: "ini",
  conf: "ini",
  ini: "ini",
  properties: "ini",
  txt: "text",
  log: "text",
  lock: "text",
};

export function shikiLanguageForFileName(name: string): string {
  const base = (name.toLowerCase().split(/[\\/]/).pop() ?? "").trim();
  if (!base) return "text";
  const named = FILENAME_LANGUAGES[base];
  if (named) return named;
  if (base.startsWith(".env")) return "ini";
  const dot = base.lastIndexOf(".");
  if (dot <= 0) return "text";
  const ext = base.slice(dot + 1);
  if (!ext) return "text";
  return EXT_LANGUAGE_OVERRIDES[ext] ?? ext;
}
