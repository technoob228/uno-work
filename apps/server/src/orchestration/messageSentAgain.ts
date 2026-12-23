import { EventId, type MessageId, type ThreadId } from "@t3tools/contracts";
import { MESSAGE_SENT_AGAIN_ACTIVITY_KIND } from "@t3tools/shared/unsentMessage";

/** A message that goes to the agent once more: the chat has it already, and gets no second copy. */
export const sentAgain = <Base>(
  base: Base,
  command: { readonly threadId: ThreadId; readonly message: { readonly messageId: MessageId } },
) => ({
  ...base,
  type: "thread.activity-appended" as const,
  payload: {
    threadId: command.threadId,
    activity: {
      id: EventId.make(crypto.randomUUID()),
      tone: "info" as const,
      kind: MESSAGE_SENT_AGAIN_ACTIVITY_KIND,
      summary: "Message sent again",
      payload: { messageId: command.message.messageId },
      turnId: null,
      // Our clock, as the "not sent" mark's: the later of the two counts.
      createdAt: new Date().toISOString(),
    },
  },
});
