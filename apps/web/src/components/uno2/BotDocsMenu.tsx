/**
 * The right panel's control in the bot's top bar (Misha 14.12: no separate
 * Docs button): the toggle with a small count of what is open there (a dot
 * when the bot opened something while it was closed). The bot's documents
 * live inside the panel itself (QA 14.12: the ⌄ beside the toggle read as
 * nothing): a Docs section with `+ New doc` on the panel's launcher, shown
 * while that bot's conversation is on screen.
 *
 * The launcher is mounted by the panel, outside the bot's view, so the bot
 * view registers its doc actions here (`useRegisterBotPanelDocs`) and the
 * launcher reads them (`BotPanelDocsSection`).
 *
 * @module components/uno2/BotDocsMenu
 */
import { PanelRightIcon, PlusIcon } from "lucide-react";
import { useEffect, useRef } from "react";
import { create } from "zustand";

import { cn } from "../../lib/utils";
import { decodeExcerptEntities } from "../../uno2/docExcerpt";
import { useBotDocs } from "../../uno2/useUno2Data";
import { BotDocKindIcon } from "./BotDynamicBlocks";

const TOP_BAR_BUTTON =
  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors";

interface BotPanelDocsEntry {
  readonly botId: string;
  readonly openDocId: string | null;
  readonly openDoc: (docId: string) => void;
  readonly newDoc: () => void;
}

/** The bot whose conversation is on screen, and what its panel's Docs can do. */
export const useBotPanelDocsRegistry = create<{
  readonly entry: BotPanelDocsEntry | null;
  readonly set: (entry: BotPanelDocsEntry | null) => void;
}>((set) => ({ entry: null, set: (entry) => set({ entry }) }));

/** Called by the bot view: its docs show up in the panel while it is mounted. */
export function useRegisterBotPanelDocs(input: {
  readonly botId: string | null;
  readonly openDocId: string | null;
  readonly openDoc: (docId: string) => void;
  readonly newDoc: () => void;
}) {
  const handlers = useRef(input);
  handlers.current = input;
  const setEntry = useBotPanelDocsRegistry((state) => state.set);
  const { botId, openDocId } = input;
  useEffect(() => {
    if (!botId) return;
    setEntry({
      botId,
      openDocId,
      openDoc: (docId) => handlers.current.openDoc(docId),
      newDoc: () => handlers.current.newDoc(),
    });
  }, [botId, openDocId, setEntry]);
  useEffect(() => {
    if (!botId) return;
    return () => {
      if (useBotPanelDocsRegistry.getState().entry?.botId === botId) setEntry(null);
    };
  }, [botId, setEntry]);
}

/** The registered bot, when the panel on screen is that bot's (`bot:<id>`). */
export function botIdForPanel(botId: string | null, panelThreadId: string | null): string | null {
  return botId !== null && panelThreadId === `bot:${botId}` ? botId : null;
}

/**
 * The bot's docs inside the right panel (its launcher): one click opens a
 * doc as a tab, `New doc` makes a blank one. Nothing outside a bot's panel.
 */
export function BotPanelDocsSection(props: {
  /** The panel's current scope (`bot:<id>` for a bot's conversation). */
  readonly panelThreadId: string | null;
  readonly onOpened?: () => void;
}) {
  const entry = useBotPanelDocsRegistry((state) => state.entry);
  const botId = botIdForPanel(entry?.botId ?? null, props.panelThreadId);
  const docsQuery = useBotDocs(botId);
  if (!entry || !botId) return null;
  const docs = docsQuery.data ?? [];
  const rowClass =
    "flex min-h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring";
  return (
    <section className="mt-4" data-testid="bot-panel-docs">
      <h4 className="mb-1 px-2 text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground">
        Docs
      </h4>
      <ul className="flex flex-col gap-px">
        {docs.length === 0 && !docsQuery.isLoading ? (
          <li className="list-none px-2 py-1 text-xs text-muted-foreground">No docs yet</li>
        ) : null}
        {docs.map((doc) => (
          <li key={doc.id} className="list-none">
            <button
              type="button"
              onClick={() => {
                entry.openDoc(doc.id);
                props.onOpened?.();
              }}
              data-testid={`bot-doc-item-${doc.id}`}
              className={rowClass}
            >
              <BotDocKindIcon kind={doc.kind} className="shrink-0 text-muted-foreground" />
              <span className="flex min-w-0 flex-1 flex-col leading-tight">
                <span
                  className={cn(
                    "truncate text-[13px] text-foreground",
                    entry.openDocId === doc.id ? "font-medium" : undefined,
                  )}
                >
                  {doc.title}
                </span>
                {doc.excerpt ? (
                  <span className="truncate text-xs text-muted-foreground">
                    {decodeExcerptEntities(doc.excerpt)}
                  </span>
                ) : null}
              </span>
            </button>
          </li>
        ))}
        <li className="list-none">
          <button
            type="button"
            onClick={() => {
              entry.newDoc();
              props.onOpened?.();
            }}
            data-testid="bot-doc-new"
            className={cn(rowClass, "text-[13px] text-muted-foreground hover:text-foreground")}
          >
            <PlusIcon className="size-3.5 shrink-0" />
            New doc
          </button>
        </li>
      </ul>
    </section>
  );
}

export function BotPanelToggle(props: {
  readonly open: boolean;
  readonly tabCount: number;
  readonly unseenCount: number;
  readonly onToggle: () => void;
}) {
  const label = props.open ? "Hide panel" : "Show panel";
  return (
    <button
      type="button"
      onClick={props.onToggle}
      aria-pressed={props.open}
      aria-label={label}
      title={label}
      data-testid="toggle-bot-panel"
      className={cn(
        TOP_BAR_BUTTON,
        "relative size-8 shrink-0 justify-center p-0",
        props.open
          ? "bg-secondary text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <PanelRightIcon className="size-4" />
      {!props.open && props.tabCount > 0 && props.unseenCount === 0 ? (
        <span
          aria-hidden
          className="pointer-events-none absolute right-0.5 bottom-0.5 text-3xs leading-none font-medium tabular-nums text-muted-foreground/85"
        >
          {props.tabCount}
        </span>
      ) : null}
      {!props.open && props.unseenCount > 0 ? (
        <span
          aria-hidden
          data-testid="bot-panel-unseen"
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-foreground"
        />
      ) : null}
    </button>
  );
}
