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
  /** `undo: false` — the command left nothing to undo; only its words come back as text. */
  | { readonly type: "rollback"; readonly commandId: string; readonly undo: boolean }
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
const SPECULATIVE = new Set<AppCommandId>([
  "doc.new_paragraph",
  "doc.delete_last",
  "panel.close",
  "doc.mark_version",
]);
/**
 * Harmless to run on words that may change, with nothing to undo: saving a
 * version (at once), stopping (at a pause; never on the first draft word —
 * "Стоп-кран…" is text). If the words go on ("Stop" → "Stop dictation"), they
 * are read again as one phrase.
 */
const HARMLESS_ON_DRAFT = new Set<AppCommandId>(["doc.mark_version", "app.stop"]);
/** "Heading." — the stream ends a sentence after the keyword; the heading's words follow. */
const HEADING_WORD = /^(?:заголовок|подзаголовок|heading|header|subheading|title)[.!…]$/iu;

interface Speculation {
  readonly start: number;
  readonly end: number;
  readonly key: string;
  readonly commandId: AppCommandId;
}

/** Speech-to-text after a long silence commits the segment: that silence is ≥ 1 s. */
const COMMIT_PAUSE_MS = 1_000;

/** A word that ends a sentence: speech-to-text puts the stop where the speaker paused. */
const SENTENCE_END = /[.!?…]["»”)]*$/u;

export class DictationPlanner {
  private words: string[] = [];
  private committedWords = 0;
  /** Words placed in the document or spent on commands/brain. */
  private handled = 0;
  /** Where the current phrase starts: the last real pause (silence in the microphone). */
  private boundary = 0;
  private lastDraft = "";
  /**
   * A pause heard while the words were still a draft ("Новый об…"): it counts
   * as the phrase's start only while those words stay as they were.
   */
  private draftBoundary: {
    readonly start: number;
    readonly end: number;
    readonly key: string;
  } | null = null;
  /** Where the last command's words ended and its last word ("Сохрани"), for the stretch below. */
  private lastCommand: { readonly end: number; readonly word: string } | null = null;
  /** A command run on words that may still change; their change rolls it back. */
  private speculation: Speculation | null = null;

  constructor(
    private readonly options: {
      readonly context: () => GrammarContext;
      /** Rule (в): true once → the next phrase goes to the brain. */
      readonly takeNextToBrain: () => boolean;
      /** Whether a command has a way back (only those may run on words that may change). */
      readonly undoable?: (id: AppCommandId) => boolean;
    },
  ) {}

  /** New words from the stream. Returns what to do now. */
  update(committed: readonly string[], partial: string): DictationAction[] {
    const committedWords = wordsOf(committed.join(" "));
    this.words = [...committedWords, ...wordsOf(partial)];
    this.checkDraftBoundary(committedWords.length);
    const actions: DictationAction[] = [];
    actions.push(...this.checkSpeculation());
    // The stream committed the command's words after its own silence: confirmed.
    if (this.speculation && committedWords.length >= this.speculation.end) this.confirm();
    if (committedWords.length > this.committedWords) {
      const end = committedWords.length;
      this.committedWords = end;
      actions.push(...this.settle(end, COMMIT_PAUSE_MS));
    }
    if (!this.speculation) actions.push(...this.speculate());
    actions.push(...this.draftAction());
    return actions;
  }

  /** The draft words before a pause changed: that pause was inside the phrase. */
  private checkDraftBoundary(committedCount: number): void {
    const soft = this.draftBoundary;
    if (!soft) return;
    const same = this.words.length >= soft.end && this.phraseKey(soft.start, soft.end) === soft.key;
    if (!same) {
      this.draftBoundary = null;
      return;
    }
    if (committedCount >= soft.end) {
      // The stream kept those words: the pause was real.
      this.boundary = Math.max(this.boundary, soft.end);
      this.draftBoundary = null;
    }
  }

  /**
   * Where the phrase ending at `end` starts: after the last real pause, the
   * last sentence end inside it, or what is already placed — whichever is later.
   */
  private phraseStart(end: number): number {
    let start = Math.max(this.handled, this.boundary, this.draftBoundary?.end ?? 0);
    if (start >= end) start = Math.max(this.handled, this.boundary);
    for (let i = end - 2; i >= start; i -= 1) {
      const word = this.words[i] ?? "";
      if (SENTENCE_END.test(word) && !HEADING_WORD.test(word)) {
        start = i + 1;
        break;
      }
    }
    return start;
  }

  private phraseKey(start: number, end: number): string {
    return this.words
      .slice(start, end)
      .join(" ")
      .toLowerCase()
      .replace(/[^\p{L}\p{N} ]/gu, "")
      .trim();
  }

  private classify(start: number, end: number, pauseAfterMs: number, toBrain = false) {
    return classifyDictationPhrase(this.words.slice(start, end).join(" "), {
      context: this.options.context(),
      pauseAfterMs,
      nextPhraseToBrain: toBrain,
    });
  }

  /** Text before the phrase, then the command (or the brain) — the order of speech. */
  private apply(
    start: number,
    end: number,
    kind: Exclude<ReturnType<DictationPlanner["classify"]>, { kind: "text" }>,
    mayChange: boolean,
  ): DictationAction[] {
    const actions = this.placeText(start);
    this.handled = end;
    const phrase = this.words.slice(start, end).join(" ");
    if (kind.kind === "brain") {
      this.boundary = Math.max(this.boundary, end);
      actions.push({ type: "brain", botId: kind.botId, text: kind.text });
      return actions;
    }
    this.lastCommand = { end, word: this.words[end - 1] ?? "" };
    const harmless = HARMLESS_ON_DRAFT.has(kind.command.id);
    const reversible = harmless || (this.options.undoable?.(kind.command.id) ?? true);
    if (mayChange && reversible) {
      this.speculation = {
        start,
        end,
        key: this.phraseKey(start, end),
        commandId: kind.command.id,
      };
      actions.push({ type: "command", command: kind.command, phrase, speculative: true });
    } else {
      this.boundary = Math.max(this.boundary, end);
      actions.push({ type: "command", command: kind.command, phrase });
    }
    return actions;
  }

  private confirm(): void {
    if (!this.speculation) return;
    this.boundary = Math.max(this.boundary, this.speculation.end);
    this.speculation = null;
  }

  /** Words still being heard that are, as a whole, a fixed command: run it now. */
  private speculate(): DictationAction[] {
    const end = this.words.length;
    const start = this.phraseStart(end);
    if (end <= start) return [];
    const kind = this.classify(start, end, COMMAND_PAUSE_MS);
    if (kind.kind !== "command" || !SPECULATIVE.has(kind.command.id)) return [];
    return this.apply(start, end, kind, true);
  }

  /** More words after a command run on changing words, or different ones: it was not one. */
  private checkSpeculation(): DictationAction[] {
    const speculation = this.speculation;
    if (!speculation) return [];
    const same =
      this.words.length === speculation.end &&
      this.phraseKey(speculation.start, speculation.end) === speculation.key;
    if (same) return [];
    this.speculation = null;
    this.handled = speculation.start;
    return [
      {
        type: "rollback",
        commandId: speculation.commandId,
        undo: !HARMLESS_ON_DRAFT.has(speculation.commandId),
      },
    ];
  }

  /**
   * A real pause (the host checks: no voice in the microphone for 0.4 s and no
   * new words for 0.3 s): the phrase so far is complete.
   */
  pause(): DictationAction[] {
    if (this.speculation) {
      this.confirm();
      return [];
    }
    const end = this.words.length;
    if (end <= Math.max(this.boundary, this.handled)) return [];
    const start = this.phraseStart(end);
    const kind = this.classify(start, end, COMMAND_PAUSE_MS);
    if (kind.kind === "text") {
      if (end <= this.committedWords) this.boundary = end;
      else this.draftBoundary = { start, end, key: this.phraseKey(start, end) };
      return [];
    }
    // The stream may still revise these words: a reversible command waits for confirmation.
    const actions = this.apply(start, end, kind, end > this.committedWords);
    actions.push(...this.draftAction());
    return actions;
  }

  /** The take is over: `finalText` is everything heard. */
  finish(finalText: string | null): DictationAction[] {
    this.confirm();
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
    const start = this.phraseStart(end);
    if (start < end) {
      const kind = this.classify(start, end, pauseMs, this.options.takeNextToBrain());
      if (kind.kind !== "text") return this.apply(start, end, kind, false);
    }
    const actions = this.placeText(end);
    this.boundary = Math.max(this.boundary, end);
    return actions;
  }

  /**
   * A drawn-out last vowel the stream writes as its own word right after a
   * command ("Сохрани-и" → "Сохрани е."): not text.
   */
  private isStretchAfterCommand(upTo: number): boolean {
    const last = this.lastCommand;
    if (!last || this.handled !== last.end || upTo - this.handled !== 1) return false;
    const letters = (word: string) => word.toLowerCase().replace(/[^\p{L}]/gu, "");
    const word = this.words[this.handled] ?? "";
    const tail = letters(word);
    // A full stop of its own ("Новый абзац ." committed apart).
    if (tail.length === 0) return /^[.,!?…]+$/u.test(word);
    if (tail.length > 2) return false;
    // The same letters, or a lone vowel as a "sentence" of its own ("е.").
    return letters(last.word).endsWith(tail) || /^[аеёиоуыэюяaeiou]+[.!?…]$/iu.test(word);
  }

  private placeText(upTo: number): DictationAction[] {
    if (upTo <= this.handled) return [];
    if (this.isStretchAfterCommand(upTo)) {
      this.handled = upTo;
      return [];
    }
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
