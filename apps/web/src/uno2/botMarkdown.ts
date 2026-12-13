/**
 * A small, safe Markdown reader for bot messages: blocks (headings,
 * paragraphs, fenced code, lists, quotes, rules, GFM tables) and inline spans
 * (bold, italic, inline code, links, bare URLs, images). Produces plain data rendered by
 * React — never HTML strings, never `dangerouslySetInnerHTML`.
 *
 * Also decides which links are Uno apps or sites that can open in the right
 * panel instead of a new browser tab.
 *
 * @module uno2/botMarkdown
 */

export type BotInline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold"; readonly children: readonly BotInline[] }
  | { readonly kind: "italic"; readonly children: readonly BotInline[] }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly href: string; readonly label: string }
  | { readonly kind: "image"; readonly src: string; readonly alt: string };

export type BotTableAlignment = "left" | "center" | "right";

export type BotMarkdownBlock =
  | { readonly kind: "heading"; readonly level: 1 | 2 | 3; readonly text: string }
  | { readonly kind: "paragraph"; readonly text: string }
  | { readonly kind: "code"; readonly lang: string; readonly code: string }
  | {
      readonly kind: "list";
      readonly ordered: boolean;
      readonly start: number;
      readonly items: readonly string[];
    }
  | { readonly kind: "quote"; readonly text: string }
  | { readonly kind: "rule" }
  | {
      readonly kind: "table";
      readonly headers: readonly string[];
      readonly alignments: readonly BotTableAlignment[];
      readonly rows: readonly (readonly string[])[];
    };

const FENCE = /^\s*(```|~~~)\s*([\w+#.-]*)\s*$/;
const HEADING = /^(#{1,6})\s+(.+?)\s*#*\s*$/;
const BULLET = /^\s*[-*•+]\s+(.*)$/;
const ORDERED = /^\s*(\d{1,4})[.)]\s+(.*)$/;
const QUOTE_LINE = /^\s*>\s?(.*)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const TABLE_SEPARATOR = /^\s*\|?\s*:?-{1,}:?\s*(?:\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** The cells of a `| a | b |` row; `\|` stays a pipe inside a cell. */
export function splitTableRow(line: string): string[] {
  let row = line.trim();
  if (row.startsWith("|")) row = row.slice(1);
  if (row.endsWith("|") && !row.endsWith("\\|")) row = row.slice(0, -1);
  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < row.length; i += 1) {
    const ch = row[i]!;
    if (ch === "\\" && row[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

function tableAlignment(cell: string): BotTableAlignment {
  const left = cell.startsWith(":");
  const right = cell.endsWith(":");
  return left && right ? "center" : right ? "right" : "left";
}

/** A header row followed by a `| --- | :---: |` separator with as many cells. */
function isTableStart(line: string, next: string | undefined): boolean {
  if (next === undefined || !line.includes("|") || !TABLE_SEPARATOR.test(next)) return false;
  if (!next.includes("|") && !line.trim().startsWith("|")) return false;
  return splitTableRow(line).length === splitTableRow(next).length;
}

/** Splits message text into blocks. Unclosed code fences run to the end. */
export function parseBotMarkdown(source: string): readonly BotMarkdownBlock[] {
  const lines = source.replaceAll("\r\n", "\n").split("\n");
  const blocks: BotMarkdownBlock[] = [];
  let paragraph: string[] = [];

  const flushParagraph = () => {
    const text = paragraph.join("\n").trim();
    if (text) blocks.push({ kind: "paragraph", text });
    paragraph = [];
  };

  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;

    const fence = FENCE.exec(line);
    if (fence) {
      flushParagraph();
      const marker = fence[1]!;
      const code: string[] = [];
      i += 1;
      while (i < lines.length && lines[i]!.trim() !== marker) {
        code.push(lines[i]!);
        i += 1;
      }
      i += 1; // closing fence (or end)
      blocks.push({ kind: "code", lang: fence[2] ?? "", code: code.join("\n") });
      continue;
    }

    if (!line.trim()) {
      flushParagraph();
      i += 1;
      continue;
    }

    if (isTableStart(line, lines[i + 1])) {
      flushParagraph();
      const headers = splitTableRow(line);
      const alignments = splitTableRow(lines[i + 1]!).map(tableAlignment);
      const rows: string[][] = [];
      i += 2;
      while (i < lines.length && lines[i]!.trim() && lines[i]!.includes("|")) {
        const cells = splitTableRow(lines[i]!);
        rows.push(headers.map((_, column) => cells[column] ?? ""));
        i += 1;
      }
      blocks.push({ kind: "table", headers, alignments, rows });
      continue;
    }

    const heading = HEADING.exec(line);
    if (heading) {
      flushParagraph();
      const level = Math.min(3, heading[1]!.length) as 1 | 2 | 3;
      blocks.push({ kind: "heading", level, text: heading[2]!.trim() });
      i += 1;
      continue;
    }

    if (RULE.test(line)) {
      flushParagraph();
      blocks.push({ kind: "rule" });
      i += 1;
      continue;
    }

    if (QUOTE_LINE.test(line)) {
      flushParagraph();
      const quoted: string[] = [];
      while (i < lines.length && QUOTE_LINE.test(lines[i]!)) {
        quoted.push(QUOTE_LINE.exec(lines[i]!)![1]!);
        i += 1;
      }
      blocks.push({ kind: "quote", text: quoted.join("\n").trim() });
      continue;
    }

    const bullet = BULLET.exec(line);
    const ordered = ORDERED.exec(line);
    if (bullet || ordered) {
      flushParagraph();
      const isOrdered = !bullet && Boolean(ordered);
      const pattern = isOrdered ? ORDERED : BULLET;
      const items: string[] = [];
      const start = isOrdered ? Number(ordered![1]) : 1;
      while (i < lines.length) {
        const current = lines[i]!;
        const match = pattern.exec(current);
        if (match) {
          items.push((isOrdered ? match[2] : match[1])!.trim());
          i += 1;
          continue;
        }
        // An indented line continues the previous item.
        if (items.length > 0 && /^\s{2,}\S/.test(current)) {
          items[items.length - 1] = `${items.at(-1)} ${current.trim()}`;
          i += 1;
          continue;
        }
        break;
      }
      blocks.push({ kind: "list", ordered: isOrdered, start, items });
      continue;
    }

    paragraph.push(line);
    i += 1;
  }
  flushParagraph();
  return blocks;
}

/** Only web, mail and same-app links are rendered as links; anything else stays text. */
export function safeHref(raw: string): string | null {
  const href = raw.trim();
  if (!href) return null;
  if (href.startsWith("/") && !href.startsWith("//")) return href;
  try {
    const url = new URL(href);
    return url.protocol === "https:" || url.protocol === "http:" || url.protocol === "mailto:"
      ? url.toString()
      : null;
  } catch {
    return null;
  }
}

/** Pictures load only from the web or Work itself: never `data:`, `javascript:` or mail. */
export function safeImageSrc(raw: string): string | null {
  const href = safeHref(raw);
  return href && !href.startsWith("mailto:") ? href : null;
}

const BARE_URL = /https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"»”]/y;

/** Parses inline Markdown. Unmatched markers are kept as plain text. */
export function parseBotInline(source: string): readonly BotInline[] {
  const out: BotInline[] = [];
  let text = "";
  const pushText = () => {
    if (text) out.push({ kind: "text", text });
    text = "";
  };

  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const rest = source.slice(i);

    if (ch === "\\" && i + 1 < source.length && /[\\`*_[\]()#>-]/.test(source[i + 1]!)) {
      text += source[i + 1];
      i += 2;
      continue;
    }

    if (ch === "`") {
      const end = source.indexOf("`", i + 1);
      if (end > i + 1) {
        pushText();
        out.push({ kind: "code", text: source.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    }

    if (rest.startsWith("**") || rest.startsWith("__")) {
      const marker = rest.slice(0, 2);
      const end = source.indexOf(marker, i + 2);
      if (end > i + 2) {
        pushText();
        out.push({ kind: "bold", children: parseBotInline(source.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }

    if ((ch === "*" || ch === "_") && source[i + 1] !== ch && source[i + 1] !== " ") {
      // `_` only at a word start, so snake_case words stay intact.
      const prev = i > 0 ? source[i - 1]! : " ";
      if (ch === "*" || !/\w/.test(prev)) {
        const end = source.indexOf(ch, i + 1);
        const next = end >= 0 ? (source[end + 1] ?? " ") : " ";
        if (end > i + 1 && source[end - 1] !== " " && (ch === "*" || !/\w/.test(next))) {
          pushText();
          out.push({ kind: "italic", children: parseBotInline(source.slice(i + 1, end)) });
          i = end + 1;
          continue;
        }
      }
    }

    if (ch === "!" && source[i + 1] === "[") {
      const close = source.indexOf("]", i + 2);
      if (close > i && source[close + 1] === "(") {
        const paren = source.indexOf(")", close + 2);
        if (paren > close) {
          const alt = source.slice(i + 2, close);
          const src = safeImageSrc(
            source
              .slice(close + 2, paren)
              .trim()
              .split(/\s+/)[0] ?? "",
          );
          pushText();
          // An unsafe address never loads: only its words stay.
          if (src) out.push({ kind: "image", src, alt });
          else if (alt) out.push({ kind: "text", text: alt });
          i = paren + 1;
          continue;
        }
      }
    }

    if (ch === "[") {
      const close = source.indexOf("]", i + 1);
      if (close > i && source[close + 1] === "(") {
        const paren = source.indexOf(")", close + 2);
        if (paren > close) {
          const label = source.slice(i + 1, close);
          const href = safeHref(source.slice(close + 2, paren));
          if (href) {
            pushText();
            out.push({ kind: "link", href, label: label || href });
            i = paren + 1;
            continue;
          }
        }
      }
    }

    if (ch === "h" && (rest.startsWith("http://") || rest.startsWith("https://"))) {
      BARE_URL.lastIndex = i;
      const match = BARE_URL.exec(source);
      const href = match ? safeHref(match[0]) : null;
      if (match && href) {
        pushText();
        out.push({ kind: "link", href, label: match[0] });
        i += match[0].length;
        continue;
      }
    }

    text += ch;
    i += 1;
  }
  pushText();
  return out;
}

/**
 * Whether a link is an Uno app or site that opens in the right panel:
 * `*.uno4.me`, `*.app.uno4.dev`, or Work's own `/app?url=…` route. Returns
 * the address to open there, or null for ordinary links.
 */
export function panelTargetForLink(
  href: string,
  origin: string = typeof window !== "undefined" ? window.location.origin : "http://localhost",
): { readonly url: string; readonly name: string } | null {
  let url: URL;
  try {
    url = new URL(href, origin);
  } catch {
    return null;
  }
  if (href.startsWith("/")) {
    if (url.pathname !== "/app") return null;
    const inner = url.searchParams.get("url");
    if (!inner) return null;
    const target = panelTargetForLink(inner, origin);
    const name = url.searchParams.get("name");
    return target ? { url: target.url, name: name || target.name } : null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  const isUnoApp =
    host.endsWith(".uno4.me") || host === "uno4.me" || host.endsWith(".app.uno4.dev");
  if (!isUnoApp) return null;
  const sub = host.split(".")[0] ?? host;
  const name = sub === "uno4" ? "Uno site" : sub.charAt(0).toUpperCase() + sub.slice(1);
  return { url: url.toString(), name };
}
