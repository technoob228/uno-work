/**
 * "With the agent" while the person is elsewhere: they pressed Done from
 * another screen (the bar floats over everything), so the box isn't there to
 * send the recording. This sends it to the bot or the work chat; a box that is
 * on screen sends it itself (useRecordingBox). A chat that doesn't exist yet -
 * Home's, or a new one with nothing sent - is started by its own box: the
 * person is told, and it goes as soon as they are there.
 */
import type { ScopedThreadRef } from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { appendImagesToMessage, saveRecordingFrames } from "../components/uno2/botComposerImages";
import { realRawMediaWriterDeps } from "../mediaCapture/rawMediaRuntime";
import { isConnectionShapedSendError } from "../outbox/outboxFlusher";
import { useStore } from "../store";
import { buildThreadRouteParams } from "../threadRoutes";
import { readBotDraft } from "../uno2/botStreamState";
import { useBotMutations } from "../uno2/useUno2Data";
import { holdCapturing } from "./capturing";
import {
  chatBoxContent,
  chatForRecording,
  recordingChatRef,
  sendRecordingToChat,
} from "./chatRecording";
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
const HOME_KEY = "home:";
/** A chat's agent finishing, or its computer coming back, may change nothing this page renders. */
const LOOK_AGAIN_MS = 3_000;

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

/**
 * The desktop's window with a recording that isn't saved and sent yet: closing it only puts it
 * out of sight (recordingBarWindow.ts of the desktop).
 */
function useWindowKeptForRecording(sending: boolean): void {
  const going = useScreenRecordingStore(
    (state) => state.session.phase !== "idle" || Object.keys(state.items).length > 0,
  );
  const keep = going || sending;
  useEffect(() => {
    void window.desktopBridge?.keepWindowForRecording?.(keep)?.catch(() => undefined);
  }, [keep]);
}

/** The link dropped under a send: this recording isn't tried again before then. */
const notBefore = new Map<string, number>();

/** Recordings the person was already told about (by recording id). */
const told = new Set<string>();
function tellOnce(item: RecordingItem, toast: Parameters<typeof stackedThreadToast>[0]): void {
  if (told.has(item.id)) return;
  told.add(item.id);
  toastManager.add(stackedThreadToast(toast));
}

function tellNotSent(error: unknown): void {
  toastManager.add({
    type: "error",
    title: "Recording not sent",
    description: `It waits in the chat. ${error instanceof Error ? error.message : ""}`.trim(),
  });
}

export function RecordingAutoSend() {
  const items = useScreenRecordingStore((state) => state.items);
  const { sendMessage } = useBotMutations();
  const { mutateAsync } = sendMessage;
  const navigate = useNavigate();
  const [look, setLook] = useState(0);
  const [sending, setSending] = useState(0);
  useWindowKeptForRecording(sending > 0);
  const waiting = Object.values(items).some((item) => item.sendWhenReady);
  useEffect(() => {
    if (!waiting) return;
    const again = () => setLook((count) => count + 1);
    const unsubscribe = useStore.subscribe(again);
    const timer = setInterval(again, LOOK_AGAIN_MS);
    return () => {
      unsubscribe();
      clearInterval(timer);
    };
  }, [waiting]);
  useEffect(() => {
    const store = useScreenRecordingStore.getState();
    const holdUntilSent = () => {
      const release = holdCapturing();
      setSending((count) => count + 1);
      return () => {
        release();
        setSending((count) => count - 1);
      };
    };

    const toBot = (key: string, item: RecordingItem) => {
      const botId = key.slice(BOT_KEY.length);
      const next = recordingGoesNow(item, { text: readBotDraft(botId), attachments: 0 });
      if (next.kind === "wait" || next.kind === "none") return;
      const taken = next.kind === "send" ? store.take(key) : null;
      if (next.kind !== "send" || !taken) {
        store.keepForPerson(key);
        toastManager.add({ type: "info", title: "Your recording waits in the chat" });
        return;
      }
      const release = holdUntilSent();
      void messageForBot(next.text, taken)
        .then((text) => mutateAsync({ botId, input: { text } }))
        .catch((error: unknown) => {
          store.restore(taken.item);
          tellNotSent(error);
        })
        .finally(release);
    };

    const onHome = (key: string, item: RecordingItem) => {
      const next = recordingGoesNow(item, { text: "", attachments: 0 });
      if (next.kind === "wait" || next.kind === "none") return;
      const openHome = { children: "Open Home", onClick: () => void navigate({ to: "/" }) };
      if (next.kind === "stay") {
        store.keepForPerson(key);
        toastManager.add(
          stackedThreadToast({
            type: "info",
            title: "Your recording waits on Home",
            actionProps: openHome,
          }),
        );
        return;
      }
      tellOnce(item, {
        type: "info",
        title: "Your recording is ready",
        description: "It starts a chat as soon as you open Home.",
        actionProps: openHome,
      });
    };

    const waitsInChat = (key: string, ref: ScopedThreadRef) => {
      store.keepForPerson(key);
      toastManager.add(
        stackedThreadToast({
          type: "info",
          title: "Your recording waits in the chat",
          actionProps: {
            children: "Open chat",
            onClick: () =>
              void navigate({
                to: "/$environmentId/$threadId",
                params: buildThreadRouteParams(ref),
              }),
          },
        }),
      );
    };

    const toChat = (key: string, item: RecordingItem) => {
      const ref = recordingChatRef(item);
      const next = recordingGoesNow(item, chatBoxContent(ref));
      if (next.kind === "wait" || next.kind === "none") return;
      const target = chatForRecording(ref);
      if (target.kind === "away" || Date.now() < (notBefore.get(item.id) ?? 0)) return;
      if (target.kind === "gone") {
        const path = item.save.localPath ?? item.save.driveKey;
        if (path) store.remove(key);
        else store.keepForPerson(key);
        toastManager.add(
          stackedThreadToast({
            type: "warning",
            title: "Recording not sent: its chat was deleted",
            ...(path ? { description: `The recording is in ${path}` } : {}),
          }),
        );
        return;
      }
      if (target.kind === "draft") {
        const { draftId } = target;
        tellOnce(item, {
          type: "info",
          title: "Your recording is ready",
          description: "It goes as soon as you open the new chat.",
          actionProps: {
            children: "Open chat",
            onClick: () => void navigate({ to: "/draft/$draftId", params: { draftId } }),
          },
        });
        return;
      }
      if (next.kind === "stay" || target.kind === "closed") {
        waitsInChat(key, ref);
        return;
      }
      if (target.kind === "busy") {
        tellOnce(item, { type: "info", title: "Your recording goes when the agent is done" });
        return;
      }
      const taken = store.take(key);
      if (!taken) return;
      const release = holdUntilSent();
      void sendRecordingToChat(ref, target.chat, next.text, taken)
        .catch((error: unknown) => {
          const sendAgain = isConnectionShapedSendError(error);
          if (sendAgain) notBefore.set(item.id, Date.now() + LOOK_AGAIN_MS);
          store.restore(taken.item, { sendAgain });
          if (!sendAgain) tellNotSent(error);
        })
        .finally(release);
    };

    for (const [key, item] of Object.entries(items)) {
      if (!item.sendWhenReady || boxesOnScreen.has(key)) continue;
      if (key.startsWith(BOT_KEY)) toBot(key, item);
      else if (key.startsWith(HOME_KEY)) onHome(key, item);
      else toChat(key, item);
    }
  }, [items, look, mutateAsync, navigate]);
  return null;
}
