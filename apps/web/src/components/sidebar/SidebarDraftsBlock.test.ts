import { describe, expect, it } from "vitest";

import { unsentDrafts } from "./SidebarDraftsBlock";

const draft = (prompt: string, pictures = 0) =>
  ({ prompt, images: Array(pictures).fill({}), persistedAttachments: [] }) as never;

describe("unsentDrafts", () => {
  it("lists boxes with something typed, by their first line", () => {
    const rows = unsentDrafts({
      drafts: { "env:t1": draft("fix header\nand footer"), d1: draft("new task"), d2: draft("  ") },
      sessions: { d1: {} as never, d2: {} as never },
      onScreenKey: null,
    });
    expect(rows).toEqual([
      {
        key: "env:t1",
        preview: "fix header",
        open: { kind: "chat", ref: { environmentId: "env", threadId: "t1" } },
      },
      { key: "d1", preview: "new task", open: { kind: "draft", draftId: "d1" } },
    ]);
  });

  it("names a box with only pictures", () => {
    const rows = unsentDrafts({ drafts: { d1: draft("", 2) }, sessions: {}, onScreenKey: null });
    expect(rows).toEqual([]);
    expect(
      unsentDrafts({
        drafts: { d1: draft("", 2) },
        sessions: { d1: {} as never },
        onScreenKey: null,
      })[0]?.preview,
    ).toBe("2 pictures");
  });

  it("names a box with only a file, in a draft and in a chat", () => {
    const session = (threadId: string) => ({ environmentId: "env", threadId }) as never;
    const rows = unsentDrafts({
      drafts: { d1: draft(""), d2: draft("read this") },
      sessions: { d1: session("t1"), d2: session("t2") },
      attached: {
        "env:t1": "passport.pdf",
        "env:t2": "notes.pdf",
        "env:t3": "clip.mp4 and 1 more",
      },
      onScreenKey: null,
    });
    expect(rows.map((row) => [row.key, row.preview, row.open.kind])).toEqual([
      ["d1", "passport.pdf", "draft"],
      ["d2", "read this", "draft"],
      ["env:t3", "clip.mp4 and 1 more", "chat"],
    ]);
  });

  it("marks a box whose file has to be attached again, in a draft and in a chat", () => {
    const rows = unsentDrafts({
      drafts: { d1: draft("") },
      sessions: { d1: { environmentId: "env", threadId: "t1" } as never },
      attached: { "env:t1": "passport.pdf", "env:t2": "notes.pdf", "env:t3": "clip.mp4" },
      gone: { "env:t1": ["passport.pdf"], "env:t2": ["notes.pdf"] },
      onScreenKey: null,
    });
    expect(rows.map((row) => [row.key, row.preview, row.gone])).toEqual([
      ["d1", "passport.pdf", ["passport.pdf"]],
      ["env:t2", "notes.pdf", ["notes.pdf"]],
      ["env:t3", "clip.mp4", undefined],
    ]);
  });

  it("skips the box on screen and a draft on its way", () => {
    expect(
      unsentDrafts({
        drafts: { d1: draft("a"), d2: draft("b") },
        sessions: { d1: {} as never, d2: { promotedTo: {} } as never },
        onScreenKey: "d1",
      }),
    ).toEqual([]);
  });
});
