/**
 * What a connected service will do on the person's Allow, in parts: the
 * question, the fields and the texts that go out. The same stands in the
 * question of the card in words, for an app that doesn't draw it.
 *
 * @module uno2/actionShown
 */
import type { BotActionShown, BotChoiceCard } from "./types";

const isPair = (value: unknown): value is readonly [string, string] =>
  Array.isArray(value) &&
  value.length === 2 &&
  typeof value[0] === "string" &&
  typeof value[1] === "string";

const pairs = (value: unknown): readonly (readonly [string, string])[] | null =>
  value === undefined ? [] : Array.isArray(value) && value.every(isPair) ? value : null;

/**
 * The parts of this card, or null: then its question is read in words. One part
 * that can't be read, and none of them is drawn: a field must not go missing.
 */
export function actionShownOf(
  card: Pick<BotChoiceCard, "shows"> & { readonly meta?: BotChoiceCard["meta"] | undefined },
): BotActionShown | null {
  const shows: unknown = card.shows ?? card.meta?.shows;
  if (!shows || typeof shows !== "object") return null;
  const { ask, kind, lang, rows, texts } = shows as Record<string, unknown>;
  const fields = pairs(rows);
  const bodies = pairs(texts);
  if (typeof ask !== "string" || !ask.trim() || !fields || !bodies) return null;
  if (fields.length + bodies.length === 0) return null;
  return {
    ask: ask.trim(),
    ...(kind === "mail" ? { kind } : {}),
    lang: lang === "ru" ? "ru" : "en",
    rows: fields,
    texts: bodies,
  };
}

/** Longer than this a text is folded, and says how much of it there is. */
const FOLD_CHARS = 700;
const FOLD_LINES = 12;
export const isLongText = (text: string): boolean =>
  text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES;

/** A file or a page the service named by its link; any other address stays words. */
export const linkOfRow = (value: string): string | null =>
  /^https:\/\/(?:drive\.google\.com|www\.notion\.so)\/\S+$/.test(value) ? value : null;

export const ACTION_TEXT = {
  en: {
    whole: (count: string) => `Show all of it (${count} characters)`,
    fold: "Show less",
    details: "Details",
    hide: "Hide",
    closed: "Closed",
    answered: "Answered.",
    answeredTask: "Answered · the task picked up from here.",
  },
  ru: {
    whole: (count: string) => `Показать целиком (знаков: ${count})`,
    fold: "Свернуть",
    details: "Подробнее",
    hide: "Свернуть",
    closed: "Закрыто",
    answered: "Ответ принят.",
    answeredTask: "Ответ принят, задача продолжается.",
  },
} as const;
