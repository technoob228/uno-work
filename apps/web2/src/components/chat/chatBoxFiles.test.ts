import { scopedThreadKey, scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ComposerFileAttachment,
  ComposerVideoAttachment,
  DraftId,
} from "../../composerDraftStore";

const COMPUTER = EnvironmentId.make("computer");
const COPY = EnvironmentId.make("copy-of-the-computer");
const A = scopeThreadRef(COMPUTER, ThreadId.make("chat-a"));
const B = scopeThreadRef(COMPUTER, ThreadId.make("chat-b"));
const C = scopeThreadRef(COMPUTER, ThreadId.make("chat-c"));
const key = scopedThreadKey;
const GB = 1024 ** 3;

function attachment(name: string, sizeBytes = 10): ComposerFileAttachment {
  return { type: "file", id: name, name, mimeType: "", sizeBytes, file: new File(["x"], name) };
}

function video(name: string): ComposerVideoAttachment {
  return {
    type: "video",
    id: name,
    name,
    mimeType: "video/mp4",
    sizeBytes: 10,
    previewUrl: `blob:${name}`,
    file: new File(["x"], name),
    status: "uploading",
    progress: 0,
  };
}

let page = new Map<string, string>();
/** The module as a page that has just loaded sees it. */
async function loadPage() {
  vi.resetModules();
  return await import("./chatBoxFiles");
}

beforeEach(() => {
  page = new Map();
  vi.stubGlobal("window", {
    sessionStorage: {
      getItem: (key: string) => page.get(key) ?? null,
      setItem: (key: string, value: string) => void page.set(key, value),
    },
  });
});
afterEach(() => void vi.unstubAllGlobals());

describe("what waits in a chat's box", () => {
  it("belongs to its chat and leaves with the message", async () => {
    const box = await loadPage();
    box.changeChatBox(A, () => ({ files: [attachment("a.pdf")] }));
    box.changeChatBox(B, () => ({ files: [attachment("b.pdf")] }));
    expect(box.chatBox(A).files.map((file) => file.name)).toEqual(["a.pdf"]);

    box.emptyChatBox(A);
    expect(box.chatBox(A).files).toEqual([]);
    expect(Object.keys(box.useChatBoxFiles.getState().boxes)).toEqual([key(B)]);
  });

  it("goes along with a new chat moved elsewhere, and its video goes on", async () => {
    const box = await loadPage();
    box.changeChatBox(A, () => ({ files: [attachment("a.pdf")], videos: [video("clip.mp4")] }));
    const work = box.startVideoWork("clip.mp4");
    box.moveChatBox(A, B);
    box.patchChatVideo("clip.mp4", { status: "ready", progress: 100 });

    expect(Object.keys(box.useChatBoxFiles.getState().boxes)).toEqual([key(B)]);
    expect(box.chatBox(B).files.map((file) => file.name)).toEqual(["a.pdf"]);
    expect(box.chatBox(B).videos[0]?.status).toBe("ready");
    expect(work.signal.aborted).toBe(false);
  });

  it("stops preparing a video when its chat is gone", async () => {
    const box = await loadPage();
    box.changeChatBox(A, () => ({ videos: [video("clip.mp4")] }));
    const work = box.startVideoWork("clip.mp4");
    box.emptyChatBox(A);
    expect(work.signal.aborted).toBe(true);
    box.patchChatVideo("clip.mp4", { progress: 50 });
    expect(box.useChatBoxFiles.getState().boxes).toEqual({});
  });
});

describe("after the page loads again", () => {
  it("the box says what has to be attached again, until it is", async () => {
    const before = await loadPage();
    before.changeChatBox(A, () => ({ files: [attachment("a.pdf")], videos: [video("clip.mp4")] }));
    before.changeChatBox(B, () => ({ files: [attachment("sent.pdf")] }));
    before.emptyChatBox(B);

    const box = await loadPage();
    expect(box.chatBox(A).files).toEqual([]);
    expect(box.useChatBoxFiles.getState().gone).toEqual({ [key(A)]: ["a.pdf", "clip.mp4"] });

    box.changeChatBox(A, () => ({ files: [attachment("a.pdf")] }));
    expect(box.useChatBoxFiles.getState().gone).toEqual({ [key(A)]: ["clip.mp4"] });
    box.forgetGoneFiles(A);
    expect(box.useChatBoxFiles.getState().gone).toEqual({});
  });

  it("another reload doesn't forget what the first one lost", async () => {
    (await loadPage()).changeChatBox(A, () => ({ files: [attachment("a.pdf")] }));
    (await loadPage()).changeChatBox(B, () => ({ files: [attachment("b.pdf")] }));
    const box = await loadPage();
    expect(box.useChatBoxFiles.getState().gone).toEqual({ [key(A)]: ["a.pdf"], [key(B)]: ["b.pdf"] });
  });
});

describe("the limit on copies in memory", () => {
  it("lets go of the chat left longest ago and says so", async () => {
    const box = await loadPage();
    const copy = (name: string, sizeBytes: number) => {
      const made = attachment(name, sizeBytes);
      box.markCopied(made.file);
      return made;
    };
    box.changeChatBox(A, () => ({ files: [copy("old.csv", 0.6 * GB), attachment("mine.pdf")] }));
    box.changeChatBox(B, () => ({ files: [copy("newer.csv", 0.3 * GB)] }));
    expect(box.useChatBoxFiles.getState().gone).toEqual({});

    box.changeChatBox(C, () => ({ files: [copy("now.csv", 0.5 * GB)] }));
    expect(box.chatBox(A).files.map((file) => file.name)).toEqual(["mine.pdf"]);
    expect(box.chatBox(B).files).toHaveLength(1);
    expect(box.chatBox(C).files).toHaveLength(1);
    expect(box.useChatBoxFiles.getState().gone).toEqual({ [key(A)]: ["old.csv"] });
  });

  it("doesn't count files that stay on the person's disk, nor empties the open box", async () => {
    const box = await loadPage();
    box.changeChatBox(A, () => ({ files: [attachment("dataset.zip", 40 * GB)] }));
    const big = attachment("big.csv", 3 * GB);
    box.markCopied(big.file);
    box.changeChatBox(B, () => ({ files: [big] }));
    expect(box.chatBox(A).files).toHaveLength(1);
    expect(box.chatBox(B).files).toHaveLength(1);
  });
});

describe("the same chat on a copy of the computer", () => {
  it("has a box of its own", async () => {
    const box = await loadPage();
    const there = scopeThreadRef(COPY, A.threadId);
    box.changeChatBox(A, () => ({ files: [attachment("passport.pdf")] }));
    expect(box.chatBox(there).files).toEqual([]);

    box.emptyChatBox(there);
    expect(box.chatBox(A).files).toHaveLength(1);
  });
});

describe("files of an unsent draft", () => {
  const DRAFT = "draft-1" as DraftId;
  const folder = (computer: EnvironmentId) =>
    scopeProjectRef(computer, ProjectId.make("project"));

  /** A page with a file in an unsent draft (chat A). */
  async function withDraft() {
    const box = await loadPage();
    const { useComposerDraftStore } = await import("../../composerDraftStore");
    const drafts = useComposerDraftStore.getState();
    drafts.setLogicalProjectDraftThreadId("folder", folder(COMPUTER), DRAFT, {
      threadId: A.threadId,
    });
    box.changeChatBox(A, () => ({ files: [attachment("passport.pdf")] }));
    return { box, drafts };
  }

  it("go with it to the same folder on another computer", async () => {
    const { box, drafts } = await withDraft();
    drafts.setLogicalProjectDraftThreadId("folder", folder(COPY), DRAFT, { threadId: A.threadId });
    expect(box.chatBox(A).files).toEqual([]);
    expect(box.chatBox(scopeThreadRef(COPY, A.threadId)).files).toHaveLength(1);
  });

  it("leave with it when its project is deleted", async () => {
    const { box, drafts } = await withDraft();
    drafts.clearProjectDraftThreadId(folder(COMPUTER));
    expect(box.useChatBoxFiles.getState().boxes).toEqual({});
  });

  it("stay with the chat it became", async () => {
    const { box, drafts } = await withDraft();
    drafts.markDraftThreadPromoting(DRAFT, A);
    drafts.finalizePromotedDraftThread(DRAFT);
    expect(box.chatBox(A).files).toHaveLength(1);
  });
});

describe("files and pictures persisted in IndexedDB across reloads", () => {
  const MB = 1024 * 1024;
  const DAY_MS = 24 * 60 * 60 * 1000;

  async function createDb() {
    const { createFakeIndexedDb } = await import("../../lib/testIndexedDb");
    return createFakeIndexedDb();
  }

  function stubBrowser(options: {
    idb?: IDBFactory | undefined;
    search?: string;
    hostname?: string;
    session?: Map<string, string>;
    fetchImpl?: (input: RequestInfo | URL) => Promise<Response>;
  }) {
    const session = options.session ?? page;
    vi.stubGlobal("window", {
      location: {
        hostname: options.hostname ?? "localhost",
        search: options.search ?? "",
        href: "http://localhost/",
      },
      sessionStorage: {
        getItem: (k: string) => session.get(k) ?? null,
        setItem: (k: string, v: string) => void session.set(k, v),
        removeItem: (k: string) => void session.delete(k),
      },
    });
    vi.stubGlobal("indexedDB", options.idb);
    if (options.fetchImpl) {
      vi.stubGlobal("fetch", vi.fn(options.fetchImpl));
    }
  }

  it("restores attached files and answer files after a reload or tab close without Attach again", async () => {
    const idb = await createDb();
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    before.changeChatBox(A, () => ({
      files: [attachment("passport.pdf")],
      videos: [video("clip.mp4")],
      answer: { requestId: "req-1", files: [attachment("proof.txt")] },
    }));
    await before.flushChatBoxFilesPersistence();

    // Reload: sessionStorage stays, IndexedDB stays.
    const reloaded = await loadPage();
    await reloaded.hydrateChatBoxFiles();
    expect(reloaded.chatBox(A).files.map((f) => f.name)).toEqual(["passport.pdf"]);
    expect(await reloaded.chatBox(A).files[0]!.file.text()).toBe("x");
    expect(reloaded.chatBox(A).answer?.requestId).toBe("req-1");
    expect(reloaded.chatBox(A).answer?.files.map((f) => f.name)).toEqual(["proof.txt"]);
    // Video still has to be attached again; restored files do not.
    expect(reloaded.useChatBoxFiles.getState().gone).toEqual({ [key(A)]: ["clip.mp4"] });

    // Tab close + new tab: fresh empty sessionStorage, same IndexedDB.
    page = new Map();
    stubBrowser({ idb: idb.factory, session: page });
    const newTab = await loadPage();
    await newTab.hydrateChatBoxFiles();
    expect(newTab.chatBox(A).files.map((f) => f.name)).toEqual(["passport.pdf"]);
    expect(newTab.useChatBoxFiles.getState().gone).toEqual({});
  });

  it("restores attached composer images after a reload or tab close", async () => {
    const idb = await createDb();
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    const { useComposerDraftStore } = await import("../../composerDraftStore");
    const imgFile = new File(["png-bytes"], "screen.png", { type: "image/png" });
    useComposerDraftStore.getState().addImage(A, {
      type: "image",
      id: "img-1",
      name: "screen.png",
      mimeType: "image/png",
      sizeBytes: imgFile.size,
      previewUrl: "blob:screen",
      file: imgFile,
    });
    await before.flushChatBoxFilesPersistence();

    // New tab (empty sessionStorage, fresh draft store).
    page = new Map();
    stubBrowser({ idb: idb.factory, session: page });
    const after = await loadPage();
    await after.hydrateChatBoxFiles();
    const { useComposerDraftStore: afterDrafts } = await import("../../composerDraftStore");
    const images = afterDrafts.getState().getComposerDraft(A)?.images ?? [];
    expect(images.map((img) => img.name)).toEqual(["screen.png"]);
    expect(await images[0]!.file.text()).toBe("png-bytes");
  });

  it("isolates files between accounts and clears them immediately on sign-out", async () => {
    const idb = await createDb();
    let currentUserId = 101;
    const attachAccountBridge = async () => {
      const { registerAccountBridge } = await import("../../account/accountIdentity");
      registerAccountBridge({
        getTransport: () => "work-proxy",
        fetchMe: async () => ({ id: currentUserId, username: `u${currentUserId}` }),
      });
    };

    stubBrowser({ idb: idb.factory, hostname: "app.uno4.work" });
    const acc1 = await loadPage();
    await attachAccountBridge();
    await acc1.hydrateChatBoxFiles();
    acc1.changeChatBox(A, () => ({ files: [attachment("private.pdf")] }));
    await acc1.flushChatBoxFilesPersistence();

    // Account 2 opens the same computer and chat: never sees Account 1's file.
    currentUserId = 202;
    page = new Map();
    stubBrowser({ idb: idb.factory, hostname: "app.uno4.work", session: page });
    const acc2 = await loadPage();
    await attachAccountBridge();
    await acc2.hydrateChatBoxFiles();
    expect(acc2.chatBox(A).files).toEqual([]);

    // Account 1 signs back in, sees its file, then signs out -> file deleted immediately.
    currentUserId = 101;
    page = new Map();
    stubBrowser({ idb: idb.factory, hostname: "app.uno4.work", session: page });
    const acc1Again = await loadPage();
    await attachAccountBridge();
    await acc1Again.hydrateChatBoxFiles();
    expect(acc1Again.chatBox(A).files.map((f) => f.name)).toEqual(["private.pdf"]);

    const { runAccountSignOutHooks } = await import("../../account/accountIdentity");
    await runAccountSignOutHooks();
    expect(acc1Again.chatBox(A).files).toEqual([]);

    // Reloading as Account 1 after sign-out finds nothing left in IndexedDB.
    const afterSignOut = await loadPage();
    await attachAccountBridge();
    await afterSignOut.hydrateChatBoxFiles();
    expect(afterSignOut.chatBox(A).files).toEqual([]);
  });

  it("deletes stored files immediately on remove, send, and draft discard", async () => {
    const idb = await createDb();
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    before.changeChatBox(A, () => ({
      files: [attachment("keep.pdf"), attachment("drop.pdf")],
    }));
    before.changeChatBox(B, () => ({ files: [attachment("sent.pdf")] }));
    await before.flushChatBoxFilesPersistence();

    // Remove one file from A; send B.
    before.changeChatBox(A, (box) => ({
      files: box.files.filter((f) => f.name !== "drop.pdf"),
    }));
    before.emptyChatBox(B);
    await before.flushChatBoxFilesPersistence();

    page = new Map();
    stubBrowser({ idb: idb.factory, session: page });
    const after = await loadPage();
    await after.hydrateChatBoxFiles();
    expect(after.chatBox(A).files.map((f) => f.name)).toEqual(["keep.pdf"]);
    expect(after.chatBox(B).files).toEqual([]);
  });

  it("falls back to Attach again without errors when over 50 MB, over 200 MB, or storage fails", async () => {
    const idb = await createDb();
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    before.changeChatBox(A, () => ({
      files: [attachment("ok.pdf", 1 * MB), attachment("giant.zip", 51 * MB)],
    }));
    await before.flushChatBoxFilesPersistence();

    const reloaded = await loadPage();
    await reloaded.hydrateChatBoxFiles();
    expect(reloaded.chatBox(A).files.map((f) => f.name)).toEqual(["ok.pdf"]);
    expect(reloaded.useChatBoxFiles.getState().gone).toEqual({ [key(A)]: ["giant.zip"] });

    // Quota error fallback.
    idb.failPut = new DOMException("Quota exceeded", "QuotaExceededError");
    reloaded.changeChatBox(B, () => ({ files: [attachment("no-room.pdf", 1 * MB)] }));
    await reloaded.flushChatBoxFilesPersistence();
    idb.failPut = null;

    const afterQuota = await loadPage();
    await afterQuota.hydrateChatBoxFiles();
    expect(afterQuota.chatBox(B).files).toEqual([]);
    expect(afterQuota.useChatBoxFiles.getState().gone[key(B)]).toEqual(["no-room.pdf"]);
  });

  it("writes nothing to IndexedDB or sessionStorage in a ?demo=1 sample tab", async () => {
    const idb = await createDb();
    const realSession = new Map<string, string>();
    stubBrowser({ idb: idb.factory, search: "?demo=1", session: realSession });

    const demo = await loadPage();
    await demo.hydrateChatBoxFiles();
    demo.changeChatBox(A, () => ({ files: [attachment("sample.pdf")] }));
    await demo.flushChatBoxFilesPersistence();

    expect(idb.openCalls).toBe(0);
    expect(realSession.size).toBe(0);
  });

  it("two open tabs do not erase each other's files, even in the same chat", async () => {
    const idb = await createDb();
    const tab1Session = new Map<string, string>();
    const tab2Session = new Map<string, string>();

    stubBrowser({ idb: idb.factory, session: tab1Session });
    const tab1 = await loadPage();
    const tab1File = attachment("tab1.pdf");
    tab1.changeChatBox(A, () => ({ files: [tab1File] }));
    await tab1.flushChatBoxFilesPersistence();

    // Tab 2 opens independently and attaches its own file to the same chat A and to chat B.
    stubBrowser({ idb: idb.factory, session: tab2Session });
    const tab2 = await loadPage();
    const tab2FileA = { ...attachment("tab2-a.pdf"), id: "tab2-a" };
    const tab2FileB = { ...attachment("tab2-b.pdf"), id: "tab2-b" };
    tab2.changeChatBox(A, () => ({ files: [tab2FileA] }));
    tab2.changeChatBox(B, () => ({ files: [tab2FileB] }));
    await tab2.flushChatBoxFilesPersistence();

    // Tab 1 sends its message in chat A -> deletes only tab1's file, not tab2's.
    tab1.emptyChatBox(A);
    await tab1.flushChatBoxFilesPersistence();

    page = new Map();
    stubBrowser({ idb: idb.factory, session: page });
    const fresh = await loadPage();
    await fresh.hydrateChatBoxFiles();
    expect(fresh.chatBox(A).files.map((f) => f.name)).toEqual(["tab2-a.pdf"]);
    expect(fresh.chatBox(B).files.map((f) => f.name)).toEqual(["tab2-b.pdf"]);
  });

  it("drops files older than 14 days on reload", async () => {
    const idb = await createDb();
    let now = 1_700_000_000_000;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => now);
    try {
      stubBrowser({ idb: idb.factory });
      const before = await loadPage();
      before.changeChatBox(A, () => ({ files: [attachment("stale.pdf")] }));
      await before.flushChatBoxFilesPersistence();

      now += 15 * DAY_MS;
      page = new Map();
      stubBrowser({ idb: idb.factory, session: page });
      const after = await loadPage();
      await after.hydrateChatBoxFiles();
      expect(after.chatBox(A).files).toEqual([]);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it("clears the signed-out account's files before web logout navigation", async () => {
    const idb = await createDb();
    const fetchMe = async () =>
      new Response(JSON.stringify({ id: 301, username: "u301" }), { status: 200 });

    stubBrowser({ idb: idb.factory, hostname: "app.uno4.work", fetchImpl: fetchMe });
    const box = await loadPage();
    const { signOutWebAccount } = await import("../../account/unoAccount");
    await box.hydrateChatBoxFiles();
    box.changeChatBox(A, () => ({ files: [attachment("web-secret.pdf")] }));
    await box.flushChatBoxFilesPersistence();

    await signOutWebAccount("/logout");
    expect(window.location.href).toBe("/logout");
    expect(box.chatBox(A).files).toEqual([]);

    // Reloading as the same account finds nothing left.
    page = new Map();
    stubBrowser({ idb: idb.factory, hostname: "app.uno4.work", session: page });
    const after = await loadPage();
    const { registerAccountBridge } = await import("../../account/accountIdentity");
    registerAccountBridge({
      getTransport: () => "work-proxy",
      fetchMe: async () => ({ id: 301, username: "u301" }),
    });
    await after.hydrateChatBoxFiles();
    expect(after.chatBox(A).files).toEqual([]);
  }, 15_000);

  it("keeps draft text and falls back to Attach again when an image cannot be stored", async () => {
    const idb = await createDb();
    idb.failPut = new DOMException("Quota exceeded", "QuotaExceededError");
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    const { useComposerDraftStore } = await import("../../composerDraftStore");
    const imgFile = new File(["img"], "big-shot.png", { type: "image/png" });
    useComposerDraftStore.getState().setPrompt(A, "keep my text");
    useComposerDraftStore.getState().addImage(A, {
      type: "image",
      id: "img-fail",
      name: "big-shot.png",
      mimeType: "image/png",
      sizeBytes: imgFile.size,
      previewUrl: "blob:big-shot",
      file: imgFile,
    });
    await before.flushChatBoxFilesPersistence();
    expect(useComposerDraftStore.getState().getComposerDraft(A)?.prompt).toBe("keep my text");

    idb.failPut = null;
    const after = await loadPage();
    await after.hydrateChatBoxFiles();
    expect(after.useChatBoxFiles.getState().gone[key(A)]).toEqual(["big-shot.png"]);
  });

  it("does not resurrect a file that was removed right after attaching", async () => {
    const idb = await createDb();
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    before.changeChatBox(A, () => ({ files: [attachment("flash.pdf")] }));
    before.changeChatBox(A, () => ({ files: [] }));
    await before.flushChatBoxFilesPersistence();

    page = new Map();
    stubBrowser({ idb: idb.factory, session: page });
    const after = await loadPage();
    await after.hydrateChatBoxFiles();
    expect(after.chatBox(A).files).toEqual([]);
  });

  it("removes draft files and images when a draft is discarded", async () => {
    const idb = await createDb();
    stubBrowser({ idb: idb.factory });

    const before = await loadPage();
    const { DraftId: DraftIdBrand, useComposerDraftStore } = await import(
      "../../composerDraftStore"
    );
    const draftId = DraftIdBrand.make("draft-discard");
    const draftStore = useComposerDraftStore.getState();
    draftStore.setLogicalProjectDraftThreadId(
      "folder",
      scopeProjectRef(COMPUTER, ProjectId.make("project")),
      draftId,
      { threadId: A.threadId },
    );
    before.changeChatBox(A, () => ({ files: [attachment("draft-doc.pdf")] }));
    const imgFile = new File(["img"], "draft-img.png", { type: "image/png" });
    draftStore.addImage(draftId, {
      type: "image",
      id: "draft-img-1",
      name: "draft-img.png",
      mimeType: "image/png",
      sizeBytes: imgFile.size,
      previewUrl: "blob:draft-img",
      file: imgFile,
    });
    await before.flushChatBoxFilesPersistence();

    // Discarding the draft clears its content and removes the draft thread (emptying its box).
    draftStore.clearComposerContent(draftId);
    draftStore.clearDraftThread(draftId);
    await before.flushChatBoxFilesPersistence();

    page = new Map();
    stubBrowser({ idb: idb.factory, session: page });
    const after = await loadPage();
    await after.hydrateChatBoxFiles();
    expect(after.chatBox(A).files).toEqual([]);
    const { useComposerDraftStore: afterDrafts } = await import("../../composerDraftStore");
    expect(afterDrafts.getState().getComposerDraft(draftId)?.images ?? []).toEqual([]);
  });
});
