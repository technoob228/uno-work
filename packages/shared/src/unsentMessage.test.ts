import { EventId, MessageId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  MESSAGE_NOT_SENT_ACTIVITY_KIND,
  MESSAGE_SENT_AGAIN_ACTIVITY_KIND,
  messagesNotSent,
} from "./unsentMessage.ts";

const activity = (id: string, kind: string, messageId?: string, more = {}) => ({
  id: EventId.make(id),
  kind,
  payload: messageId === undefined ? null : { messageId, ...more },
});

describe("messagesNotSent", () => {
  it("a message is marked until it is sent again, and can be marked once more", () => {
    const lost = activity("not-sent:1", MESSAGE_NOT_SENT_ACTIVITY_KIND, "one");
    const other = activity("not-sent:2", MESSAGE_NOT_SENT_ACTIVITY_KIND, "two");
    const again = activity("event-3", MESSAGE_SENT_AGAIN_ACTIVITY_KIND, "one");
    const lostAgain = activity("not-sent:4", MESSAGE_NOT_SENT_ACTIVITY_KIND, "one", {
      cutOff: true,
    });
    const one = MessageId.make("one");
    const two = MessageId.make("two");
    expect([...messagesNotSent([lost, other])]).toEqual([
      [one, { id: lost.id, cutOff: false }],
      [two, { id: other.id, cutOff: false }],
    ]);
    expect([...messagesNotSent([lost, other, again])]).toEqual([
      [two, { id: other.id, cutOff: false }],
    ]);
    expect(messagesNotSent([lost, other, again, lostAgain]).get(one)).toEqual({
      id: lostAgain.id,
      cutOff: true,
    });
  });

  it("a chat with no marks always gets the same empty map", () => {
    const work = activity("event-1", "tool.completed");
    expect(messagesNotSent([work])).toBe(messagesNotSent([]));
    expect(messagesNotSent([activity("event-2", MESSAGE_NOT_SENT_ACTIVITY_KIND)]).size).toBe(0);
  });
});
