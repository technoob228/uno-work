/**
 * One line of words for a bot: what to change, an answer, what to do with it.
 * Enter sends, Shift+Enter breaks the line.
 *
 * @module components/uno2/FeedbackBox
 */
import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import {
  type AnswerSent,
  draftAfter,
  NO_DRAFT,
  questionOfDraft,
  writeDraft,
} from "../../uno2/answerDraft";
import { Textarea } from "../ui/textarea";
import { QuietButton } from "./uno2Layout";

export function FeedbackBox(props: {
  readonly placeholder: string;
  readonly busy: boolean;
  readonly autoFocus?: boolean;
  /** The number of the question on screen, when the words may answer one. */
  readonly question?: string | undefined;
  /** Words stand in the box, or no longer do. */
  readonly onTyping?: (typing: boolean) => void;
  /** `question`: the one that was on screen when the person began to write. */
  readonly onSend: (text: string, question?: string) => Promise<AnswerSent>;
}) {
  const [draft, setDraft] = useState(NO_DRAFT);
  const { text } = draft;
  const change = (next: string) => {
    setDraft(writeDraft(draft, next, props.question));
    props.onTyping?.(next.trim() !== "");
  };
  const submit = async () => {
    const value = text.trim();
    if (!value || props.busy) return;
    const sent = await props.onSend(value, questionOfDraft(draft, props.question));
    // They may have gone on writing meanwhile.
    setDraft((current) => draftAfter(current, sent));
    if (sent === "sent") props.onTyping?.(false);
  };
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        size="sm"
        autoFocus={props.autoFocus}
        value={text}
        onChange={(event) => change(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        data-testid="task-feedback"
      />
      <QuietButton
        type="submit"
        aria-label="Send"
        disabled={props.busy || !text.trim()}
        data-testid="task-feedback-send"
        className="px-2"
      >
        <ArrowUpIcon />
      </QuietButton>
    </form>
  );
}
