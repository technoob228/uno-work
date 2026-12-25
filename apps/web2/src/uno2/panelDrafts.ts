/**
 * Words being written in the right panel, kept per bot and per place (the task
 * list, one task, one tab). Going to another tab, task or bot takes the box off
 * the screen, not the words: they wait where they were written and never end up
 * in another bot's box.
 *
 * @module uno2/panelDrafts
 */
import { create } from "zustand";

import { type AnswerDraft, type AnswerSent, NO_DRAFT } from "./answerDraft";

export const usePanelDrafts = create<{
  readonly drafts: Readonly<Record<string, AnswerDraft>>;
  readonly write: (key: string, next: (draft: AnswerDraft) => AnswerDraft) => void;
  /** Answers on their way. Kept here, not in the box: it may be left and opened again meanwhile. */
  readonly answering: Readonly<Record<string, boolean>>;
  readonly setAnswering: (key: string, on: boolean) => void;
}>((set) => ({
  drafts: {},
  answering: {},
  setAnswering: (key, on) => set(({ answering }) => ({ answering: { ...answering, [key]: on } })),
  write: (key, next) =>
    set(({ drafts }) => {
      const draft = next(drafts[key] ?? NO_DRAFT);
      const { [key]: _before, ...others } = drafts;
      return { drafts: draft.text ? { ...others, [key]: draft } : others };
    }),
}));

export function panelDraft(key: string): AnswerDraft {
  return usePanelDrafts.getState().drafts[key] ?? NO_DRAFT;
}

/**
 * What stays in the box once a try to send `sent` is over. Words added while it
 * was on its way are never lost, and what didn't go out comes back in front.
 */
export function draftAfterSend(
  current: AnswerDraft,
  sent: AnswerDraft,
  result: AnswerSent,
): AnswerDraft {
  if (result === "sent") {
    if (!current.text.startsWith(sent.text)) return current;
    const rest = current.text.slice(sent.text.length).trimStart();
    return rest ? { text: rest, seen: current.seen } : NO_DRAFT;
  }
  const text = current.text.startsWith(sent.text)
    ? current.text
    : [sent.text, current.text].filter((part) => part.trim()).join("\n");
  // Refused: the question is over, the next try goes to what is on screen by then.
  return { text, seen: result === "refused" ? null : sent.seen };
}
