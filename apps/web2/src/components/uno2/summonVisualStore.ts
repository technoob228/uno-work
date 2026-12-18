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

// ---------------------------------------------------------------------------
// Keep a picture drawn in the quick bar in the bot's chat history, so it is
// still there after a reload and the bot can refer to it.
// ---------------------------------------------------------------------------

/** The bots backend keeps inline HTML blocks up to 128 KB; stay well under. */
const MAX_PERSISTED_HTML_BYTES = 110 * 1024;

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) =>
    ch === "&"
      ? "&amp;"
      : ch === "<"
        ? "&lt;"
        : ch === ">"
          ? "&gt;"
          : ch === '"'
            ? "&quot;"
            : "&#39;",
  );
}

/** Re-encodes a (possibly huge PNG) data URL as a JPEG that fits a chat block. */
export async function shrinkImageForChat(
  imageUrl: string,
  maxBytes: number = MAX_PERSISTED_HTML_BYTES - 1024,
): Promise<string | null> {
  if (typeof document === "undefined" || typeof Image === "undefined") return null;
  const img = new Image();
  img.decoding = "async";
  img.src = imageUrl;
  try {
    await img.decode();
  } catch {
    return null;
  }
  for (const [side, quality] of [
    [768, 0.8],
    [640, 0.72],
    [512, 0.65],
    [384, 0.6],
  ] as const) {
    const scale = Math.min(1, side / Math.max(img.naturalWidth || side, img.naturalHeight || side));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round((img.naturalWidth || side) * scale));
    canvas.height = Math.max(1, Math.round((img.naturalHeight || side) * scale));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const dataUrl = canvas.toDataURL("image/jpeg", quality);
    if (dataUrl.length <= maxBytes) return dataUrl;
  }
  return null;
}

/**
 * The chat block for a visual: an HTML/SVG view as is, or an image (shrunk to
 * fit) inside a tiny HTML page. `null` when it cannot fit.
 */
export async function visualToChatBlock(visual: {
  readonly id: string;
  readonly kind: "image" | "html" | "diagram";
  readonly title: string;
  readonly imageUrl?: string;
  readonly html?: string;
}): Promise<Readonly<Record<string, unknown>> | null> {
  const title = visual.title.trim() || "Picture";
  let html: string | null = null;
  if (visual.kind === "image" && visual.imageUrl) {
    const src = visual.imageUrl.startsWith("data:")
      ? await shrinkImageForChat(visual.imageUrl)
      : visual.imageUrl;
    if (!src) return null;
    html = `<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent}img{display:block;max-width:100%;height:auto;border-radius:12px}</style><img src="${escapeHtml(src)}" alt="${escapeHtml(title)}">`;
  } else if (visual.html?.trim()) {
    html = visual.html.trim();
  }
  if (!html || new TextEncoder().encode(html).byteLength > MAX_PERSISTED_HTML_BYTES) return null;
  const blockId = `blk-${visual.id}`.replace(/[^\w-]/g, "").slice(0, 80);
  return { kind: "html", id: blockId, title, html, height: visual.kind === "image" ? 360 : 280 };
}
