import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  __resetDraftJournalForTests,
  botDocId,
  deleteDraft,
  DRAFT_STORAGE_PREFIX,
  fastContentHash,
  fsDocId,
  listAllDrafts,
  moveDraft,
  pruneStaleDrafts,
  readDraft,
  readDraftSync,
  SYNC_MIRROR_MAX_CHARS,
  writeDraft,
  writeDraftSync,
} from "./draftJournal";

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

describe("draftJournal", () => {
  const originalWindow = globalThis.window;

  beforeEach(() => {
    __resetDraftJournalForTests();
    const storage = createMemoryStorage();
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: storage },
      configurable: true,
      writable: true,
    });
  });

  afterEach(() => {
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

  it("formats canonical docIds for files and BotDocs", () => {
    expect(fsDocId("env-1", "/Users/m/notes.md")).toBe("env-1::/Users/m/notes.md");
    expect(botDocId("cooper", "doc_1")).toBe("botDoc::cooper::doc_1");
  });

  it("synchronously mirrors and restores drafts under 100 KB", async () => {
    const id = fsDocId("env-1", "/work/spec.md");
    const mirrored = writeDraftSync({
      docId: id,
      content: "# Updated Spec\n\nLive edits",
      updatedAt: 1_000,
      baseSha256: "abc123",
    });
    expect(mirrored).toBe(true);

    const restored = readDraftSync(id);
    expect(restored).toMatchObject({
      docId: id,
      content: "# Updated Spec\n\nLive edits",
      updatedAt: 1_000,
      baseSha256: "abc123",
    });

    await deleteDraft(id);
    expect(readDraftSync(id)).toBeNull();
    expect(await readDraft(id)).toBeNull();
  });

  it("removes stale localStorage mirror when draft exceeds 100 KB sync cap", () => {
    const id = fsDocId("env-1", "/work/huge.md");
    expect(writeDraftSync({ docId: id, content: "small draft", updatedAt: 1_000 })).toBe(true);
    expect(readDraftSync(id)?.content).toBe("small draft");

    const huge = "x".repeat(SYNC_MIRROR_MAX_CHARS + 10);
    expect(writeDraftSync({ docId: id, content: huge, updatedAt: 2_000 })).toBe(false);
    // Stale small mirror must not shadow the newer >100 KB draft.
    expect(readDraftSync(id)).toBeNull();
  });

  it("moves and prunes stale drafts cleanly", async () => {
    const oldId = fsDocId("env-1", "/work/old.md");
    const newId = fsDocId("env-1", "/work/renamed.md");
    const staleId = fsDocId("env-1", "/work/ancient.md");

    await writeDraft({ docId: oldId, content: "moved text", updatedAt: Date.now() });
    await writeDraft({ docId: staleId, content: "old text", updatedAt: 1 });

    await moveDraft(oldId, newId);
    expect(readDraftSync(oldId)).toBeNull();
    expect(readDraftSync(newId)?.content).toBe("moved text");

    const removed = await pruneStaleDrafts(10_000);
    expect(removed).toBe(1);
    const remaining = await listAllDrafts();
    expect(remaining.map((r) => r.docId)).toEqual([newId]);
    expect(window.localStorage.getItem(`${DRAFT_STORAGE_PREFIX}${staleId}`)).toBeNull();
  });

  it("computes deterministic content hashes quickly", () => {
    const a = fastContentHash("Hello world");
    const b = fastContentHash("Hello world");
    const c = fastContentHash("Hello world!");
    expect(a).toBe(b);
    expect(a).not.toBe(c);
  });
});
