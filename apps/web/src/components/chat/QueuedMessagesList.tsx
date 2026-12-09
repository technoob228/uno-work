/**
 * "Up next" at the end of the feed: what the person wrote while the agent was
 * working (queuedMessageStore.ts). Each message waits as a quiet bubble on the
 * person's side with Send now · Edit · Delete (row layout after upstream
 * QueuedRunsControl.tsx, bd3287b640). A queue that doesn't go by itself
 * (Stop, a failed turn) says so and has one Resume for all of it (09.12).
 */
import { ArrowUpIcon, PencilIcon, PlayIcon, Trash2Icon } from "lucide-react";
import { memo } from "react";

import { extractQuotes } from "../../lib/chatQuotes";
import { type QueuedChatMessage, type QueuePause } from "../../queuedMessageStore";

/** What the person wrote, with a word for the quotes that go with it. */
function queuedMessageText(text: string): string {
  const { text: own, quotes } = extractQuotes(text);
  if (quotes.length === 0) return own;
  const count = quotes.length === 1 ? "1 quote" : `${quotes.length} quotes`;
  return own ? `${own}\n+ ${count}` : count;
}

/** The line under a waiting message: what it waits for, truthfully (T48, T71). */
export function queuedMessageStatus(input: {
  readonly hold: boolean;
  readonly index: number;
  readonly pause: QueuePause;
  /** A card's answer: it goes at once, not after the turn (T71). */
  readonly steer?: boolean;
  /** The agent asks the person something (an approval, a question). */
  readonly waitingForPerson?: boolean;
}): string {
  if (input.hold) return "Paused: press Resume or Send now to let it go";
  if (input.steer) {
    return input.waitingForPerson ? "Sends once you allow or deny the request above" : "Sending…";
  }
  if (input.index > 0) return "Sends after the one above";
  if (input.pause === "error") {
    return "Paused: the last turn didn't finish. Resume or Send now to go on";
  }
  if (input.pause === "person") return "Sends once you allow or deny the request above";
  return "The agent is still working: this goes by itself the moment it's done";
}

export const QueuedMessagesList = memo(function QueuedMessagesList({
  messages,
  pause = null,
  waitingForPerson = false,
  canResume = false,
  onResume,
  onSendNow,
  onEdit,
  onDelete,
}: {
  messages: ReadonlyArray<QueuedChatMessage>;
  /** Why the first message isn't going though the agent is done (queuePause). */
  pause?: QueuePause;
  waitingForPerson?: boolean;
  /** Nothing goes by itself, but the person can let it (canResumeQueue). */
  canResume?: boolean;
  onResume?: () => void;
  onSendNow: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
}) {
  if (messages.length === 0) return null;
  return (
    <div className="flex flex-col items-end gap-2 pb-3" data-testid="queued-messages">
      <div className="flex items-center gap-3 pr-1 text-[11px] text-muted-foreground">
        <p className="font-medium">{canResume ? "Up next · paused" : "Up next"}</p>
        {canResume && onResume ? (
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 font-medium text-foreground hover:bg-secondary"
            title="Let the waiting messages go again, one per finished turn"
            onClick={onResume}
            data-testid="queued-messages-resume"
          >
            <PlayIcon className="size-3" />
            Resume
          </button>
        ) : null}
      </div>
      {messages.map((message, index) => (
        <div
          key={message.id}
          className="group max-w-[80%] rounded-2xl rounded-br-sm border border-dashed border-border bg-secondary/40 px-4 py-2.5"
          data-testid="queued-message"
        >
          <p className="line-clamp-4 whitespace-pre-wrap wrap-break-word text-sm leading-relaxed text-foreground/80">
            {queuedMessageText(message.text)}
          </p>
          <div className="mt-1.5 flex flex-wrap items-center justify-end gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
            <span className="mr-auto">
              {queuedMessageStatus({
                hold: message.hold === true,
                index,
                pause,
                steer: message.steer === true,
                waitingForPerson,
              })}
            </span>
            <button
              type="button"
              className="inline-flex items-center gap-1 font-medium text-foreground hover:underline"
              title="Send it now, while the agent is still working"
              onClick={() => onSendNow(message.id)}
            >
              <ArrowUpIcon className="size-3" />
              Send now
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 hover:text-foreground"
              title="Back into the message box to change it"
              onClick={() => onEdit(message.id)}
            >
              <PencilIcon className="size-3" />
              Edit
            </button>
            <button
              type="button"
              className="inline-flex items-center gap-1 hover:text-foreground"
              onClick={() => onDelete(message.id)}
            >
              <Trash2Icon className="size-3" />
              Delete
            </button>
          </div>
        </div>
      ))}
    </div>
  );
});
