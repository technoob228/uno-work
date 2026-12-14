import { describe, expect, it } from "vitest";

import {
  addOrShowHomeBlock,
  HOME_CORE_BLOCK_IDS,
  HOME_DEVICE_WIDGETS_BLOCK_ID,
  HOME_IN_PROGRESS_BLOCK_ID,
  HOME_NEEDS_YOU_BLOCK_ID,
  HOME_PINNED_BLOCK_ID,
  hideHomeSection,
  homeEntries,
  homeEntryOf,
  homeSectionShown,
  homeWidgetWorkspaceBlock,
  materializeHomeBlocks,
  showHomeSection,
  withHomeCoreBlocks,
} from "./homeBlocksSync";
import { setBlockHidden } from "./workspaceUiModel";
import type { WorkspaceBlock } from "./types";
import { workspacePresetTemplate } from "./workspaceUiModel";

const defaultHome = () => workspacePresetTemplate("default").home;

describe("homeBlocksSync", () => {
  it("reads the default Home as Needs you, In progress and the device's widgets", () => {
    const kinds = defaultHome().map((block) => homeEntryOf(block)?.kind);
    expect(kinds).toEqual(["needs-you", "in-progress", "device-widgets"]);
    expect(homeSectionShown(defaultHome(), "needs-you")).toBe(true);
    expect(homeSectionShown(defaultHome(), "in-progress")).toBe(true);
  });

  it("keeps built-in widgets as home:<id> and app widgets as widget blocks", () => {
    expect(homeWidgetWorkspaceBlock("files")).toEqual({ id: "home:files", type: "apps" });
    expect(homeWidgetWorkspaceBlock("app:notes", "Notes")).toEqual({
      id: "app:notes",
      type: "widget",
      app_id: "notes",
      label: "Notes",
    });
    // Needs you is a section, not a grid widget.
    expect(homeWidgetWorkspaceBlock("needs-you")).toBeNull();
    expect(homeEntryOf({ id: "home:files", type: "apps" })).toMatchObject({
      kind: "widget",
      widget: "files",
    });
    expect(homeEntryOf({ id: "home:bogus", type: "apps" })).toBeNull();
    // A sidebar-only kind is nothing on Home.
    expect(homeEntryOf({ id: "places", type: "places" })).toBeNull();
  });

  it("writes the device's widgets out in place of home-widgets, without doubles", () => {
    const home: WorkspaceBlock[] = [
      ...defaultHome().slice(0, 2),
      { id: "home:apps", type: "apps" },
      ...defaultHome().slice(2),
    ];
    const out = materializeHomeBlocks(home, ["files", "apps", "app:notes", "needs-you"]);
    expect(out.map((block) => block.id)).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_IN_PROGRESS_BLOCK_ID,
      "home:apps",
      "home:files",
      "app:notes",
    ]);
    // Already written out — unchanged.
    expect(materializeHomeBlocks(out, ["cloud"])).toBe(out);
  });

  it("a hidden home-widgets block stands for no widgets", () => {
    const home = defaultHome().map((block) =>
      block.id === HOME_DEVICE_WIDGETS_BLOCK_ID ? { ...block, hidden: true } : block,
    );
    expect(materializeHomeBlocks(home, ["files"]).map((block) => block.id)).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_IN_PROGRESS_BLOCK_ID,
    ]);
  });

  it("hides a section in place and shows it back where it was", () => {
    const hidden = hideHomeSection(defaultHome(), "in-progress");
    expect(homeSectionShown(hidden, "in-progress")).toBe(false);
    expect(homeEntries(hidden).map((entry) => entry.kind)).toEqual(["needs-you"]);
    const shown = showHomeSection(hidden, "in-progress");
    expect(shown.map((block) => block.id)).toEqual(defaultHome().map((block) => block.id));
    expect(homeSectionShown(shown, "in-progress")).toBe(true);
  });

  it("brings a removed section back at its default place", () => {
    const home: WorkspaceBlock[] = [{ id: "home:files", type: "apps" }];
    const withNeedsYou = showHomeSection(home, "needs-you");
    expect(withNeedsYou.map((block) => block.id)).toEqual([HOME_NEEDS_YOU_BLOCK_ID, "home:files"]);
    const withBoth = showHomeSection(withNeedsYou, "in-progress");
    expect(withBoth.map((block) => block.id)).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_IN_PROGRESS_BLOCK_ID,
      "home:files",
    ]);
  });

  it("adds a block once, and shows it when it was hidden", () => {
    const doc: WorkspaceBlock = { id: "doc:cooper:plan", type: "bot-doc", doc_id: "plan" };
    const once = addOrShowHomeBlock(defaultHome(), doc);
    expect(once.filter((block) => block.id === doc.id)).toHaveLength(1);
    expect(addOrShowHomeBlock(once, doc)).toBe(once);
    const hidden = once.map((block) => (block.id === doc.id ? { ...block, hidden: true } : block));
    expect(
      addOrShowHomeBlock(hidden, doc).find((block) => block.id === doc.id)?.hidden,
    ).toBeFalsy();
    expect(homeEntries(once).at(-1)).toMatchObject({ kind: "bot-doc" });
  });

  it("reads a Pinned block as Home's pinned shelf", () => {
    const pinned: WorkspaceBlock = { id: HOME_PINNED_BLOCK_ID, type: "pinned", label: "Pinned" };
    expect(homeEntryOf(pinned)).toEqual({ kind: "pinned", block: pinned });
    const home = addOrShowHomeBlock(defaultHome(), pinned);
    expect(homeEntries(home).map((entry) => entry.kind)).toContain("pinned");
    const hidden = home.map((block) =>
      block.type === "pinned" ? { ...block, hidden: true } : block,
    );
    expect(homeEntries(hidden).map((entry) => entry.kind)).not.toContain("pinned");
  });
});

describe("Home's own blocks: Message and Resources (Misha 14.12: customizable)", () => {
  it("puts them on top of a Home that never had them, message box first", () => {
    const next = withHomeCoreBlocks(defaultHome());
    expect(next.slice(0, 2).map((block) => block.id)).toEqual([
      HOME_CORE_BLOCK_IDS.message,
      HOME_CORE_BLOCK_IDS.resources,
    ]);
    expect(homeEntryOf(next[0]!)).toMatchObject({ kind: "core", core: "message" });
    expect(homeEntryOf(next[1]!)).toMatchObject({ kind: "core", core: "resources" });
    // Twice is the same.
    expect(withHomeCoreBlocks(next)).toBe(next);
  });

  it("keeps where the person moved them, and a hidden one stays hidden", () => {
    const moved: WorkspaceBlock[] = [
      { id: HOME_NEEDS_YOU_BLOCK_ID, type: "needs-you" },
      { id: HOME_CORE_BLOCK_IDS.resources, type: "apps" },
      { id: "home:files", type: "apps" },
      { id: HOME_CORE_BLOCK_IDS.message, type: "apps" },
    ];
    expect(withHomeCoreBlocks(moved)).toBe(moved);
    const hidden = setBlockHidden(moved, HOME_CORE_BLOCK_IDS.message, true, "home");
    expect(withHomeCoreBlocks(hidden)).toBe(hidden);
    expect(homeEntries(hidden).some((entry) => entry.kind === "core" && entry.core === "message")).toBe(false);
    // Add widget shows it again in its place.
    const back = addOrShowHomeBlock(hidden, { id: HOME_CORE_BLOCK_IDS.message, type: "apps" });
    expect(back.at(-1)).toEqual({ id: HOME_CORE_BLOCK_IDS.message, type: "apps" });
  });

  it("adds only the missing one, right after the other", () => {
    const onlyMessage: WorkspaceBlock[] = [
      { id: HOME_NEEDS_YOU_BLOCK_ID, type: "needs-you" },
      { id: HOME_CORE_BLOCK_IDS.message, type: "apps" },
    ];
    expect(withHomeCoreBlocks(onlyMessage).map((block) => block.id)).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_CORE_BLOCK_IDS.message,
      HOME_CORE_BLOCK_IDS.resources,
    ]);
  });

  it("leaves the old single-computer widget where it lies (2.0 doesn't draw it)", () => {
    const saved: WorkspaceBlock[] = [
      { id: "home:computer", type: "apps" },
      { id: "home:files", type: "apps" },
    ];
    const next = withHomeCoreBlocks(saved);
    expect(next.map((block) => block.id)).toEqual([
      HOME_CORE_BLOCK_IDS.message,
      HOME_CORE_BLOCK_IDS.resources,
      "home:computer",
      "home:files",
    ]);
    expect(homeEntryOf(next[2]!)).toMatchObject({ kind: "widget", widget: "computer" });
  });
});
