/**
 * Loom Work on Home: "Show the agent" next to "Add a project". The recording
 * lives under Home's own key until the person sends; then it moves to the new
 * chat Home starts, and that chat sends it like any recording made there.
 */
import { type RecordingItem, recordingReadiness } from "./pipeline";
import { prefilledInstruction } from "./recordingLogic";

/** The store key of Home's recording on one computer. */
export function homeRecordingKey(environmentId: string): string {
  return `home:${environmentId}`;
}

/**
 * Once the agent has watched it, the person's words go into Home's box —
 * once, and only into an empty box. `text` = what goes in (null = leave it).
 */
export function homeRecordingPrefill(
  item: RecordingItem | null,
  currentText: string,
): { readonly mark: boolean; readonly text: string | null } {
  if (!item || item.prefilled) return { mark: false, text: null };
  if (item.watch.status !== "done" && item.watch.status !== "skipped") {
    return { mark: false, text: null };
  }
  return {
    mark: true,
    text: currentText.trim().length === 0 ? prefilledInstruction(item.watch.speech) : null,
  };
}

/**
 * "With the agent": after Done the recording goes to the bot by itself, with
 * the person's own words as the message. `wait` = still being watched;
 * `stay` = Send is the person's: something else is in the box already, or the
 * agent didn't see or hear all of it.
 */
export function recordingGoesNow(
  item: RecordingItem | null,
  box: { readonly text: string; readonly attachments: number },
):
  | { readonly kind: "none" }
  | { readonly kind: "wait" }
  | { readonly kind: "stay" }
  | { readonly kind: "send"; readonly text: string } {
  if (!item?.sendWhenReady) return { kind: "none" };
  if (item.watch.status === "waiting" || item.watch.status === "running") return { kind: "wait" };
  if (item.watch.status !== "done" || (item.watch.missed?.length ?? 0) > 0) return { kind: "stay" };
  if (box.text.trim().length > 0 || box.attachments > 0) return { kind: "stay" };
  const readiness = recordingReadiness(item);
  if (readiness.busy) return { kind: "wait" };
  if (!readiness.ready) return { kind: "stay" };
  return { kind: "send", text: prefilledInstruction(item.watch.speech) };
}

/** Can Home start the chat now: nothing to send, wait for the recording, or go. */
export function homeSendCheck(input: {
  readonly text: string;
  readonly attachments: number;
  readonly recording: RecordingItem | null;
}):
  | { readonly kind: "empty" }
  | { readonly kind: "blocked"; readonly message: string }
  | { readonly kind: "send" } {
  if (input.text.trim().length === 0 && input.attachments === 0 && !input.recording) {
    return { kind: "empty" };
  }
  if (input.recording) {
    const readiness = recordingReadiness(input.recording);
    if (!readiness.ready) {
      return { kind: "blocked", message: readiness.blocking ?? "Wait for the recording." };
    }
  }
  return { kind: "send" };
}
