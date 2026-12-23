/**
 * "With the agent" for a work chat that isn't on screen: the recording starts the chat's turn
 * as its own box would - the person's words, the recording's block, the key frames as pictures,
 * the chat's own model and modes. Not while the agent works there: as "Up next", it goes after.
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime";
import {
  CommandId,
  type EnvironmentId,
  MessageId,
  type ScopedThreadRef,
  ThreadId,
} from "@t3tools/contracts";

import { readFileAsDataUrl } from "../components/ChatView.logic";
import { deriveImageAttachmentSupport } from "../components/chat/imageAttachmentSupport";
import { useComposerQuotesStore } from "../composerQuotesStore";
import { type DraftId, useComposerDraftStore } from "../composerDraftStore";
import { readEnvironmentApi } from "../environmentApi";
import { readEnvironmentServerConfig } from "../environments/settings/serverSettings";
import { useVoiceRecordingStore } from "../mediaCapture/voiceRecordingStore";
import { isEnvironmentLinkUp } from "../outbox/outboxFlusher";
import type { OutboxTurnStartCommand } from "../outbox/outboxStore";
import { getProviderModelCapabilities } from "../providerModels";
import {
  queueBlockedByError,
  type QueuedChatState,
  queuedTurnUnderWay,
  readChatFromStore,
} from "../queuedMessageSender";
import { nextQueuedMessageToSend, useQueuedMessageStore } from "../queuedMessageStore";
import { derivePhase } from "../session-logic";
import { selectEnvironmentState, useStore } from "../store";
import { recordingFrameAttachments, withFramesSent } from "./frameAttachments";
import type { RecordingItem } from "./pipeline";
import { type RecordingForAgent, appendRecordingToPrompt } from "./recordingLogic";

export type ChatForRecording =
  /** A new chat the person hasn't sent anything in: only its own box can start it. */
  | { readonly kind: "draft"; readonly draftId: DraftId }
  /** Deleted while it was recorded or watched. */
  | { readonly kind: "gone" }
  /** Its computer isn't reachable right now. */
  | { readonly kind: "away" }
  /** The agent is at work there, or a message of "Up next" goes first. */
  | { readonly kind: "busy" }
  /** Archived, or stopped by an error the person hasn't seen: theirs to send. */
  | { readonly kind: "closed" }
  | { readonly kind: "free"; readonly chat: QueuedChatState };

/** The chat a recording was made in: its key in the store is the chat's id. */
export function recordingChatRef(item: RecordingItem): ScopedThreadRef {
  return scopeThreadRef(item.environmentId as EnvironmentId, ThreadId.make(item.threadKey));
}

export function chatForRecording(ref: ScopedThreadRef, now = Date.now()): ChatForRecording {
  const chat = readChatFromStore(ref);
  if (!chat) {
    const draft = Object.entries(useComposerDraftStore.getState().draftThreadsByThreadKey).find(
      ([, entry]) => entry.threadId === ref.threadId && entry.environmentId === ref.environmentId,
    );
    if (draft) return { kind: "draft", draftId: draft[0] as DraftId };
    const environment = selectEnvironmentState(useStore.getState(), ref.environmentId);
    if (environment.threadShellById[ref.threadId]) return { kind: "closed" };
    const allChatsKnown = environment.bootstrapComplete && isEnvironmentLinkUp(ref.environmentId);
    return { kind: allChatsKnown ? "gone" : "away" };
  }
  if (chat.archived) return { kind: "closed" };
  if (!isEnvironmentLinkUp(ref.environmentId)) return { kind: "away" };
  const phase = derivePhase(chat.session);
  if (phase === "running" || phase === "connecting") return { kind: "busy" };
  const threadKey = scopedThreadKey(ref);
  if (queuedTurnUnderWay(threadKey, chat, now)) return { kind: "busy" };
  if (queueBlockedByError(chat, now)) return { kind: "closed" };
  const ahead = nextQueuedMessageToSend({
    queue: useQueuedMessageStore.getState().queuesByThreadKey[threadKey] ?? [],
    phase,
    busy: false,
    waitingForPerson: false,
    hasError: false,
  });
  return ahead ? { kind: "busy" } : { kind: "free", chat };
}

/** What the person left in that chat's box: with anything there, Send is theirs. */
export function chatBoxContent(ref: ScopedThreadRef): { text: string; attachments: number } {
  const draft = useComposerDraftStore.getState().getComposerDraft(ref);
  return {
    text: draft?.prompt ?? "",
    attachments:
      (draft?.images.length ?? 0) +
      (draft?.terminalContexts.length ?? 0) +
      (useComposerQuotesStore.getState().items[ref.threadId]?.length ?? 0) +
      (useVoiceRecordingStore.getState().items[ref.threadId]?.length ?? 0),
  };
}

function takesPictures(ref: ScopedThreadRef, chat: QueuedChatState): boolean {
  const provider = readEnvironmentServerConfig(ref.environmentId)?.providers.find(
    (candidate) => candidate.instanceId === chat.modelSelection.instanceId,
  );
  if (!provider) return true;
  const capabilities = getProviderModelCapabilities(
    provider.models,
    chat.modelSelection.model,
    provider.driver,
  );
  return deriveImageAttachmentSupport(capabilities, provider.driver) !== "unsupported";
}

/** Rejects when the computer didn't take it. Ids are the recording's: sent twice, taken once. */
export async function sendRecordingToChat(
  ref: ScopedThreadRef,
  chat: QueuedChatState,
  words: string,
  { item, forAgent }: { readonly item: RecordingItem; readonly forAgent: RecordingForAgent },
): Promise<void> {
  const frames = takesPictures(ref, chat) ? recordingFrameAttachments(item, () => "") : [];
  const command: OutboxTurnStartCommand = {
    type: "thread.turn.start",
    commandId: CommandId.make(`recording-turn:${item.id}`),
    threadId: ref.threadId,
    message: {
      messageId: MessageId.make(`recording:${item.id}`),
      role: "user",
      text: appendRecordingToPrompt(words, withFramesSent(forAgent, frames)),
      attachments: await Promise.all(
        frames.map(async (frame) => ({
          type: "image" as const,
          name: frame.name,
          mimeType: "image/jpeg",
          sizeBytes: frame.blob.size,
          dataUrl: await readFileAsDataUrl(frame.blob),
        })),
      ),
    },
    modelSelection: chat.modelSelection,
    runtimeMode: chat.runtimeMode,
    interactionMode: chat.interactionMode,
    createdAt: new Date().toISOString(),
  };
  const pending = readEnvironmentApi(ref.environmentId)?.orchestration.dispatchCommand(command);
  if (!pending) throw new Error("The computer isn't connected.");
  await pending;
}
