/**
 * What the `+` on "Pinned" offers (Misha 15.12: "какие это документы или
 * сайты? Откуда они взялись?"): every row under the group it comes from, so
 * nothing is a nameless list. Typing narrows every group by name; text that
 * reads as an address or a path becomes its own first row ("Link").
 *
 * Pure: no React, no I/O.
 *
 * @module blocks/quickPin.logic
 */
import type { WorkspacePinItemOp } from "../uno2/types";
import { pinnedItemTargetKey } from "../uno2/workspaceUiModel";
import { pinFromInput } from "./pinInput";

export interface QuickPinRow {
  readonly key: string;
  readonly op: WorkspacePinItemOp;
  readonly title: string;
  /** The quiet second line: where it lives (a bot, a computer, a folder). */
  readonly where: string;
}

export interface QuickPinGroup {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly QuickPinRow[];
}

export interface QuickPinSource {
  readonly id: string;
  readonly label: string;
  readonly rows: readonly Omit<QuickPinRow, "key">[];
}

/** Rows per group while nothing is typed (typing shows every match). */
export const QUICK_PIN_LIMIT = 5;

/** The row for typed text that reads as an address or a path, else null. */
export function linkRow(query: string): QuickPinRow | null {
  const result = pinFromInput(query, "auto");
  if (!result.ok) return null;
  const op = result.op;
  const title = op.kind === "site" ? (op.url ?? query.trim()) : (op.path ?? query.trim());
  return {
    key: pinnedItemTargetKey(op),
    op,
    title,
    where: op.kind === "site" ? "Site" : op.kind === "folder" ? "Folder" : "File",
  };
}

const matches = (row: Omit<QuickPinRow, "key">, needle: string) =>
  row.title.toLowerCase().includes(needle) || row.where.toLowerCase().includes(needle);

/**
 * The groups to show, in the sources' order: each row once (the first group
 * that has its target keeps it), empty groups left out.
 */
export function quickPinGroups(query: string, sources: readonly QuickPinSource[]): QuickPinGroup[] {
  const needle = query.trim().toLowerCase();
  const link = linkRow(query);
  const seen = new Set<string>();
  const groups: QuickPinGroup[] = [];
  if (link) {
    seen.add(link.key);
    groups.push({ id: "link", label: "Link", rows: [link] });
  }
  for (const source of sources) {
    const rows: QuickPinRow[] = [];
    for (const row of source.rows) {
      if (!needle && rows.length >= QUICK_PIN_LIMIT) break;
      if (needle && !matches(row, needle)) continue;
      const key = pinnedItemTargetKey(row.op);
      if (seen.has(key)) continue;
      seen.add(key);
      rows.push({ ...row, key });
    }
    if (rows.length > 0) groups.push({ id: source.id, label: source.label, rows });
  }
  return groups;
}
