/**
 * Turns the live words of a dictation take into what happens in the document:
 * final text, grey draft words, a command, or a phrase for the bot's brain.
 *
 * Words arrive as the speech-to-text stream has them: segments it has
 * committed (after its own silence) and the words still being heard. A
 * "phrase" is what was said since the last pause; the host calls `pause()`
 * when no new word came for 0.4 s (rule а). Only a phrase that is a command
 * as a whole is one; the text said before it is placed first, so the order on
 * the page is the order of speech.
 *
 * Pure (no DOM, no timers) so it is tested on its own.
 *
 * @module appCommands/dictationPlanner
 */
import type { AppCommandId } from "@t3tools/shared/appCommands";

import {
  COMMAND_PAUSE_MS,
  classifyDictationPhrase,
  type GrammarContext,
  type MatchedCommand,
} from "./commandGrammar";

export type DictationAction =
  | { readonly type: "text"; readonly text: string }
  | { readonly type: "draft"; readonly text: string }
  | {
      readonly type: "command";
      readonly command: MatchedCommand;
      readonly phrase: string;
      /** Run on the words still being heard; a `rollback` may follow. */
      readonly speculative?: boolean;
    }
  /** The speculative command was wrong (the phrase went on or changed): undo it. */
  | { readonly type: "rollback"; readonly commandId: string }
  | { readonly type: "brain"; readonly botId: string | null; readonly text: string };

function wordsOf(text: string): string[] {
  return text.split(/\s+/).filter((word) => word.length > 0);
}

/**
 * Fixed phrases with a sure way back run on the draft words at once (the
 * final words arrive ~0.2 s after speech ends, the pause rule needs 0.4 s);
 * the pause or the stream's commit confirms them, more words roll them back.
 * Phrases with an argument ("заголовок: …") wait for the pause.
 */
const SPECULATIVE = new Set<AppCommandId>(["doc.new_paragraph", "doc.delete_last", "panel.close"]);

interface Speculation {
  readonly start: number;
  readonly end: number;
  readonly key: string;
  readonly commandId: AppCommandId;
}

/** Speech-to-text after a long silence commits the segment: that silence is ≥ 1 s. */
const COMMIT_PAUSE_MS = 1_000;

export class DictationPlanner {
  private words: string[] = [];
  private committedWords = 0;
  /** Words placed in the document or spent on commands/brain. */
  private handled = 0;
  /** Where the current phrase starts (the last pause). */
  private boundary = 0;
  private lastDraft = "";
  private speculation: Speculation | null = null;

  constructor(
    private readonly options: {
      readonly context: () => GrammarContext;
      /** Rule (в): true once → the next phrase goes to the brain. */
      readonly takeNextToBrain: () => boolean;
    },
  ) {}

  /** New words from the stream. Returns what to do now. */
  update(committed: readonly string[], partial: string): DictationAction[] {
    const committedText = committed.join(" ");
    const committedWords = wordsOf(committedText);
    this.words = [...committedWords, ...wordsOf(partial)];
    const actions: DictationAction[] = [];
    actions.push(...this.checkSpeculation());
    // The stream committed the command's words after its own silence: confirmed.
    if (this.speculation && committedWords.length >= this.speculation.end) {
      this.boundary = Math.max(this.boundary, this.speculation.end);
      this.speculation = null;
    }
    if (committedWords.length > this.committedWords) {
      const end = committedWords.length;
      this.committedWords = end;
      actions.push(...this.settle(end, COMMIT_PAUSE_MS));
    }
    if (!this.speculation) actions.push(...this.speculate());
    actions.push(...this.draftAction());
    return actions;
  }

  private phraseKey(start: number, end: number): string {
    return this.words
      .slice(start, end)
      .join(" ")
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .trim();
  }

  /** Words still being heard that are, as a whole, a fixed command: run it now. */
  private speculate(): DictationAction[] {
    const start = Math.max(this.boundary, this.handled);
    const end = this.words.length;
    if (end <= start) return [];
    const phrase = this.words.slice(start, end).join(" ");
    const kind = classifyDictationPhrase(phrase, {
      context: this.options.context(),
      pauseAfterMs: COMMAND_PAUSE_MS,
    });
    if (kind.kind !== "command" || !SPECULATIVE.has(kind.command.id)) return [];
    const actions = this.placeText(start);
    this.handled = end;
    this.speculation = { start, end, key: this.phraseKey(start, end), commandId: kind.command.id };
    actions.push({ type: "command", command: kind.command, phrase, speculative: true });
    return actions;
  }

  /** More words after a speculative command, or different ones: it was not a command. */
  private checkSpeculation(): DictationAction[] {
    const speculation = this.speculation;
    if (!speculation) return [];
    const same =
      this.words.length === speculation.end &&
      this.phraseKey(speculation.start, speculation.end) === speculation.key;
    if (same) return [];
    this.speculation = null;
    this.handled = speculation.start;
    return [{ type: "rollback", commandId: speculation.commandId }];
  }

  /** No new words for `COMMAND_PAUSE_MS`: the phrase so far is complete. */
  pause(): DictationAction[] {
    if (this.speculation) {
      // Confirmed: nothing more was said.
      this.boundary = Math.max(this.boundary, this.speculation.end);
      this.speculation = null;
      return [];
    }
    const end = this.words.length;
    if (end <= this.boundary) return [];
    const phraseStart = Math.max(this.boundary, this.handled);
    this.boundary = end;
    const phrase = this.words.slice(phraseStart, end).join(" ");
    const kind = classifyDictationPhrase(phrase, {
      context: this.options.context(),
      pauseAfterMs: COMMAND_PAUSE_MS,
      nextPhraseToBrain: false,
    });
    if (kind.kind === "text") return [];
    // A command (or an address to the bot) after a pause: the words before it go in first.
    const actions = this.placeText(phraseStart);
    this.handled = end;
    actions.push(
      kind.kind === "command"
        ? { type: "command", command: kind.command, phrase }
        : { type: "brain", botId: kind.botId, text: kind.text },
    );
    actions.push(...this.draftAction());
    return actions;
  }

  /** The take is over: `finalText` is everything heard. */
  finish(finalText: string | null): DictationAction[] {
    const confirmed = this.speculation;
    this.speculation = null;
    if (confirmed) this.boundary = Math.max(this.boundary, confirmed.end);
    if (finalText !== null) {
      const finalWords = wordsOf(finalText);
      // The final text replaces the stream's words when it covers them.
      if (finalWords.length >= this.handled) this.words = finalWords;
    }
    const actions = this.settle(this.words.length, COMMIT_PAUSE_MS);
    actions.push({ type: "draft", text: "" });
    this.lastDraft = "";
    return actions;
  }

  /** Words up to `end` are final and followed by a pause. */
  private settle(end: number, pauseMs: number): DictationAction[] {
    if (end <= this.handled) return [];
    const phraseStart = Math.max(this.boundary, this.handled);
    const actions: DictationAction[] = [];
    if (phraseStart < end) {
      const phrase = this.words.slice(phraseStart, end).join(" ");
      const kind = classifyDictationPhrase(phrase, {
        context: this.options.context(),
        pauseAfterMs: pauseMs,
        nextPhraseToBrain: this.options.takeNextToBrain(),
      });
      if (kind.kind !== "text") {
        actions.push(...this.placeText(phraseStart));
        this.handled = end;
        this.boundary = Math.max(this.boundary, end);
        actions.push(
          kind.kind === "command"
            ? { type: "command", command: kind.command, phrase }
            : { type: "brain", botId: kind.botId, text: kind.text },
        );
        return actions;
      }
    }
    actions.push(...this.placeText(end));
    this.boundary = Math.max(this.boundary, end);
    return actions;
  }

  private placeText(upTo: number): DictationAction[] {
    if (upTo <= this.handled) return [];
    const text = this.words.slice(this.handled, upTo).join(" ");
    this.handled = upTo;
    return text.length > 0 ? [{ type: "text", text }] : [];
  }

  private draftAction(): DictationAction[] {
    const draft = this.words.slice(this.handled).join(" ");
    if (draft === this.lastDraft) return [];
    this.lastDraft = draft;
    return [{ type: "draft", text: draft }];
  }
}
