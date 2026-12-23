/**
 * A message the agent didn't get because Uno Work restarted. The daemon sends
 * it by itself when it knows that (apps/server orchestration/unsentMessages.ts).
 * When it can't tell, the message gets this mark and the person decides. So
 * does a message whose agent was restarted before it finished ("cut off").
 */
import type { EventId, MessageId, OrchestrationThreadActivity } from "@t3tools/contracts";

export const MESSAGE_NOT_SENT_ACTIVITY_KIND = "message.not-sent";
export const MESSAGE_SENT_AGAIN_ACTIVITY_KIND = "message.sent-again";

export interface UnsentMark {
  readonly id: EventId;
  /** The agent had the message, and was restarted before it finished. */
  readonly cutOff: boolean;
}

type MarkActivity = Pick<OrchestrationThreadActivity, "id" | "kind" | "payload">;

/** Marks of a message: shown on the message itself, not in the work log. */
export const isUnsentMessageActivity = ({ kind }: Pick<OrchestrationThreadActivity, "kind">) =>
  kind === MESSAGE_NOT_SENT_ACTIVITY_KIND || kind === MESSAGE_SENT_AGAIN_ACTIVITY_KIND;

/** Always the same map: most chats have no mark, and a new one would redraw them. */
const NONE: ReadonlyMap<MessageId, UnsentMark> = new Map();

/** The messages marked as not sent, each with its mark. `activities` in their order. */
export function messagesNotSent(
  activities: ReadonlyArray<MarkActivity>,
): ReadonlyMap<MessageId, UnsentMark> {
  if (!activities.some(isUnsentMessageActivity)) return NONE;
  const marks = new Map<MessageId, UnsentMark>();
  for (const activity of activities) {
    if (!isUnsentMessageActivity(activity)) continue;
    const { messageId, cutOff = false } = (activity.payload ?? {}) as {
      readonly messageId?: MessageId;
      readonly cutOff?: boolean;
    };
    if (messageId === undefined) continue;
    if (activity.kind === MESSAGE_NOT_SENT_ACTIVITY_KIND) {
      marks.set(messageId, { id: activity.id, cutOff });
    } else {
      marks.delete(messageId);
    }
  }
  return marks;
}

/** One send per mark, however many devices press the button. */
export const sendAgainCommandId = (mark: EventId) => `send-again:${mark}`;
