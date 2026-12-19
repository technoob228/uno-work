/**
 * Unified crash-proof document buffer store (Zustand) + flush registry.
 *
 * Every in-app text, Markdown, code, HTML, Mermaid, SVG, CSV/table, and BotDoc
 * editor binds to a canonical `docId` here so:
 * - Edits survive chat/tab/bot/route switches, panel closes, reloads, and crashes.
 * - Typing marks dirty in O(1); expensive serialization (e.g. Markdown Turndown)
 *   runs only on 800ms debounce / 4s maxWait / synchronous flush.
 * - Single-flight saves coalesce edits typed mid-flight and never lose keystrokes.
 * - External disk/BotDoc edits hot-reload cleanly when clean, or raise a calm
 *   non-destructive conflict banner when dirty.
 * - Offline / sleeping-computer saves stay safe in `draftJournal` and auto-retry
 *   when the connection returns.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import type { QueryClient } from "@tanstack/react-query";
import { create } from "zustand";

import { readEnvironmentApi } from "../environmentApi";
import { subscribeEnvironmentConnections } from "../environments/runtime";
import { getSharedFluidBotsClient } from "../uno2/fluidBotsClient";
import type { BotDoc } from "../uno2/types";
import { uno2QueryKeys } from "../uno2/useUno2Data";
import { filesQueryKeys, tryPutFileRawWithMetadata } from "../components/files/filesApi";
import {
  deleteDraft,
  fastContentHash,
  moveDraft,
  readDraft,
  readDraftSync,
  SYNC_MIRROR_MAX_CHARS,
  writeDraft,
  writeDraftSync,
  type DraftRecord,
} from "./draftJournal";

export const AUTOSAVE_DEBOUNCE_MS = 800;
export const AUTOSAVE_MAX_WAIT_MS = 4_000;
const SAVED_PILL_HOLD_MS = 2_200;

export const FLUSH_DOCUMENT_BUFFERS_EVENT = "uno:flush-document-buffers";
export const FLUSH_UNSAVED_DRAFTS_EVENT = "uno:flush-unsaved-drafts";
export const FILE_PATH_CHANGED_EVENT = "uno:file-path-changed";

export type DocumentSaveStatus =
  | "idle"
  | "dirty"
  | "saving"
  | "saved"
  | "offline-draft"
  | "conflict"
  | "error"
  | "readonly";

export interface DocumentConflict {
  readonly externalContent: string;
  readonly externalSha256?: string | null;
  readonly externalMtimeMs?: number | null;
  readonly externalVersion?: number | null;
  readonly detectedAt: number;
}

export interface DocumentBufferEntry {
  readonly docId: string;
  readonly kind: "file" | "botDoc";
  readonly environmentId: EnvironmentId | null;
  readonly path: string | null;
  readonly botId: string | null;
  readonly botDocId: string | null;
  /** Last confirmed disk/server content. */
  readonly baseContent: string;
  readonly baseSha256: string | null;
  readonly baseMtimeMs: number | null;
  readonly baseVersion: number | null;
  /** Current user content (equals baseContent when clean). */
  readonly draftContent: string;
  readonly dirty: boolean;
  /** True when an uncontrolled editor (e.g. contentEditable) has newer unsnapshotted DOM edits. */
  readonly hasPendingSnapshot: boolean;
  /** Monotonic edit counter for coalescing edits typed during an in-flight save. */
  readonly revision: number;
  /** Incremented ONLY when an external reload/resolution replaces editor content. */
  readonly externalRevision: number;
  readonly status: DocumentSaveStatus;
  readonly errorMessage: string | null;
  readonly conflict: DocumentConflict | null;
  readonly truncated: boolean;
  readonly readonlyReason: string | null;
  readonly restoredFromDraft: boolean;
  readonly lastSavedAt: number | null;
  readonly scrollTop: number;
  readonly selectionStart: number | null;
  readonly selectionEnd: number | null;
}

export interface SaveDocContext {
  readonly docId: string;
  readonly content: string;
  readonly baseSha256: string | null;
  readonly baseMtimeMs: number | null;
  readonly baseVersion: number | null;
  readonly force: boolean;
}

export type SaveDocResult =
  | {
      readonly ok: true;
      readonly savedContent?: string;
      readonly sha256?: string | null;
      readonly mtimeMs?: number | null;
      readonly version?: number | null;
    }
  | {
      readonly ok: false;
      readonly kind: "conflict";
      readonly externalContent: string;
      readonly externalSha256?: string | null;
      readonly externalMtimeMs?: number | null;
      readonly externalVersion?: number | null;
    }
  | {
      readonly ok: false;
      readonly kind: "offline" | "error";
      readonly message: string;
    };

export type SaveDocFn = (ctx: SaveDocContext) => Promise<SaveDocResult>;
export type SnapshotReaderFn = () => string | null;

export interface OpenDocumentBufferInput {
  readonly docId: string;
  readonly kind: "file" | "botDoc";
  readonly content: string;
  readonly environmentId?: EnvironmentId | null;
  readonly path?: string | null;
  readonly botId?: string | null;
  readonly botDocId?: string | null;
  readonly sha256?: string | null;
  readonly mtimeMs?: number | null;
  readonly version?: number | null;
  readonly truncated?: boolean;
  readonly readonlyReason?: string | null;
}

interface DocumentBufferStoreState {
  readonly entries: Readonly<Record<string, DocumentBufferEntry>>;
}

export const useDocumentBufferStore = create<DocumentBufferStoreState>(() => ({
  entries: {},
}));

// ── Imperative registries (outside React/Zustand state to stay allocation-free) ──

const snapshotReaders = new Map<string, SnapshotReaderFn>();
const savers = new Map<string, SaveDocFn>();
const debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
const maxWaitTimers = new Map<string, ReturnType<typeof setTimeout>>();
const savedFadeTimers = new Map<string, ReturnType<typeof setTimeout>>();
const inFlightSaves = new Map<string, Promise<boolean>>();
/** Track whether the latest draft was mirrored synchronously to localStorage. */
const syncMirrored = new Map<string, boolean>();
/** Guard against overlapping async IndexedDB restores after the user already edited. */
const idbChecked = new Set<string>();

let lifecycleInstalled = false;
let lifecycleDisposers: Array<() => void> = [];

function getEntry(docId: string): DocumentBufferEntry | undefined {
  return useDocumentBufferStore.getState().entries[docId];
}

function setEntry(docId: string, entry: DocumentBufferEntry): void {
  useDocumentBufferStore.setState((state) => ({
    entries: { ...state.entries, [docId]: entry },
  }));
}

function patchEntry(
  docId: string,
  updater: (prev: DocumentBufferEntry) => DocumentBufferEntry,
): DocumentBufferEntry | undefined {
  const prev = getEntry(docId);
  if (!prev) return undefined;
  const next = updater(prev);
  if (next === prev) return prev;
  setEntry(docId, next);
  return next;
}

function clearSaveTimers(docId: string): void {
  const debounce = debounceTimers.get(docId);
  if (debounce !== undefined) {
    clearTimeout(debounce);
    debounceTimers.delete(docId);
  }
  const maxWait = maxWaitTimers.get(docId);
  if (maxWait !== undefined) {
    clearTimeout(maxWait);
    maxWaitTimers.delete(docId);
  }
}

function clearSavedFadeTimer(docId: string): void {
  const timer = savedFadeTimers.get(docId);
  if (timer !== undefined) {
    clearTimeout(timer);
    savedFadeTimers.delete(docId);
  }
}

function scheduleSavedFade(docId: string): void {
  clearSavedFadeTimer(docId);
  savedFadeTimers.set(
    docId,
    setTimeout(() => {
      savedFadeTimers.delete(docId);
      patchEntry(docId, (prev) =>
        prev.status === "saved" && !prev.dirty ? { ...prev, status: "idle" } : prev,
      );
    }, SAVED_PILL_HOLD_MS),
  );
}

function draftRecordFor(entry: DocumentBufferEntry, content: string): DraftRecord {
  return {
    docId: entry.docId,
    content,
    updatedAt: Date.now(),
    baseSha256: entry.baseSha256,
    baseMtimeMs: entry.baseMtimeMs,
    baseVersion: entry.baseVersion,
    baseContentHash: fastContentHash(entry.baseContent),
    ...(entry.baseContent.length + content.length <= SYNC_MIRROR_MAX_CHARS
      ? { baseContent: entry.baseContent }
      : {}),
  };
}

function persistDraftToJournal(entry: DocumentBufferEntry, content: string): void {
  const record = draftRecordFor(entry, content);
  const mirrored = writeDraftSync(record);
  syncMirrored.set(entry.docId, mirrored);
  void writeDraft(record);
}

function diskChangedRelativeToDraft(
  draft: DraftRecord,
  disk: {
    readonly content: string;
    readonly sha256?: string | null | undefined;
    readonly version?: number | null | undefined;
  },
): boolean {
  if (draft.baseSha256 && disk.sha256) {
    return draft.baseSha256 !== disk.sha256;
  }
  if (
    typeof draft.baseVersion === "number" &&
    typeof disk.version === "number" &&
    draft.baseVersion !== disk.version
  ) {
    return true;
  }
  if (draft.baseContentHash) {
    return draft.baseContentHash !== fastContentHash(disk.content);
  }
  if (typeof draft.baseContent === "string") {
    return draft.baseContent !== disk.content;
  }
  return false;
}

function diskChangedRelativeToEntry(
  entry: DocumentBufferEntry,
  disk: {
    readonly content: string;
    readonly sha256?: string | null | undefined;
    readonly version?: number | null | undefined;
  },
): boolean {
  if (entry.baseSha256 && disk.sha256) {
    return entry.baseSha256 !== disk.sha256;
  }
  if (
    typeof entry.baseVersion === "number" &&
    typeof disk.version === "number" &&
    entry.baseVersion !== disk.version
  ) {
    return true;
  }
  return entry.baseContent !== disk.content;
}

function scheduleAutosave(docId: string): void {
  const entry = getEntry(docId);
  if (!entry || entry.status === "readonly" || entry.truncated || entry.status === "conflict") {
    return;
  }
  const existingDebounce = debounceTimers.get(docId);
  if (existingDebounce !== undefined) clearTimeout(existingDebounce);
  debounceTimers.set(
    docId,
    setTimeout(() => {
      debounceTimers.delete(docId);
      const mw = maxWaitTimers.get(docId);
      if (mw !== undefined) {
        clearTimeout(mw);
        maxWaitTimers.delete(docId);
      }
      void flushDocument(docId, { reason: "autosave" });
    }, AUTOSAVE_DEBOUNCE_MS),
  );

  if (!maxWaitTimers.has(docId)) {
    maxWaitTimers.set(
      docId,
      setTimeout(() => {
        maxWaitTimers.delete(docId);
        const db = debounceTimers.get(docId);
        if (db !== undefined) {
          clearTimeout(db);
          debounceTimers.delete(docId);
        }
        void flushDocument(docId, { reason: "autosave-max-wait" });
      }, AUTOSAVE_MAX_WAIT_MS),
    );
  }
}

export function isOfflineLikeError(error: unknown): boolean {
  if (typeof navigator !== "undefined" && navigator.onLine === false) return true;
  const message = (
    error instanceof Error ? error.message : typeof error === "string" ? error : ""
  ).toLowerCase();
  return (
    message.includes("unavailable") ||
    message.includes("not connected") ||
    message.includes("disconnected") ||
    message.includes("offline") ||
    message.includes("failed to fetch") ||
    message.includes("network") ||
    message.includes("websocket") ||
    message.includes("timeout") ||
    message.includes("timed out") ||
    message.includes("econnrefused") ||
    message.includes("econnreset") ||
    message.includes("sleeping") ||
    message.includes("connection closed")
  );
}

/** Register a synchronous snapshot reader for an uncontrolled editor (e.g. contentEditable). */
export function registerDocumentSnapshot(docId: string, reader: SnapshotReaderFn): () => void {
  ensureDocumentBufferLifecycle();
  snapshotReaders.set(docId, reader);
  return () => {
    if (snapshotReaders.get(docId) === reader) {
      // Capture one last snapshot before the editor detaches so nothing is lost on unmount.
      captureDocumentSnapshot(docId);
      snapshotReaders.delete(docId);
    }
  };
}

/** Register the async persistence function for a docId. */
export function registerDocumentSaver(docId: string, saver: SaveDocFn): () => void {
  ensureDocumentBufferLifecycle();
  savers.set(docId, saver);
  // If a restored or offline draft is waiting for a saver, kick off autosave now.
  const entry = getEntry(docId);
  if (
    entry &&
    entry.dirty &&
    !entry.truncated &&
    entry.status !== "readonly" &&
    entry.status !== "conflict" &&
    entry.status !== "saving"
  ) {
    scheduleAutosave(docId);
  }
  return () => {
    if (savers.get(docId) === saver) {
      // Keep the saver available if a flush is currently in-flight; only remove when idle.
      if (!inFlightSaves.has(docId)) {
        savers.delete(docId);
      }
    }
  };
}

/**
 * Initialize or reconcile a document buffer on open/load.
 * Restores any newer unsaved local draft from `draftJournal` without losing edits.
 */
export function openDocumentBuffer(input: OpenDocumentBufferInput): DocumentBufferEntry {
  ensureDocumentBufferLifecycle();
  const existing = getEntry(input.docId);
  const truncated = Boolean(input.truncated);
  const readonlyReason =
    input.readonlyReason ?? (truncated ? "File > 5 MB (showing beginning) — view only" : null);
  const isReadonly = truncated || readonlyReason !== null;

  if (existing) {
    // Reconcile against already-open buffer (e.g. returning from another chat or Files).
    if (existing.dirty || existing.hasPendingSnapshot) {
      captureDocumentSnapshot(input.docId);
      const current = getEntry(input.docId) ?? existing;
      if (current.dirty) {
        if (
          diskChangedRelativeToEntry(current, {
            content: input.content,
            sha256: input.sha256,
            version: input.version,
          }) &&
          input.content !== current.draftContent
        ) {
          clearSaveTimers(input.docId);
          const conflicted: DocumentBufferEntry = {
            ...current,
            status: "conflict",
            conflict: {
              externalContent: input.content,
              externalSha256: input.sha256 ?? null,
              externalMtimeMs: input.mtimeMs ?? null,
              externalVersion: input.version ?? null,
              detectedAt: Date.now(),
            },
          };
          setEntry(input.docId, conflicted);
          return conflicted;
        }
        return current;
      }
    }

    // Existing clean entry: refresh if disk content/metadata or readonly state changed.
    const changed =
      existing.baseContent !== input.content ||
      existing.truncated !== truncated ||
      existing.readonlyReason !== readonlyReason ||
      existing.baseSha256 !== (input.sha256 ?? existing.baseSha256) ||
      existing.baseVersion !== (input.version ?? existing.baseVersion);
    if (!changed) return existing;
    const refreshed: DocumentBufferEntry = {
      ...existing,
      baseContent: input.content,
      draftContent: input.content,
      baseSha256: input.sha256 ?? existing.baseSha256,
      baseMtimeMs: input.mtimeMs ?? existing.baseMtimeMs,
      baseVersion: input.version ?? existing.baseVersion,
      dirty: false,
      hasPendingSnapshot: false,
      truncated,
      readonlyReason,
      status: isReadonly ? "readonly" : existing.status === "saved" ? "saved" : "idle",
      conflict: null,
      externalRevision:
        existing.baseContent !== input.content
          ? existing.externalRevision + 1
          : existing.externalRevision,
    };
    setEntry(input.docId, refreshed);
    return refreshed;
  }

  // Fresh open: check synchronous localStorage crash mirror first (0ms!).
  const syncDraft = isReadonly ? null : readDraftSync(input.docId);
  let draftContent = input.content;
  let dirty = false;
  let restoredFromDraft = false;
  let status: DocumentSaveStatus = isReadonly ? "readonly" : "idle";
  let conflict: DocumentConflict | null = null;

  if (syncDraft) {
    if (syncDraft.content === input.content) {
      void deleteDraft(input.docId);
    } else {
      draftContent = syncDraft.content;
      dirty = true;
      restoredFromDraft = true;
      if (
        diskChangedRelativeToDraft(syncDraft, {
          content: input.content,
          sha256: input.sha256,
          version: input.version,
        })
      ) {
        status = "conflict";
        conflict = {
          externalContent: input.content,
          externalSha256: input.sha256 ?? null,
          externalMtimeMs: input.mtimeMs ?? null,
          externalVersion: input.version ?? null,
          detectedAt: Date.now(),
        };
      } else {
        status = "dirty";
      }
    }
  }

  const created: DocumentBufferEntry = {
    docId: input.docId,
    kind: input.kind,
    environmentId: input.environmentId ?? null,
    path: input.path ?? null,
    botId: input.botId ?? null,
    botDocId: input.botDocId ?? null,
    baseContent: input.content,
    baseSha256: input.sha256 ?? null,
    baseMtimeMs: input.mtimeMs ?? null,
    baseVersion: input.version ?? null,
    draftContent,
    dirty,
    hasPendingSnapshot: false,
    revision: dirty ? 1 : 0,
    externalRevision: 0,
    status,
    errorMessage: null,
    conflict,
    truncated,
    readonlyReason,
    restoredFromDraft,
    lastSavedAt: null,
    scrollTop: 0,
    selectionStart: null,
    selectionEnd: null,
  };
  setEntry(input.docId, created);

  if (dirty && status === "dirty") {
    scheduleAutosave(input.docId);
  }

  // Also check IndexedDB asynchronously for large (>100 KB) drafts that didn't fit in localStorage.
  if (!isReadonly && !idbChecked.has(input.docId)) {
    idbChecked.add(input.docId);
    const openRev = created.revision;
    void readDraft(input.docId).then((idbDraft) => {
      if (!idbDraft) return;
      const current = getEntry(input.docId);
      if (!current || current.revision !== openRev || current.hasPendingSnapshot) return;
      if (syncDraft && idbDraft.updatedAt <= syncDraft.updatedAt) return;
      if (idbDraft.content === current.baseContent) {
        void deleteDraft(input.docId);
        return;
      }
      const conflicted = diskChangedRelativeToDraft(idbDraft, {
        content: current.baseContent,
        sha256: current.baseSha256,
        version: current.baseVersion,
      });
      setEntry(input.docId, {
        ...current,
        draftContent: idbDraft.content,
        dirty: true,
        restoredFromDraft: true,
        revision: current.revision + 1,
        externalRevision: current.externalRevision + 1,
        status: conflicted ? "conflict" : "dirty",
        conflict: conflicted
          ? {
              externalContent: current.baseContent,
              externalSha256: current.baseSha256,
              externalMtimeMs: current.baseMtimeMs,
              externalVersion: current.baseVersion,
              detectedAt: Date.now(),
            }
          : null,
      });
      if (!conflicted) scheduleAutosave(input.docId);
    });
  }

  return created;
}

/**
 * O(1) keystroke dirty marker for uncontrolled editors (e.g. MarkdownDocumentEditor).
 * Avoids walking DOM or running Turndown on every keystroke; serialization happens
 * on debounced autosave or synchronous flush.
 */
export function markDocumentDirtyPending(docId: string): void {
  const prev = getEntry(docId);
  if (!prev || prev.status === "readonly" || prev.truncated) return;
  clearSavedFadeTimer(docId);
  const nextStatus: DocumentSaveStatus =
    prev.status === "conflict" ? "conflict" : prev.status === "saving" ? "saving" : "dirty";
  setEntry(docId, {
    ...prev,
    dirty: true,
    hasPendingSnapshot: true,
    revision: prev.revision + 1,
    status: nextStatus,
    errorMessage: null,
  });
  scheduleAutosave(docId);
}

/**
 * Direct draft content update for controlled/textarea/table editors.
 * Writes crash mirror immediately and schedules 800ms debounced autosave.
 */
export function updateDocumentDraft(docId: string, content: string): void {
  const prev = getEntry(docId);
  if (!prev || prev.status === "readonly" || prev.truncated) return;
  clearSavedFadeTimer(docId);
  const isDirty = content !== prev.baseContent;
  const nextStatus: DocumentSaveStatus = !isDirty
    ? prev.conflict
      ? "conflict"
      : "idle"
    : prev.status === "conflict"
      ? "conflict"
      : prev.status === "saving"
        ? "saving"
        : "dirty";
  const next: DocumentBufferEntry = {
    ...prev,
    draftContent: content,
    dirty: isDirty,
    hasPendingSnapshot: false,
    revision: prev.revision + 1,
    status: nextStatus,
    errorMessage: null,
  };
  setEntry(docId, next);
  if (isDirty) {
    persistDraftToJournal(next, content);
    scheduleAutosave(docId);
  } else {
    clearSaveTimers(docId);
    syncMirrored.delete(docId);
    void deleteDraft(docId);
  }
}

/**
 * A whole-text result of block operations (`documentOps.ts`) made by the app
 * itself (voice, the brain), not typed in the editor: same as a draft change,
 * and an uncontrolled editor on screen reloads from it (`externalRevision`)
 * since its DOM no longer reads as the document. Returns the new revision.
 */
export function applyDocumentEdit(docId: string, content: string): number {
  const prev = getEntry(docId);
  if (!prev) return -1;
  updateDocumentDraft(docId, content);
  const updated = getEntry(docId);
  if (!updated) return -1;
  setEntry(docId, { ...updated, externalRevision: updated.externalRevision + 1 });
  return updated.revision;
}

/**
 * Synchronously pull the latest text from a registered uncontrolled editor snapshot,
 * update the in-memory store, and mirror it to `draftJournal`.
 */
export function captureDocumentSnapshot(docId: string): string | null {
  const entry = getEntry(docId);
  if (!entry) return null;
  const reader = snapshotReaders.get(docId);
  if (!reader) return entry.draftContent;
  if (!entry.hasPendingSnapshot && !entry.dirty) return entry.draftContent;
  let captured: string | null = null;
  try {
    captured = reader();
  } catch {
    return entry.draftContent;
  }
  if (captured === null) return entry.draftContent;
  const isDirty = captured !== entry.baseContent;
  const nextStatus: DocumentSaveStatus =
    entry.status === "conflict"
      ? "conflict"
      : entry.status === "readonly"
        ? "readonly"
        : isDirty
          ? entry.status === "saving"
            ? "saving"
            : "dirty"
          : entry.status === "saved"
            ? "saved"
            : "idle";
  const next: DocumentBufferEntry = {
    ...entry,
    draftContent: captured,
    dirty: isDirty,
    hasPendingSnapshot: false,
    status: nextStatus,
  };
  setEntry(docId, next);
  if (isDirty) {
    persistDraftToJournal(next, captured);
  } else {
    syncMirrored.delete(docId);
    void deleteDraft(docId);
  }
  return captured;
}

/** Return the freshest live content for a document (capturing any pending DOM snapshot first). */
export function getLiveDocumentContent(docId: string): string | null {
  const entry = getEntry(docId);
  if (!entry) return null;
  if (entry.hasPendingSnapshot) {
    return captureDocumentSnapshot(docId);
  }
  return entry.draftContent;
}

/** Synchronously capture and mirror all dirty buffers to `draftJournal` (for pagehide/unload). */
export function snapshotAllDirtyBuffersSync(): {
  readonly dirtyCount: number;
  readonly hasUnmirroredDirty: boolean;
} {
  const entries = useDocumentBufferStore.getState().entries;
  let dirtyCount = 0;
  let hasUnmirroredDirty = false;
  for (const entry of Object.values(entries)) {
    if (!entry.dirty && !entry.hasPendingSnapshot) continue;
    if (entry.status === "readonly" || entry.truncated) continue;
    const content = entry.hasPendingSnapshot
      ? captureDocumentSnapshot(entry.docId)
      : entry.draftContent;
    const updated = getEntry(entry.docId);
    if (!updated?.dirty || content === null) continue;
    dirtyCount += 1;
    const mirrored = writeDraftSync(draftRecordFor(updated, content));
    syncMirrored.set(entry.docId, mirrored);
    if (!mirrored) hasUnmirroredDirty = true;
    void writeDraft(draftRecordFor(updated, content));
  }
  return { dirtyCount, hasUnmirroredDirty };
}

/** Flush a single document buffer to disk/BotDoc immediately (single-flight + edit coalescing). */
export async function flushDocument(
  docId: string,
  options: { readonly force?: boolean | undefined; readonly reason?: string | undefined } = {},
): Promise<boolean> {
  captureDocumentSnapshot(docId);
  clearSaveTimers(docId);

  const current = getEntry(docId);
  if (!current) return true;
  if (current.status === "readonly" || current.truncated) return false;
  if (!current.dirty && !options.force) return true;
  if (current.status === "conflict" && !options.force) return false;

  const existingFlight = inFlightSaves.get(docId);
  if (existingFlight) {
    await existingFlight;
    const afterFlight = getEntry(docId);
    if (!afterFlight || (!afterFlight.dirty && !options.force)) return true;
    if (afterFlight.status === "conflict" && !options.force) return false;
  }

  const saver = savers.get(docId);
  if (!saver) return false;

  const snapshot = getEntry(docId);
  if (!snapshot) return true;
  if (!snapshot.dirty && !options.force) return true;
  if (snapshot.status === "conflict" && !options.force) return false;

  const savingRevision = snapshot.revision;
  const contentToSave = snapshot.draftContent;
  clearSavedFadeTimer(docId);
  setEntry(docId, {
    ...snapshot,
    status: "saving",
    errorMessage: null,
  });

  const run = (async (): Promise<boolean> => {
    try {
      const result = await saver({
        docId,
        content: contentToSave,
        baseSha256: snapshot.baseSha256,
        baseMtimeMs: snapshot.baseMtimeMs,
        baseVersion: snapshot.baseVersion,
        force: options.force === true,
      });

      const latest = getEntry(docId);
      if (!latest) return result.ok;

      if (result.ok) {
        const savedText = result.savedContent ?? contentToSave;
        const editedMidFlight = latest.revision > savingRevision || latest.hasPendingSnapshot;
        const nextSha256 = result.sha256 !== undefined ? result.sha256 : latest.baseSha256;
        const nextMtimeMs = result.mtimeMs !== undefined ? result.mtimeMs : latest.baseMtimeMs;
        const nextVersion = result.version !== undefined ? result.version : latest.baseVersion;

        const nextEntry: DocumentBufferEntry = {
          ...latest,
          baseContent: savedText,
          baseSha256: nextSha256,
          baseMtimeMs: nextMtimeMs,
          baseVersion: nextVersion,
          draftContent: editedMidFlight ? latest.draftContent : savedText,
          dirty: editedMidFlight,
          restoredFromDraft: false,
          conflict: null,
          errorMessage: null,
          lastSavedAt: Date.now(),
          status: editedMidFlight ? "dirty" : "saved",
        };
        setEntry(docId, nextEntry);

        if (editedMidFlight) {
          persistDraftToJournal(nextEntry, nextEntry.draftContent);
          scheduleAutosave(docId);
        } else {
          syncMirrored.delete(docId);
          void deleteDraft(docId);
          scheduleSavedFade(docId);
        }
        return true;
      }

      if (result.kind === "conflict") {
        const conflicted: DocumentBufferEntry = {
          ...latest,
          status: "conflict",
          conflict: {
            externalContent: result.externalContent,
            externalSha256: result.externalSha256 ?? null,
            externalMtimeMs: result.externalMtimeMs ?? null,
            externalVersion: result.externalVersion ?? null,
            detectedAt: Date.now(),
          },
          errorMessage: null,
        };
        setEntry(docId, conflicted);
        persistDraftToJournal(conflicted, conflicted.draftContent);
        return false;
      }

      const failed: DocumentBufferEntry = {
        ...latest,
        status: result.kind === "offline" ? "offline-draft" : "error",
        errorMessage: result.message,
      };
      setEntry(docId, failed);
      persistDraftToJournal(failed, failed.draftContent);
      return false;
    } catch (error) {
      const latest = getEntry(docId);
      if (latest) {
        const offline = isOfflineLikeError(error);
        const failed: DocumentBufferEntry = {
          ...latest,
          status: offline ? "offline-draft" : "error",
          errorMessage: error instanceof Error ? error.message : String(error),
        };
        setEntry(docId, failed);
        persistDraftToJournal(failed, failed.draftContent);
      }
      return false;
    } finally {
      inFlightSaves.delete(docId);
    }
  })();

  inFlightSaves.set(docId, run);
  return run;
}

/**
 * Flush all dirty document buffers (or a single `docId` if specified).
 * Synchronously captures and mirrors every dirty buffer BEFORE awaiting network writes.
 */
export async function flushAllDocumentBuffers(
  options: { readonly reason?: string; readonly timeoutMs?: number; readonly docId?: string } = {},
): Promise<boolean> {
  if (options.docId) {
    captureDocumentSnapshot(options.docId);
    return flushDocument(options.docId, { reason: options.reason });
  }
  snapshotAllDirtyBuffersSync();
  const entries = Object.values(useDocumentBufferStore.getState().entries).filter(
    (entry) =>
      (entry.dirty || entry.hasPendingSnapshot) &&
      entry.status !== "readonly" &&
      !entry.truncated &&
      entry.status !== "conflict" &&
      savers.has(entry.docId),
  );
  if (entries.length === 0) return true;
  const allPromise = Promise.all(
    entries.map((entry) => flushDocument(entry.docId, { reason: options.reason })),
  ).then((results) => results.every(Boolean));

  if (!options.timeoutMs || options.timeoutMs <= 0) {
    return allPromise;
  }
  return Promise.race([
    allPromise,
    new Promise<boolean>((resolve) => {
      setTimeout(() => resolve(false), options.timeoutMs);
    }),
  ]);
}

/**
 * Handle an external disk or BotDoc change (from `watchFile`, background refetch,
 * or bot update). Hot-reloads cleanly when untouched; raises conflict banner when dirty.
 */
export function receiveExternalDocumentContent(
  docId: string,
  input: {
    readonly content: string;
    readonly sha256?: string | null;
    readonly mtimeMs?: number | null;
    readonly version?: number | null;
    readonly truncated?: boolean;
    readonly readonlyReason?: string | null;
  },
): void {
  const existing = getEntry(docId);
  if (!existing) return;
  if (existing.hasPendingSnapshot) {
    captureDocumentSnapshot(docId);
  }
  const current = getEntry(docId);
  if (!current) return;

  // No real disk change compared to last known base.
  if (
    !diskChangedRelativeToEntry(current, {
      content: input.content,
      sha256: input.sha256,
      version: input.version,
    })
  ) {
    return;
  }

  // Matches our current draft (e.g. fs.watch echo of our own save): absorb silently.
  if (input.content === current.draftContent) {
    setEntry(docId, {
      ...current,
      baseContent: input.content,
      baseSha256: input.sha256 ?? current.baseSha256,
      baseMtimeMs: input.mtimeMs ?? current.baseMtimeMs,
      baseVersion: input.version ?? current.baseVersion,
      dirty: false,
      conflict: null,
      status:
        current.status === "saving" ? "saving" : current.status === "saved" ? "saved" : "idle",
    });
    if (!current.dirty) return;
    syncMirrored.delete(docId);
    void deleteDraft(docId);
    return;
  }

  // User has NO unsaved local edits → hot-reload smoothly!
  if (!current.dirty) {
    const truncated = input.truncated ?? current.truncated;
    const readonlyReason =
      input.readonlyReason !== undefined
        ? input.readonlyReason
        : truncated
          ? "File > 5 MB (showing beginning) — view only"
          : null;
    setEntry(docId, {
      ...current,
      baseContent: input.content,
      draftContent: input.content,
      baseSha256: input.sha256 ?? current.baseSha256,
      baseMtimeMs: input.mtimeMs ?? current.baseMtimeMs,
      baseVersion: input.version ?? current.baseVersion,
      truncated,
      readonlyReason,
      conflict: null,
      status: truncated || readonlyReason ? "readonly" : "idle",
      externalRevision: current.externalRevision + 1,
    });
    return;
  }

  // User HAS unsaved local edits → NEVER clobber! Surface calm conflict banner.
  clearSaveTimers(docId);
  const conflicted: DocumentBufferEntry = {
    ...current,
    status: "conflict",
    conflict: {
      externalContent: input.content,
      externalSha256: input.sha256 ?? null,
      externalMtimeMs: input.mtimeMs ?? null,
      externalVersion: input.version ?? null,
      detectedAt: Date.now(),
    },
  };
  setEntry(docId, conflicted);
  persistDraftToJournal(conflicted, conflicted.draftContent);
}

/** Conflict resolution: force-save the user's draft over the external version. */
export async function resolveConflictKeepMine(docId: string): Promise<boolean> {
  return flushDocument(docId, { force: true, reason: "conflict-keep-mine" });
}

/** Conflict resolution: discard local draft and reload the external disk/BotDoc version. */
export function resolveConflictLoadExternal(docId: string): void {
  const current = getEntry(docId);
  if (!current || !current.conflict) return;
  clearSaveTimers(docId);
  const ext = current.conflict;
  setEntry(docId, {
    ...current,
    baseContent: ext.externalContent,
    draftContent: ext.externalContent,
    baseSha256: ext.externalSha256 ?? current.baseSha256,
    baseMtimeMs: ext.externalMtimeMs ?? current.baseMtimeMs,
    baseVersion: ext.externalVersion ?? current.baseVersion,
    dirty: false,
    hasPendingSnapshot: false,
    restoredFromDraft: false,
    conflict: null,
    errorMessage: null,
    status: "idle",
    externalRevision: current.externalRevision + 1,
  });
  syncMirrored.delete(docId);
  void deleteDraft(docId);
}

/** Retry all pending offline drafts (optionally scoped to one environmentId). */
export function retryOfflineDrafts(environmentId?: EnvironmentId): void {
  const entries = Object.values(useDocumentBufferStore.getState().entries);
  for (const entry of entries) {
    if (entry.status !== "offline-draft" && !(entry.dirty && entry.status === "error")) continue;
    if (environmentId && entry.environmentId && entry.environmentId !== environmentId) continue;
    if (!savers.has(entry.docId)) continue;
    void flushDocument(entry.docId, { reason: "reconnect-retry" });
  }
}

/** Persist scroll position and selection offsets across tab/chat/route switches. */
export function setDocumentViewport(
  docId: string,
  viewport: {
    readonly scrollTop?: number;
    readonly selectionStart?: number | null;
    readonly selectionEnd?: number | null;
  },
): void {
  patchEntry(docId, (prev) => {
    const scrollTop = viewport.scrollTop ?? prev.scrollTop;
    const selectionStart =
      viewport.selectionStart !== undefined ? viewport.selectionStart : prev.selectionStart;
    const selectionEnd =
      viewport.selectionEnd !== undefined ? viewport.selectionEnd : prev.selectionEnd;
    if (
      scrollTop === prev.scrollTop &&
      selectionStart === prev.selectionStart &&
      selectionEnd === prev.selectionEnd
    ) {
      return prev;
    }
    return { ...prev, scrollTop, selectionStart, selectionEnd };
  });
}

/** Re-key an open buffer and its journal draft after a file rename/move. */
export function rekeyDocumentBuffer(
  oldDocId: string,
  newDocId: string,
  patch: { readonly path?: string | null } = {},
): void {
  if (oldDocId === newDocId) return;
  const existing = getEntry(oldDocId);
  if (!existing) return;
  clearSaveTimers(oldDocId);
  clearSavedFadeTimer(oldDocId);

  const reader = snapshotReaders.get(oldDocId);
  if (reader) {
    snapshotReaders.delete(oldDocId);
    snapshotReaders.set(newDocId, reader);
  }
  const saver = savers.get(oldDocId);
  if (saver) {
    savers.delete(oldDocId);
    savers.set(newDocId, saver);
  }

  useDocumentBufferStore.setState((state) => {
    const next = { ...state.entries };
    delete next[oldDocId];
    next[newDocId] = {
      ...existing,
      docId: newDocId,
      ...(patch.path !== undefined ? { path: patch.path } : {}),
    };
    return { entries: next };
  });
  void moveDraft(oldDocId, newDocId);
}

// ── Global lifecycle listeners (visibilitychange, pagehide, beforeunload, online, Electron IPC) ──

interface OptionalFlushDesktopBridge {
  onFlushUnsavedDrafts?: (handler: () => Promise<void> | void) => (() => void) | void;
}

export function ensureDocumentBufferLifecycle(): void {
  if (lifecycleInstalled || typeof window === "undefined") return;
  lifecycleInstalled = true;

  const onVisibilityChange = () => {
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      void flushAllDocumentBuffers({ reason: "visibility-hidden" });
    }
  };
  const onPageHide = () => {
    void flushAllDocumentBuffers({ reason: "pagehide" });
  };
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    const { dirtyCount, hasUnmirroredDirty } = snapshotAllDirtyBuffersSync();
    if (dirtyCount > 0) {
      void flushAllDocumentBuffers({ reason: "beforeunload" });
    }
    // Only prompt if a large (>100 KB) or unmirrored draft could not be synchronously mirrored.
    if (hasUnmirroredDirty) {
      event.preventDefault();
    }
  };
  const onOnline = () => {
    retryOfflineDrafts();
  };
  const onCustomFlush = (event: Event) => {
    const detail = (event as CustomEvent<{ docId?: string; timeoutMs?: number }> | undefined)
      ?.detail;
    void flushAllDocumentBuffers({
      reason: "custom-event",
      ...(detail?.docId ? { docId: detail.docId } : {}),
      ...(detail?.timeoutMs ? { timeoutMs: detail.timeoutMs } : {}),
    });
  };
  const onFilePathChanged = (event: Event) => {
    const detail = (
      event as CustomEvent<{ environmentId?: string; oldPath?: string; newPath?: string }>
    )?.detail;
    if (!detail?.environmentId || !detail.oldPath || !detail.newPath) return;
    rekeyDocumentBuffer(
      `${detail.environmentId}::${detail.oldPath}`,
      `${detail.environmentId}::${detail.newPath}`,
      { path: detail.newPath },
    );
  };

  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", onVisibilityChange);
    lifecycleDisposers.push(() =>
      document.removeEventListener("visibilitychange", onVisibilityChange),
    );
  }
  window.addEventListener("pagehide", onPageHide);
  window.addEventListener("beforeunload", onBeforeUnload);
  window.addEventListener("online", onOnline);
  window.addEventListener(FLUSH_DOCUMENT_BUFFERS_EVENT, onCustomFlush);
  window.addEventListener(FLUSH_UNSAVED_DRAFTS_EVENT, onCustomFlush);
  window.addEventListener(FILE_PATH_CHANGED_EVENT, onFilePathChanged);
  lifecycleDisposers.push(
    () => window.removeEventListener("pagehide", onPageHide),
    () => window.removeEventListener("beforeunload", onBeforeUnload),
    () => window.removeEventListener("online", onOnline),
    () => window.removeEventListener(FLUSH_DOCUMENT_BUFFERS_EVENT, onCustomFlush),
    () => window.removeEventListener(FLUSH_UNSAVED_DRAFTS_EVENT, onCustomFlush),
    () => window.removeEventListener(FILE_PATH_CHANGED_EVENT, onFilePathChanged),
  );

  // Electron before-quit / mode-switch IPC hook (if exposed by desktop preload).
  const bridge = (window as unknown as { desktopBridge?: OptionalFlushDesktopBridge })
    .desktopBridge;
  if (typeof bridge?.onFlushUnsavedDrafts === "function") {
    const unsub = bridge.onFlushUnsavedDrafts(async () => {
      const flushed = await flushAllDocumentBuffers({
        reason: "electron-before-quit",
        timeoutMs: 4_000,
      });
      const remaining = Object.values(useDocumentBufferStore.getState().entries).filter(
        (entry) =>
          (entry.dirty || entry.hasPendingSnapshot || entry.status === "conflict") &&
          entry.status !== "readonly" &&
          !entry.truncated,
      );
      if (!flushed || remaining.length > 0) {
        const firstReason =
          remaining.find((entry) => entry.errorMessage)?.errorMessage ??
          (remaining.some((entry) => entry.status === "conflict")
            ? "An open document has an unresolved save conflict. Resolve it before switching."
            : "Could not save all open documents. Save your changes and try again.");
        throw new Error(firstReason);
      }
    });
    if (typeof unsub === "function") lifecycleDisposers.push(unsub);
  }

  // Auto-retry offline drafts whenever any computer connection comes back online.
  try {
    const unsubConnections = subscribeEnvironmentConnections(() => {
      retryOfflineDrafts();
    });
    lifecycleDisposers.push(unsubConnections);
  } catch {
    // Environments runtime not available in isolated unit tests.
  }
}

// ── Shared Save Adapters (Computer Files & BotDocs) ──────────────────────────

export function isConflictError(error: unknown): {
  conflict: boolean;
  externalContent?: string;
  externalSha256?: string | null;
  externalMtimeMs?: number | null;
  externalVersion?: number | null;
} {
  let cursor: unknown = error;
  for (let depth = 0; depth < 4 && typeof cursor === "object" && cursor !== null; depth += 1) {
    const record = cursor as Record<string, unknown>;
    const status = record.status ?? record.statusCode;
    const tag = record._tag;
    const code = record.code;
    const name = record.name;
    const message = typeof record.message === "string" ? record.message.toLowerCase() : "";
    const is409 =
      status === 409 ||
      code === "CONFLICT" ||
      tag === "ConflictError" ||
      tag === "FilesystemConflictError" ||
      tag === "WorkspaceFileConflictError" ||
      name === "ConflictError" ||
      name === "FilesystemConflictError" ||
      name === "WorkspaceFileConflictError" ||
      message.includes("conflict") ||
      message.includes("409");
    if (is409) {
      const nested =
        typeof record.conflict === "object" && record.conflict !== null
          ? (record.conflict as Record<string, unknown>)
          : null;
      const currentContent =
        typeof record.currentContent === "string"
          ? record.currentContent
          : typeof nested?.currentContent === "string"
            ? nested.currentContent
            : undefined;
      const currentSha256 =
        typeof record.currentSha256 === "string"
          ? record.currentSha256
          : typeof nested?.currentSha256 === "string"
            ? nested.currentSha256
            : undefined;
      const currentMtimeMs =
        typeof record.currentMtimeMs === "number"
          ? record.currentMtimeMs
          : typeof nested?.currentMtimeMs === "number"
            ? nested.currentMtimeMs
            : undefined;
      const currentVersion =
        typeof record.currentVersion === "number"
          ? record.currentVersion
          : typeof nested?.currentVersion === "number"
            ? nested.currentVersion
            : undefined;
      return {
        conflict: true,
        ...(currentContent !== undefined ? { externalContent: currentContent } : {}),
        ...(currentSha256 !== undefined ? { externalSha256: currentSha256 } : {}),
        ...(currentMtimeMs !== undefined ? { externalMtimeMs: currentMtimeMs } : {}),
        ...(currentVersion !== undefined ? { externalVersion: currentVersion } : {}),
      };
    }
    cursor = record.cause;
  }
  return { conflict: false };
}

interface ExtendedFilesystemApi {
  readFile: (input: { path: string; maxBytes?: number }) => Promise<{
    content: string;
    encoding: "utf8" | "base64";
    size: number;
    truncated: boolean;
    mimeType?: string;
    sha256?: string;
    mtimeMs?: number;
    writable?: boolean;
  }>;
  writeFileAtomic?: (input: {
    path: string;
    content: string;
    encoding?: "utf8" | "base64";
    expectedSha256?: string;
  }) => Promise<{ sha256?: string; mtimeMs?: number } | void>;
}

/**
 * Save a UTF-8 file to a computer with optional CAS check (when supported by server),
 * atomic write preference, and cross-cache invalidation for PreviewPane + Files.
 */
export async function saveComputerTextFile(input: {
  readonly environmentId: EnvironmentId;
  readonly path: string;
  readonly writeTarget: { readonly cwd: string; readonly relativePath: string } | null;
  readonly content: string;
  readonly baseSha256: string | null;
  readonly force: boolean;
  readonly queryClient?: QueryClient | null;
}): Promise<SaveDocResult> {
  const api = readEnvironmentApi(input.environmentId);
  if (!api) {
    return { ok: false, kind: "offline", message: "Computer unavailable" };
  }
  const fsApi = api.filesystem as unknown as ExtendedFilesystemApi;

  try {
    let nextSha256: string | null | undefined;
    let nextMtimeMs: number | null | undefined;

    if (typeof fsApi.writeFileAtomic === "function") {
      const res = await fsApi.writeFileAtomic({
        path: input.path,
        content: input.content,
        encoding: "utf8",
        ...(!input.force && input.baseSha256 ? { expectedSha256: input.baseSha256 } : {}),
      });
      if (res && typeof res === "object") {
        nextSha256 = res.sha256 ?? null;
        nextMtimeMs = res.mtimeMs ?? null;
      }
    } else if (input.writeTarget) {
      const writePayload: Record<string, unknown> = {
        cwd: input.writeTarget.cwd,
        relativePath: input.writeTarget.relativePath,
        contents: input.content,
      };
      if (!input.force && input.baseSha256) {
        writePayload.expectedSha256 = input.baseSha256;
      }
      const res = (await api.projects.writeFile(
        writePayload as Parameters<typeof api.projects.writeFile>[0],
      )) as unknown as { sha256?: string; mtimeMs?: number } | undefined;
      if (res && typeof res === "object") {
        if (typeof res.sha256 === "string") nextSha256 = res.sha256;
        if (typeof res.mtimeMs === "number") nextMtimeMs = res.mtimeMs;
      }
    } else {
      const rawRes = await tryPutFileRawWithMetadata(
        input.environmentId,
        input.path,
        new TextEncoder().encode(input.content),
        { expectedSha256: !input.force && input.baseSha256 ? input.baseSha256 : null },
      );
      if (rawRes) {
        if (typeof rawRes.sha256 === "string") nextSha256 = rawRes.sha256;
        if (typeof rawRes.mtimeMs === "number") nextMtimeMs = rawRes.mtimeMs;
      } else {
        return { ok: false, kind: "error", message: "Invalid write target" };
      }
    }

    if (input.queryClient) {
      input.queryClient.setQueryData(
        ["previewReadFile", input.environmentId, input.path],
        (prev: Record<string, unknown> | null | undefined) =>
          prev
            ? {
                ...prev,
                content: input.content,
                encoding: "utf8",
                ...(nextSha256 ? { sha256: nextSha256 } : {}),
                ...(nextMtimeMs ? { mtimeMs: nextMtimeMs } : {}),
              }
            : prev,
      );
      void input.queryClient.invalidateQueries({ queryKey: filesQueryKeys.all });
    }

    return {
      ok: true,
      savedContent: input.content,
      ...(nextSha256 !== undefined ? { sha256: nextSha256 } : {}),
      ...(nextMtimeMs !== undefined ? { mtimeMs: nextMtimeMs } : {}),
    };
  } catch (error) {
    const conflict = isConflictError(error);
    if (conflict.conflict) {
      let externalContent = conflict.externalContent;
      let externalSha256 = conflict.externalSha256 ?? null;
      let externalMtimeMs = conflict.externalMtimeMs ?? null;
      if (externalContent === undefined) {
        try {
          const fresh = await fsApi.readFile({ path: input.path });
          if (fresh.encoding === "utf8") {
            externalContent = fresh.content;
            externalSha256 = fresh.sha256 ?? null;
            externalMtimeMs = fresh.mtimeMs ?? null;
          }
        } catch {
          externalContent = "";
        }
      }
      return {
        ok: false,
        kind: "conflict",
        externalContent: externalContent ?? "",
        externalSha256,
        externalMtimeMs,
      };
    }
    return {
      ok: false,
      kind: isOfflineLikeError(error) ? "offline" : "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Save a BotDoc via FluidBots client with optional `expected_version` conflict handling. */
export async function saveBotDocText(input: {
  readonly botId: string;
  readonly botDocId: string;
  readonly content: string;
  readonly baseVersion: number | null;
  readonly force: boolean;
  readonly queryClient?: QueryClient | null;
  readonly onSaved?: (doc: BotDoc) => void;
}): Promise<SaveDocResult> {
  try {
    const client = getSharedFluidBotsClient();
    const payload: Record<string, unknown> = {
      content: input.content,
      updated_by: "user",
    };
    if (!input.force && typeof input.baseVersion === "number") {
      payload.expected_version = input.baseVersion;
    }
    const doc = await client.updateDoc(
      input.botId,
      input.botDocId,
      payload as Parameters<typeof client.updateDoc>[2],
    );
    input.onSaved?.(doc);
    if (input.queryClient) {
      input.queryClient.setQueryData(uno2QueryKeys.botDoc(input.botId, input.botDocId), doc);
      void input.queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(input.botId) });
    }
    return {
      ok: true,
      savedContent: doc.content,
      version: doc.version,
    };
  } catch (error) {
    const conflict = isConflictError(error);
    if (conflict.conflict) {
      let externalContent = conflict.externalContent;
      let externalVersion = conflict.externalVersion ?? null;
      if (externalContent === undefined) {
        try {
          const fresh = await getSharedFluidBotsClient().getDoc(input.botId, input.botDocId);
          externalContent = fresh.content;
          externalVersion = fresh.version;
        } catch {
          externalContent = "";
        }
      }
      return {
        ok: false,
        kind: "conflict",
        externalContent: externalContent ?? "",
        externalVersion,
      };
    }
    return {
      ok: false,
      kind: isOfflineLikeError(error) ? "offline" : "error",
      message: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Test-only reset helper. */
export function __resetDocumentBufferStoreForTests(): void {
  for (const timer of debounceTimers.values()) clearTimeout(timer);
  for (const timer of maxWaitTimers.values()) clearTimeout(timer);
  for (const timer of savedFadeTimers.values()) clearTimeout(timer);
  debounceTimers.clear();
  maxWaitTimers.clear();
  savedFadeTimers.clear();
  snapshotReaders.clear();
  savers.clear();
  inFlightSaves.clear();
  syncMirrored.clear();
  idbChecked.clear();
  for (const dispose of lifecycleDisposers) dispose();
  lifecycleDisposers = [];
  lifecycleInstalled = false;
  useDocumentBufferStore.setState({ entries: {} });
}
