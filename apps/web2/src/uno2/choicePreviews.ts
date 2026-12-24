/**
 * Options that are looked at, not read: a newer bot service puts `preview` in
 * an option of a `choice` card, a small page or a picture. Comes from outside,
 * so everything is checked here: an option whose preview is missing, too big or
 * of a kind this app doesn't know is an option in words, as before.
 *
 * @module uno2/choicePreviews
 */
import { isBotArtifactImagePath } from "./botArtifactImage";
import { safeImageSrc } from "./botMarkdown";
import type { BotChoiceCard, BotChoiceOption } from "./types";

export type ChoicePreview =
  | {
      readonly kind: "page";
      readonly html: string;
      /** The width the page is made for: it is drawn at this width and made smaller to fit. */
      readonly width: number;
      readonly height: number;
    }
  | { readonly kind: "picture"; readonly url: string; readonly alt: string };

/** In `ui_can`: this app draws `preview` of an option. */
export const CHOICE_PREVIEW = "choice_preview";

const PAGE_CHARS = 200_000;
const PICTURE_CHARS = 1_500_000;
const PAGE_WIDTH = 960;
const DATA_PICTURE = /^data:image\/(?:png|jpeg|jpg|webp|gif|avif);base64,[a-z0-9+/=]+$/i;

function within(value: unknown, low: number, high: number, otherwise: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return otherwise;
  return Math.min(high, Math.max(low, Math.round(value)));
}

function pictureUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length > PICTURE_CHARS) return null;
  const url = value.trim();
  if (isBotArtifactImagePath(url) || DATA_PICTURE.test(url)) return url;
  return safeImageSrc(url);
}

/** What an option looks like; null for one in words. */
export function choicePreview(option: BotChoiceOption): ChoicePreview | null {
  const raw = (option as { readonly preview?: unknown }).preview;
  if (typeof raw !== "object" || raw === null) return null;
  const { kind, html, width, height, url, alt } = raw as Readonly<Record<string, unknown>>;
  if (kind === "html") {
    if (typeof html !== "string" || !html.trim() || html.length > PAGE_CHARS) return null;
    const pageWidth = within(width, 280, 1600, PAGE_WIDTH);
    return {
      kind: "page",
      html,
      width: pageWidth,
      height: within(height, 160, 2400, Math.round(pageWidth * 0.625)),
    };
  }
  if (kind !== "image") return null;
  const picture = pictureUrl(url);
  return picture
    ? { kind: "picture", url: picture, alt: typeof alt === "string" ? alt.trim() : "" }
    : null;
}

/**
 * True for a question answered by looking. A card the service gives a meaning
 * of its own (a permission, a schedule, a secret) is always read: nothing the
 * bot draws may stand in it.
 */
export function hasPreviews(card: Pick<BotChoiceCard, "options" | "meta">): boolean {
  return !card.meta?.kind && card.options.some((option) => choicePreview(option) !== null);
}

/** One shape for all of a card's previews: the first page's own, never a strip or a tower. */
export function previewRatio(previews: readonly (ChoicePreview | null)[]): number {
  const page = previews.find((preview) => preview?.kind === "page");
  return page?.kind === "page" ? Math.min(2, Math.max(0.75, page.width / page.height)) : 1.6;
}
