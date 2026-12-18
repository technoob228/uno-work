import { describe, expect, it } from "vitest";

import { makeAppFile, makeBotDocFile, type PreviewFile } from "../preview/PreviewPaneContext";
import type { BotDoc } from "../../uno2/types";
import { ACTIVE_PANEL_EXCERPT_LIMIT, buildActivePanelContext } from "./botPanelContext";

const DOC: BotDoc = {
  id: "doc_launch_plan",
  bot_id: "cooper",
  title: "Launch Plan.md",
  kind: "markdown",
  content: "# Launch\n\n- [ ] DNS",
  version: 2,
  updated_by: "bot",
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
};

describe("buildActivePanelContext", () => {
  it("sends a bot doc with its text and who edited it last", () => {
    expect(buildActivePanelContext(makeBotDocFile(DOC))).toEqual({
      source: "bot_doc",
      doc_id: "doc_launch_plan",
      title: "Launch Plan.md",
      kind: "markdown",
      content_excerpt: "# Launch\n\n- [ ] DNS",
    });
    const edited = makeBotDocFile({ ...DOC, updated_by: "user" });
    expect(buildActivePanelContext(edited)?.updated_by_user).toBe(true);
  });

  it("caps the text at 6000 characters", () => {
    const long = makeBotDocFile({ ...DOC, content: "x".repeat(9000) });
    expect(buildActivePanelContext(long)?.content_excerpt).toHaveLength(ACTIVE_PANEL_EXCERPT_LIMIT);
  });

  it("sends apps and pages by address, files by path", () => {
    expect(
      buildActivePanelContext(makeAppFile({ url: "https://shop.uno4.me/", name: "Shop" })),
    ).toEqual({ source: "app", url: "https://shop.uno4.me/", title: "Shop", kind: "app" });
    const page: PreviewFile = {
      id: "b",
      name: "Docs",
      kind: "browser",
      content: "",
      url: "https://x.dev",
    };
    expect(buildActivePanelContext(page)).toMatchObject({ source: "url", url: "https://x.dev" });
    const file: PreviewFile = {
      id: "f",
      name: "notes.md",
      kind: "md",
      content: "",
      path: "/home/me/notes.md",
    };
    expect(buildActivePanelContext(file, "# Notes")).toEqual({
      source: "file",
      path: "/home/me/notes.md",
      title: "notes.md",
      kind: "md",
      content_excerpt: "# Notes",
    });
  });

  it("says nothing for no tab, task lists or the files browser", () => {
    expect(buildActivePanelContext(null)).toBeNull();
    expect(
      buildActivePanelContext({ id: "tasks:t", name: "Tasks", kind: "tasks", content: "" }),
    ).toBeNull();
    expect(
      buildActivePanelContext({ id: "files:e", name: "Files", kind: "files", content: "" }),
    ).toBeNull();
  });
});
