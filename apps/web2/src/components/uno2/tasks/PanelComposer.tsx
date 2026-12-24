/**
 * The box at the bottom of a task's card, its report, a file or a page: words
 * about what is open above it. The same box answers a question in the list.
 * Enter sends, Shift+Enter breaks the line. Unsent words stay with the thing
 * they were written about, whatever is on top meanwhile, and with the question
 * that was on screen when they were begun.
 *
 * @module components/uno2/tasks/PanelComposer
 */
import { ArrowUpIcon, CheckIcon } from "lucide-react";
import { useState } from "react";

import {
  type AnswerSent,
  draftAfter,
  NO_DRAFT,
  questionOfDraft,
  writeDraft,
} from "../../../uno2/answerDraft";
import { NO_QUESTION } from "../../../uno2/questionNumber";
import { useOptionalPreviewPane } from "../../preview/PreviewPaneContext";
import { Textarea } from "../../ui/textarea";
import { TextAction } from "../uno2Layout";
import { changeDraft, draftOf, useTasksTabStore } from "./tasksTabStore";

export interface WordsBoxProps {
  /** What the words are about (`draftKey`): they wait there until they are sent. */
  readonly about: string;
  readonly placeholder: string;
  readonly busy?: boolean;
  readonly autoFocus?: boolean;
  /** The question on screen: its number, undefined when the service gave it none, NO_QUESTION. */
  readonly question: string | undefined;
  /** The words go into the chat and are seen there at once: the box is free at once too. */
  readonly intoChat: boolean;
  /** `question`: the one that was on screen when the person began to write. */
  readonly onSend: (text: string, question?: string) => Promise<AnswerSent>;
}

export function WordsBox(props: WordsBoxProps & { readonly onSent?: () => void }) {
  const { about, placeholder, busy = false, question } = props;
  const draft = useTasksTabStore((state) => draftOf(state, about));

  const submit = async () => {
    const text = draft.text.trim();
    if (!text || busy) return;
    const answers = questionOfDraft(draft, question);
    // Words that answer a question may be refused: they stay until they are taken.
    const free = props.intoChat && answers === NO_QUESTION;
    if (free) changeDraft(about, () => NO_DRAFT);
    const sent = await props.onSend(text, answers);
    changeDraft(about, (now) => {
      if (!free) return draftAfter(now, sent);
      // It didn't go: the words come back, unless something else is written by now.
      return sent === "sent" || now.text.trim() ? now : draft;
    });
    if (sent === "sent") props.onSent?.();
  };

  return (
    <form
      className="flex w-full min-w-0 items-end gap-1.5 rounded-xl border border-border bg-card py-1.5 ps-3 pe-1.5 transition-colors focus-within:border-ring"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        unstyled
        rows={1}
        autoFocus={props.autoFocus}
        value={draft.text}
        onChange={(event) => {
          const { value } = event.target;
          changeDraft(about, (now) => writeDraft(now, value, question));
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={placeholder}
        aria-label={placeholder}
        data-testid="task-feedback"
        className="block w-full min-w-0 flex-1 [&_textarea]:block [&_textarea]:max-h-40 [&_textarea]:min-h-7 [&_textarea]:resize-none [&_textarea]:bg-transparent [&_textarea]:px-0 [&_textarea]:py-1 [&_textarea]:text-[0.8125rem] [&_textarea]:leading-5 max-sm:[&_textarea]:min-h-9 max-sm:[&_textarea]:text-base"
      />
      <button
        type="submit"
        aria-label="Send"
        disabled={busy || !draft.text.trim()}
        data-testid="task-feedback-send"
        // ui-primitives-ok: the round arrow of a message box, as in the chat's composer
        className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-primary text-primary-foreground transition-opacity hover:bg-primary/90 disabled:cursor-default disabled:bg-muted disabled:text-muted-foreground max-sm:size-9 [&_svg]:size-4"
      >
        <ArrowUpIcon />
      </button>
    </form>
  );
}

export function PanelComposer(props: WordsBoxProps) {
  const { about } = props;
  const written = useTasksTabStore((state) => draftOf(state, about).text !== "");
  // On a phone the chat is under the panel: nothing else would say that the words went.
  const pane = useOptionalPreviewPane();
  const chatHidden = pane?.panelIsSheet === true;
  const [sentAbout, setSentAbout] = useState<string | null>(null);
  return (
    <div className="shrink-0 bg-background px-3 pt-1.5 pb-3" data-testid="panel-composer">
      {chatHidden && sentAbout === about && !written ? (
        <p className="flex items-center gap-1.5 px-1 pb-1.5 text-xs text-muted-foreground">
          <CheckIcon className="size-3.5 text-success" />
          Sent.
          <TextAction onClick={() => pane?.setOpen(false)} className="text-foreground">
            Back to chat
          </TextAction>
        </p>
      ) : null}
      <WordsBox {...props} onSent={() => setSentAbout(about)} />
    </div>
  );
}
