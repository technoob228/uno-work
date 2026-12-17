/**
 * Полка «Готовое» (`Deliverables / Make`) right-panel view.
 *
 * Mounted cleanly right alongside `Приёмка · Все боты` inside the right panel
 * (and linkable from Home). Displays finished artifacts across all bots with:
 *   - Calm kind filter chips (`Все / Доки / Сайты / Отчёты / Медиа / Код`)
 *   - Optional `Только новые` filter
 *   - Open / Preview action (opens BotDoc in right panel, URL in preview/app
 *     tab, or jumps directly to the bot conversation)
 *   - Mark-reviewed toggle (`Просмотрено`)
 *
 * Zero colored side stripes; Light & Dark theme ready.
 *
 * @module components/uno2/DeliverablesShelfPanel
 */
import { useNavigate } from "@tanstack/react-router";
import {
  ArrowLeftIcon,
  CheckIcon,
  Code2Icon,
  ExternalLinkIcon,
  FileBarChart2Icon,
  FileTextIcon,
  FilmIcon,
  GlobeIcon,
  MessageSquareIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import {
  DELIVERABLE_KIND_LABELS,
  type DeliverableItem,
  type DeliverableKind,
  filterDeliverables,
} from "../../uno2/proactive/proactiveContract";
import {
  useDeliverablesShelf,
  useMarkDeliverableReviewed,
} from "../../uno2/proactive/useProactive";
import type { BotProfile } from "../../uno2/types";
import { useFluidBots } from "../../uno2/useUno2Data";
import { shortAgo } from "../computer/home/homeModel";
import { makeAppFile, useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { BotMonogram, QuietButton, TextAction } from "./uno2Layout";
import { absoluteUrl, openExternal } from "./usePanelOpener";

const KIND_ORDER: readonly (DeliverableKind | "all")[] = [
  "all",
  "doc",
  "site",
  "report",
  "media",
  "code",
];

function kindIcon(kind: DeliverableKind): ReactNode {
  switch (kind) {
    case "doc":
      return <FileTextIcon className="size-3.5" />;
    case "site":
      return <GlobeIcon className="size-3.5" />;
    case "report":
      return <FileBarChart2Icon className="size-3.5" />;
    case "media":
      return <FilmIcon className="size-3.5" />;
    case "code":
      return <Code2Icon className="size-3.5" />;
  }
}

const NAMED_HTML_ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
};

/** Decode HTML entities (`&amp;`, `&lt;`, `&gt;`, `&quot;`, `&#39;`, `&#x27;`, numeric) in deliverable text. */
export function decodeDeliverableText(raw: string): string {
  if (!raw.includes("&")) return raw;
  return raw.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, ent: string) => {
    if (ent[0] === "#") {
      const code =
        ent[1] === "x" || ent[1] === "X"
          ? Number.parseInt(ent.slice(2), 16)
          : Number.parseInt(ent.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : match;
    }
    return NAMED_HTML_ENTITIES[ent.toLowerCase()] ?? match;
  });
}

export function DeliverableReaderView(props: {
  readonly item: DeliverableItem;
  readonly botName: string;
  readonly monogramBot: { readonly id: string; readonly emoji?: string | null };
  readonly ago: string | null;
  readonly busy: boolean;
  readonly onBack: () => void;
  readonly onOpenBotChat: (botId: string) => void;
  readonly onToggleReviewed: (item: DeliverableItem) => void;
}) {
  const { item } = props;
  const title = decodeDeliverableText(item.title);
  const summary = item.summary ? decodeDeliverableText(item.summary) : "";

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-testid={`deliverable-reader-${item.id}`}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 px-4 py-2.5">
        <TextAction
          onClick={props.onBack}
          data-testid="deliverable-reader-back"
          className="gap-1 text-xs text-muted-foreground hover:text-foreground"
        >
          <ArrowLeftIcon className="size-3.5" />
          <span>Назад к Готовому</span>
        </TextAction>
        <div className="flex items-center gap-2">
          <TextAction
            disabled={props.busy}
            onClick={() => props.onToggleReviewed(item)}
            data-testid={`deliverable-reader-review-${item.id}`}
            className="px-1.5 py-1 text-xs"
          >
            <CheckIcon className="size-3" />
            {item.reviewed ? "Снова новое" : "Просмотрено"}
          </TextAction>
          <QuietButton
            onClick={() => props.onOpenBotChat(item.bot_id)}
            data-testid={`deliverable-reader-chat-${item.id}`}
            className="h-7 px-2.5 text-xs"
          >
            <MessageSquareIcon className="size-3" />
            Открыть чат с {props.botName}
          </QuietButton>
        </div>
      </div>

      <article className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
        <div className="flex items-center gap-2 text-2xs text-muted-foreground">
          <BotMonogram name={props.botName} bot={props.monogramBot} size="sm" />
          <span className="inline-flex items-center gap-1 font-medium text-foreground/80">
            {kindIcon(item.kind)}
            <span>
              {DELIVERABLE_KIND_LABELS[item.kind]} · {props.botName}
            </span>
          </span>
          {item.project ? <span className="opacity-75">· {item.project}</span> : null}
          {props.ago ? <span className="ms-auto tabular-nums">{props.ago}</span> : null}
        </div>

        <h3 className="mt-3 text-base font-semibold leading-snug text-foreground">{title}</h3>

        {summary ? (
          <div
            className="mt-3 whitespace-pre-wrap text-sm leading-relaxed text-foreground/90 [overflow-wrap:anywhere]"
            data-testid="deliverable-reader-body"
          >
            {summary}
          </div>
        ) : (
          <p
            className="mt-3 text-xs leading-relaxed text-muted-foreground"
            data-testid="deliverable-reader-body"
          >
            Подробный текст этого материала находится в переписке с ботом {props.botName}.
          </p>
        )}
      </article>
    </div>
  );
}

/** Pure presentation body of Полка «Готовое» — testable directly without mocks. */
export function DeliverablesShelfViewBody(props: {
  readonly items: readonly DeliverableItem[];
  readonly bots: readonly BotProfile[];
  readonly activeKind: DeliverableKind | "all";
  readonly onlyUnreviewed: boolean;
  readonly isLoading?: boolean;
  readonly markingId?: string | null;
  readonly readingItem?: DeliverableItem | null;
  readonly onCloseReader?: () => void;
  readonly onChangeKind: (kind: DeliverableKind | "all") => void;
  readonly onToggleOnlyUnreviewed: (onlyUnreviewed: boolean) => void;
  readonly onOpenItem: (item: DeliverableItem) => void;
  readonly onOpenBotChat: (botId: string) => void;
  readonly onToggleReviewed: (item: DeliverableItem) => void;
}) {
  const botById = useMemo(() => new Map(props.bots.map((b) => [b.id, b] as const)), [props.bots]);

  const filtered = useMemo(
    () =>
      filterDeliverables(props.items, {
        ...(props.activeKind !== "all" ? { kind: props.activeKind } : {}),
        ...(props.onlyUnreviewed ? { reviewed: false } : {}),
      }),
    [props.activeKind, props.items, props.onlyUnreviewed],
  );

  const nowMs = Date.now();

  if (props.readingItem) {
    const liveItem =
      props.items.find((candidate) => candidate.id === props.readingItem!.id) ?? props.readingItem;
    const botProfile = botById.get(liveItem.bot_id);
    const botName = liveItem.bot_name || botProfile?.name || liveItem.bot_id;
    const monogramBot = botProfile ?? {
      id: liveItem.bot_id,
      emoji: liveItem.bot_emoji ?? null,
    };
    const ts = Date.parse(liveItem.updated_at || liveItem.created_at);
    const ago = Number.isFinite(ts) ? shortAgo(ts, nowMs) : null;
    return (
      <DeliverableReaderView
        item={liveItem}
        botName={botName}
        monogramBot={monogramBot}
        ago={ago}
        busy={props.markingId === liveItem.id}
        onBack={() => props.onCloseReader?.()}
        onOpenBotChat={props.onOpenBotChat}
        onToggleReviewed={props.onToggleReviewed}
      />
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col bg-background"
      data-testid="deliverables-shelf-panel"
    >
      {/* Calm Filter Bar */}
      <div className="flex shrink-0 flex-col gap-2 border-b border-border/60 px-4 py-2.5">
        <div
          className="flex flex-wrap items-center gap-1"
          role="tablist"
          aria-label="Фильтр артефактов"
          data-testid="deliverables-kind-filters"
        >
          {KIND_ORDER.map((kind) => {
            const active = props.activeKind === kind;
            return (
              <button
                key={kind}
                type="button"
                role="tab"
                aria-selected={active}
                data-testid={`deliverables-filter-${kind}`}
                onClick={() => props.onChangeKind(kind)}
                className={cn(
                  "inline-flex h-6 cursor-pointer items-center rounded-full border px-2.5 text-2xs font-medium transition-colors",
                  active
                    ? "border-primary bg-primary/12 text-primary"
                    : "border-border/80 bg-background text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
              >
                {DELIVERABLE_KIND_LABELS[kind]}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
          <span className="tabular-nums" data-testid="deliverables-count-label">
            Показано: {filtered.total}
            {filtered.unreviewed_count > 0 ? ` · новых ${filtered.unreviewed_count}` : ""}
          </span>
          <button
            type="button"
            role="switch"
            aria-checked={props.onlyUnreviewed}
            data-testid="deliverables-only-unreviewed"
            onClick={() => props.onToggleOnlyUnreviewed(!props.onlyUnreviewed)}
            className={cn(
              "cursor-pointer rounded-md px-1.5 py-0.5 text-2xs font-medium transition-colors",
              props.onlyUnreviewed
                ? "bg-primary/12 text-primary"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            Только новые
          </button>
        </div>
      </div>

      {/* Items List */}
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-3.5">
        {props.isLoading ? (
          <p className="px-1 py-2 text-xs text-muted-foreground">Загружаем готовые материалы…</p>
        ) : filtered.items.length === 0 ? (
          <div
            className="rounded-xl border border-dashed border-border/70 px-3.5 py-4 text-xs text-muted-foreground"
            data-testid="deliverables-empty"
          >
            {props.onlyUnreviewed
              ? "Новых непросмотренных материалов нет."
              : "На полке «Готовое» пока пусто — сюда автоматически попадают документы, сайты, отчёты, медиа и код от всех ботов."}
          </div>
        ) : (
          <div className="flex flex-col gap-2" data-testid="deliverables-list">
            {filtered.items.map((item) => {
              const botProfile = botById.get(item.bot_id);
              const botName = item.bot_name || botProfile?.name || item.bot_id;
              const monogramBot = botProfile ?? {
                id: item.bot_id,
                emoji: item.bot_emoji ?? null,
              };
              const ts = Date.parse(item.updated_at || item.created_at);
              const ago = Number.isFinite(ts) ? shortAgo(ts, nowMs) : null;
              const busy = props.markingId === item.id;

              return (
                <article
                  key={item.id}
                  data-testid={`deliverable-card-${item.id}`}
                  className={cn(
                    "rounded-xl border border-border/80 bg-card p-3 transition-opacity",
                    item.reviewed && "opacity-75",
                  )}
                >
                  <div className="flex items-start gap-2.5">
                    <span className="mt-0.5 shrink-0">
                      <BotMonogram name={botName} bot={monogramBot} size="sm" />
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center justify-between gap-2 text-2xs text-muted-foreground">
                        <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                          <span className="shrink-0 text-foreground/75">{kindIcon(item.kind)}</span>
                          <span className="truncate font-medium">
                            {DELIVERABLE_KIND_LABELS[item.kind]} · {botName}
                          </span>
                          {item.project ? (
                            <span className="truncate opacity-75">· {item.project}</span>
                          ) : null}
                        </span>
                        {ago ? <span className="shrink-0 tabular-nums">{ago}</span> : null}
                      </div>

                      <p className="mt-1 text-[0.8125rem] font-medium leading-snug text-foreground">
                        {decodeDeliverableText(item.title)}
                      </p>

                      {item.summary ? (
                        <p className="mt-1 line-clamp-2 text-xs leading-relaxed text-muted-foreground">
                          {decodeDeliverableText(item.summary)}
                        </p>
                      ) : null}

                      <div className="mt-2.5 flex flex-wrap items-center gap-2">
                        <QuietButton
                          onClick={() => props.onOpenItem(item)}
                          data-testid={`deliverable-open-${item.id}`}
                          className="h-7 px-2.5 text-xs"
                        >
                          <ExternalLinkIcon className="size-3" />
                          Открыть
                        </QuietButton>

                        <TextAction
                          disabled={busy}
                          onClick={() => props.onToggleReviewed(item)}
                          data-testid={`deliverable-review-${item.id}`}
                          className="px-1.5 py-1 text-xs"
                        >
                          <CheckIcon className="size-3" />
                          {item.reviewed ? "Снова новое" : "Просмотрено"}
                        </TextAction>

                        <TextAction
                          onClick={() => props.onOpenBotChat(item.bot_id)}
                          className="px-1.5 py-1 text-xs"
                        >
                          <MessageSquareIcon className="size-3" />В чат
                        </TextAction>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Connected Полка «Готовое» panel mounted inside the right panel alongside Приёмка. */
export function DeliverablesShelfPanel(props: { readonly onCloseOverlay: () => void }) {
  const navigate = useNavigate();
  const pane = useOptionalPreviewPane();
  const { data: bots } = useFluidBots();
  const [activeKind, setActiveKind] = useState<DeliverableKind | "all">("all");
  const [onlyUnreviewed, setOnlyUnreviewed] = useState(false);

  const shelfQuery = useDeliverablesShelf({});
  const markReviewed = useMarkDeliverableReviewed();
  const [markingId, setMarkingId] = useState<string | null>(null);
  const [readingItem, setReadingItem] = useState<DeliverableItem | null>(null);

  const handleOpenItem = (item: DeliverableItem) => {
    if (item.doc_id) {
      props.onCloseOverlay();
      void navigate({
        to: "/bots/$botId",
        params: { botId: item.bot_id },
        search: { doc: item.doc_id },
      });
      return;
    }
    if (item.url) {
      if (pane && !item.url.startsWith("/v1/")) {
        pane.openAppTab(
          makeAppFile({ url: absoluteUrl(item.url), name: decodeDeliverableText(item.title) }),
        );
        props.onCloseOverlay();
        return;
      }
      if (/^https?:\/\//i.test(item.url)) {
        openExternal(item.url);
        return;
      }
    }
    // Deliverables without a doc_id or external/app URL (e.g. weekly reports)
    // open cleanly in the inline reader instead of collapsing the panel to nothing.
    setReadingItem(item);
  };

  const handleOpenBotChat = (botId: string) => {
    setReadingItem(null);
    props.onCloseOverlay();
    void navigate({ to: "/bots/$botId", params: { botId } });
  };

  const handleToggleReviewed = (item: DeliverableItem) => {
    if (markingId) return;
    setMarkingId(item.id);
    void markReviewed
      .mutateAsync({ id: item.id, reviewed: !item.reviewed })
      .finally(() => setMarkingId(null));
  };

  return (
    <DeliverablesShelfViewBody
      items={shelfQuery.data?.items ?? []}
      bots={bots ?? []}
      activeKind={activeKind}
      onlyUnreviewed={onlyUnreviewed}
      isLoading={shelfQuery.isLoading}
      markingId={markingId}
      readingItem={readingItem}
      onCloseReader={() => setReadingItem(null)}
      onChangeKind={setActiveKind}
      onToggleOnlyUnreviewed={setOnlyUnreviewed}
      onOpenItem={handleOpenItem}
      onOpenBotChat={handleOpenBotChat}
      onToggleReviewed={handleToggleReviewed}
    />
  );
}
