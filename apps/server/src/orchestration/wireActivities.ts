/**
 * What a chat's tool steps look like on the wire to a client.
 *
 * Harnesses put whole files into a step's payload: a screenshot the agent
 * looked at arrives as base64, once in `tool.updated` and again in
 * `tool.completed`. No client reads those bytes (the step's row is drawn from
 * its text), yet they went out with every open of the chat, in one frame.
 * Measured 22.12 on real chats: 19 MB with the pictures, 2.5–3.7 MB without.
 * On an ordinary connection such a chat opened slowly or never: the socket
 * hears nothing until the whole frame is in, and 30–40 s of silence count as a
 * dead connection, so the download started over.
 *
 * Only the copy sent to the client changes; the database keeps everything.
 *
 * @module orchestration/wireActivities
 */
import type {
  OrchestrationEvent,
  OrchestrationThread,
  OrchestrationThreadActivity,
} from "@t3tools/contracts";

/** Shorter strings are left alone: an id or a small icon costs nothing. */
export const WIRE_BINARY_MIN_CHARS = 4_096;

const DATA_URL_RE = /^data:[^,]{0,200};base64,/i;
/**
 * No text runs this long without a space, a dot, a quote or a new line. Lines of
 * numbers, words or hashes (`seq`, `git rev-list`) are a command's output, so a
 * new line means text, even though base64 may be wrapped.
 */
const BASE64_RE = /^[A-Za-z0-9+/_-]+={0,2}$/;

function isBinaryText(value: string): boolean {
  if (value.length < WIRE_BINARY_MIN_CHARS) return false;
  return (
    DATA_URL_RE.test(value.slice(0, 256)) || BASE64_RE.test(value.slice(0, WIRE_BINARY_MIN_CHARS))
  );
}

/** The same value without embedded files; the very same object when there are none. */
function withoutBinary(value: unknown): unknown {
  if (typeof value === "string") return isBinaryText(value) ? "" : value;
  if (Array.isArray(value)) {
    let copy: unknown[] | null = null;
    value.forEach((entry, index) => {
      const next = withoutBinary(entry);
      if (next !== entry) (copy ??= [...value])[index] = next;
    });
    return copy ?? value;
  }
  if (typeof value !== "object" || value === null) return value;
  let copy: Record<string, unknown> | null = null;
  for (const [key, entry] of Object.entries(value)) {
    const next = withoutBinary(entry);
    if (next !== entry) (copy ??= { ...value })[key] = next;
  }
  return copy ?? value;
}

export function toWireActivity(activity: OrchestrationThreadActivity): OrchestrationThreadActivity {
  if (!activity.kind.startsWith("tool.")) return activity;
  const payload = withoutBinary(activity.payload);
  return payload === activity.payload ? activity : { ...activity, payload };
}

export function toWireThread(thread: OrchestrationThread): OrchestrationThread {
  return { ...thread, activities: thread.activities.map(toWireActivity) };
}

export function toWireThreadEvent(event: OrchestrationEvent): OrchestrationEvent {
  if (event.type !== "thread.activity-appended") return event;
  const activity = toWireActivity(event.payload.activity);
  return activity === event.payload.activity
    ? event
    : { ...event, payload: { ...event.payload, activity } };
}
