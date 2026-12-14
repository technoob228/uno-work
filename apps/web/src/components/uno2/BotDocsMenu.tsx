/**
 * Two quiet controls of the bot's top bar: `Docs` — the bot's documents, one
 * click opens one on the right (stays visible even at 0 docs, offering
 * `+ New doc`); and the right-panel toggle with a small count of what is open
 * there (a dot when the bot opened something while it was closed).
 *
 * @module components/uno2/BotDocsMenu
 */
import { FileTextIcon, PanelRightIcon, PlusIcon } from "lucide-react";

import { cn } from "../../lib/utils";
import { useBotDocs } from "../../uno2/useUno2Data";
import {
  Menu,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuSeparator,
  MenuTrigger,
} from "../ui/menu";
import { BotDocKindIcon } from "./BotDynamicBlocks";

const TOP_BAR_BUTTON =
  "inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-[13px] transition-colors";

export function BotDocsMenu(props: {
  readonly botId: string;
  readonly openDocId: string | null;
  readonly onOpenDoc: (docId: string) => void;
  readonly onNewDoc?: (() => void) | undefined;
}) {
  const docsQuery = useBotDocs(props.botId);
  const docs = docsQuery.data ?? [];
  return (
    <Menu>
      <MenuTrigger
        data-testid="bot-docs-menu"
        className={cn(
          TOP_BAR_BUTTON,
          "text-muted-foreground hover:bg-muted hover:text-foreground data-[popup-open]:bg-muted",
        )}
      >
        <FileTextIcon className="size-4" />
        <span className="hidden sm:inline">Docs</span>
        {docs.length > 0 ? (
          <span className="text-xs text-muted-foreground/70 tabular-nums">{docs.length}</span>
        ) : null}
      </MenuTrigger>
      <MenuPopup align="end" side="bottom" className="w-72">
        <MenuGroup>
          <MenuGroupLabel>Docs</MenuGroupLabel>
          {docs.length === 0 ? (
            <MenuItem disabled className="text-xs text-muted-foreground">
              No docs yet
            </MenuItem>
          ) : (
            docs.map((doc) => (
              <MenuItem
                key={doc.id}
                onClick={() => props.onOpenDoc(doc.id)}
                data-testid={`bot-doc-item-${doc.id}`}
                className="items-start"
              >
                <BotDocKindIcon kind={doc.kind} className="mt-0.5" />
                <span className="flex min-w-0 flex-col">
                  <span
                    className={cn(
                      "truncate",
                      props.openDocId === doc.id ? "font-medium" : undefined,
                    )}
                  >
                    {doc.title}
                  </span>
                  {doc.excerpt ? (
                    <span className="truncate text-xs text-muted-foreground">{doc.excerpt}</span>
                  ) : null}
                </span>
              </MenuItem>
            ))
          )}
          {props.onNewDoc ? (
            <>
              <MenuSeparator />
              <MenuItem onClick={props.onNewDoc} data-testid="bot-doc-new">
                <PlusIcon />
                New doc
              </MenuItem>
            </>
          ) : null}
        </MenuGroup>
      </MenuPopup>
    </Menu>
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
        "relative px-2",
        props.open
          ? "bg-secondary text-foreground"
          : "text-muted-foreground hover:bg-muted hover:text-foreground",
      )}
    >
      <PanelRightIcon className="size-4" />
      {props.tabCount > 0 ? (
        <span className="text-xs tabular-nums text-muted-foreground/80">{props.tabCount}</span>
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
