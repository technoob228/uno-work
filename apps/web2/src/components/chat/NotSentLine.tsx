import type { EventId, MessageId } from "@t3tools/contracts";
import { CircleAlertIcon } from "lucide-react";
import { useState } from "react";

import { Button } from "../ui/button";

/** The messages the agent may not have, each with its mark, and how to send one again. */
export interface NotSent {
  readonly messages: ReadonlyMap<MessageId, EventId>;
  readonly sendAgain: (messageId: MessageId, mark: EventId) => Promise<void>;
}

/**
 * Under a message the agent may not have: Uno Work restarted while it was on
 * its way, and nobody can tell. The person sends it again, or leaves it.
 */
export function NotSentLine({
  messageId,
  notSent,
}: {
  messageId: MessageId;
  notSent: NotSent | undefined;
}) {
  const [sending, setSending] = useState(false);
  const mark = notSent?.messages.get(messageId);
  if (notSent === undefined || mark === undefined) return null;
  return (
    <div
      className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground"
      data-testid="message-not-sent"
      role="status"
    >
      <CircleAlertIcon aria-hidden className="size-3.5 shrink-0 text-destructive/80" />
      <span>Not sent: Uno Work restarted</span>
      <Button
        size="xs"
        variant="outline"
        type="button"
        disabled={sending}
        onClick={() => {
          setSending(true);
          void notSent.sendAgain(messageId, mark).finally(() => setSending(false));
        }}
      >
        Send again
      </Button>
    </div>
  );
}
