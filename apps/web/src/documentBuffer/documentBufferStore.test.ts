import { ProjectWriteFileError, type EnvironmentId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { EnvironmentHttpError } from "../environments/http/target";
import {
  __resetDocumentBufferStoreForTests,
  AUTOSAVE_DEBOUNCE_MS,
  FILE_PATH_CHANGED_EVENT,
  FLUSH_DOCUMENT_BUFFERS_EVENT,
  flushAllDocumentBuffers,
  flushDocument,
  getLiveDocumentContent,
  isConflictError,
  markDocumentDirtyPending,
  openDocumentBuffer,
  receiveExternalDocumentContent,
  registerDocumentSaver,
  registerDocumentSnapshot,
  resolveConflictKeepMine,
  resolveConflictLoadExternal,
  retryOfflineDrafts,
  setDocumentViewport,
  updateDocumentDraft,
  useDocumentBufferStore,
} from "./documentBufferStore";
import { __resetDraftJournalForTests, fsDocId, readDraftSync } from "./draftJournal";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("DocumentBufferStore", () => {
  const envId = "env-1" as EnvironmentId;
  const originalWindow = globalThis.window;

  beforeEach(() => {
    vi.useFakeTimers();
    __resetDraftJournalForTests();
    __resetDocumentBufferStoreForTests();
    const storage = createMemoryStorage();
    const listeners = new Map<string, Set<EventListener>>();
    Object.defineProperty(globalThis, "window", {
      value: {
        localStorage: storage,
        addEventListener(type: string, fn: EventListener) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
        removeEventListener(type: string, fn: EventListener) {
          listeners.get(type)?.delete(fn);
        },
        dispatchEvent(event: Event) {
          for (const fn of listeners.get(event.type) ?? []) fn(event);
          return true;
        },
      },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    __resetDocumentBufferStoreForTests();
    __resetDraftJournalForTests();
    if (originalWindow === undefined) {
      Reflect.deleteProperty(globalThis, "window");
    } else {
      Object.defineProperty(globalThis, "window", {
        value: originalWindow,
        configurable: true,
        writable: true,
      });
    }
  });

  it("preserves 100% of Markdown edits when switching chats and returning", async () => {
    const docId = fsDocId(envId, "/work/plan.md");
    let liveDomText = "# Plan\n\nOriginal";
    let diskText = "# Plan\n\nOriginal";

    openDocumentBuffer({
      docId,
      kind: "file",
      content: diskText,
      environmentId: envId,
      path: "/work/plan.md",
    });

    const unregisterSnap = registerDocumentSnapshot(docId, () => liveDomText);
    const saver = vi.fn(async ({ content }: { content: string }) => {
      diskText = content;
      return { ok: true as const, savedContent: content };
    });
    registerDocumentSaver(docId, saver);

    // User types in uncontrolled contentEditable (O(1) dirty marker, zero Turndown yet!)
    liveDomText = "# Plan\n\nImportant paragraph from Chat A";
    markDocumentDirtyPending(docId);
    setDocumentViewport(docId, { scrollTop: 340 });

    // Before 800ms autosave fires, user immediately clicks Chat B → flush fires synchronously!
    const flushed = await flushAllDocumentBuffers({ reason: "chat-switch" });
    unregisterSnap();

    expect(flushed).toBe(true);
    expect(saver).toHaveBeenCalledTimes(1);
    expect(diskText).toBe("# Plan\n\nImportant paragraph from Chat A");

    // Returning to Chat A reopens buffer with 100% of edits and scroll position preserved.
    const reopened = openDocumentBuffer({
      docId,
      kind: "file",
      content: diskText,
      environmentId: envId,
      path: "/work/plan.md",
    });
    expect(reopened.draftContent).toBe("# Plan\n\nImportant paragraph from Chat A");
    expect(reopened.scrollTop).toBe(340);
    expect(reopened.dirty).toBe(false);
  });

  it("recovers crash/offline drafts after full store reload and auto-saves when online", async () => {
    const docId = fsDocId(envId, "/work/notes.md");
    openDocumentBuffer({
      docId,
      kind: "file",
      content: "Initial disk text",
      environmentId: envId,
      path: "/work/notes.md",
    });

    // Offline saver fails with network error.
    let online = false;
    let savedToDisk = "Initial disk text";
    registerDocumentSaver(docId, async ({ content }) => {
      if (!online) return { ok: false, kind: "offline", message: "Computer unavailable" };
      savedToDisk = content;
      return { ok: true, savedContent: content };
    });

    updateDocumentDraft(docId, "Typed while cloud computer slept");
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 50);

    const offlineEntry = useDocumentBufferStore.getState().entries[docId]!;
    expect(offlineEntry.status).toBe("offline-draft");
    expect(readDraftSync(docId)?.content).toBe("Typed while cloud computer slept");

    // Simulate full browser crash / reload (in-memory Zustand wiped; localStorage survives).
    __resetDocumentBufferStoreForTests();
    expect(useDocumentBufferStore.getState().entries[docId]).toBeUndefined();

    // Reopen file against old disk text: draft seamlessly restored!
    const restored = openDocumentBuffer({
      docId,
      kind: "file",
      content: "Initial disk text",
      environmentId: envId,
      path: "/work/notes.md",
    });
    expect(restored.draftContent).toBe("Typed while cloud computer slept");
    expect(restored.dirty).toBe(true);
    expect(restored.restoredFromDraft).toBe(true);

    // Computer reconnects → saver auto-persists restored draft and prunes journal!
    online = true;
    registerDocumentSaver(docId, async ({ content }) => {
      savedToDisk = content;
      return { ok: true, savedContent: content };
    });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 50);

    expect(savedToDisk).toBe("Typed while cloud computer slept");
    expect(useDocumentBufferStore.getState().entries[docId]?.dirty).toBe(false);
    expect(readDraftSync(docId)).toBeNull();
  });

  it("coalesces mid-flight edits so keystrokes typed during save are never dropped", async () => {
    const docId = fsDocId(envId, "/work/live.md");
    openDocumentBuffer({
      docId,
      kind: "file",
      content: "v0",
      environmentId: envId,
      path: "/work/live.md",
    });

    const savedVersions: string[] = [];
    let releaseFirstSave: (() => void) | null = null;
    registerDocumentSaver(docId, async ({ content }) => {
      if (savedVersions.length === 0) {
        await new Promise<void>((resolve) => {
          releaseFirstSave = resolve;
        });
      }
      savedVersions.push(content);
      return { ok: true, savedContent: content };
    });

    updateDocumentDraft(docId, "v1");
    const firstFlush = flushDocument(docId);

    // While v1 is still in flight, user types v2!
    updateDocumentDraft(docId, "v2");
    releaseFirstSave!();
    await firstFlush;

    // Must remain dirty because v2 has not been written yet!
    expect(useDocumentBufferStore.getState().entries[docId]?.dirty).toBe(true);
    expect(useDocumentBufferStore.getState().entries[docId]?.draftContent).toBe("v2");

    // Follow-up autosave writes v2 cleanly.
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS + 50);
    expect(savedVersions).toEqual(["v1", "v2"]);
    expect(useDocumentBufferStore.getState().entries[docId]?.dirty).toBe(false);
  });

  it("refuses editing or overwriting a >5 MB truncated file", async () => {
    const docId = fsDocId(envId, "/work/big.log");
    const entry = openDocumentBuffer({
      docId,
      kind: "file",
      content: "first 5mb prefix...",
      environmentId: envId,
      path: "/work/big.log",
      truncated: true,
    });
    const saver = vi.fn(async () => ({ ok: true as const }));
    registerDocumentSaver(docId, saver);

    expect(entry.status).toBe("readonly");
    expect(entry.truncated).toBe(true);

    updateDocumentDraft(docId, "attempted overwrite");
    const flushed = await flushDocument(docId, { force: true });

    expect(flushed).toBe(false);
    expect(saver).not.toHaveBeenCalled();
    expect(useDocumentBufferStore.getState().entries[docId]?.draftContent).toBe(
      "first 5mb prefix...",
    );
  });

  it("detects external disk conflict without clobbering user draft, and hot-reloads when clean", async () => {
    const docId = fsDocId(envId, "/work/spec.md");
    openDocumentBuffer({
      docId,
      kind: "file",
      content: "v1",
      environmentId: envId,
      path: "/work/spec.md",
      sha256: "sha-v1",
    });
    const saver = vi.fn(async ({ content }: { content: string }) => ({
      ok: true as const,
      savedContent: content,
      sha256: "sha-mine",
    }));
    registerDocumentSaver(docId, saver);

    // Clean buffer hot-reloads external agent edits automatically!
    receiveExternalDocumentContent(docId, { content: "v2 by agent", sha256: "sha-v2" });
    expect(useDocumentBufferStore.getState().entries[docId]?.draftContent).toBe("v2 by agent");
    expect(useDocumentBufferStore.getState().entries[docId]?.externalRevision).toBe(1);
    expect(useDocumentBufferStore.getState().entries[docId]?.status).toBe("idle");

    // Now user starts editing locally.
    updateDocumentDraft(docId, "v3 by user");

    // Agent modifies file on disk while user has unsaved edits → CONFLICT (never clobbers!).
    receiveExternalDocumentContent(docId, { content: "v3 by agent", sha256: "sha-v3-agent" });
    const conflicted = useDocumentBufferStore.getState().entries[docId]!;
    expect(conflicted.status).toBe("conflict");
    expect(conflicted.draftContent).toBe("v3 by user");
    expect(conflicted.conflict?.externalContent).toBe("v3 by agent");

    // Autosave must pause and NOT overwrite disk during conflict.
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DEBOUNCE_MS * 3);
    expect(saver).not.toHaveBeenCalled();

    // User clicks "Keep my version" → force-saves cleanly!
    const kept = await resolveConflictKeepMine(docId);
    expect(kept).toBe(true);
    expect(saver).toHaveBeenCalledWith(
      expect.objectContaining({ content: "v3 by user", force: true }),
    );
    expect(useDocumentBufferStore.getState().entries[docId]?.status).toBe("saved");

    // Another conflict → user clicks "Load from disk".
    updateDocumentDraft(docId, "v4 local");
    receiveExternalDocumentContent(docId, { content: "v4 disk", sha256: "sha-v4-disk" });
    resolveConflictLoadExternal(docId);
    const reloaded = useDocumentBufferStore.getState().entries[docId]!;
    expect(reloaded.draftContent).toBe("v4 disk");
    expect(reloaded.dirty).toBe(false);
    expect(reloaded.status).toBe("idle");
    expect(reloaded.conflict).toBeNull();
  });

  it("handles cross-file isolation, custom flush event, retryOfflineDrafts, and rename re-keying", async () => {
    const idA = fsDocId(envId, "/work/a.txt");
    const idB = fsDocId(envId, "/work/b.txt");
    openDocumentBuffer({
      docId: idA,
      kind: "file",
      content: "A0",
      environmentId: envId,
      path: "/work/a.txt",
    });
    openDocumentBuffer({
      docId: idB,
      kind: "file",
      content: "B0",
      environmentId: envId,
      path: "/work/b.txt",
    });

    const written = new Map<string, string>();
    registerDocumentSaver(idA, async ({ content }) => {
      written.set("a", content);
      return { ok: true, savedContent: content };
    });
    registerDocumentSaver(idB, async ({ content }) => {
      written.set("b", content);
      return { ok: true, savedContent: content };
    });

    updateDocumentDraft(idA, "A1 edited");
    // Dispatch cross-track flush event (as Track 3 Files switches do).
    window.dispatchEvent(new Event(FLUSH_DOCUMENT_BUFFERS_EVENT));
    await Promise.resolve();
    await Promise.resolve();

    expect(written.get("a")).toBe("A1 edited");
    expect(written.has("b")).toBe(false);
    expect(getLiveDocumentContent(idB)).toBe("B0");

    // Rename event re-keys open buffer without losing edits.
    updateDocumentDraft(idB, "B1 before rename");
    window.dispatchEvent(
      Object.assign(new Event(FILE_PATH_CHANGED_EVENT), {
        detail: { environmentId: envId, oldPath: "/work/b.txt", newPath: "/work/b-renamed.txt" },
      }),
    );
    const newIdB = fsDocId(envId, "/work/b-renamed.txt");
    expect(useDocumentBufferStore.getState().entries[idB]).toBeUndefined();
    expect(getLiveDocumentContent(newIdB)).toBe("B1 before rename");

    // Offline retry triggers cleanly.
    retryOfflineDrafts(envId);
  });

  it("recognizes Track 1 ProjectWriteFileError CONFLICT and PUT /api/files/raw 409 JSON payloads", () => {
    // 1. Exact Track 1 Effect Schema ProjectWriteFileError with code: "CONFLICT" & nested conflict metadata.
    const rpcConflict = new ProjectWriteFileError({
      message: "File changed on disk since it was read.",
      code: "CONFLICT",
      conflict: {
        currentSha256: "sha-disk-99",
        currentMtimeMs: 1_700_000_099,
        size: 42,
      },
    });
    expect(isConflictError(rpcConflict)).toEqual({
      conflict: true,
      externalSha256: "sha-disk-99",
      externalMtimeMs: 1_700_000_099,
    });

    // Wrapped inside Error.cause (e.g. transport wrapper).
    expect(isConflictError(new Error("RPC failed", { cause: rpcConflict }))).toEqual({
      conflict: true,
      externalSha256: "sha-disk-99",
      externalMtimeMs: 1_700_000_099,
    });

    // Non-conflict ProjectWriteFileError must NOT be misclassified as a conflict.
    const diskFull = new ProjectWriteFileError({
      message: "Failed to write workspace file",
    });
    expect(isConflictError(diskFull)).toEqual({ conflict: false });

    // 2. Track 1 PUT /api/files/raw 409 JSON error attached to EnvironmentHttpError.
    const http409 = Object.assign(
      new EnvironmentHttpError(409, "File changed on disk since it was read.", envId),
      {
        code: "CONFLICT",
        conflict: {
          currentSha256: "sha-raw-409",
          currentMtimeMs: 1_700_000_123,
          size: 88,
        },
      },
    );
    expect(isConflictError(http409)).toEqual({
      conflict: true,
      externalSha256: "sha-raw-409",
      externalMtimeMs: 1_700_000_123,
    });
  });
});
