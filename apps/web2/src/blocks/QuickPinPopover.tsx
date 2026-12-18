/**
 * The quiet `+` on "Pinned" (sidebar, Home): one popover to pin anything the
 * product has (Misha 15.12: "я не понимаю, какие это документы или сайты.
 * Откуда они взялись?").
 *
 * - On top, one field: paste a link (any site) or a path, or type a name;
 * - below, every row under the group it comes from: Open now (the right
 *   panel's tabs), Recent files (Files → Recent on this computer), Files (a
 *   name search on this computer, while typing), Bot docs, Apps (running on
 *   your computers), Your sites. A click pins (a check when pinned), another
 *   unpins.
 *
 * What a pin can be is what the account's pins keep: a file, a folder, a
 * site, a bot's doc, an app (`PinnedItemKind`).
 *
 * Monochrome, full borders only. Escape and a click outside close it.
 *
 * @module blocks/QuickPinPopover
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useDebouncedValue } from "@tanstack/react-pacer";
import { useQuery } from "@tanstack/react-query";
import { CheckIcon, PlusIcon, SearchIcon } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { filesRecentQueryOptions, filesSearchQueryOptions } from "../components/files/filesApi";
import { useOptionalPreviewPane } from "../components/preview/PreviewPaneContext";
import { pinTargetOfPreviewFile } from "../components/preview/previewPinTarget";
import { siteRows } from "../components/sites/sitesModel";
import { useWorkSites } from "../components/sites/useWorkSites";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useActiveMachine } from "../hooks/useActiveMachine";
import { cn } from "../lib/utils";
import type { WorkspacePinItemOp } from "../uno2/types";
import { findPinnedItem } from "../uno2/workspaceUiModel";
import { selectPinnedItems, useWorkspaceUiStore } from "../uno2/workspaceUiStore";
import { liveAppUrl, useCatalogBotDocs, useConnectedMachineApps, usePinnableApps } from "./catalog";
import { PinnedItemIcon } from "./PinnedItemIcon";
import { type QuickPinGroup, type QuickPinSource, quickPinGroups } from "./quickPin.logic";
import { SIDEBAR_ICON_BUTTON_CLASS } from "./sidebarRow";

export type QuickPinTab = "pick" | "link";

const SEARCH_PAUSE_MS = 250;

type SourceRow = QuickPinSource["rows"][number];

const parentOf = (path: string) =>
  path.replace(/\/+$/, "").split("/").slice(0, -1).join("/") || "/";

const fileRow = (
  entry: { readonly name: string; readonly path: string; readonly kind: string },
  environmentId: EnvironmentId,
): SourceRow => ({
  op: {
    kind: entry.kind === "directory" ? "folder" : "file",
    path: entry.path,
    label: entry.name,
    env_id: environmentId,
  },
  title: entry.name,
  where: parentOf(entry.path),
});

/** Every source the popover offers, in order, each under its own name. */
function useQuickPinSources(query: string): readonly QuickPinSource[] {
  const pane = useOptionalPreviewPane();
  const pinnableApps = usePinnableApps();
  const docs = useCatalogBotDocs();
  const apps = useConnectedMachineApps();
  const { environmentId } = useActiveMachine();
  const sites = useWorkSites(environmentId);
  const recent = useQuery(filesRecentQueryOptions(environmentId));
  const [paused] = useDebouncedValue(query.trim(), { wait: SEARCH_PAUSE_MS });
  const found = useQuery({
    ...filesSearchQueryOptions(environmentId, null, paused),
    enabled: environmentId !== null && paused.length >= 2,
  });
  const paneFiles = pane?.files;
  const siteList = sites.data?.availability === "ok" ? sites.data.sites : undefined;
  return useMemo(() => {
    const open: SourceRow[] = [];
    for (const file of paneFiles ?? []) {
      const op = pinTargetOfPreviewFile(file, pinnableApps);
      if (op) open.push({ op, title: file.name, where: "Open on the right" });
    }
    const env = environmentId;
    const recentRows = env
      ? (recent.data?.items ?? []).map((item) => fileRow(item.entry, env))
      : [];
    const foundRows =
      env && paused.length >= 2 ? (found.data?.entries ?? []).map((e) => fileRow(e, env)) : [];
    const docRows: SourceRow[] = docs.map((item) => ({
      op: { kind: "doc", bot_id: item.botId, doc_id: item.doc.id, label: item.doc.title },
      title: item.doc.title,
      where: item.botName,
    }));
    const appRows: SourceRow[] = apps
      .filter((item) => item.app.status === "running" && item.app.hidden !== true)
      .map((item) => {
        const url = liveAppUrl(item);
        const op: WorkspacePinItemOp = {
          kind: "app",
          app_id: item.app.id,
          env_id: item.environmentId,
          label: item.app.name,
          ...(url ? { url } : {}),
        };
        return { op, title: item.app.name, where: item.computer };
      });
    const siteRowsList: SourceRow[] = siteRows(siteList ?? []).map((row) => ({
      op: { kind: "site", url: row.url, label: row.host },
      title: row.host,
      where: row.url,
    }));
    return [
      { id: "open", label: "Open now", rows: open },
      { id: "recent", label: "Recent files", rows: recentRows },
      { id: "files", label: "Files", rows: foundRows },
      { id: "docs", label: "Bot docs", rows: docRows },
      { id: "apps", label: "Apps", rows: appRows },
      { id: "sites", label: "Your sites", rows: siteRowsList },
    ];
  }, [
    apps,
    docs,
    environmentId,
    found.data?.entries,
    paneFiles,
    paused,
    pinnableApps,
    recent.data?.items,
    siteList,
  ]);
}

function QuickPinGroups(props: { readonly groups: readonly QuickPinGroup[] }) {
  const pinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  return (
    <div className="flex max-h-80 flex-col gap-2 overflow-y-auto">
      {props.groups.map((group) => (
        <section
          key={group.id}
          aria-label={group.label}
          data-testid={`quick-pin-group-${group.id}`}
        >
          <h3 className="px-2 pb-0.5 text-2xs font-medium text-muted-foreground">{group.label}</h3>
          <ul role="list" className="flex flex-col gap-px">
            {group.rows.map((row) => {
              const pinned = findPinnedItem(pinnedItems, row.op);
              return (
                <li key={row.key} className="list-none">
                  <button
                    type="button"
                    aria-pressed={Boolean(pinned)}
                    onClick={() => (pinned ? unpinItem(pinned.id) : pinItem(row.op))}
                    title={row.where}
                    data-testid={`quick-pin-row-${row.key}`}
                    className="flex w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-left transition-colors hover:bg-accent"
                  >
                    <PinnedItemIcon
                      kind={row.op.kind}
                      className="size-4 shrink-0 text-muted-foreground"
                    />
                    <span className="min-w-0 flex-1 truncate text-[0.8125rem] text-foreground">
                      {row.title}
                    </span>
                    <span className="max-w-28 shrink-0 truncate text-2xs text-muted-foreground">
                      {row.where}
                    </span>
                    {pinned ? (
                      <CheckIcon
                        aria-label="Pinned"
                        className="size-3.5 shrink-0 text-foreground"
                      />
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

/** The popover's body: the field on top, the groups under it. */
export function QuickPinPanel(_props: {
  readonly initialTab?: QuickPinTab;
  readonly onPinned?: () => void;
}) {
  const [query, setQuery] = useState("");
  const sources = useQuickPinSources(query);
  const groups = useMemo(() => quickPinGroups(query, sources), [query, sources]);
  const pinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const pinItem = useWorkspaceUiStore((state) => state.pinItem);
  // Enter pins the first row (a pasted link comes first).
  const pinFirst = () => {
    const first = groups[0]?.rows[0];
    if (!query.trim() || !first || findPinnedItem(pinnedItems, first.op)) return;
    pinItem(first.op);
    setQuery("");
  };
  return (
    <div className="flex w-full flex-col gap-2" data-testid="quick-pin-panel">
      <label className="flex h-8 items-center gap-2 rounded-lg border border-border bg-background px-2 focus-within:border-ring">
        <SearchIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
        <input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") pinFirst();
          }}
          placeholder="Paste a link or find by name"
          aria-label="Paste a link or find by name"
          spellCheck={false}
          data-testid="quick-pin-search"
          className="min-w-0 flex-1 bg-transparent text-[0.8125rem] text-foreground outline-none placeholder:text-muted-foreground"
        />
      </label>
      {groups.length > 0 ? (
        <QuickPinGroups groups={groups} />
      ) : (
        <p
          className="px-2 py-4 text-center text-xs text-muted-foreground"
          data-testid="quick-pin-empty"
        >
          {query.trim()
            ? "Nothing by that name. Paste a link or a path like ~/projects/app."
            : "Paste a link, or open a file, bot doc or site to see it here."}
        </p>
      )}
    </div>
  );
}

/** The `+` and its popover. */
export function QuickPinPopover(props: {
  readonly testId?: string;
  readonly className?: string;
  readonly side?: "bottom" | "right";
  readonly children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <button
            type="button"
            aria-label="Pin something"
            title="Pin a file, folder, site, bot doc or app"
            data-testid={props.testId ?? "pinned-quick-add"}
            className={cn(SIDEBAR_ICON_BUTTON_CLASS, props.className)}
          />
        }
      >
        {props.children ?? <PlusIcon className="size-3.5" />}
      </PopoverTrigger>
      <PopoverPopup
        side={props.side ?? "bottom"}
        align="start"
        className="w-[22rem] rounded-xl border-border bg-popover shadow-lg"
      >
        <QuickPinPanel onPinned={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}
