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
    expect(box.useChatBoxFiles.getState().gone).toEqual({
      [key(A)]: ["a.pdf"],
      [key(B)]: ["b.pdf"],
    });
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
  const folder = (computer: EnvironmentId) => scopeProjectRef(computer, ProjectId.make("project"));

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
