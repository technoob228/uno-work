import { scopedThreadKey, scopeProjectRef, scopeThreadRef } from "@t3tools/client-runtime";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { DraftId, useComposerDraftStore } from "../../composerDraftStore";
import { useComposerQuotesStore } from "../../composerQuotesStore";
import { chatBox, changeChatBox, useChatBoxFiles } from "./chatBoxFiles";
import { discardBox, draftHolds } from "./waitingInBox";

const COMPUTER = EnvironmentId.make("computer");
const CHAT = scopeThreadRef(COMPUTER, ThreadId.make("chat"));
const DRAFT = DraftId.make("draft");

const fill = () => {
  const file = new File(["x"], "passport.pdf");
  changeChatBox(CHAT, () => ({
    files: [{ type: "file", id: "1", name: file.name, mimeType: "", sizeBytes: 1, file }],
  }));
  useComposerQuotesStore.setState({
    items: { [CHAT.threadId]: [{ id: "q", text: "a line", comment: "", page: null }] },
  });
};
/** The folder's new chat, not sent. */
const startDraft = () =>
  useComposerDraftStore
    .getState()
    .setLogicalProjectDraftThreadId(
      "folder",
      scopeProjectRef(COMPUTER, ProjectId.make("project")),
      DRAFT,
      { threadId: CHAT.threadId },
    );
const quotes = () => useComposerQuotesStore.getState().items[CHAT.threadId] ?? [];

describe("discardBox", () => {
  afterEach(() => {
    useComposerDraftStore.setState({
      draftsByThreadKey: {},
      draftThreadsByThreadKey: {},
      logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    });
    useChatBoxFiles.setState({ boxes: {}, gone: {} });
    useComposerQuotesStore.setState({ items: {} });
  });

  it("an unsent draft lets go of all it holds", () => {
    startDraft();
    fill();
    expect(draftHolds(DRAFT)).toBe(true);
    discardBox(DRAFT);
    expect(draftHolds(DRAFT)).toBe(false);
    expect(quotes()).toEqual([]);
  });

  it("a draft that only says what to attach again is taken until it is discarded", () => {
    startDraft();
    expect(draftHolds(DRAFT)).toBe(false);
    useChatBoxFiles.setState({ gone: { [scopedThreadKey(CHAT)]: ["passport.pdf"] } });
    expect(draftHolds(DRAFT)).toBe(true);
    discardBox(DRAFT);
    expect(draftHolds(DRAFT)).toBe(false);
    expect(useChatBoxFiles.getState().gone).toEqual({});
  });

  it("a started chat keeps its quotes: the list of drafts didn't name them", () => {
    fill();
    discardBox(CHAT);
    expect(chatBox(CHAT).files).toEqual([]);
    expect(quotes()).toHaveLength(1);
  });
});
