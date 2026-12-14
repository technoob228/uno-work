/**
 * Work 2.0 Home from the account's `ui.home` blocks (WORKSPACE_CUSTOMIZATION_SPEC.md):
 *
 * - `needs-you` → the Needs you section (Misha's rule 4: a regular block —
 *   hide it, and Customize → Add widget brings it back);
 * - `threads` (`home-in-progress`) → the In progress section;
 * - `home-widgets` → the device's own widget grid as it was before sync
 *   (the default — so an upgraded Home looks the same). The first edit
 *   writes those widgets into the account as blocks of their own;
 * - `home:<widget>` (`apps`) → a built-in widget (Files, Apps, Cloud…);
 * - `app:<id>` (`widget`) → this computer's app widget;
 * - `bot-doc` → a bot's doc pinned on Home (a live page or an excerpt);
 * - `pinned` (`home-pinned`) → the account's pins as a shelf.
 *
 * The composer is not a block: it stays on top. Pure rules here; the hook at
 * the end writes through `workspaceUiStore`.
 *
 * @module uno2/homeBlocksSync
 */
import { useCallback, useMemo } from "react";

import {
  appIdOfBlock,
  appWidgetBlockId,
  isAppWidgetBlockId,
  type AppWidgetBlockId,
  type HomeBlockId,
} from "../components/computer/home/homeLayout";
import { isHomeWidgetId, type HomeWidgetId } from "../components/computer/home/homeModel";
import type { WorkspaceBlock, WorkspacePreset } from "./types";
import {
  addBlock,
  moveBlock,
  removeBlock,
  setBlockHidden,
  workspacePresetTemplate,
} from "./workspaceUiModel";
import { useWorkspaceUiStore } from "./workspaceUiStore";

export const HOME_NEEDS_YOU_BLOCK_ID = "home-needs-you";
export const HOME_IN_PROGRESS_BLOCK_ID = "home-in-progress";
export const HOME_DEVICE_WIDGETS_BLOCK_ID = "home-widgets";
export const HOME_PINNED_BLOCK_ID = "home-pinned";
const HOME_WIDGET_PREFIX = "home:";

export type HomeSection = "needs-you" | "in-progress";

/** A widget Home's grid draws itself: a built-in one or this computer's app widget. */
export type HomeGridWidgetId = Exclude<HomeWidgetId, "needs-you"> | AppWidgetBlockId;

export type HomeEntry =
  | { readonly kind: "needs-you"; readonly block: WorkspaceBlock }
  | { readonly kind: "in-progress"; readonly block: WorkspaceBlock }
  | { readonly kind: "device-widgets"; readonly block: WorkspaceBlock }
  | { readonly kind: "widget"; readonly block: WorkspaceBlock; readonly widget: HomeGridWidgetId }
  | { readonly kind: "bot-doc"; readonly block: WorkspaceBlock }
  | { readonly kind: "pinned"; readonly block: WorkspaceBlock };

export function isHomeGridWidgetId(id: unknown): id is HomeGridWidgetId {
  return (isHomeWidgetId(id) && id !== "needs-you") || isAppWidgetBlockId(id);
}

/** A grid widget as an account block; null for anything Home doesn't keep as a widget. */
export function homeWidgetWorkspaceBlock(id: HomeBlockId, label?: string): WorkspaceBlock | null {
  if (!isHomeGridWidgetId(id)) return null;
  if (isAppWidgetBlockId(id)) {
    return { id, type: "widget", app_id: appIdOfBlock(id), ...(label ? { label } : {}) };
  }
  return { id: `${HOME_WIDGET_PREFIX}${id}`, type: "apps", ...(label ? { label } : {}) };
}

/** What a Home block is; null for one Home can't show (a sidebar-only kind). */
export function homeEntryOf(block: WorkspaceBlock): HomeEntry | null {
  switch (block.type) {
    case "needs-you":
      return { kind: "needs-you", block };
    case "threads":
      return { kind: "in-progress", block };
    case "bot-doc":
      return block.doc_id || block.id.startsWith("doc:") ? { kind: "bot-doc", block } : null;
    case "pinned":
      return { kind: "pinned", block };
    case "apps": {
      if (block.id === HOME_DEVICE_WIDGETS_BLOCK_ID) return { kind: "device-widgets", block };
      const widget = block.id.startsWith(HOME_WIDGET_PREFIX)
        ? block.id.slice(HOME_WIDGET_PREFIX.length)
        : null;
      return isHomeGridWidgetId(widget) ? { kind: "widget", block, widget } : null;
    }
    case "widget": {
      const widget = isAppWidgetBlockId(block.id)
        ? block.id
        : block.app_id && !block.env_id
          ? appWidgetBlockId(block.app_id)
          : null;
      return isAppWidgetBlockId(widget) ? { kind: "widget", block, widget } : null;
    }
    default:
      return null;
  }
}

/**
 * `home-widgets` replaced by the device's widgets as blocks of their own
 * (a hidden one — by nothing); widgets already on Home aren't doubled.
 */
export function materializeHomeBlocks(
  home: readonly WorkspaceBlock[],
  deviceWidgets: readonly HomeBlockId[],
): readonly WorkspaceBlock[] {
  const at = home.findIndex((block) => block.id === HOME_DEVICE_WIDGETS_BLOCK_ID);
  if (at === -1) return home;
  const placeholder = home[at]!;
  const ids = new Set(home.map((block) => block.id));
  const expanded = placeholder.hidden
    ? []
    : deviceWidgets.flatMap((id) => {
        const block = homeWidgetWorkspaceBlock(id);
        if (!block || ids.has(block.id)) return [];
        ids.add(block.id);
        return [block];
      });
  return [...home.slice(0, at), ...expanded, ...home.slice(at + 1)];
}

/** The visible entries Home shows, in order. */
export function homeEntries(blocks: readonly WorkspaceBlock[]): readonly HomeEntry[] {
  return blocks.flatMap((block) => {
    if (block.hidden) return [];
    const entry = homeEntryOf(block);
    return entry && entry.kind !== "device-widgets" ? [entry] : [];
  });
}

export function homeSectionShown(blocks: readonly WorkspaceBlock[], section: HomeSection): boolean {
  return blocks.some((block) => !block.hidden && homeEntryOf(block)?.kind === section);
}

/** Hides a section (keeps its place, so Undo or Add widget puts it back where it was). */
export function hideHomeSection(
  blocks: readonly WorkspaceBlock[],
  section: HomeSection,
): readonly WorkspaceBlock[] {
  let next = blocks;
  for (const block of blocks) {
    if (homeEntryOf(block)?.kind === section) next = setBlockHidden(next, block.id, true, "home");
  }
  return next;
}

/** Shows a section again: its hidden block back, or the default one at its default place. */
export function showHomeSection(
  blocks: readonly WorkspaceBlock[],
  section: HomeSection,
): readonly WorkspaceBlock[] {
  const existing = blocks.find((block) => homeEntryOf(block)?.kind === section);
  if (existing) return setBlockHidden(blocks, existing.id, false, "home");
  if (section === "needs-you") {
    return addBlock(
      blocks,
      { id: HOME_NEEDS_YOU_BLOCK_ID, type: "needs-you", label: "Needs you" },
      0,
    );
  }
  const needsYou = blocks.findIndex((block) => homeEntryOf(block)?.kind === "needs-you");
  return addBlock(
    blocks,
    { id: HOME_IN_PROGRESS_BLOCK_ID, type: "threads", label: "In progress" },
    needsYou + 1,
  );
}

/** Adds a block, or shows it when it is there but hidden. */
export function addOrShowHomeBlock(
  blocks: readonly WorkspaceBlock[],
  block: WorkspaceBlock,
): readonly WorkspaceBlock[] {
  const existing = blocks.find((item) => item.id === block.id);
  if (existing) return existing.hidden ? setBlockHidden(blocks, block.id, false, "home") : blocks;
  return addBlock(blocks, block);
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export interface HomeBlocks {
  /** The account's Home with the device's widgets written out. */
  readonly blocks: readonly WorkspaceBlock[];
  readonly entries: readonly HomeEntry[];
  readonly needsYouShown: boolean;
  readonly inProgressShown: boolean;
  readonly move: (from: string, to: string) => void;
  readonly remove: (id: string) => void;
  readonly add: (block: WorkspaceBlock) => void;
  readonly addWidget: (id: HomeBlockId, label?: string) => void;
  readonly hideSection: (section: HomeSection) => void;
  readonly showSection: (section: HomeSection) => void;
  /** Home back to the preset's (the default's) — the sidebar and look stay. */
  readonly reset: () => void;
}

/**
 * Home's blocks from the account. `deviceWidgets` — this device's own widget
 * layout, what `home-widgets` stands for until the first edit.
 */
export function useHomeBlocks(deviceWidgets: readonly HomeBlockId[]): HomeBlocks {
  const home = useWorkspaceUiStore((state) => state.ui.home);
  // By value: a new array with the same widgets is the same layout.
  const deviceKey = deviceWidgets.join(",");
  const device = useMemo(
    () => (deviceKey ? (deviceKey.split(",") as HomeBlockId[]) : []),
    [deviceKey],
  );
  const blocks = useMemo(() => materializeHomeBlocks(home, device), [home, device]);

  const write = useCallback(
    (op: (list: readonly WorkspaceBlock[]) => readonly WorkspaceBlock[]) => {
      const store = useWorkspaceUiStore.getState();
      const current = materializeHomeBlocks(store.ui.home, device);
      const next = op(current);
      if (next !== store.ui.home && JSON.stringify(next) !== JSON.stringify(store.ui.home)) {
        store.updateHome(next);
      }
    },
    [device],
  );

  return useMemo(() => {
    const presetOf = (): WorkspacePreset => useWorkspaceUiStore.getState().ui.preset ?? "default";
    return {
      blocks,
      entries: homeEntries(blocks),
      needsYouShown: homeSectionShown(blocks, "needs-you"),
      inProgressShown: homeSectionShown(blocks, "in-progress"),
      move: (from, to) => write((list) => moveBlock(list, from, to)),
      remove: (id) => write((list) => removeBlock(list, id, "home")),
      add: (block) => write((list) => addOrShowHomeBlock(list, block)),
      addWidget: (id, label) => {
        const block = homeWidgetWorkspaceBlock(id, label);
        if (block) write((list) => addOrShowHomeBlock(list, block));
      },
      hideSection: (section) => write((list) => hideHomeSection(list, section)),
      showSection: (section) => write((list) => showHomeSection(list, section)),
      reset: () => write(() => workspacePresetTemplate(presetOf()).home),
    };
  }, [blocks, write]);
}
