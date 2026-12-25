/**
 * The one optional button after a dictation: the words are in the box already,
 * this keeps the sound too. Not pressed, it leaves with the message.
 *
 * @module mediaCapture/SaveVoiceButton
 */
import { AudioLinesIcon } from "lucide-react";

import { cn } from "../lib/utils";

export function SaveVoiceButton(props: {
  readonly inProject: boolean;
  /** The icon alone, where the row has no room for words; `narrow`: only on a phone. */
  readonly compact?: boolean | "narrow" | undefined;
  readonly onSave: () => void;
}) {
  const label = props.inProject ? "Save voice to project" : "Save voice";
  return (
    <button
      type="button"
      // The caret stays in the box: the person may be typing on.
      onMouseDown={(event) => event.preventDefault()}
      onClick={props.onSave}
      aria-label={label}
      title="Keep the recording and send it with the message"
      data-testid="save-voice"
      className={cn(
        "inline-flex h-7 min-w-7 shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full text-xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
        props.compact === true ? "w-7" : "px-2",
        props.compact === "narrow" && "max-sm:w-7 max-sm:px-0",
      )}
    >
      <AudioLinesIcon className="size-3.5 shrink-0" />
      {props.compact === true ? null : (
        <span className={cn("whitespace-nowrap", props.compact && "max-sm:hidden")}>{label}</span>
      )}
    </button>
  );
}
