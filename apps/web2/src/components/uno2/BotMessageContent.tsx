/**
 * Bot message text rendered via Uno Work v1's battle-tested `ChatMarkdown`
 * (`react-markdown` + `remark-gfm`, Shiki LRU cache, Mermaid diagrams, safe
 * `data:image` and authenticated `/v1/artifacts/` images with click-to-zoom).
 * Links to Uno apps and sites get a quiet `Open in panel` button.
 *
 * Also exports `BotMarkdownTable` (for structured report card tables),
 * `BotImagePreview`, and `withContentKeys` (stable React keys for LLM data).
 *
 * @module components/uno2/BotMessageContent
 */
import { PanelRightIcon } from "lucide-react";
import { Fragment, memo, type ReactNode, useCallback, useContext } from "react";

import { cn } from "../../lib/utils";
import {
  type BotInline,
  type BotTableAlignment,
  panelTargetForLink,
  parseBotInline,
} from "../../uno2/botMarkdown";
import ChatMarkdown from "../ChatMarkdown";
import { BotImagePreview, BotInlineArtifactImage } from "./BotArtifactImage";
import { BotProjectsContext } from "./botProjectsContext";
import { PersonalText } from "./PersonalText";
import { usePanelOpener } from "./usePanelOpener";

export { BotImagePreview };

/**
 * Stable React keys from content (parsed Markdown / LLM items without ids):
 * the first 80 characters of what an item says, with `#n` added for repeats.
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

function renderInlineForTable(nodes: readonly BotInline[]): ReactNode {
  return withContentKeys(nodes, (node) => JSON.stringify(node)).map(({ key, item: node }) => {
    switch (node.kind) {
      case "text":
        return <Fragment key={key}>{node.text}</Fragment>;
      case "bold":
        return (
          <strong key={key} className="font-semibold text-foreground">
            {renderInlineForTable(node.children)}
          </strong>
        );
      case "italic":
        return <em key={key}>{renderInlineForTable(node.children)}</em>;
      case "code":
        return (
          <code
            key={key}
            className="rounded-md bg-muted px-1.5 py-0.5 font-mono text-[0.86em] text-foreground"
          >
            {node.text}
          </code>
        );
      case "link": {
        const external = !node.href.startsWith("/");
        return (
          <a
            key={key}
            href={node.href}
            {...(external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
            className="font-medium text-foreground underline decoration-foreground/25 underline-offset-[3px] transition-colors hover:decoration-foreground/60"
          >
            {node.label}
          </a>
        );
      }
      case "image":
        return <BotInlineArtifactImage key={key} src={node.src} alt={node.alt} />;
    }
  });
}

export function TableCellText(props: { readonly text: string }) {
  const lines = props.text.split("\n");
  return (
    <>
      {withContentKeys(lines, (line) => line).map(({ key, item: line, first }) => (
        <Fragment key={key}>
          {first ? null : <br />}
          {renderInlineForTable(parseBotInline(line))}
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
  readonly personal?: boolean | undefined;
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
        <thead className="bg-muted">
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
                {props.personal ? (
                  <PersonalText text={item} className="text-[0.84375rem] font-medium leading-6" />
                ) : (
                  <TableCellText text={item} />
                )}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border border-t border-border">
          {rows.map(({ key, item: row }) => (
            <tr key={key}>
              {headers.map(({ key: columnKey }, column) => (
                <td key={columnKey} className={cn("px-3 py-2 align-top", align(column))}>
                  {props.personal ? (
                    <PersonalText text={row[column] ?? ""} className="text-[0.84375rem] leading-6" />
                  ) : (
                    <TableCellText text={row[column] ?? ""} />
                  )}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export const BotMessageContent = memo(function BotMessageContent(props: {
  readonly text: string;
  readonly className?: string;
}) {
  const openInPanel = usePanelOpener();
  const botProjects = useContext(BotProjectsContext);

  const renderImage = useCallback(
    ({ src, alt }: { readonly src: string; readonly alt: string }) => (
      <BotInlineArtifactImage src={src} alt={alt} />
    ),
    [],
  );

  const renderLinkExtra = useCallback(
    (href: string) => {
      const target = panelTargetForLink(href);
      if (!target) return null;
      return (
        <button
          type="button"
          onClick={() => openInPanel(target)}
          data-testid="bot-open-in-panel"
          className="ms-1.5 inline-flex cursor-pointer items-center gap-1 rounded-md px-1 align-baseline text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground [&_svg]:size-3"
        >
          <PanelRightIcon />
          Open in panel
        </button>
      );
    },
    [openInPanel],
  );

  return (
    <ChatMarkdown
      text={props.text}
      cwd={undefined}
      allowRelativeArtifactImages
      renderImage={renderImage}
      renderLinkExtra={renderLinkExtra}
      cloudProjects={botProjects}
      tableTestId="bot-markdown-table"
      className={cn(
        "text-[15px] leading-7 text-foreground [&_h1]:text-[17px] [&_h1]:font-semibold [&_h1]:tracking-[-0.01em] [&_h2]:text-[15.5px] [&_h2]:font-semibold [&_h3]:text-[15px] [&_h3]:font-medium",
        props.className,
      )}
    />
  );
});
