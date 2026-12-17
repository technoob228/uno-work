/**
 * Editing a markdown file as the document it reads as (Misha 11.10: "edit it
 * in the preview by default; you edit the code when you turned the code view
 * on"), the pure parts.
 *
 * The document view is the rendered markdown made editable. Turning edited
 * HTML back into markdown loses the author's style (list markers, line
 * wrapping, link definitions…), so the file is never rewritten as a whole:
 * the source is cut into its top-level blocks (a heading, a paragraph, a
 * list, a table…), and on save a block the person didn't touch keeps its
 * source bytes — only the touched ones are written anew. An untouched
 * document saves byte for byte as it was.
 *
 * `turndown` is lazy-imported via `preloadTurndown()` so it stays out of the
 * initial root bundle; a zero-dependency fallback handles synchronous calls
 * made before the async chunk arrives.
 */
import type TurndownService from "turndown";

/** Document or code: the editor the person used last, in this browser. */
export const MARKDOWN_EDIT_MODE_KEY = "uno-work:files:markdown-edit-mode";

export type MarkdownEditMode = "document" | "code";

export function parseMarkdownEditMode(raw: string | null): MarkdownEditMode {
  return raw === "code" ? "code" : "document";
}

const YAML_FRONTMATTER_RE = /^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/;

/**
 * Splits leading YAML frontmatter (`---\n...\n---\n`) from the markdown body so
 * `ReactMarkdown` never renders it as `<hr>` + `<h2>` and edits preserve it byte-for-byte.
 */
export function extractYamlFrontmatter(markdown: string): {
  readonly frontmatter: string;
  readonly body: string;
} {
  const match = YAML_FRONTMATTER_RE.exec(markdown);
  if (!match) return { frontmatter: "", body: markdown };
  return {
    frontmatter: match[0],
    body: markdown.slice(match[0].length),
  };
}

/** A top-level block of the source, as the document view first rendered it. */
export interface MarkdownSourceBlock {
  /** Where the block's source starts and ends (offsets in the source). */
  readonly start: number;
  readonly end: number;
  /** How it read at the start (its tag and inner HTML); while it reads the same, the block is untouched. */
  readonly html: string;
}

/** A top-level node of the document view at the moment of saving. */
export interface MarkdownEditedBlock {
  /** The source block it was rendered from; null for one the person added. */
  readonly index: number | null;
  /** How it reads now, the same way `MarkdownSourceBlock.html` was taken. */
  readonly innerHtml: string;
  readonly outerHtml: string;
  /** Fast path: MutationObserver confirmed this block was never mutated. */
  readonly untouched?: boolean;
}

interface TurndownNode {
  readonly nodeName: string;
  readonly parentNode: TurndownNode | null;
  readonly childNodes: ArrayLike<TurndownNode>;
  readonly firstChild: TurndownNode | null;
  readonly nextSibling: TurndownNode | null;
  readonly nodeValue?: string | null;
  getAttribute?(name: string): string | null;
}

function cellAlignment(node: TurndownNode): "left" | "center" | "right" | null {
  const align = node.getAttribute?.("align") ?? "";
  const style = node.getAttribute?.("style") ?? "";
  const value = (
    align ||
    /text-align:\s*(left|center|right)/i.exec(style)?.[1] ||
    ""
  ).toLowerCase();
  return value === "left" || value === "center" || value === "right" ? value : null;
}

function tableCell(content: string, node: TurndownNode): string {
  const siblings = node.parentNode ? Array.from(node.parentNode.childNodes) : [];
  const first = siblings.find((sibling) => /^T[HD]$/.test(sibling.nodeName)) === node;
  const text = content
    .trim()
    .replace(/\s*\n+\s*/g, " ")
    .replace(/\|/g, "\\|");
  return `${first ? "| " : " "}${text} |`;
}

function isHeadingRow(row: TurndownNode): boolean {
  const parent = row.parentNode;
  if (!parent) return false;
  if (parent.nodeName === "THEAD") return true;
  const cells = Array.from(row.childNodes).filter((cell) => /^T[HD]$/.test(cell.nodeName));
  return (
    parent.firstChild === row &&
    (parent.nodeName === "TABLE" || parent.nodeName === "TBODY") &&
    cells.length > 0 &&
    cells.every((cell) => cell.nodeName === "TH")
  );
}

const ALIGNMENT_BORDER = { left: ":--", center: ":-:", right: "--:" } as const;

let turndown: TurndownService | null = null;
let turndownLoadPromise: Promise<TurndownService> | null = null;

const TURNDOWN_BASE_ESCAPES: readonly [RegExp, string][] = [
  [/\\/g, "\\\\"],
  [/\*/g, "\\*"],
  [/^-/g, "\\-"],
  [/^\+ /g, "\\+ "],
  [/^(=+)/g, "\\$1"],
  [/^(#{1,6}) /g, "\\$1 "],
  [/`/g, "\\`"],
  [/^~~~/g, "\\~~~"],
  [/\[/g, "\\["],
  [/\]/g, "\\]"],
  [/^>/g, "\\>"],
  [/^(\d+)\. /g, "$1\\. "],
];

/**
 * Turndown's default `escape` replaces every `_` with `\_`, turning normal
 * identifiers like `TYPED_VIA_KEY` or `my_var_name` into `TYPED\_VIA\_KEY`.
 * CommonMark/GFM never treats intraword underscores as emphasis, so preserve
 * underscores inside words/identifiers and only escape paired boundary `_..._`.
 */
function escapeMarkdownPreservingIdentifiers(raw: string): string {
  const escaped = TURNDOWN_BASE_ESCAPES.reduce(
    (accumulator, [pattern, replacement]) => accumulator.replace(pattern, replacement),
    raw,
  );
  return escaped.replace(
    /(^|[^\p{L}\p{N}])(_{1,2})([^\s_](?:[^\n]*?[^\s_])?)\2(?=$|[^\p{L}\p{N}])/gu,
    (_match, lead: string, delimiter: string, inner: string) => {
      const safe = delimiter.length === 2 ? "\\_\\_" : "\\_";
      return `${lead}${safe}${inner}${safe}`;
    },
  );
}

function configureTurndown(Ctor: typeof TurndownService): TurndownService {
  const service = new Ctor({
    headingStyle: "atx",
    codeBlockStyle: "fenced",
    bulletListMarker: "-",
    emDelimiter: "*",
    hr: "---",
  });
  service.escape = escapeMarkdownPreservingIdentifiers;
  service.addRule("strikethrough", {
    filter: ["del", "s", "strike" as keyof HTMLElementTagNameMap],
    replacement: (content) => `~~${content}~~`,
  });
  service.addRule("taskListCheckbox", {
    filter: (node) =>
      node.nodeName === "INPUT" &&
      node.getAttribute("type") === "checkbox" &&
      node.parentNode?.nodeName === "LI",
    replacement: (_content, node) => {
      const box = node as unknown as TurndownNode;
      const spaced = /^\s/.test(box.nextSibling?.nodeValue ?? "");
      return `${box.getAttribute?.("checked") != null ? "[x]" : "[ ]"}${spaced ? "" : " "}`;
    },
  });
  service.addRule("trailingBreak", {
    filter: (node) => node.nodeName === "BR" && node.nextSibling === null,
    replacement: () => "",
  });
  service.addRule("footnoteReference", {
    filter: (node) => node.nodeName === "A" && node.getAttribute("data-footnote-ref") != null,
    replacement: (content, node) => {
      const href = (node as unknown as TurndownNode).getAttribute?.("href") ?? "";
      const id = /^#(?:user-content-)?fn-(.+)$/.exec(href)?.[1];
      return `[^${id ? decodeURIComponent(id) : content}]`;
    },
  });
  service.addRule("listItem", {
    filter: "li",
    replacement: (content, node, options) => {
      const item = node as unknown as TurndownNode;
      const list = item.parentNode;
      let prefix = `${options.bulletListMarker} `;
      if (list?.nodeName === "OL") {
        const items = Array.from(list.childNodes).filter((child) => child.nodeName === "LI");
        const start = Number(list.getAttribute?.("start") ?? "1");
        prefix = `${(Number.isNaN(start) ? 1 : start) + items.indexOf(item)}. `;
      }
      const body = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "\n")
        .replace(/\n/gm, `\n${" ".repeat(prefix.length)}`);
      return prefix + body + (item.nextSibling && !body.endsWith("\n") ? "\n" : "");
    },
  });
  service.addRule("tableCell", {
    filter: ["th", "td"],
    replacement: (content, node) => tableCell(content, node as unknown as TurndownNode),
  });
  service.addRule("tableRow", {
    filter: "tr",
    replacement: (content, node) => {
      const row = node as unknown as TurndownNode;
      if (!isHeadingRow(row)) return `\n${content}`;
      const border = Array.from(row.childNodes)
        .filter((cell) => /^T[HD]$/.test(cell.nodeName))
        .map((cell) => {
          const alignment = cellAlignment(cell);
          return tableCell(alignment ? ALIGNMENT_BORDER[alignment] : "---", cell);
        })
        .join("");
      return `\n${content}\n${border}`;
    },
  });
  service.addRule("tableSection", {
    filter: ["thead", "tbody", "tfoot"],
    replacement: (content) => content,
  });
  service.addRule("table", {
    filter: "table",
    replacement: (content) => `\n\n${content.replace(/^\n+/, "").replace(/\n{2,}/g, "\n")}\n\n`,
  });
  return service;
}

/** Lazily loads `turndown` out of the initial root bundle and caches it for sync serialization. */
export function preloadTurndown(): Promise<TurndownService> {
  if (turndown) return Promise.resolve(turndown);
  turndownLoadPromise ??= import("turndown")
    .then((mod) => {
      const Ctor = (mod.default ?? mod) as typeof TurndownService;
      turndown = configureTurndown(Ctor);
      return turndown;
    })
    .catch((error) => {
      turndownLoadPromise = null;
      throw error;
    });
  return turndownLoadPromise;
}

// ── Zero-dep synchronous HTML → Markdown fallback (used before async chunk resolves) ──

interface MiniNode {
  readonly kind: "element" | "text";
  readonly tag: string;
  readonly attrs: Record<string, string>;
  readonly text: string;
  readonly children: MiniNode[];
  parent: MiniNode | null;
}

const VOID_TAGS = new Set(["BR", "HR", "IMG", "INPUT", "META", "LINK", "WBR"]);
const HTML_ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

function decodeHtmlEntities(input: string): string {
  return input.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ent: string) => {
    if (ent[0] === "#") {
      const code =
        ent[1] === "x" || ent[1] === "X"
          ? Number.parseInt(ent.slice(2), 16)
          : Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return HTML_ENTITIES[ent.toLowerCase()] ?? match;
  });
}

function parseAttributes(raw: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRe = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (let m = attrRe.exec(raw); m !== null; m = attrRe.exec(raw)) {
    const name = m[1]!.toLowerCase();
    const val = m[2] ?? m[3] ?? m[4] ?? "";
    attrs[name] = decodeHtmlEntities(val);
  }
  return attrs;
}

function parseMiniHtml(html: string): MiniNode {
  const root: MiniNode = {
    kind: "element",
    tag: "ROOT",
    attrs: {},
    text: "",
    children: [],
    parent: null,
  };
  const stack: MiniNode[] = [root];
  const tokenRe = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)([^>]*?)(\/?)>|<!--[\s\S]*?-->|([^<]+)/g;
  for (let m = tokenRe.exec(html); m !== null; m = tokenRe.exec(html)) {
    const parent = stack[stack.length - 1]!;
    if (m[5] !== undefined) {
      parent.children.push({
        kind: "text",
        tag: "#text",
        attrs: {},
        text: decodeHtmlEntities(m[5]),
        children: [],
        parent,
      });
      continue;
    }
    if (!m[2]) continue;
    const closing = m[1] === "/";
    const tag = m[2].toUpperCase();
    const selfClosing = m[4] === "/" || VOID_TAGS.has(tag);
    if (closing) {
      for (let i = stack.length - 1; i >= 1; i -= 1) {
        if (stack[i]!.tag === tag) {
          stack.length = i;
          break;
        }
      }
      continue;
    }
    const node: MiniNode = {
      kind: "element",
      tag,
      attrs: parseAttributes(m[3] ?? ""),
      text: "",
      children: [],
      parent,
    };
    parent.children.push(node);
    if (!selfClosing) stack.push(node);
  }
  return root;
}

function rawTextOf(node: MiniNode): string {
  if (node.kind === "text") return node.text;
  return node.children.map(rawTextOf).join("");
}

function miniAlignment(attrs: Record<string, string>): "left" | "center" | "right" | null {
  const align = attrs.align ?? "";
  const style = attrs.style ?? "";
  const value = (
    align ||
    /text-align:\s*(left|center|right)/i.exec(style)?.[1] ||
    ""
  ).toLowerCase();
  return value === "left" || value === "center" || value === "right" ? value : null;
}

function emitMiniNodes(nodes: ReadonlyArray<MiniNode>, inPre = false): string {
  return nodes.map((node, index) => emitMiniNode(node, nodes[index + 1] ?? null, inPre)).join("");
}

function emitMiniNode(node: MiniNode, nextSibling: MiniNode | null, inPre: boolean): string {
  if (node.kind === "text") {
    return inPre ? node.text : node.text.replace(/\u00a0/g, " ");
  }
  const tag = node.tag;
  if (tag === "BR") {
    return nextSibling === null ? "" : "  \n";
  }
  if (tag === "HR") return "\n\n---\n\n";
  if (tag === "INPUT" && node.attrs.type === "checkbox" && node.parent?.tag === "LI") {
    const checked = "checked" in node.attrs;
    const spaced = nextSibling?.kind === "text" && /^\s/.test(nextSibling.text);
    return `${checked ? "[x]" : "[ ]"}${spaced ? "" : " "}`;
  }
  if (tag === "PRE") {
    const codeChild = node.children.find(
      (child) => child.kind === "element" && child.tag === "CODE",
    );
    const cls = codeChild?.attrs.class ?? "";
    const lang = /language-([^\s]+)/.exec(cls)?.[1] ?? "";
    const body = rawTextOf(codeChild ?? node).replace(/\n$/, "");
    return `\n\n\`\`\`${lang}\n${body}\n\`\`\`\n\n`;
  }
  if (tag === "CODE") {
    const raw = rawTextOf(node);
    const fence = raw.includes("`") ? "``" : "`";
    return `${fence}${raw}${fence}`;
  }
  if (/^H[1-6]$/.test(tag)) {
    const level = Number(tag[1]);
    return `\n\n${"#".repeat(level)} ${emitMiniNodes(node.children).trim()}\n\n`;
  }
  if (tag === "STRONG" || tag === "B") {
    const inner = emitMiniNodes(node.children);
    return inner ? `**${inner}**` : "";
  }
  if (tag === "EM" || tag === "I") {
    const inner = emitMiniNodes(node.children);
    return inner ? `*${inner}*` : "";
  }
  if (tag === "DEL" || tag === "S" || tag === "STRIKE") {
    const inner = emitMiniNodes(node.children);
    return inner ? `~~${inner}~~` : "";
  }
  if (tag === "A") {
    const inner = emitMiniNodes(node.children);
    if ("data-footnote-ref" in node.attrs) {
      const href = node.attrs.href ?? "";
      const id = /^#(?:user-content-)?fn-(.+)$/.exec(href)?.[1];
      return `[^${id ? decodeURIComponent(id) : inner}]`;
    }
    const href = node.attrs.href;
    if (!href) return inner;
    return `[${inner}](${href})`;
  }
  if (tag === "SUP") {
    return emitMiniNodes(node.children);
  }
  if (tag === "IMG") {
    const alt = node.attrs.alt ?? "";
    const src = node.attrs.src ?? "";
    return src ? `![${alt}](${src})` : alt;
  }
  if (tag === "BLOCKQUOTE") {
    const inner = emitMiniNodes(node.children).trim();
    return `\n\n${inner
      .split("\n")
      .map((line) => (line.length > 0 ? `> ${line}` : ">"))
      .join("\n")}\n\n`;
  }
  if (tag === "UL" || tag === "OL") {
    const items = node.children.filter((child) => child.kind === "element" && child.tag === "LI");
    const start = tag === "OL" ? Number(node.attrs.start ?? "1") : 1;
    const baseNum = Number.isNaN(start) ? 1 : start;
    const lines = items.map((item, idx) => {
      const prefix = tag === "OL" ? `${baseNum + idx}. ` : "- ";
      const content = emitMiniNodes(item.children);
      const body = content
        .replace(/^\n+/, "")
        .replace(/\n+$/, "\n")
        .replace(/\n/gm, `\n${" ".repeat(prefix.length)}`);
      const trimmedEnd = body.replace(/\n+$/, "");
      return `${prefix}${trimmedEnd}`;
    });
    const rendered = lines.join("\n");
    return node.parent?.tag === "LI" ? `\n${rendered}` : `\n\n${rendered}\n\n`;
  }
  if (tag === "TABLE") {
    const rows: MiniNode[] = [];
    const collectRows = (n: MiniNode) => {
      for (const child of n.children) {
        if (child.kind !== "element") continue;
        if (child.tag === "TR") rows.push(child);
        else if (child.tag === "THEAD" || child.tag === "TBODY" || child.tag === "TFOOT") {
          collectRows(child);
        }
      }
    };
    collectRows(node);
    const outRows: string[] = [];
    rows.forEach((row, rowIdx) => {
      const cells = row.children.filter(
        (child) => child.kind === "element" && (child.tag === "TH" || child.tag === "TD"),
      );
      if (cells.length === 0) return;
      const line = cells
        .map((cell, ci) => {
          const text = emitMiniNodes(cell.children)
            .trim()
            .replace(/\s*\n+\s*/g, " ")
            .replace(/\|/g, "\\|");
          return `${ci === 0 ? "| " : " "}${text} |`;
        })
        .join("");
      outRows.push(line);
      const isHeader =
        row.parent?.tag === "THEAD" || (rowIdx === 0 && cells.every((cell) => cell.tag === "TH"));
      if (isHeader) {
        const border = cells
          .map((cell, ci) => {
            const alignment = miniAlignment(cell.attrs);
            const marker = alignment ? ALIGNMENT_BORDER[alignment] : "---";
            return `${ci === 0 ? "| " : " "}${marker} |`;
          })
          .join("");
        outRows.push(border);
      }
    });
    return `\n\n${outRows.join("\n")}\n\n`;
  }
  if (tag === "P" || tag === "DIV") {
    const inner = emitMiniNodes(node.children);
    return `\n\n${inner}\n\n`;
  }
  return emitMiniNodes(node.children, inPre);
}

function fallbackHtmlToMarkdown(html: string): string {
  const root = parseMiniHtml(html);
  return emitMiniNodes(root.children)
    .replace(/\u00a0/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One block of the document view, written as markdown. */
export function htmlBlockToMarkdown(html: string): string {
  if (turndown) {
    return turndown
      .turndown(html)
      .replace(/\u00a0/g, " ")
      .trim();
  }
  return fallbackHtmlToMarkdown(html);
}

/**
 * The markdown of the edited document: untouched blocks as their source,
 * touched and added ones written anew, in the order they now stand.
 *
 * What stood between two blocks (the blank lines, and what doesn't show in
 * the document: link definitions, HTML comments) is kept as it was while the
 * blocks still stand next to each other; when a block between them is gone
 * or a new one came in, the blank lines become one and the rest is kept.
 */
export function serializeEditedMarkdown(input: {
  readonly source: string;
  readonly blocks: ReadonlyArray<MarkdownSourceBlock>;
  readonly edited: ReadonlyArray<MarkdownEditedBlock>;
}): string {
  const { source, blocks, edited } = input;
  /** What stands after source block `index` (-1: before the first one). */
  const gapAfter = (index: number): string => {
    const from = index < 0 ? 0 : (blocks[index]?.end ?? source.length);
    const to = blocks[index + 1]?.start ?? source.length;
    return source.slice(from, Math.max(from, to));
  };
  /** The part of the gaps after blocks `from`…`to - 1` that isn't blank. */
  const hiddenBetween = (from: number, to: number): string => {
    const parts: string[] = [];
    for (let index = from; index < to; index += 1) {
      const text = gapAfter(index).trim();
      if (text.length > 0) parts.push(text);
    }
    return parts.join("\n\n");
  };

  const used = new Set<number>();
  let out = "";
  // The last source block accounted for, and whether it is what stands last in `out`.
  let cursor = -1;
  let cursorIsLast = true;

  for (const block of edited) {
    const original = block.index === null ? undefined : blocks[block.index];
    const index =
      original !== undefined && block.index !== null && !used.has(block.index) ? block.index : null;
    const untouched =
      index !== null &&
      original !== undefined &&
      (block.untouched === true || original.html === block.innerHtml);
    const text = untouched
      ? source.slice(original.start, original.end)
      : htmlBlockToMarkdown(block.outerHtml);
    // A block emptied out is a block deleted.
    if (!untouched && text.length === 0) continue;
    if (index !== null) used.add(index);

    if (index !== null && index > cursor) {
      if (index === cursor + 1 && cursorIsLast) {
        out += gapAfter(cursor);
      } else {
        const hidden = hiddenBetween(cursor, index);
        if (out.length > 0) out += "\n\n";
        if (hidden.length > 0) out += `${hidden}\n\n`;
      }
      cursor = index;
      cursorIsLast = true;
    } else {
      if (out.length > 0) out += "\n\n";
      cursorIsLast = false;
    }
    out += text;
  }

  if (cursor === blocks.length - 1 && cursorIsLast) {
    out += gapAfter(cursor);
  } else {
    const hidden = hiddenBetween(cursor, blocks.length);
    if (hidden.length > 0) out += `${out.length > 0 ? "\n\n" : ""}${hidden}`;
    if (out.length > 0) out += "\n";
  }
  return out;
}
