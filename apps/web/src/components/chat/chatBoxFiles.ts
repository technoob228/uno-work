/**
 * Files and videos waiting in a chat's box, by chat: they stay with their chat
 * when another one is opened (or none) before the message goes out, and a video
 * goes on being prepared meanwhile. In this page only: `reloadGuards.ts` keeps
 * the page from reloading by itself, and after a reload the box says by name
 * what has to be attached again.
 *
 * They leave when the message goes, when the person removes them, when the chat
 * is deleted. A file picked on this computer costs nothing here (the browser
 * holds a reference to it); one read from a cloud computer is a copy in memory,
 * so those have a limit for all chats together (`MAX_COPIED_BYTES`).
 *
 * @module components/chat/chatBoxFiles
 */
import type { ThreadId } from "@t3tools/contracts";
import { create } from "zustand";

import type { ComposerFileAttachment, ComposerVideoAttachment } from "../../composerDraftStore";

export interface ChatBox {
  readonly files: ReadonlyArray<ComposerFileAttachment>;
  readonly videos: ReadonlyArray<ComposerVideoAttachment>;
  /** What goes with the answer to the agent's question, for as long as it is open. */
  readonly answer: {
    readonly requestId: string;
    readonly files: ReadonlyArray<ComposerFileAttachment>;
  } | null;
}

interface ChatBoxFiles {
  /** The box changed last is last. */
  readonly boxes: Readonly<Record<string, ChatBox>>;
  /** Names of what was attached and isn't here anymore. */
  readonly gone: Readonly<Record<string, ReadonlyArray<string>>>;
}

const EMPTY_BOX: ChatBox = { files: [], videos: [], answer: null };
const NO_NAMES: ReadonlyArray<string> = [];
const NAMES_STORAGE_KEY = "uno-work:chat-box-file-names";

export const MAX_COPIED_BYTES = 1024 ** 3;

const copies = new WeakSet<File>();

/** The file's bytes were read into this page: it isn't a reference to one on the disk. */
export function markCopied(file: File): File {
  copies.add(file);
  return file;
}

const namesIn = (box: ChatBox) =>
  [...box.files, ...box.videos, ...(box.answer?.files ?? [])].map((file) => file.name);

function readNamesLeft(): ChatBoxFiles["gone"] {
  try {
    const saved: unknown = JSON.parse(window.sessionStorage.getItem(NAMES_STORAGE_KEY) ?? "{}");
    if (typeof saved !== "object" || saved === null) return {};
    return Object.fromEntries(
      Object.entries(saved).flatMap(([chat, names]) => {
        const texts = Array.isArray(names)
          ? names.filter((name): name is string => typeof name === "string")
          : [];
        return texts.length > 0 ? [[chat, texts]] : [];
      }),
    );
  } catch {
    return {};
  }
}

export const useChatBoxFiles = create<ChatBoxFiles>(() => ({ boxes: {}, gone: readNamesLeft() }));

let namesWritten = "";
useChatBoxFiles.subscribe(({ boxes, gone }) => {
  const names: Record<string, ReadonlyArray<string>> = { ...gone };
  for (const [chat, box] of Object.entries(boxes)) {
    names[chat] = [...(gone[chat] ?? []), ...namesIn(box)];
  }
  const written = JSON.stringify(names);
  // A video reports its progress many times a second; the names stay the same.
  if (written === namesWritten) return;
  namesWritten = written;
  try {
    window.sessionStorage.setItem(NAMES_STORAGE_KEY, written);
  } catch {
    // Only the note after a reload is lost.
  }
});

export const chatBox = (chat: ThreadId): ChatBox =>
  useChatBoxFiles.getState().boxes[chat] ?? EMPTY_BOX;

export const useChatBox = (chat: ThreadId): ChatBox =>
  useChatBoxFiles((state) => state.boxes[chat] ?? EMPTY_BOX);

export const useGoneFileNames = (chat: ThreadId): ReadonlyArray<string> =>
  useChatBoxFiles((state) => state.gone[chat] ?? NO_NAMES);

const isEmpty = (box: ChatBox) =>
  box.files.length === 0 && box.videos.length === 0 && (box.answer?.files.length ?? 0) === 0;

function without<T>(byChat: Readonly<Record<string, T>>, chat: string): Record<string, T> {
  const { [chat]: _left, ...others } = byChat;
  return others;
}

export function changeChatBox(chat: ThreadId, change: (box: ChatBox) => Partial<ChatBox>): void {
  useChatBoxFiles.setState(({ boxes, gone }) => {
    const before = boxes[chat] ?? EMPTY_BOX;
    const box = { ...before, ...change(before) };
    const here = new Set(namesIn(box));
    const stillGone = (gone[chat] ?? NO_NAMES).filter((name) => !here.has(name));
    return {
      boxes: isEmpty(box) ? without(boxes, chat) : { ...without(boxes, chat), [chat]: box },
      gone: stillGone.length > 0 ? { ...gone, [chat]: stillGone } : without(gone, chat),
    };
  });
  letGoOfOldCopies(chat);
}

/** The message went, or the chat is deleted: nothing of it stays here. */
export function emptyChatBox(chat: ThreadId): void {
  stopVideos(chatBox(chat).videos);
  useChatBoxFiles.setState(({ boxes, gone }) => ({
    boxes: without(boxes, chat),
    gone: without(gone, chat),
  }));
}

export function forgetGoneFiles(chat: ThreadId): void {
  useChatBoxFiles.setState(({ gone }) => ({ gone: without(gone, chat) }));
}

/** A new chat moved to another folder or computer: what was attached goes along. */
export function moveChatBox(from: ThreadId, to: ThreadId): void {
  if (from === to) return;
  const moved = chatBox(from);
  if (isEmpty(moved)) return;
  useChatBoxFiles.setState(({ boxes }) => ({ boxes: without(boxes, from) }));
  changeChatBox(to, (box) => ({
    files: [...box.files, ...moved.files],
    videos: [...box.videos, ...moved.videos],
  }));
}

const isCopy = (attachment: { readonly file: File }) => copies.has(attachment.file);
const copiesIn = (box: ChatBox) =>
  [...box.files, ...box.videos, ...(box.answer?.files ?? [])].filter(isCopy);

/** Over the limit the copies of the chats left longest ago go; their boxes say which. */
function letGoOfOldCopies(current: string): void {
  const { boxes } = useChatBoxFiles.getState();
  let bytes = Object.values(boxes)
    .flatMap(copiesIn)
    .reduce((sum, copy) => sum + copy.sizeBytes, 0);
  for (const [chat, box] of Object.entries(boxes)) {
    if (bytes <= MAX_COPIED_BYTES) return;
    const old = copiesIn(box);
    if (chat === current || old.length === 0) continue;
    bytes -= old.reduce((sum, copy) => sum + copy.sizeBytes, 0);
    stopVideos(box.videos.filter(isCopy));
    const left: ChatBox = {
      files: box.files.filter((file) => !isCopy(file)),
      videos: box.videos.filter((video) => !isCopy(video)),
      answer: box.answer && {
        ...box.answer,
        files: box.answer.files.filter((file) => !isCopy(file)),
      },
    };
    useChatBoxFiles.setState((state) => ({
      boxes: isEmpty(left) ? without(state.boxes, chat) : { ...state.boxes, [chat]: left },
      gone: {
        ...state.gone,
        [chat]: [...(state.gone[chat] ?? []), ...old.map((copy) => copy.name)],
      },
    }));
  }
}

// ── Videos: prepared while they wait, whichever chat is open ──

const videosInWork = new Map<string, AbortController>();

export function startVideoWork(videoId: string): AbortController {
  videosInWork.get(videoId)?.abort();
  const controller = new AbortController();
  videosInWork.set(videoId, controller);
  return controller;
}

export function endVideoWork(videoId: string, controller: AbortController): void {
  if (videosInWork.get(videoId) === controller) videosInWork.delete(videoId);
}

/** News about a video, wherever it waits by now. */
export function patchChatVideo(videoId: string, patch: Partial<ComposerVideoAttachment>): void {
  const { boxes } = useChatBoxFiles.getState();
  const chat = Object.keys(boxes).find((key) =>
    boxes[key]!.videos.some((video) => video.id === videoId),
  );
  if (chat === undefined) return;
  // Not `changeChatBox`: news of the work doesn't make this the chat used last.
  useChatBoxFiles.setState((state) => {
    const box = state.boxes[chat]!;
    const videos = box.videos.map((video) =>
      video.id === videoId ? { ...video, ...patch } : video,
    );
    return { boxes: { ...state.boxes, [chat]: { ...box, videos } } };
  });
}

export function stopVideos(videos: ReadonlyArray<ComposerVideoAttachment>): void {
  for (const video of videos) {
    videosInWork.get(video.id)?.abort();
    videosInWork.delete(video.id);
    URL.revokeObjectURL(video.previewUrl);
  }
}
