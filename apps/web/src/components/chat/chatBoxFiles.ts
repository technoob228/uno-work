/**
 * Files and videos waiting in a chat's box, by computer and chat (a copy of a
 * computer has the same chats): they stay with their chat when another one is
 * opened (or none) before the message goes out, and a video goes on being
 * prepared meanwhile.
 *
 * Plain files, answer files, and composer images are kept in IndexedDB
 * (`stashDb.ts`, `"draft-files"` store) per account and computer so they survive
 * reloads and tab closes up to 50 MB per file / 200 MB total (14-day TTL).
 * Anything that cannot be persisted (too big, storage full/unavailable, videos)
 * falls back to `gone` ("Attach again") on reload without losing draft text.
 *
 * They leave immediately when the message goes, when the person removes them,
 * when the chat or the unsent draft is deleted, or on sign-out.
 *
 * @module components/chat/chatBoxFiles
 */
import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime";
import type { ScopedThreadRef } from "@t3tools/contracts";
import { create } from "zustand";

import {
  currentAccountId,
  currentAccountTransport,
  fetchCurrentAccountId,
  registerAccountSignOutHook,
  subscribeAccountIdentity,
} from "../../account/accountIdentity";
import {
  DraftId,
  type ComposerFileAttachment,
  type ComposerImageAttachment,
  type ComposerVideoAttachment,
  type DraftThreadState,
  useComposerDraftStore,
} from "../../composerDraftStore";
import {
  deleteDraftFile,
  deleteDraftFiles,
  deleteDraftFilesForAccount,
  deleteDraftFilesForChat,
  draftFileStorageKey,
  putDraftFile,
  readDraftFilesForAccount,
  type DraftFileKind,
  type StoredDraftFile,
} from "../../lib/stashDb";
import type { PanelContextCard } from "../preview/annotate/pageTools.logic";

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
  /** By `scopedThreadKey`; the box changed last is last. */
  readonly boxes: Readonly<Record<string, ChatBox>>;
  /** Names of what was attached and isn't here anymore. */
  readonly gone: Readonly<Record<string, ReadonlyArray<string>>>;
}

const EMPTY_BOX: ChatBox = { files: [], videos: [], answer: null };
const NO_NAMES: ReadonlyArray<string> = [];
const NAMES_STORAGE_KEY = "uno-work:chat-box-file-names";
const NO_ACCOUNT_KEY = "no-account";

export const MAX_COPIED_BYTES = 1024 ** 3;

const copies = new WeakSet<File>();

/** The file's bytes were read into this page: it isn't a reference to one on the disk. */
export function markCopied(file: File): File {
  copies.add(file);
  return file;
}

function isSampleTabAtStart(): boolean {
  try {
    const search = typeof window !== "undefined" ? window.location?.search : "";
    return Boolean(search && new URLSearchParams(search).get("demo") === "1");
  } catch {
    return false;
  }
}

const sampleTab = isSampleTabAtStart();

function samplesOnly(): boolean {
  return sampleTab;
}

function sessionStore(): Storage | null {
  if (samplesOnly()) return null;
  try {
    return typeof window !== "undefined" ? (window.sessionStorage ?? null) : null;
  } catch {
    return null;
  }
}

function readNamesLeft(): ChatBoxFiles["gone"] {
  try {
    const saved: unknown = JSON.parse(sessionStore()?.getItem(NAMES_STORAGE_KEY) ?? "{}");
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

// ── IndexedDB persistence (per account & computer, atomic per file) ──

const tokenOf = (chatKey: string, kind: DraftFileKind, id: string) =>
  `${chatKey}\u0000${kind}\u0000${id}`;

const persistedTokens = new Set<string>();
const clearedChatsBeforeHydration = new Set<string>();
const removedImageTokensBeforeHydration = new Set<string>();
const tabStartedAt = Date.now();
let sessionGeneration = 0;
let hydratedAccount: string | null = null;
let hydratingPromise: Promise<void> | null = null;
let hydratingFromDb = false;
let idbQueue: Promise<void> = Promise.resolve();

function enqueueIdb(task: () => Promise<void>): void {
  idbQueue = idbQueue.then(task, task);
}

/** Resolves the current account key, or null when unknown / signed out / sample tab. */
async function resolveAccountKey(): Promise<string | null> {
  if (samplesOnly()) return null;
  const transport = currentAccountTransport();
  if (transport === null || transport === "none") return NO_ACCOUNT_KEY;
  const known = currentAccountId();
  if (known !== null) return known;
  return await fetchCurrentAccountId();
}

function chatKeyForDraftKey(
  draftKey: string,
  sessions: Readonly<Record<string, DraftThreadState>>,
): string | null {
  const session = sessions[draftKey];
  if (session) return scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId));
  return parseScopedThreadKey(draftKey) ? draftKey : null;
}

function environmentIdForDraftKey(
  draftKey: string,
  sessions: Readonly<Record<string, DraftThreadState>>,
): string | null {
  const session = sessions[draftKey];
  if (session) return session.environmentId;
  return parseScopedThreadKey(draftKey)?.environmentId ?? null;
}

let namesWritten = "";
function appendNames(
  map: Record<string, string[]>,
  chat: string,
  items: ReadonlyArray<string>,
): void {
  if (items.length === 0) return;
  const list = map[chat];
  if (list) list.push(...items);
  else map[chat] = [...items];
}

function syncNamesStorage(): void {
  const store = sessionStore();
  if (!store) return;
  const { boxes, gone } = useChatBoxFiles.getState();
  const names: Record<string, string[]> = {};
  for (const [chat, list] of Object.entries(gone)) {
    appendNames(names, chat, list);
  }
  for (const [chat, box] of Object.entries(boxes)) {
    const unpersisted: string[] = [];
    for (const file of box.files) {
      if (!persistedTokens.has(tokenOf(chat, "file", file.id))) unpersisted.push(file.name);
    }
    for (const video of box.videos) {
      unpersisted.push(video.name);
    }
    for (const file of box.answer?.files ?? []) {
      if (!persistedTokens.has(tokenOf(chat, "answer", file.id))) unpersisted.push(file.name);
    }
    appendNames(names, chat, unpersisted);
  }
  const draftState = useComposerDraftStore.getState();
  for (const [draftKey, draft] of Object.entries(draftState.draftsByThreadKey)) {
    if (draft.images.length === 0) continue;
    const targetChat = chatKeyForDraftKey(draftKey, draftState.draftThreadsByThreadKey);
    if (!targetChat) continue;
    const persistedLegacy = new Set(draft.persistedAttachments.map((item) => item.id));
    const unpersistedImages: string[] = [];
    for (const image of draft.images) {
      if (
        !persistedTokens.has(tokenOf(draftKey, "image", image.id)) &&
        !persistedLegacy.has(image.id)
      ) {
        unpersistedImages.push(image.name);
      }
    }
    appendNames(names, targetChat, unpersistedImages);
  }
  const written = JSON.stringify(names);
  // A video reports its progress many times a second; the names stay the same.
  if (written === namesWritten) return;
  namesWritten = written;
  try {
    store.setItem(NAMES_STORAGE_KEY, written);
  } catch {
    // Only the note after a reload is lost.
  }
}

useChatBoxFiles.subscribe(() => syncNamesStorage());

function isEntryStillAttached(chatKey: string, kind: DraftFileKind, id: string): boolean {
  if (kind === "file") {
    return useChatBoxFiles.getState().boxes[chatKey]?.files.some((f) => f.id === id) ?? false;
  }
  if (kind === "answer") {
    return (
      useChatBoxFiles.getState().boxes[chatKey]?.answer?.files.some((f) => f.id === id) ?? false
    );
  }
  return (
    useComposerDraftStore.getState().draftsByThreadKey[chatKey]?.images.some((i) => i.id === id) ??
    false
  );
}

interface PersistAttachmentInput {
  readonly chatKey: string;
  readonly environmentId: string;
  readonly kind: DraftFileKind;
  readonly id: string;
  readonly name: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly file: File;
  readonly requestId?: string;
  readonly panelContext?: PanelContextCard;
}

function persistAttachment(input: PersistAttachmentInput): void {
  if (samplesOnly()) return;
  const gen = sessionGeneration;
  const now = Date.now();
  const token = tokenOf(input.chatKey, input.kind, input.id);
  enqueueIdb(async () => {
    if (gen !== sessionGeneration) return;
    if (!isEntryStillAttached(input.chatKey, input.kind, input.id)) return;
    const account = await resolveAccountKey();
    if (!account || gen !== sessionGeneration) return;
    if (!isEntryStillAttached(input.chatKey, input.kind, input.id)) return;
    const storageKey = draftFileStorageKey(account, input.chatKey, input.kind, input.id);
    const saved = await putDraftFile(
      {
        key: storageKey,
        account,
        environmentId: input.environmentId,
        chatKey: input.chatKey,
        kind: input.kind,
        id: input.id,
        name: input.name,
        mimeType: input.mimeType,
        sizeBytes: input.sizeBytes,
        file: input.file,
        updatedAt: now,
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(input.panelContext !== undefined ? { panelContext: input.panelContext } : {}),
      },
      now,
    );
    if (gen !== sessionGeneration) return;
    if (!saved) return;
    // Removed while the write was in flight: clean up immediately so it cannot reappear.
    if (!isEntryStillAttached(input.chatKey, input.kind, input.id)) {
      await deleteDraftFile(storageKey);
      return;
    }
    persistedTokens.add(token);
    syncNamesStorage();
  });
}

function removePersistedEntries(
  entries: ReadonlyArray<{
    readonly chatKey: string;
    readonly kind: DraftFileKind;
    readonly id: string;
  }>,
): void {
  if (entries.length === 0) return;
  for (const entry of entries) {
    persistedTokens.delete(tokenOf(entry.chatKey, entry.kind, entry.id));
  }
  syncNamesStorage();
  if (samplesOnly()) return;
  const gen = sessionGeneration;
  enqueueIdb(async () => {
    if (gen !== sessionGeneration) return;
    const account = await resolveAccountKey();
    if (!account || gen !== sessionGeneration) return;
    await deleteDraftFiles(
      entries.map((entry) => draftFileStorageKey(account, entry.chatKey, entry.kind, entry.id)),
    );
  });
}

function fileAttachmentFromStored(record: StoredDraftFile): ComposerFileAttachment {
  return {
    type: "file",
    id: record.id,
    name: record.name,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    file: record.file,
    ...(record.panelContext !== undefined
      ? { panelContext: record.panelContext as PanelContextCard }
      : {}),
  };
}

function imageAttachmentFromStored(record: StoredDraftFile): ComposerImageAttachment {
  const previewUrl =
    typeof URL !== "undefined" && typeof URL.createObjectURL === "function"
      ? URL.createObjectURL(record.file)
      : "";
  return {
    type: "image",
    id: record.id,
    name: record.name,
    mimeType: record.mimeType,
    sizeBytes: record.sizeBytes,
    previewUrl,
    file: record.file,
  };
}

/** Loads persisted draft files and images for the active account from IndexedDB. */
export async function hydrateChatBoxFiles(): Promise<void> {
  if (samplesOnly()) return;
  if (hydratingPromise) {
    await hydratingPromise;
    return;
  }
  const gen = sessionGeneration;
  const run = (async () => {
    const account = await resolveAccountKey();
    if (!account || gen !== sessionGeneration) return;
    if (hydratedAccount === account) return;
    const records = await readDraftFilesForAccount(account, Date.now());
    if (gen !== sessionGeneration) return;
    hydratedAccount = account;
    if (records.length === 0) return;

    const filesByChat = new Map<string, ComposerFileAttachment[]>();
    const answerByChat = new Map<
      string,
      { requestId: string; files: ComposerFileAttachment[] }
    >();
    const imagesByDraft = new Map<string, StoredDraftFile[]>();
    const staleKeysToDelete: string[] = [];

    for (const record of records) {
      if (record.kind === "file" || record.kind === "answer") {
        if (clearedChatsBeforeHydration.has(record.chatKey)) {
          if (record.updatedAt <= tabStartedAt) staleKeysToDelete.push(record.key);
          continue;
        }
        const parsedRef = parseScopedThreadKey(record.chatKey);
        if (!parsedRef || parsedRef.environmentId !== record.environmentId) continue;
        if (record.kind === "file") {
          const list = filesByChat.get(record.chatKey) ?? [];
          list.push(fileAttachmentFromStored(record));
          filesByChat.set(record.chatKey, list);
        } else if (record.requestId) {
          const existing = answerByChat.get(record.chatKey);
          if (!existing || existing.requestId === record.requestId) {
            const list = existing?.files ?? [];
            list.push(fileAttachmentFromStored(record));
            answerByChat.set(record.chatKey, { requestId: record.requestId, files: list });
          }
        }
      } else if (record.kind === "image") {
        const imgToken = tokenOf(record.chatKey, "image", record.id);
        if (removedImageTokensBeforeHydration.has(imgToken)) {
          if (record.updatedAt <= tabStartedAt) staleKeysToDelete.push(record.key);
          continue;
        }
        const list = imagesByDraft.get(record.chatKey) ?? [];
        list.push(record);
        imagesByDraft.set(record.chatKey, list);
      }
    }

    hydratingFromDb = true;
    try {
      if (filesByChat.size > 0 || answerByChat.size > 0) {
        useChatBoxFiles.setState(({ boxes, gone }) => {
          const nextBoxes = { ...boxes };
          const nextGone = { ...gone };
          const allChats = new Set([...filesByChat.keys(), ...answerByChat.keys()]);
          for (const chat of allChats) {
            const existing = nextBoxes[chat] ?? EMPTY_BOX;
            const restoredFiles = filesByChat.get(chat) ?? [];
            const existingFileIds = new Set(existing.files.map((f) => f.id));
            const mergedFiles = [
              ...existing.files,
              ...restoredFiles.filter((f) => !existingFileIds.has(f.id)),
            ];
            for (const f of restoredFiles) {
              persistedTokens.add(tokenOf(chat, "file", f.id));
            }

            const restoredAnswer = answerByChat.get(chat) ?? null;
            let nextAnswer = existing.answer;
            if (restoredAnswer) {
              if (!existing.answer) {
                nextAnswer = restoredAnswer;
              } else if (existing.answer.requestId === restoredAnswer.requestId) {
                const existingAnswerIds = new Set(existing.answer.files.map((f) => f.id));
                nextAnswer = {
                  requestId: existing.answer.requestId,
                  files: [
                    ...existing.answer.files,
                    ...restoredAnswer.files.filter((f) => !existingAnswerIds.has(f.id)),
                  ],
                };
              }
              for (const f of restoredAnswer.files) {
                persistedTokens.add(tokenOf(chat, "answer", f.id));
              }
            }

            const mergedBox: ChatBox = { ...existing, files: mergedFiles, answer: nextAnswer };
            if (!isEmpty(mergedBox)) nextBoxes[chat] = mergedBox;
            const restoredNames = new Set([
              ...restoredFiles.map((f) => f.name),
              ...(restoredAnswer?.files.map((f) => f.name) ?? []),
            ]);
            if (nextGone[chat]) {
              const remaining = nextGone[chat].filter((name) => !restoredNames.has(name));
              if (remaining.length > 0) nextGone[chat] = remaining;
              else delete nextGone[chat];
            }
          }
          return { boxes: nextBoxes, gone: nextGone };
        });
      }

      if (imagesByDraft.size > 0) {
        const draftStore = useComposerDraftStore.getState();
        const restoredImageNamesByChat = new Map<string, Set<string>>();
        for (const [draftKey, imageRecords] of imagesByDraft) {
          const session = draftStore.draftThreadsByThreadKey[draftKey];
          let target: DraftId | ScopedThreadRef | null = null;
          let targetEnvId: string | null = null;
          let goneChatKey: string | null = null;
          if (session) {
            if (session.promotedTo) continue;
            target = DraftId.make(draftKey);
            targetEnvId = session.environmentId;
            goneChatKey = scopedThreadKey(scopeThreadRef(session.environmentId, session.threadId));
          } else {
            const parsed = parseScopedThreadKey(draftKey);
            if (!parsed) continue;
            target = parsed;
            targetEnvId = parsed.environmentId;
            goneChatKey = draftKey;
          }
          if (goneChatKey && clearedChatsBeforeHydration.has(goneChatKey)) {
            for (const rec of imageRecords) {
              if (rec.updatedAt <= tabStartedAt) staleKeysToDelete.push(rec.key);
            }
            continue;
          }
          const matching = imageRecords.filter((rec) => rec.environmentId === targetEnvId);
          if (matching.length === 0) continue;
          const existingIds = new Set(
            (useComposerDraftStore.getState().draftsByThreadKey[draftKey]?.images ?? []).map(
              (img) => img.id,
            ),
          );
          const toAdd = matching
            .filter((rec) => !existingIds.has(rec.id))
            .map(imageAttachmentFromStored);
          for (const rec of matching) {
            persistedTokens.add(tokenOf(draftKey, "image", rec.id));
            if (goneChatKey) {
              const set = restoredImageNamesByChat.get(goneChatKey) ?? new Set<string>();
              set.add(rec.name);
              restoredImageNamesByChat.set(goneChatKey, set);
            }
          }
          if (toAdd.length > 0) {
            useComposerDraftStore.getState().addImages(target, toAdd);
          }
        }
        if (restoredImageNamesByChat.size > 0) {
          useChatBoxFiles.setState(({ gone }) => {
            const nextGone = { ...gone };
            let changed = false;
            for (const [chat, names] of restoredImageNamesByChat) {
              const current = nextGone[chat];
              if (!current) continue;
              const remaining = current.filter((name) => !names.has(name));
              if (remaining.length !== current.length) {
                changed = true;
                if (remaining.length > 0) nextGone[chat] = remaining;
                else delete nextGone[chat];
              }
            }
            return changed ? { gone: nextGone } : {};
          });
        }
      }
    } finally {
      hydratingFromDb = false;
    }

    if (staleKeysToDelete.length > 0) {
      enqueueIdb(() => deleteDraftFiles(staleKeysToDelete));
    }
    syncNamesStorage();
  })();
  hydratingPromise = run;
  try {
    await run;
  } finally {
    if (hydratingPromise === run) hydratingPromise = null;
  }
}

/** Waits for all queued IndexedDB writes and deletes to finish (used in tests). */
export async function flushChatBoxFilesPersistence(): Promise<void> {
  if (hydratingPromise) await hydratingPromise;
  let current = idbQueue;
  await current;
  while (idbQueue !== current) {
    current = idbQueue;
    await current;
  }
}

function resetInMemoryState(): void {
  sessionGeneration += 1;
  hydratedAccount = null;
  hydratingPromise = null;
  persistedTokens.clear();
  clearedChatsBeforeHydration.clear();
  removedImageTokensBeforeHydration.clear();

  const { boxes } = useChatBoxFiles.getState();
  for (const box of Object.values(boxes)) {
    stopVideos(box.videos);
  }
  useChatBoxFiles.setState({ boxes: {}, gone: {} });
  namesWritten = "";
  try {
    sessionStore()?.removeItem(NAMES_STORAGE_KEY);
  } catch {
    // ignore storage removal errors
  }

  // Drop in-memory and legacy persisted draft images so another account cannot see them.
  hydratingFromDb = true;
  try {
    const draftStore = useComposerDraftStore.getState();
    for (const [draftKey, draft] of Object.entries(draftStore.draftsByThreadKey)) {
      if (draft.images.length === 0 && draft.persistedAttachments.length === 0) continue;
      const target = draftStore.draftThreadsByThreadKey[draftKey]
        ? DraftId.make(draftKey)
        : parseScopedThreadKey(draftKey);
      if (!target) continue;
      for (const image of [...draft.images]) {
        useComposerDraftStore.getState().removeImage(target, image.id);
      }
      useComposerDraftStore.getState().clearPersistedAttachments(target);
    }
  } finally {
    hydratingFromDb = false;
  }
}

async function clearOnSignOut(previousAccountId: string | null): Promise<void> {
  resetInMemoryState();
  await flushChatBoxFilesPersistence();
  if (samplesOnly()) return;
  const transport = currentAccountTransport();
  const accountToClear =
    previousAccountId ?? (transport === null || transport === "none" ? NO_ACCOUNT_KEY : null);
  if (accountToClear) {
    await deleteDraftFilesForAccount(accountToClear);
  }
}

registerAccountSignOutHook(clearOnSignOut);
subscribeAccountIdentity((event) => {
  if (event.kind === "known") {
    if (hydratedAccount !== null && hydratedAccount !== event.accountId) {
      resetInMemoryState();
    }
    void hydrateChatBoxFiles();
  } else if (event.kind === "local") {
    void hydrateChatBoxFiles();
  }
});

// Local/self-hosted builds whose bridge is already registered hydrate right away.
if (!samplesOnly() && typeof indexedDB !== "undefined" && currentAccountTransport() === "none") {
  void hydrateChatBoxFiles();
}

// ── Public chat-box API ──

export const chatBox = (chat: ScopedThreadRef): ChatBox =>
  useChatBoxFiles.getState().boxes[scopedThreadKey(chat)] ?? EMPTY_BOX;

export const useChatBox = (chat: ScopedThreadRef): ChatBox =>
  useChatBoxFiles((state) => state.boxes[scopedThreadKey(chat)] ?? EMPTY_BOX);

export const useGoneFileNames = (chat: ScopedThreadRef): ReadonlyArray<string> =>
  useChatBoxFiles((state) => state.gone[scopedThreadKey(chat)] ?? NO_NAMES);

const isEmpty = (box: ChatBox) =>
  box.files.length === 0 && box.videos.length === 0 && (box.answer?.files.length ?? 0) === 0;

function without<T>(byChat: Readonly<Record<string, T>>, chat: string): Record<string, T> {
  const { [chat]: _left, ...others } = byChat;
  return others;
}

const namesIn = (box: ChatBox) =>
  [...box.files, ...box.videos, ...(box.answer?.files ?? [])].map((file) => file.name);

export function changeChatBox(
  ref: ScopedThreadRef,
  change: (box: ChatBox) => Partial<ChatBox>,
): void {
  const chat = scopedThreadKey(ref);
  let beforeBox: ChatBox = EMPTY_BOX;
  let afterBox: ChatBox = EMPTY_BOX;
  useChatBoxFiles.setState(({ boxes, gone }) => {
    beforeBox = boxes[chat] ?? EMPTY_BOX;
    afterBox = { ...beforeBox, ...change(beforeBox) };
    const here = new Set(namesIn(afterBox));
    const stillGone = (gone[chat] ?? NO_NAMES).filter((name) => !here.has(name));
    return {
      boxes: isEmpty(afterBox)
        ? without(boxes, chat)
        : { ...without(boxes, chat), [chat]: afterBox },
      gone: stillGone.length > 0 ? { ...gone, [chat]: stillGone } : without(gone, chat),
    };
  });

  if (!hydratingFromDb) {
    const beforeFileIds = new Set(beforeBox.files.map((f) => f.id));
    const afterFileIds = new Set(afterBox.files.map((f) => f.id));
    const removed: Array<{ chatKey: string; kind: DraftFileKind; id: string }> = [];
    for (const file of beforeBox.files) {
      if (!afterFileIds.has(file.id)) {
        removed.push({ chatKey: chat, kind: "file", id: file.id });
      }
    }
    for (const file of afterBox.files) {
      if (!beforeFileIds.has(file.id)) {
        persistAttachment({
          chatKey: chat,
          environmentId: ref.environmentId,
          kind: "file",
          id: file.id,
          name: file.name,
          mimeType: file.mimeType,
          sizeBytes: file.sizeBytes,
          file: file.file,
          ...(file.panelContext !== undefined ? { panelContext: file.panelContext } : {}),
        });
      }
    }

    const beforeAnswerFiles = beforeBox.answer?.files ?? [];
    const afterAnswerFiles = afterBox.answer?.files ?? [];
    const sameQuestion =
      beforeBox.answer !== null &&
      afterBox.answer !== null &&
      beforeBox.answer.requestId === afterBox.answer.requestId;
    const beforeAnswerIds = new Set(sameQuestion ? beforeAnswerFiles.map((f) => f.id) : []);
    const afterAnswerIds = new Set(sameQuestion ? afterAnswerFiles.map((f) => f.id) : []);
    for (const file of beforeAnswerFiles) {
      if (!afterAnswerIds.has(file.id)) {
        removed.push({ chatKey: chat, kind: "answer", id: file.id });
      }
    }
    if (afterBox.answer) {
      for (const file of afterAnswerFiles) {
        if (!beforeAnswerIds.has(file.id)) {
          persistAttachment({
            chatKey: chat,
            environmentId: ref.environmentId,
            kind: "answer",
            id: file.id,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            file: file.file,
            requestId: afterBox.answer.requestId,
          });
        }
      }
    }

    if (removed.length > 0) removePersistedEntries(removed);
  }

  letGoOfOldCopies(chat);
}

/** The message went, or the chat is deleted: nothing of it stays here. */
export function emptyChatBox(ref: ScopedThreadRef): void {
  const chat = scopedThreadKey(ref);
  const before = chatBox(ref);
  stopVideos(before.videos);
  useChatBoxFiles.setState(({ boxes, gone }) => ({
    boxes: without(boxes, chat),
    gone: without(gone, chat),
  }));
  const owned: Array<{ chatKey: string; kind: DraftFileKind; id: string }> = [
    ...before.files.map((f) => ({ chatKey: chat, kind: "file" as const, id: f.id })),
    ...(before.answer?.files ?? []).map((f) => ({
      chatKey: chat,
      kind: "answer" as const,
      id: f.id,
    })),
  ];
  if (owned.length > 0) {
    removePersistedEntries(owned);
  }
  if (hydratedAccount === null) {
    clearedChatsBeforeHydration.add(chat);
    if (!samplesOnly()) {
      const gen = sessionGeneration;
      enqueueIdb(async () => {
        if (gen !== sessionGeneration) return;
        const account = await resolveAccountKey();
        if (!account || gen !== sessionGeneration) return;
        await deleteDraftFilesForChat(account, chat, { beforeOrAt: tabStartedAt });
      });
    }
  }
}

export function forgetGoneFiles(ref: ScopedThreadRef): void {
  useChatBoxFiles.setState(({ gone }) => ({ gone: without(gone, scopedThreadKey(ref)) }));
}

/** A new chat moved to another folder or computer: what was attached goes along. */
export function moveChatBox(from: ScopedThreadRef, to: ScopedThreadRef): void {
  const fromKey = scopedThreadKey(from);
  const toKey = scopedThreadKey(to);
  if (fromKey === toKey) return;
  const moved = chatBox(from);
  useChatBoxFiles.setState(({ boxes, gone }) => {
    const names = gone[fromKey];
    return {
      boxes: without(boxes, fromKey),
      gone: names
        ? { ...without(gone, fromKey), [toKey]: [...(gone[toKey] ?? NO_NAMES), ...names] }
        : gone,
    };
  });
  const oldEntries: Array<{ chatKey: string; kind: DraftFileKind; id: string }> = [
    ...moved.files.map((f) => ({ chatKey: fromKey, kind: "file" as const, id: f.id })),
    ...(moved.answer?.files ?? []).map((f) => ({
      chatKey: fromKey,
      kind: "answer" as const,
      id: f.id,
    })),
  ];
  if (oldEntries.length > 0) removePersistedEntries(oldEntries);
  if (isEmpty(moved)) return;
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
    const evictedFiles = box.files.filter(isCopy);
    const evictedAnswerFiles = (box.answer?.files ?? []).filter(isCopy);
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
    removePersistedEntries([
      ...evictedFiles.map((f) => ({ chatKey: chat, kind: "file" as const, id: f.id })),
      ...evictedAnswerFiles.map((f) => ({ chatKey: chat, kind: "answer" as const, id: f.id })),
    ]);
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

// ── Unsent drafts: files and images go where the draft goes, and away with it ──

const chatOf = (draft: DraftThreadState) => scopeThreadRef(draft.environmentId, draft.threadId);

useComposerDraftStore.subscribe((state, before) => {
  const drafts = state.draftThreadsByThreadKey;
  if (drafts !== before.draftThreadsByThreadKey) {
    for (const [draftId, was] of Object.entries(before.draftThreadsByThreadKey)) {
      const now = drafts[draftId];
      if (now === was) continue;
      if (now) {
        // The same folder on another computer.
        moveChatBox(chatOf(was), chatOf(now));
        if (!hydratingFromDb && was.environmentId !== now.environmentId) {
          const images = state.draftsByThreadKey[draftId]?.images ?? [];
          for (const image of images) {
            persistAttachment({
              chatKey: draftId,
              environmentId: now.environmentId,
              kind: "image",
              id: image.id,
              name: image.name,
              mimeType: image.mimeType,
              sizeBytes: image.sizeBytes,
              file: image.file,
            });
          }
        }
        continue;
      }
      // Sent: the box is the chat's by now. Or another draft has the same chat.
      const chat = scopedThreadKey(chatOf(was));
      if (was.promotedTo) continue;
      if (Object.values(drafts).some((draft) => scopedThreadKey(chatOf(draft)) === chat)) continue;
      emptyChatBox(chatOf(was));
    }
  }

  if (hydratingFromDb || state.draftsByThreadKey === before.draftsByThreadKey) return;

  const removedImages: Array<{ chatKey: string; kind: DraftFileKind; id: string }> = [];
  let imageSetChanged = false;
  const keys = new Set([
    ...Object.keys(before.draftsByThreadKey),
    ...Object.keys(state.draftsByThreadKey),
  ]);
  for (const draftKey of keys) {
    const prevImages = before.draftsByThreadKey[draftKey]?.images ?? [];
    const nextImages = state.draftsByThreadKey[draftKey]?.images ?? [];
    if (prevImages === nextImages) continue;
    imageSetChanged = true;
    const prevIds = new Set(prevImages.map((img) => img.id));
    const nextIds = new Set(nextImages.map((img) => img.id));
    for (const img of prevImages) {
      if (!nextIds.has(img.id)) {
        removedImages.push({ chatKey: draftKey, kind: "image", id: img.id });
        if (hydratedAccount === null) {
          removedImageTokensBeforeHydration.add(tokenOf(draftKey, "image", img.id));
        }
      }
    }
    const envId =
      environmentIdForDraftKey(draftKey, state.draftThreadsByThreadKey) ??
      environmentIdForDraftKey(draftKey, before.draftThreadsByThreadKey);
    if (envId) {
      for (const img of nextImages) {
        if (!prevIds.has(img.id)) {
          persistAttachment({
            chatKey: draftKey,
            environmentId: envId,
            kind: "image",
            id: img.id,
            name: img.name,
            mimeType: img.mimeType,
            sizeBytes: img.sizeBytes,
            file: img.file,
          });
        }
      }
    }
  }
  if (removedImages.length > 0) removePersistedEntries(removedImages);
  else if (imageSetChanged) syncNamesStorage();
});
