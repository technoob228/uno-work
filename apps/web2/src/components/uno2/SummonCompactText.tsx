/**
 * Compact reply text for the Quick Bar: small, readable typography (13.5 px,
 * line-height 1.45) with just enough Markdown — paragraphs, lists, bold,
 * italic, inline code, links and short code blocks. Links are strict: they
 * stop at quotes, braces and brackets, so a stray JSON fragment can never be
 * swallowed into a link (15.12: `"url":"https://mail.google.com","reaso…` was).
 *
 * @module components/uno2/SummonCompactText
 */
import { Fragment, type ReactNode } from "react";

import { withContentKeys } from "./BotMessageContent";
import { openExternal } from "./usePanelOpener";

type Inline =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "bold" | "italic"; readonly text: string }
  | { readonly kind: "code"; readonly text: string }
  | { readonly kind: "link"; readonly label: string; readonly href: string };

type Block =
  | { readonly kind: "p"; readonly text: string }
  | { readonly kind: "ul" | "ol"; readonly items: readonly string[] }
  | { readonly kind: "code"; readonly text: string };

/** A bare URL: no quotes, braces, brackets, angle brackets or backticks inside. */
const BARE_URL = /https?:\/\/[^\s"'`<>{}[\]()]+/;
const INLINE_RE = new RegExp(
  [
    String.raw`\[([^\]\n]{1,200})\]\((https?:\/\/[^\s"'<>{}()]+)\)`,
    String.raw`\*\*([^*\n]+)\*\*`,
    String.raw`__([^_\n]+)__`,
    String.raw`(?<![\w*])\*([^*\n]+)\*(?![\w*])`,
    String.raw`\x60([^\x60\n]+)\x60`,
    `(${BARE_URL.source})`,
  ].join("|"),
  "g",
);

export function parseCompactInline(text: string): Inline[] {
  const out: Inline[] = [];
  let last = 0;
  for (const m of text.matchAll(INLINE_RE)) {
    const index = m.index ?? 0;
    if (index > last) out.push({ kind: "text", text: text.slice(last, index) });
    if (m[1] !== undefined && m[2] !== undefined)
      out.push({ kind: "link", label: m[1], href: m[2] });
    else if (m[3] !== undefined) out.push({ kind: "bold", text: m[3] });
    else if (m[4] !== undefined) out.push({ kind: "bold", text: m[4] });
    else if (m[5] !== undefined) out.push({ kind: "italic", text: m[5] });
    else if (m[6] !== undefined) out.push({ kind: "code", text: m[6] });
    else if (m[7] !== undefined) {
      // Trailing punctuation belongs to the sentence, not the link.
      const url = m[7].replace(/[.,;:!?…]+$/, "");
      out.push({ kind: "link", label: url.replace(/^https?:\/\/(www\.)?/, ""), href: url });
      const rest = m[7].slice(url.length);
      if (rest) out.push({ kind: "text", text: rest });
    }
    last = index + m[0].length;
  }
  if (last < text.length) out.push({ kind: "text", text: text.slice(last) });
  return out;
}

/** One line of a reply as plain words (for the "Last:" chip): no `**`, backticks or link syntax. */
export function plainCompactLine(line: string): string {
  const bare = line.replace(/^\s*(?:#{1,6}\s+|[-*•]\s+|\d+[.)]\s+|>\s*)/, "");
  return parseCompactInline(bare)
    .map((part) => (part.kind === "link" ? part.label : part.text))
    .join("")
    .trim();
}

export function parseCompactBlocks(text: string): Block[] {
  const blocks: Block[] = [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  let para: string[] = [];
  const flushPara = () => {
    const joined = para.join(" ").trim();
    if (joined) blocks.push({ kind: "p", text: joined });
    para = [];
  };
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!;
    if (line.trim().startsWith("```")) {
      flushPara();
      const code: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i]!.trim().startsWith("```")) {
        code.push(lines[i]!);
        i += 1;
      }
      blocks.push({ kind: "code", text: code.join("\n") });
      continue;
    }
    const bullet = /^\s*[-*•]\s+(.*)$/.exec(line);
    const numbered = /^\s*\d+[.)]\s+(.*)$/.exec(line);
    if (bullet || numbered) {
      flushPara();
      const kind = bullet ? "ul" : "ol";
      const item = (bullet ?? numbered)![1]!;
      const prev = blocks.at(-1);
      if (prev && prev.kind === kind) {
        blocks[blocks.length - 1] = { kind, items: [...prev.items, item] };
      } else {
        blocks.push({ kind, items: [item] });
      }
      continue;
    }
    if (!line.trim()) {
      flushPara();
      continue;
    }
    para.push(line.replace(/^#{1,6}\s+/, ""));
  }
  flushPara();
  return blocks;
}

function renderInline(text: string): ReactNode {
  return withContentKeys(parseCompactInline(text), (n) => JSON.stringify(n)).map(
    ({ key, item }) => {
      switch (item.kind) {
        case "text":
          return <Fragment key={key}>{item.text}</Fragment>;
        case "bold":
          return (
            <strong key={key} className="font-semibold">
              {item.text}
            </strong>
          );
        case "italic":
          return <em key={key}>{item.text}</em>;
        case "code":
          return (
            <code key={key} className="rounded bg-muted px-1 py-px font-mono text-[0.92em]">
              {item.text}
            </code>
          );
        case "link":
          return (
            <a
              key={key}
              href={item.href}
              onClick={(event) => {
                event.preventDefault();
                openExternal(item.href);
              }}
              className="font-medium text-primary underline decoration-primary/30 underline-offset-2 hover:decoration-primary"
            >
              {item.label}
            </a>
          );
      }
    },
  );
}

export function SummonCompactText(props: { readonly text: string; readonly className?: string }) {
  const blocks = parseCompactBlocks(props.text);
  return (
    <div className={props.className} data-testid="summon-compact-text">
      {withContentKeys(blocks, (b) => JSON.stringify(b)).map(({ key, item: block }) => {
        if (block.kind === "p") {
          return (
            <p key={key} className="mb-1.5 [overflow-wrap:anywhere] last:mb-0">
              {renderInline(block.text)}
            </p>
          );
        }
        if (block.kind === "code") {
          return (
            <pre
              key={key}
              className="mb-1.5 overflow-x-auto rounded-lg bg-muted px-2 py-1.5 font-mono text-[0.75rem] leading-snug last:mb-0"
            >
              {block.text}
            </pre>
          );
        }
        const List = block.kind === "ul" ? "ul" : "ol";
        return (
          <List
            key={key}
            className={`mb-1.5 flex flex-col gap-0.5 ps-4 last:mb-0 ${block.kind === "ul" ? "list-disc" : "list-decimal"} marker:text-muted-foreground`}
          >
            {withContentKeys(block.items, (t) => t).map(({ key: itemKey, item }) => (
              <li key={itemKey} className="[overflow-wrap:anywhere]">
                {renderInline(item)}
              </li>
            ))}
          </List>
        );
      })}
    </div>
  );
}
