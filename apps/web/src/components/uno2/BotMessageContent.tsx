/**
 * Bot message text rendered from safe Markdown (`uno2/botMarkdown`) as plain
 * React elements: headings, paragraphs, lists, quotes, GFM tables, inline
 * code, clickable images, fenced code (Shiki-highlighted, or a Mermaid
 * diagram) with a quiet Copy, and links. Links to Uno apps and sites get a
 * quiet `Open in panel` action that opens them in Uno Work's right panel.
 *
 * @module components/uno2/BotMessageContent
 */
import { PanelRightIcon } from "lucide-react";
import { Fragment, memo, type ReactNode, useMemo, useState } from "react";
import { createPortal } from "react-dom";

import { cn } from "../../lib/utils";
import {
  type BotInline,
  type BotMarkdownBlock,
  type BotTableAlignment,
  panelTargetForLink,
  parseBotInline,
  parseBotMarkdown,
} from "../../uno2/botMarkdown";
import { ExpandedImageDialog } from "../chat/ExpandedImageDialog";
import type { ExpandedImagePreview } from "../chat/ExpandedImagePreview";
import { BotCodeBlock } from "./BotCodeBlock";
import { usePanelOpener } from "./usePanelOpener";

/** A picture full screen, over everything (portal to `<body>`; nothing on the server). */
export function BotImagePreview(props: {
  readonly preview: ExpandedImagePreview | null;
  readonly onClose: () => void;
}) {
  if (props.preview === null || typeof document === "undefined") return null;
  return createPortal(
    <ExpandedImageDialog preview={props.preview} onClose={props.onClose} />,
    document.body,
  );
}

function InlineImage(props: { readonly src: string; readonly alt: string }) {
  const [preview, setPreview] = useState<ExpandedImagePreview | null>(null);
  return (
    <>
      <button
        type="button"
        onClick={() => setPreview({ images: [{ src: props.src, name: props.alt }], index: 0 })}
        aria-label={props.alt ? `Open image: ${props.alt}` : "Open image"}
        data-testid="bot-inline-image"
        className="my-1 inline-block max-w-full cursor-zoom-in overflow-hidden rounded-xl border border-border bg-muted/20 align-top"
      >
        <img
          src={props.src}
          alt={props.alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="block max-h-80 max-w-full object-contain"
        />
      </button>
      <BotImagePreview preview={preview} onClose={() => setPreview(null)} />
    </>
  );
}

function InlineLink(props: { readonly href: string; readonly label: string }) {
  const openInPanel = usePanelOpener();
  const target = panelTargetForLink(props.href);
  const external = !props.href.startsWith("/");
  return (
    <span className="whitespace-normal">
      <a
        href={props.href}
        {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
        className="font-medium text-foreground underline decoration-foreground/25 underline-offset-[3px] transition-colors hover:decoration-foreground/60"
      >
        {props.label}
      </a>
      {target ? (
        <button
          type="button"
          onClick={() => openInPanel(target)}
          data-testid="bot-open-in-panel"
          className="ms-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md px-1 align-baseline text-xs font-medium text-muted-foreground transition-colors hover:bg-muted/60 hover:text-foreground [&_svg]:size-3"
        >
          <PanelRightIcon />
          Open in panel
        </button>
      ) : null}
    </span>
  );
}

/**
 * Stable React keys from content (parsed Markdown has no ids): the first
 * 80 characters of what an item says, with `#n` added for repeats.
 */
export function withContentKeys<T>(
  items: readonly T[],
  describe: (item: T) => string,
): { readonly key: string; readonly item: T; readonly first: boolean }[] {
  const seen = new Map<string, number>();
  return items.map((item, position) => {
    const base = describe(item).slice(0, 80);
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    return { key: count === 0 ? base : `${base}#${count}`, item, first: position === 0 };
  });
}

const describeNode = (node: BotInline | BotMarkdownBlock): string => JSON.stringify(node);

function renderInline(nodes: readonly BotInline[]): ReactNode {
  return withContentKeys(nodes, describeNode).map(({ key, item: node }) => {
    switch (node.kind) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "bold":
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderInline(node.children)}
          </strong>
        );
      case "italic":
        return <em key={key}>{renderInline(node.children)}</em>;
      case "code":
        return (
          <code
            key={key}
            className="rounded-md bg-muted/70 px-1.5 py-0.5 font-mono text-[0.86em] text-foreground"
          >
            {node.text}
          </code>
        );
      case "link":
        return <InlineLink key={key} href={node.href} label={node.label} />;
      case "image":
        return <InlineImage key={key} src={node.src} alt={node.alt} />;
    }
  });
}

/** Text with soft line breaks kept (`\n` inside a paragraph). */
function InlineText(props: { readonly text: string }) {
  const lines = props.text.split("\n");
  return (
    <>
      {withContentKeys(lines, (line) => line).map(({ key, item: line, first }) => (
        <Fragment key={key}>
          {first ? null : <br />}
          {renderInline(parseBotInline(line))}
        </Fragment>
      ))}
    </>
  );
}

const ALIGN_CLASS: Readonly<Record<BotTableAlignment, string>> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

/** A quiet monochrome table: hairline rows, a soft header, scrolls sideways when wide. */
export function BotMarkdownTable(props: {
  readonly headers: readonly string[];
  readonly rows: readonly (readonly string[])[];
  readonly alignments?: readonly BotTableAlignment[];
  readonly className?: string;
}) {
  const align = (column: number) => ALIGN_CLASS[props.alignments?.[column] ?? "left"];
  const headers = withContentKeys(props.headers, (header) => header);
  const rows = withContentKeys(props.rows, (row) => row.join("|"));
  return (
    <div
      className={cn("overflow-x-auto rounded-xl border border-border", props.className)}
      data-testid="bot-markdown-table"
    >
      <table className="w-full border-collapse text-[13.5px] leading-6">
        <thead className="bg-muted/40">
          <tr>
            {headers.map(({ key, item }, column) => (
              <th
                key={key}
                scope="col"
                className={cn(
                  "whitespace-nowrap px-3 py-2 font-medium text-foreground",
                  align(column),
                )}
              >
                <InlineText text={item} />
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border border-t border-border">
          {rows.map(({ key, item: row }) => (
            <tr key={key}>
              {headers.map(({ key: columnKey }, column) => (
                <td key={columnKey} className={cn("px-3 py-2 align-top", align(column))}>
                  <InlineText text={row[column] ?? ""} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Block(props: { readonly block: BotMarkdownBlock }) {
  const { block } = props;
  switch (block.kind) {
    case "heading": {
      const className =
        block.level === 1
          ? "text-[17px] font-semibold tracking-[-0.01em]"
          : block.level === 2
            ? "text-[15.5px] font-semibold"
            : "text-[15px] font-medium";
      return (
        <p role="heading" aria-level={block.level + 1} className={`${className} text-foreground`}>
          <InlineText text={block.text} />
        </p>
      );
    }
    case "paragraph":
      return (
        <p>
          <InlineText text={block.text} />
        </p>
      );
    case "code":
      return <BotCodeBlock code={block.code} lang={block.lang} />;
    case "list": {
      const items = withContentKeys(block.items, (item) => item).map(({ key, item }) => (
        <li key={key} className="ps-1">
          <InlineText text={item} />
        </li>
      ));
      return block.ordered ? (
        <ol
          start={block.start}
          className="list-decimal space-y-1 ps-6 marker:text-muted-foreground"
        >
          {items}
        </ol>
      ) : (
        <ul className="list-disc space-y-1 ps-6 marker:text-muted-foreground/70">{items}</ul>
      );
    }
    case "quote":
      return (
        <blockquote className="border-s border-border ps-4 text-muted-foreground">
          <InlineText text={block.text} />
        </blockquote>
      );
    case "rule":
      return <hr className="border-border" />;
    case "table":
      return (
        <BotMarkdownTable headers={block.headers} rows={block.rows} alignments={block.alignments} />
      );
  }
}

export const BotMessageContent = memo(function BotMessageContent(props: { readonly text: string }) {
  const blocks = useMemo(() => parseBotMarkdown(props.text), [props.text]);
  const keyed = useMemo(() => withContentKeys(blocks, describeNode), [blocks]);
  return (
    <div className="flex flex-col gap-3 text-[15px] leading-7 text-foreground [overflow-wrap:anywhere]">
      {keyed.map(({ key, item: block }) => (
        <Block key={key} block={block} />
      ))}
    </div>
  );
});
