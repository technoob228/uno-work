/**
 * Words being written to a task, with the question that was on screen when the
 * person began. They go to that question whatever is asked by the time they are
 * sent: the service then refuses them, and the words stay for the next try.
 *
 * @module uno2/answerDraft
 */
import { create } from "zustand";

import type { BotInboxItem } from "./types";

export interface AnswerDraft {
  readonly text: string;
  /** What the words are for; null until something is written, and after a refusal. */
  readonly seen: { readonly question: string | undefined } | null;
}

/** `refused`: the question is over; the next try goes to what is on screen by then. */
export type AnswerSent = "sent" | "refused" | "failed";

export const NO_DRAFT: AnswerDraft = { text: "", seen: null };

/** The draft after a change of its text, with `question` on screen. */
export function writeDraft(
  draft: AnswerDraft,
  text: string,
  question: string | undefined,
): AnswerDraft {
  return { text, seen: text.trim() ? (draft.seen ?? { question }) : null };
}

/** The question the draft answers when it is sent with `question` on screen. */
export function questionOfDraft(
  draft: AnswerDraft,
  question: string | undefined,
): string | undefined {
  return draft.seen ? draft.seen.question : question;
}

/** What is left in the box after a try. */
export function draftAfter(draft: AnswerDraft, sent: AnswerSent): AnswerDraft {
  if (sent === "sent") return NO_DRAFT;
  return sent === "refused" ? { ...draft, seen: null } : draft;
}

/**
 * The box was free while these words were on their way, and they weren't taken: they are back,
 * before whatever was written meanwhile.
 */
export function draftBack(
  went: AnswerDraft,
  now: AnswerDraft,
  sent: Exclude<AnswerSent, "sent">,
): AnswerDraft {
  const text = [went.text.trimEnd(), now.text.trimStart()].filter(Boolean).join("\n");
  return { text, seen: sent === "refused" ? null : went.seen };
}

// ── Replies in Needs you ────────────────────────────────────────────────────

/** A waiting question; `closed`: it no longer waits, only the words to it are left. */
export interface BotQuestionItem extends BotInboxItem {
  readonly closed?: boolean;
}

interface ReplyDraft extends AnswerDraft {
  readonly item: BotInboxItem;
}

type ReplyDrafts = Readonly<Record<string, ReplyDraft>>;

/** Kept outside the row: a question that is over leaves the list, the words to it don't. */
export const useReplyDrafts = create<{
  readonly drafts: ReplyDrafts;
  readonly write: (item: BotInboxItem, draft: AnswerDraft) => void;
}>((set) => ({
  drafts: {},
  write: (item, draft) =>
    set(({ drafts }) => {
      const { [item.id]: _before, ...others } = drafts;
      return { drafts: draft.text ? { ...others, [item.id]: { ...draft, item } } : others };
    }),
}));

/** The waiting questions and, before them, those that are over but still have words written. */
export function withReplyDrafts(
  items: readonly BotInboxItem[],
  drafts: ReplyDrafts,
): readonly BotQuestionItem[] {
  const waiting = new Set(items.map((item) => item.id));
  const left = Object.values(drafts).filter(
    ({ item, text }) => text.trim() && !waiting.has(item.id),
  );
  // First in the list: the box being typed in must not move, or it loses the caret.
  return left.length > 0
    ? [...left.map(({ item }) => ({ ...item, closed: true })), ...items]
    : items;
}
