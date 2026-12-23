/**
 * One line of words for a bot: what to change, an answer, what to do with it.
 * Enter sends, Shift+Enter breaks the line.
 *
 * @module components/uno2/FeedbackBox
 */
import { ArrowUpIcon } from "lucide-react";
import { useState } from "react";

import { Textarea } from "../ui/textarea";
import { QuietButton } from "./uno2Layout";

export function FeedbackBox(props: {
  readonly placeholder: string;
  readonly busy: boolean;
  readonly autoFocus?: boolean;
  readonly onSend: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const submit = async () => {
    const value = text.trim();
    if (!value || props.busy) return;
    if (await props.onSend(value)) setText("");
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
        onChange={(event) => setText(event.target.value)}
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
