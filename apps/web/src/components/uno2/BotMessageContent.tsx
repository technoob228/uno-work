/**
 * Bot message text rendered from safe Markdown (`uno2/botMarkdown`) as plain
 * React elements: headings, paragraphs, lists, quotes, inline code, fenced
 * code with a quiet Copy, and links. Links to Uno apps and sites get a quiet
 * `Open in panel` action that opens them in Uno Work's right panel.
 *
 * @module components/uno2/BotMessageContent
 */
import { CheckIcon, CopyIcon, PanelRightIcon } from "lucide-react";
import { Fragment, memo, type ReactNode, useMemo, useState } from "react";

import {
  type BotBlock,
  type BotInline,
  panelTargetForLink,
  parseBotInline,
  parseBotMarkdown,
} from "../../uno2/botMarkdown";
import { usePanelOpener } from "./usePanelOpener";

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

const describeNode = (node: BotInline | BotBlock): string => JSON.stringify(node);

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

function CodeBlock(props: { readonly code: string; readonly lang: string }) {
  const [copied, setCopied] = useState(false);
  const copy = () => {
    void navigator.clipboard?.writeText(props.code).then(() => {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1_400);
    });
  };
  return (
    <div className="group/code relative overflow-hidden rounded-xl border border-border bg-muted/40">
      <div className="flex h-8 items-center justify-between px-3 text-[11px] text-muted-foreground">
        <span className="font-mono">{props.lang || "text"}</span>
        <button
          type="button"
          onClick={copy}
          aria-label="Copy code"
          className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 font-medium opacity-70 transition hover:bg-background hover:text-foreground hover:opacity-100 [&_svg]:size-3"
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre className="overflow-x-auto px-4 pb-3.5 font-mono text-[12.5px] leading-relaxed text-foreground">
        <code>{props.code}</code>
      </pre>
    </div>
  );
}

function Block(props: { readonly block: BotBlock }) {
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
      return <CodeBlock code={block.code} lang={block.lang} />;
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
