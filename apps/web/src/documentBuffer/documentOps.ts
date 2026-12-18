/**
 * Small operations on a markdown document by block ("insert after block 3",
 * "replace block 5"), each made from a known revision of the buffer (spec
 * §4.6). The brain and the voice layer edit through these instead of
 * rewriting the whole text; a stale edit (the person typed meanwhile) is
 * refused, never written over newer words.
 *
 * Blocks are what the editor sees as top-level blocks: runs of lines between
 * blank lines, a fenced code block whole, front matter left alone.
 *
 * @module documentBuffer/documentOps
 */
import {
  applyDocumentEdit,
  getLiveDocumentContent,
  useDocumentBufferStore,
} from "./documentBufferStore";

export interface MarkdownBlock {
  readonly index: number;
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

export type DocumentOp =
  | { readonly op: "insert_after"; readonly block: number; readonly markdown: string }
  | { readonly op: "replace"; readonly block: number; readonly markdown: string }
  | { readonly op: "delete"; readonly block: number };

/** Front matter (`---` … `---` at the very top) is not a block. */
function bodyStart(markdown: string): number {
  const match = /^---\r?\n[\s\S]*?\r?\n---\r?\n/.exec(markdown);
  return match ? match[0].length : 0;
}

export function splitMarkdownBlocks(markdown: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  const from = bodyStart(markdown);
  const lines = markdown.slice(from).split("\n");
  let offset = from;
  let blockStart = -1;
  let fence: string | null = null;
  const close = (end: number) => {
    if (blockStart < 0) return;
    blocks.push({
      index: blocks.length,
      start: blockStart,
      end,
      text: markdown.slice(blockStart, end),
    });
    blockStart = -1;
  };
  for (const line of lines) {
    const lineEnd = offset + line.length;
    const fenceMatch = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      if (fenceMatch && fenceMatch[1] === fence) fence = null;
    } else if (fenceMatch) {
      if (blockStart < 0) blockStart = offset;
      fence = fenceMatch[1]!;
    } else if (line.trim().length === 0) {
      close(offset > 0 && markdown[offset - 1] === "\n" ? offset - 1 : offset);
    } else if (/^#{1,6}\s/.test(line)) {
      // A heading is a block of its own even without blank lines around it.
      close(offset > 0 ? offset - 1 : offset);
      blocks.push({ index: blocks.length, start: offset, end: lineEnd, text: line });
    } else if (blockStart < 0) {
      blockStart = offset;
    }
    offset = lineEnd + 1;
  }
  close(Math.min(markdown.length, offset - 1));
  return blocks.map((block, index) => ({ ...block, index }));
}

function normalizeInserted(markdown: string): string {
  return markdown.replace(/^\s*\n/, "").replace(/\s+$/, "");
}

/** Apply operations to markdown; block numbers refer to the text before the first op. */
export function applyMarkdownOps(markdown: string, ops: readonly DocumentOp[]): string {
  const blocks = splitMarkdownBlocks(markdown);
  // Apply from the end so earlier offsets stay right.
  const sorted = ops
    .map((op, order) => ({ op, order }))
    .toSorted((a, b) => b.op.block - a.op.block || b.order - a.order);
  let text = markdown;
  for (const { op } of sorted) {
    if (op.op === "insert_after") {
      const piece = normalizeInserted(op.markdown);
      if (op.block < 0 || blocks.length === 0) {
        const at = bodyStart(text);
        text = `${text.slice(0, at)}${piece}\n\n${text.slice(at).replace(/^\n+/, "")}`;
        continue;
      }
      const block = blocks[Math.min(op.block, blocks.length - 1)]!;
      text = `${text.slice(0, block.end)}\n\n${piece}${text.slice(block.end)}`;
      continue;
    }
    const block = blocks[op.block];
    if (!block) throw new Error(`No block ${op.block} (the document has ${blocks.length})`);
    if (op.op === "replace") {
      text = `${text.slice(0, block.start)}${normalizeInserted(op.markdown)}${text.slice(block.end)}`;
    } else {
      const after = text.slice(block.end).replace(/^\n+/, "");
      const before = text.slice(0, block.start).replace(/\n+$/, "");
      text =
        before.length === 0 ? after : after.length === 0 ? `${before}\n` : `${before}\n\n${after}`;
    }
  }
  return text.replace(/\n{3,}/g, "\n\n");
}

export type DocumentOpsResult =
  | { readonly ok: true; readonly revision: number; readonly content: string }
  | {
      readonly ok: false;
      readonly reason: "missing" | "stale" | "readonly" | "invalid";
      readonly message: string;
    };

/**
 * Edit an open buffer by blocks. `baseRevision` (from the context the edit was
 * planned on) must still be the buffer's: otherwise the edit is stale and
 * refused. The open editor reloads from the result; autosave does the rest.
 */
export function applyDocumentOps(
  docId: string,
  ops: readonly DocumentOp[],
  options: { readonly baseRevision?: number | null } = {},
): DocumentOpsResult {
  const entry = useDocumentBufferStore.getState().entries[docId];
  if (!entry) return { ok: false, reason: "missing", message: "The document isn't open" };
  if (entry.status === "readonly" || entry.truncated) {
    return { ok: false, reason: "readonly", message: entry.readonlyReason ?? "View only" };
  }
  if (
    options.baseRevision !== undefined &&
    options.baseRevision !== null &&
    options.baseRevision !== entry.revision
  ) {
    return {
      ok: false,
      reason: "stale",
      message: `The document changed since revision ${options.baseRevision} (now ${entry.revision})`,
    };
  }
  const current = getLiveDocumentContent(docId) ?? entry.draftContent;
  let next: string;
  try {
    next = applyMarkdownOps(current, ops);
  } catch (error) {
    return {
      ok: false,
      reason: "invalid",
      message: error instanceof Error ? error.message : String(error),
    };
  }
  const revision = applyDocumentEdit(docId, next);
  return { ok: true, revision, content: next };
}
