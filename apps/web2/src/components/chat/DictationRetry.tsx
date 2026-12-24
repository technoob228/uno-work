/**
 * A dictation that failed keeps its recording (useDictation): the error toast
 * and a small chip by the microphone send it again, or save it as a file.
 * Shared by the composers and the Quick Bar.
 */
import { RotateCcwIcon, XIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { toastManager } from "../ui/toast";

/** The dictation error toast; with Retry when the recording is kept. */
export function showDictationError(message: string, retry: (() => void) | null): void {
  if (retry === null) {
    toastManager.add({ type: "error", title: "Dictation failed.", description: message });
    return;
  }
  const id = toastManager.add({
    type: "error",
    title: "Dictation failed.",
    description: message,
    actionProps: {
      children: "Retry",
      onClick: () => {
        toastManager.close(id);
        retry();
      },
    },
  });
}

/** "Retry" and "Save" by the microphone while a failed recording is kept. */
export function DictationRetryChip({
  onRetry,
  onSave,
  saved = false,
  onDiscard,
  className,
}: {
  readonly onRetry: () => void;
  /** Keeps the recording as a file, words or not. */
  readonly onSave?: (() => void) | undefined;
  readonly saved?: boolean;
  readonly onDiscard: () => void;
  readonly className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex h-7 shrink-0 items-center rounded-full border border-destructive/30 bg-destructive/8 text-xs text-destructive",
        className,
      )}
      data-testid="dictation-retry-chip"
    >
      <button
        type="button"
        onClick={onRetry}
        title="The recording is kept: send it again"
        className="inline-flex h-full cursor-pointer items-center gap-1 rounded-l-full pr-1 pl-2.5 hover:bg-destructive/10"
        data-testid="dictation-retry"
      >
        <RotateCcwIcon className="size-3" />
        Retry
      </button>
      {onSave ? (
        <button
          type="button"
          onClick={onSave}
          disabled={saved}
          title="Save the recording as a file"
          className="inline-flex h-full cursor-pointer items-center px-1.5 hover:bg-destructive/10 disabled:cursor-default disabled:hover:bg-transparent"
          data-testid="dictation-retry-save"
        >
          {saved ? "Saved" : "Save"}
        </button>
      ) : null}
      <button
        type="button"
        onClick={onDiscard}
        aria-label="Discard the recording"
        title="Discard the recording"
        className="inline-flex h-full cursor-pointer items-center rounded-r-full pr-2 pl-1 hover:bg-destructive/10"
        data-testid="dictation-retry-discard"
      >
        <XIcon className="size-3" />
      </button>
    </span>
  );
}
