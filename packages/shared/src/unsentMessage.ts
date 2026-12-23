/**
 * A message the agent didn't get because Uno Work restarted. The daemon sends
 * it by itself when it knows that (apps/server orchestration/unsentMessages.ts).
 * When it can't tell, the message gets this mark and the person decides.
 */
import type { EventId, MessageId, OrchestrationThreadActivity } from "@t3tools/contracts";

export const MESSAGE_NOT_SENT_ACTIVITY_KIND = "message.not-sent";
export const MESSAGE_SENT_AGAIN_ACTIVITY_KIND = "message.sent-again";

type MarkActivity = Pick<OrchestrationThreadActivity, "id" | "kind" | "payload">;

/** Marks of a message: shown on the message itself, not in the work log. */
export const isUnsentMessageActivity = ({ kind }: Pick<OrchestrationThreadActivity, "kind">) =>
  kind === MESSAGE_NOT_SENT_ACTIVITY_KIND || kind === MESSAGE_SENT_AGAIN_ACTIVITY_KIND;

/** Always the same map: most chats have no mark, and a new one would redraw them. */
const NONE: ReadonlyMap<MessageId, EventId> = new Map();

/** The messages marked as not sent, each with its mark. `activities` in their order. */
export function messagesNotSent(
  activities: ReadonlyArray<MarkActivity>,
): ReadonlyMap<MessageId, EventId> {
  if (!activities.some(isUnsentMessageActivity)) return NONE;
  const marks = new Map<MessageId, EventId>();
  for (const activity of activities) {
    if (!isUnsentMessageActivity(activity)) continue;
    const messageId = (activity.payload as { readonly messageId?: MessageId } | null)?.messageId;
    if (messageId === undefined) continue;
    if (activity.kind === MESSAGE_NOT_SENT_ACTIVITY_KIND) marks.set(messageId, activity.id);
    else marks.delete(messageId);
  }
  return marks;
}

/** One send per mark, however many devices press the button. */
export const sendAgainCommandId = (mark: EventId) => `send-again:${mark}`;
