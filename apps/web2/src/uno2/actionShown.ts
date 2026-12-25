/**
 * What a connected service will do on the person's Allow, in parts: the
 * question, the fields and the texts that go out. The same stands in the
 * question of the card in words, for an app that doesn't draw it.
 *
 * @module uno2/actionShown
 */
import { bareAnswer, questionOfCard } from "./questionNumber";
import type { BotActionShown, BotChoiceCard, BotChoiceOption, BotMessage } from "./types";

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

/**
 * Longer than this a text is folded, and says how much of it there is. In the
 * panel (`tight`) sooner: the buttons under it must be in sight.
 */
const FOLD = { chars: 700, lines: 12 };
const FOLD_TIGHT = { chars: 240, lines: 5 };
export const isLongText = (text: string, tight = false): boolean => {
  const { chars, lines } = tight ? FOLD_TIGHT : FOLD;
  return text.length > chars || text.split("\n").length > lines;
};

/** The button that lets a connected service do it. */
export const allowsAction = (options: readonly BotChoiceOption[]): boolean =>
  options.some((option) => bareAnswer(option.value ?? "") === "approve_connector_action");

/**
 * The parts of a task's question, from its card in the chat: the last one with
 * this number that asks to the letter the same.
 */
export function showsOfQuestion(
  messages: readonly Pick<BotMessage, "cards">[],
  questionId: string,
  question: string,
): BotActionShown | null {
  const card = messages
    .flatMap(({ cards }) => cards ?? [])
    .findLast(
      (one): one is BotChoiceCard => one.kind === "choice" && questionOfCard(one) === questionId,
    );
  return card?.question === question ? actionShownOf(card) : null;
}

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
