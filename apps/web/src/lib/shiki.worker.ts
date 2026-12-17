/**
 * Off-main-thread Shiki syntax highlighting worker.
 * Highlights chunks of lines independently so large code files render plain
 * text on frame 1 (<16ms) and upgrade the visible viewport first with zero jank.
 */
import {
  type DiffsHighlighter,
  getSharedHighlighter,
  type SupportedLanguages,
} from "@pierre/diffs";

import { resolveDiffThemeName, type DiffThemeName } from "./diffRendering";

interface HighlightWorkerRequest {
  readonly id: number;
  readonly code: string;
  readonly language: string;
  readonly themeName: DiffThemeName;
}

interface HighlightWorkerResponse {
  readonly id: number;
  readonly html?: string;
  readonly error?: string;
}

const highlighterCache = new Map<string, Promise<DiffsHighlighter>>();

function getWorkerHighlighter(language: string): Promise<DiffsHighlighter> {
  const existing = highlighterCache.get(language);
  if (existing) return existing;
  const promise = getSharedHighlighter({
    themes: [resolveDiffThemeName("dark"), resolveDiffThemeName("light")],
    langs: [language as SupportedLanguages],
    preferredHighlighter: "shiki-js",
  }).catch((error) => {
    highlighterCache.delete(language);
    if (language === "text") throw error;
    return getWorkerHighlighter("text");
  });
  highlighterCache.set(language, promise);
  return promise;
}

const workerScope = self as unknown as {
  addEventListener: (
    type: "message",
    listener: (event: MessageEvent<HighlightWorkerRequest>) => void,
  ) => void;
  postMessage: (message: HighlightWorkerResponse) => void;
};

function postWorkerReply(message: HighlightWorkerResponse): void {
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- DedicatedWorkerGlobalScope.postMessage takes no targetOrigin
  workerScope.postMessage(message);
}

workerScope.addEventListener("message", (event: MessageEvent<HighlightWorkerRequest>) => {
  const { id, code, language, themeName } = event.data;
  void getWorkerHighlighter(language)
    .then((highlighter) => {
      let html: string;
      try {
        html = highlighter.codeToHtml(code, { lang: language, theme: themeName });
      } catch {
        html = highlighter.codeToHtml(code, { lang: "text", theme: themeName });
      }
      postWorkerReply({ id, html });
    })
    .catch((error: unknown) => {
      postWorkerReply({
        id,
        error: error instanceof Error ? error.message : String(error),
      });
    });
});
