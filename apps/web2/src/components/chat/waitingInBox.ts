/**
 * What waits in the box of an unsent chat: its words and pictures (the draft
 * store), and what lies beside them in stores of their own (files, videos,
 * recordings, quotes). The next message from the box takes all of it.
 *
 * @module components/chat/waitingInBox
 */
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime";
import type { ThreadId } from "@t3tools/contracts";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import {
  type ComposerThreadTarget,
  type DraftId,
  type DraftThreadState,
  useComposerDraftStore,
} from "../../composerDraftStore";
import { useComposerQuotesStore } from "../../composerQuotesStore";
import { heldVoiceOf, isUnheard, useHeldVoice } from "../../mediaCapture/heldVoice";
import { useVoiceRecordingStore } from "../../mediaCapture/voiceRecordingStore";
import { useScreenRecordingStore } from "../../screenRecording/recordingStore";
import { useComposerFileHandoffStore } from "../computer/composerFileHandoffStore";
import { type ChatBox, chatBox, emptyChatBox, useChatBoxFiles } from "./chatBoxFiles";
import { useComposerDropStore } from "./chatDrop";

const chatOf = (draft: DraftThreadState) => scopeThreadRef(draft.environmentId, draft.threadId);

function namesLabel([first, ...others]: ReadonlyArray<string>): string | null {
  if (first === undefined) return null;
  return others.length > 0 ? `${first} and ${others.length} more` : first;
}

const filesLabel = (box: ChatBox) =>
  namesLabel([...box.files, ...box.videos].map((file) => file.name));

const quotesOf = (chat: ThreadId) => useComposerQuotesStore.getState().items[chat] ?? [];
const voiceClipsOf = (chat: ThreadId) => useVoiceRecordingStore.getState().items[chat] ?? [];

/** The box has something in it: another message must not go from there. */
export function draftHolds(draftId: DraftId): boolean {
  const store = useComposerDraftStore.getState();
  const words = store.getComposerDraft(draftId);
  if (
    words &&
    (words.prompt.trim() !== "" ||
      words.images.length > 0 ||
      words.persistedAttachments.length > 0 ||
      words.terminalContexts.length > 0)
  ) {
    return true;
  }
  if (
    useComposerFileHandoffStore.getState().pending[draftId] ||
    useComposerDropStore.getState().pending[draftId]
  ) {
    return true;
  }
  const session = store.getDraftSession(draftId);
  if (!session) return false;
  const chat = session.threadId;
  const { session: recording, items } = useScreenRecordingStore.getState();
  return (
    filesLabel(chatBox(chatOf(session))) !== null ||
    // The note of what to attach again would go with the other message.
    useChatBoxFiles.getState().gone[scopedThreadKey(chatOf(session))] !== undefined ||
    items[chat] !== undefined ||
    (recording.phase !== "idle" && recording.threadKey === chat) ||
    voiceClipsOf(chat).length > 0 ||
    heldVoiceOf(chat).some(isUnheard) ||
    quotesOf(chat).length > 0
  );
}

/**
 * What lies in the boxes beside words and pictures, by `scopedThreadKey`: files
 * and videos of every chat (or the names of those that didn't stay), and
 * recordings and quotes of the unsent ones.
 */
export function useWaitingBesideWords(): Readonly<Record<string, string>> {
  const drafts = useComposerDraftStore((store) => store.draftThreadsByThreadKey);
  // A video reports its progress many times a second; the names stay the same.
  const files = useChatBoxFiles(
    useShallow(({ boxes, gone }) =>
      Object.fromEntries(
        [
          ...Object.entries(gone).map(([chat, names]) => [chat, namesLabel(names)] as const),
          ...Object.entries(boxes).map(([chat, box]) => [chat, filesLabel(box)] as const),
        ].flatMap(([chat, label]) => (label === null ? [] : [[chat, label]])),
      ),
    ),
  );
  const recordings = useScreenRecordingStore((store) => store.items);
  const voiceClips = useVoiceRecordingStore((store) => store.items);
  const heldVoice = useHeldVoice((store) => store.boxes);
  const quotes = useComposerQuotesStore((store) => store.items);
  return useMemo(() => {
    const labels: Record<string, string> = {};
    for (const draft of Object.values(drafts)) {
      const label = recordings[draft.threadId]
        ? "Screen recording"
        : voiceClips[draft.threadId]?.length || heldVoice[draft.threadId]?.some(isUnheard)
          ? "Voice recording"
          : quotes[draft.threadId]?.[0]?.text;
      if (label) labels[scopedThreadKey(chatOf(draft))] = label;
    }
    return { ...labels, ...files };
  }, [drafts, files, heldVoice, quotes, recordings, voiceClips]);
}

/**
 * The person threw an unsent draft away: all that waits in its box goes. In a
 * chat that has started, its words, pictures and files.
 */
export function discardBox(target: ComposerThreadTarget): void {
  const store = useComposerDraftStore.getState();
  store.clearComposerContent(target);
  if (typeof target !== "string") {
    emptyChatBox(target);
    return;
  }
  const session = store.getDraftSession(target);
  if (!session) return;
  const chat = session.threadId;
  emptyChatBox(chatOf(session));
  useComposerQuotesStore.getState().take(chat);
  useScreenRecordingStore.getState().remove(chat);
  for (const clip of voiceClipsOf(chat)) useVoiceRecordingStore.getState().remove(chat, clip.id);
  useHeldVoice.getState().drop(chat);
  // The folder's new chat opens on another draft by now: nothing leads to this one.
  const current = Object.values(store.logicalProjectDraftThreadKeyByLogicalProjectKey);
  if (!current.includes(target)) store.clearDraftThread(target);
}
