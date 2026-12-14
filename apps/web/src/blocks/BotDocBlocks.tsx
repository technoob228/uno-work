/**
 * A bot's cloud doc pinned as a block (`bot-doc`), in the sidebar or on Home:
 *
 * - an HTML doc is a live mini-widget — its page in the sandboxed frame;
 * - a Markdown / CSV / code doc is a one-line shortcut (S) or a calm card with
 *   an excerpt (M, L).
 *
 * A click opens the doc beside its bot (`/bots/$botId?doc=…` — the right
 * panel opens it). Monochrome, full borders only.
 *
 * @module blocks/BotDocBlocks
 */
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { useNavigate } from "@tanstack/react-router";
import { PanelRightIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../lib/utils";
import { HtmlRenderDocument } from "../components/chat/HtmlRenderDocument";
import { BotDocKindIcon } from "../components/uno2/BotDynamicBlocks";
import type { BotDoc, BotDocKind, WorkspaceBlock, WorkspaceBlockSize } from "../uno2/types";
import { useBotDoc, useFluidBots } from "../uno2/useUno2Data";
import { botDocRefOf, sidebarWidgetHeight } from "../uno2/workspaceUiModel";
import { SIDEBAR_ROW_CLASS, sidebarRowStateClass } from "./sidebarRow";

/** Plain words for a card: markdown marks and extra spaces out, the first lines of a table or code. */
export function botDocExcerpt(content: string, kind: BotDocKind, maxChars = 600): string {
  if (kind === "csv" || kind === "code") {
    return content.split("\n").slice(0, 8).join("\n").slice(0, maxChars).trimEnd();
  }
  return content
    .replaceAll(/```[\s\S]*?```/g, " ")
    .replaceAll(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replaceAll(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replaceAll(/^[\t ]*(?:#{1,6}|>|[-*+]|\d+\.)[\t ]+/gm, "")
    .replaceAll(/[*_`~]+/g, "")
    .replaceAll(/\s+/g, " ")
    .trim()
    .slice(0, maxChars);
}

/** Opens a bot's doc in the right panel beside the bot. */
export function useOpenBotDoc(): (botId: string, docId: string) => void {
  const navigate = useNavigate();
  return (botId, docId) =>
    void navigate({ to: "/bots/$botId", params: { botId }, search: { doc: docId } });
}

interface ResolvedBotDoc {
  readonly botId: string | null;
  readonly docId: string;
  readonly botName: string | null;
  readonly doc: BotDoc | undefined;
  readonly title: string;
  readonly kind: BotDocKind | undefined;
}

function useResolvedBotDoc(block: WorkspaceBlock): ResolvedBotDoc | null {
  const ref = botDocRefOf(block);
  const { bots } = useFluidBots();
  const docQuery = useBotDoc(ref?.botId ?? null, ref?.docId ?? null);
  if (!ref) return null;
  const doc = docQuery.data;
  return {
    botId: ref.botId,
    docId: ref.docId,
    botName: ref.botId ? (bots.find((bot) => bot.id === ref.botId)?.name ?? null) : null,
    doc,
    title: doc?.title ?? block.label ?? "Doc",
    kind: doc?.kind,
  };
}

function OpenDocButton(props: { readonly title: string; readonly onOpen: () => void }) {
  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        props.onOpen();
      }}
      aria-label={`Open ${props.title}`}
      title="Open beside the bot"
      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
    >
      <PanelRightIcon className="size-3.5" />
    </button>
  );
}

function DocExcerptCard(props: {
  readonly resolved: ResolvedBotDoc;
  readonly size: WorkspaceBlockSize;
  readonly onOpen: () => void;
  readonly className?: string;
}) {
  const { resolved } = props;
  const excerpt = resolved.doc ? botDocExcerpt(resolved.doc.content, resolved.doc.kind) : "";
  const mono = resolved.kind === "csv" || resolved.kind === "code";
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={props.onOpen}
      onKeyDown={(event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          props.onOpen();
        }
      }}
      className={cn(
        "block w-full cursor-pointer rounded-lg border border-border bg-card px-2.5 py-2 text-left transition-colors hover:bg-accent/40",
        props.className,
      )}
    >
      <div className="flex min-w-0 items-center gap-2">
        <BotDocKindIcon
          kind={resolved.kind ?? "markdown"}
          className="size-3.5 shrink-0 text-muted-foreground"
        />
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium text-foreground">
          {resolved.title}
        </span>
        {resolved.botName ? (
          <span className="shrink-0 text-[11px] text-muted-foreground">{resolved.botName}</span>
        ) : null}
      </div>
      {excerpt ? (
        <p
          className={cn(
            "mt-1 text-xs leading-snug text-muted-foreground [overflow-wrap:anywhere]",
            props.size === "l" ? "line-clamp-6" : "line-clamp-2",
            mono && "font-mono text-[11px] whitespace-pre-wrap",
          )}
        >
          {excerpt}
        </p>
      ) : resolved.doc === undefined ? (
        <p className="mt-1 h-4 w-2/3 animate-pulse rounded bg-muted" aria-hidden />
      ) : null}
    </div>
  );
}

function prepareDocHtml(rawHtml: string): string {
  const html = rawHtml.trim();
  if (!html) return rawHtml;
  if (html.includes('<style id="t3-theme">')) return html;
  return injectHtmlRenderBootstrap(html);
}

function HtmlDocCard(props: {
  readonly resolved: ResolvedBotDoc;
  readonly html: string;
  readonly height: number;
  readonly onOpen: () => void;
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="flex h-8 items-center gap-2 border-b border-border ps-2.5 pe-1">
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
          {props.resolved.title}
        </span>
        <OpenDocButton title={props.resolved.title} onOpen={props.onOpen} />
      </div>
      <div style={{ height: props.height }}>
        <HtmlRenderDocument
          html={prepareDocHtml(props.html)}
          title={props.resolved.title}
          className="block size-full"
        />
      </div>
    </div>
  );
}

/** A pinned doc in the sidebar: an HTML mini-widget, a shortcut row (S) or a card (M, L). */
export function BotDocSidebarBlock(props: { readonly block: WorkspaceBlock }) {
  const { block } = props;
  const resolved = useResolvedBotDoc(block);
  const openDoc = useOpenBotDoc();
  if (!resolved) return null;
  const open = () => {
    if (resolved.botId) openDoc(resolved.botId, resolved.docId);
  };
  const size = block.size ?? "s";
  const testId = `block-bot-doc-${resolved.docId}`;

  if (resolved.doc?.kind === "html") {
    return (
      <section className="px-0.5" data-testid={testId} aria-label={resolved.title}>
        <HtmlDocCard
          resolved={resolved}
          html={resolved.doc.content}
          height={sidebarWidgetHeight(block.size)}
          onOpen={open}
        />
      </section>
    );
  }
  if (size === "s") {
    return (
      <section data-testid={testId} aria-label={resolved.title}>
        <button
          type="button"
          onClick={open}
          className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false))}
        >
          <BotDocKindIcon
            kind={resolved.kind ?? "markdown"}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate">{resolved.title}</span>
          {resolved.botName ? (
            <span className="shrink-0 text-[11px] text-muted-foreground">{resolved.botName}</span>
          ) : null}
        </button>
      </section>
    );
  }
  return (
    <section className="px-0.5" data-testid={testId} aria-label={resolved.title}>
      <DocExcerptCard resolved={resolved} size={size} onOpen={open} />
    </section>
  );
}

/** A pinned doc on Home (inside a widget frame): the live page, or an excerpt. */
export function HomeBotDocWidget(props: { readonly block: WorkspaceBlock }) {
  const resolved = useResolvedBotDoc(props.block);
  const openDoc = useOpenBotDoc();
  const defaultHeight =
    props.block.size === "l" ? 420 : props.block.size === "s" ? 240 : 320;
  const [measuredHeight, setMeasuredHeight] = useState<number | null>(null);
  if (!resolved) return null;
  const open = () => {
    if (resolved.botId) openDoc(resolved.botId, resolved.docId);
  };
  if (resolved.doc?.kind === "html") {
    const height =
      measuredHeight !== null
        ? Math.round(Math.min(440, Math.max(180, measuredHeight)))
        : defaultHeight;
    return (
      <div
        className="overflow-hidden rounded-lg transition-[height] duration-150"
        style={{ height }}
        data-testid={`home-bot-doc-${resolved.docId}`}
      >
        <HtmlRenderDocument
          html={prepareDocHtml(resolved.doc.content)}
          title={resolved.title}
          className="block size-full"
          onContentHeight={(next) => setMeasuredHeight(next)}
        />
      </div>
    );
  }
  return (
    <div data-testid={`home-bot-doc-${resolved.docId}`}>
      <DocExcerptCard
        resolved={resolved}
        size={props.block.size === "l" ? "l" : "m"}
        onOpen={open}
        className="border-0 bg-transparent p-0 hover:bg-transparent"
      />
    </div>
  );
}

/** "Open" beside a pinned doc's title on Home. */
export function HomeBotDocOpen(props: { readonly block: WorkspaceBlock }) {
  const ref = botDocRefOf(props.block);
  const openDoc = useOpenBotDoc();
  const botId = ref?.botId;
  if (!ref || !botId) return null;
  return (
    <button
      type="button"
      onClick={() => openDoc(botId, ref.docId)}
      className="flex items-center gap-1 hover:text-foreground"
      data-testid={`home-bot-doc-open-${ref.docId}`}
    >
      Open
      <PanelRightIcon className="size-3" />
    </button>
  );
}
