/**
 * Reactive store bridging Quick Bar live visuals (`@VISUAL` ->
 * `desktop:summon-show-visual`) into Uno Work's active bot view and right
 * `PreviewPane` while the user keeps talking.
 *
 * @module components/uno2/summonVisualStore
 */
import type { DesktopSummonVisualPayload } from "@t3tools/contracts";
import { useSyncExternalStore } from "react";

import type { PreviewFile } from "../preview/PreviewPaneContext";

const MAX_VISUALS_PER_BOT = 6;

const listeners = new Set<() => void>();
const visualsByBot = new Map<string, readonly DesktopSummonVisualPayload[]>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pushSummonVisual(payload: DesktopSummonVisualPayload): void {
  const prev = visualsByBot.get(payload.botId) ?? [];
  const next = [payload, ...prev.filter((item) => item.id !== payload.id)].slice(
    0,
    MAX_VISUALS_PER_BOT,
  );
  visualsByBot.set(payload.botId, next);
  emit();
}

export function dismissSummonVisual(botId: string, visualId: string): void {
  const prev = visualsByBot.get(botId);
  if (!prev) return;
  const next = prev.filter((item) => item.id !== visualId);
  if (next.length === 0) visualsByBot.delete(botId);
  else visualsByBot.set(botId, next);
  emit();
}

export function useLatestSummonVisual(botId: string | null): DesktopSummonVisualPayload | null {
  return useSyncExternalStore(
    subscribe,
    () => (botId ? (visualsByBot.get(botId)?.[0] ?? null) : null),
    () => null,
  );
}

/** Converts a Quick Bar live visual payload into a native right-panel `PreviewFile`. */
export function summonVisualToPreviewFile(payload: DesktopSummonVisualPayload): PreviewFile {
  const safeId = `summon-visual:${payload.id}`;
  const title = payload.title.trim() || "Live visual";

  if (payload.kind === "image" && payload.imageUrl) {
    return {
      id: safeId,
      name: title,
      kind: "image",
      content: "",
      blobUrl: payload.imageUrl,
      openedBy: "agent",
    };
  }

  const rawHtml = (payload.html ?? "").trim();
  const isPureSvg = /^<svg[\s>]/i.test(rawHtml) && /<\/svg>\s*$/i.test(rawHtml);
  return {
    id: safeId,
    name: title,
    kind: isPureSvg ? "svg" : "html",
    content: rawHtml,
    openedBy: "agent",
  };
}
