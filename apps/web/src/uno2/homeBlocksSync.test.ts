import { describe, expect, it } from "vitest";

import {
  addOrShowHomeBlock,
  HOME_CORE_BLOCK_IDS,
  HOME_DEVICE_WIDGETS_BLOCK_ID,
  HOME_IN_PROGRESS_BLOCK_ID,
  HOME_NEEDS_YOU_BLOCK_ID,
  HOME_ORDER_BLOCK_ID,
  HOME_PINNED_BLOCK_ID,
  hideHomeSection,
  homeBlocksOf,
  homeEntries,
  homeEntryOf,
  homeSectionShown,
  homeWidgetWorkspaceBlock,
  materializeHomeBlocks,
  showHomeSection,
  withHomeCoreBlocks,
  withHomeOrder,
} from "./homeBlocksSync";
import { setBlockHidden } from "./workspaceUiModel";
import type { WorkspaceBlock } from "./types";
import { workspacePresetTemplate } from "./workspaceUiModel";

/**
 * A Home with Needs you on top (the default before 14.12; now only when the
 * person added it back) — the shape these rules are checked on.
 */
const defaultHome = (): WorkspaceBlock[] => [
  { id: "home-needs-you", type: "needs-you", label: "Needs you" },
  ...workspacePresetTemplate("default").home,
];

describe("homeBlocksSync", () => {
  it("reads a Home with Needs you, In progress and the device's widgets", () => {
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
  it("puts them right after the sections a Home that never had them starts with, message box first", () => {
    const next = withHomeCoreBlocks(defaultHome());
    expect(next.map((block) => block.id)).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_IN_PROGRESS_BLOCK_ID,
      HOME_CORE_BLOCK_IDS.message,
      HOME_CORE_BLOCK_IDS.resources,
      HOME_CORE_BLOCK_IDS.tasks,
      HOME_DEVICE_WIDGETS_BLOCK_ID,
    ]);
    expect(homeEntryOf(next[2]!)).toMatchObject({ kind: "core", core: "message" });
    expect(homeEntryOf(next[3]!)).toMatchObject({ kind: "core", core: "resources" });
    // Twice is the same.
    expect(withHomeCoreBlocks(next)).toBe(next);
  });

  it("keeps where the person moved them, and a hidden one stays hidden", () => {
    const moved: WorkspaceBlock[] = [
      { id: HOME_NEEDS_YOU_BLOCK_ID, type: "needs-you" },
      { id: HOME_CORE_BLOCK_IDS.resources, type: "apps" },
      { id: "home:files", type: "apps" },
      { id: HOME_CORE_BLOCK_IDS.tasks, type: "apps" },
      { id: HOME_CORE_BLOCK_IDS.message, type: "apps" },
    ];
    expect(withHomeCoreBlocks(moved)).toBe(moved);
    const hidden = setBlockHidden(moved, HOME_CORE_BLOCK_IDS.message, true, "home");
    expect(withHomeCoreBlocks(hidden)).toBe(hidden);
    expect(
      homeEntries(hidden).some((entry) => entry.kind === "core" && entry.core === "message"),
    ).toBe(false);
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
      HOME_CORE_BLOCK_IDS.tasks,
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
      HOME_CORE_BLOCK_IDS.tasks,
      "home:computer",
      "home:files",
    ]);
    expect(homeEntryOf(next[3]!)).toMatchObject({ kind: "widget", widget: "computer" });
  });
});

describe("Needs you and In progress are blocks in Home's order (14.12)", () => {
  const ids = (blocks: readonly WorkspaceBlock[]) => blocks.map((block) => block.id);
  const shown = (blocks: readonly WorkspaceBlock[]) =>
    homeEntries(blocks).map((entry) => entry.block.id);

  it("a Home saved before: the same order on screen — sections first, as they were drawn", () => {
    // Never had Home's own blocks: the device's widgets under the sections.
    const old = homeBlocksOf(defaultHome(), ["files", "apps"]);
    expect(shown(old)).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_IN_PROGRESS_BLOCK_ID,
      HOME_CORE_BLOCK_IDS.message,
      HOME_CORE_BLOCK_IDS.resources,
      HOME_CORE_BLOCK_IDS.tasks,
      "home:files",
      "home:apps",
    ]);
    expect(ids(old).at(-1)).toBe(HOME_ORDER_BLOCK_ID);
    // Saved with the message box and Resources on top of the list: they were
    // drawn under the sections, and stay there.
    const saved: WorkspaceBlock[] = [
      { id: HOME_CORE_BLOCK_IDS.message, type: "apps" },
      { id: HOME_CORE_BLOCK_IDS.resources, type: "apps" },
      { id: "home:files", type: "apps" },
      { id: HOME_IN_PROGRESS_BLOCK_ID, type: "threads", hidden: true },
      { id: HOME_NEEDS_YOU_BLOCK_ID, type: "needs-you" },
    ];
    expect(shown(homeBlocksOf(saved, []))).toEqual([
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_CORE_BLOCK_IDS.message,
      HOME_CORE_BLOCK_IDS.resources,
      HOME_CORE_BLOCK_IDS.tasks,
      "home:files",
    ]);
    // The hidden section keeps its place among the sections (Add widget puts it back there).
    expect(ids(withHomeOrder(saved)).slice(0, 2)).toEqual([
      HOME_IN_PROGRESS_BLOCK_ID,
      HOME_NEEDS_YOU_BLOCK_ID,
    ]);
  });

  it("once marked, the order is the person's: the message box can stand first", () => {
    const marked = homeBlocksOf(defaultHome(), []);
    expect(withHomeOrder(marked)).toBe(marked);
    expect(homeBlocksOf(marked, [])).toEqual(marked);
    const moved = [
      marked.find((block) => block.id === HOME_CORE_BLOCK_IDS.message)!,
      ...marked.filter((block) => block.id !== HOME_CORE_BLOCK_IDS.message),
    ];
    expect(shown(homeBlocksOf(moved, []))).toEqual([
      HOME_CORE_BLOCK_IDS.message,
      HOME_NEEDS_YOU_BLOCK_ID,
      HOME_IN_PROGRESS_BLOCK_ID,
      HOME_CORE_BLOCK_IDS.resources,
      HOME_CORE_BLOCK_IDS.tasks,
    ]);
    // The mark is never drawn.
    expect(homeEntryOf({ id: HOME_ORDER_BLOCK_ID, type: "apps", hidden: true })).toBeNull();
  });

  it("hiding and showing a section keeps its place", () => {
    const marked = homeBlocksOf(defaultHome(), []);
    const hidden = hideHomeSection(marked, "needs-you");
    expect(shown(hidden)).not.toContain(HOME_NEEDS_YOU_BLOCK_ID);
    expect(shown(showHomeSection(hidden, "needs-you"))).toEqual(shown(marked));
  });
});
