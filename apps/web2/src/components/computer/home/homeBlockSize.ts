/**
 * Work 2.0 Home: how wide each block is (Misha 15.12: "было бы здорово, чтобы
 * виджеты могли ужиматься — чтобы я мог их ужать, например, в половину").
 *
 * A block is a half or the whole row. The choice is the block's `size` in the
 * account's `ui.home` (the contract's `"s" | "m" | "l"`, nothing new for the
 * bots' service): `l` — the whole row, `m` (and `s`, written by other
 * clients) — a half. A block nobody sized keeps the width it always had
 * (its meta's span). Two halves in a row stand side by side; a narrow screen
 * puts every block in one column (the grid's job, see HomeWidgets).
 *
 * Pure rules; the hook writes through `homeBlocksSync`.
 *
 * @module components/computer/home/homeBlockSize
 */
import type { WorkspaceBlock, WorkspaceBlockSize } from "../../../uno2/types";

export type HomeBlockWidth = "half" | "full";

/** The width a block shows at: its own size, else the width it always had. */
export function homeBlockWidth(
  size: WorkspaceBlockSize | undefined,
  defaultSpan: 1 | 2 | 4,
): HomeBlockWidth {
  if (size === "l") return "full";
  if (size === "m" || size === "s") return "half";
  return defaultSpan === 4 ? "full" : "half";
}

/** The size kept in the account for a width the person picked. */
export function homeSizeForWidth(width: HomeBlockWidth): WorkspaceBlockSize {
  return width === "full" ? "l" : "m";
}

/** Columns out of Home's two (a narrow screen has one: every block is the whole row there). */
export function homeBlockSpan(width: HomeBlockWidth): 1 | 2 {
  return width === "full" ? 2 : 1;
}

/**
 * Sets a Home block's size. Unlike the sidebar's `resizeBlock` (widgets and
 * docs only), every Home block can be a half: the message box, Resources,
 * the sections, a built-in widget. Same list back when nothing changes.
 */
export function resizeHomeBlock(
  list: readonly WorkspaceBlock[],
  id: string,
  size: WorkspaceBlockSize,
): readonly WorkspaceBlock[] {
  const target = list.find((item) => item.id === id);
  if (!target || target.size === size) return list;
  return list.map((item) => (item.id === id ? { ...item, size } : item));
}

/**
 * The rows Home draws on a wide screen, in order: a whole-row block alone,
 * halves two by two; a half followed by a whole-row block stays alone in its
 * row (the next half starts a new one). What the grid does by itself — kept
 * here so it can be checked.
 */
export function homeRows<Id extends string>(
  ids: readonly Id[],
  widthOf: (id: Id) => HomeBlockWidth,
): Id[][] {
  const rows: Id[][] = [];
  let open: Id[] | null = null;
  for (const id of ids) {
    if (widthOf(id) === "full") {
      open = null;
      rows.push([id]);
      continue;
    }
    if (open && open.length === 1) {
      open.push(id);
      open = null;
      continue;
    }
    open = [id];
    rows.push(open);
  }
  return rows;
}
