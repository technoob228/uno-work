/**
 * "With the agent" while the person is elsewhere: they pressed Done from
 * another screen (the bar floats over everything), so the bot's box isn't
 * there to send the recording. This sends it to the bot; a chat whose box is
 * on screen sends it itself (useRecordingBox).
 */
import { useEffect } from "react";

import { toastManager } from "../components/ui/toast";
import { appendImagesToMessage, saveRecordingFrames } from "../components/uno2/botComposerImages";
import { realRawMediaWriterDeps } from "../mediaCapture/rawMediaRuntime";
import { readBotDraft } from "../uno2/botStreamState";
import { useBotMutations } from "../uno2/useUno2Data";
import { holdCapturing } from "./capturing";
import { recordingFrameAttachments, withFramesSent } from "./frameAttachments";
import { recordingGoesNow } from "./homeRecording";
import type { RecordingItem } from "./pipeline";
import { type RecordingForAgent, appendRecordingToPrompt } from "./recordingLogic";
import { useScreenRecordingStore } from "./recordingStore";

const boxesOnScreen = new Map<string, number>();

/** This box shows (and sends) the recording kept under `key`. */
export function useRecordingBox(key: string | null): void {
  useEffect(() => {
    if (key === null) return;
    boxesOnScreen.set(key, (boxesOnScreen.get(key) ?? 0) + 1);
    return () => {
      const left = (boxesOnScreen.get(key) ?? 1) - 1;
      if (left > 0) boxesOnScreen.set(key, left);
      else boxesOnScreen.delete(key);
    };
  }, [key]);
}

const BOT_KEY = "bot:";

/**
 * The message as the bot's own box makes it: a bot gets text only, so what the recording showed
 * is saved as pictures first and named in it. Without them the bot knows only the words.
 */
async function messageForBot(
  words: string,
  { item, forAgent }: { readonly item: RecordingItem; readonly forAgent: RecordingForAgent },
): Promise<string> {
  const pictures = await saveRecordingFrames(realRawMediaWriterDeps(item.environmentId), {
    frames: recordingFrameAttachments(item, () => ""),
    projectCwd: item.projectCwd,
  });
  return appendRecordingToPrompt(
    appendImagesToMessage(words, pictures),
    withFramesSent(forAgent, pictures),
  );
}

export function RecordingAutoSend() {
  const items = useScreenRecordingStore((state) => state.items);
  const { sendMessage } = useBotMutations();
  const { mutateAsync } = sendMessage;
  useEffect(() => {
    const store = useScreenRecordingStore.getState();
    for (const [key, item] of Object.entries(items)) {
      if (!item.sendWhenReady || boxesOnScreen.has(key)) continue;
      const botId = key.startsWith(BOT_KEY) ? key.slice(BOT_KEY.length) : null;
      const next = recordingGoesNow(item, { text: readBotDraft(botId), attachments: 0 });
      if (next.kind === "wait" || next.kind === "none") continue;
      const taken = next.kind === "send" && botId ? store.take(key) : null;
      if (next.kind !== "send" || !botId || !taken) {
        store.keepForPerson(key);
        toastManager.add({ type: "info", title: "Your recording waits in the chat" });
        continue;
      }
      const release = holdCapturing();
      void messageForBot(next.text, taken)
        .then((text) => mutateAsync({ botId, input: { text } }))
        .catch((error: unknown) => {
          store.restore(taken.item);
          toastManager.add({
            type: "error",
            title: "Recording not sent",
            description:
              `It waits in the chat. ${error instanceof Error ? error.message : ""}`.trim(),
          });
        })
        .finally(release);
    }
  }, [items, mutateAsync]);
  return null;
}
