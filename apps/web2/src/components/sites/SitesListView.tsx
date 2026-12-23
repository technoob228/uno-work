/**
 * Apps & sites (sidebar D, 0.0.105): one place with two tabs.
 *
 * - Apps: every app of the computer as a grid of icons with a search, like
 *   Launchpad (`AppsGrid`, 28.10) — a click does its one primary action (Open,
 *   Start, Open in Telegram…); plus the app servers.
 * - Sites: the person's sites on Uno Hosting, read by this computer's daemon
 *   (`uno.sites.list`, the console's `/api/v1/work/sites` with the machine's
 *   token), so it works on the computer's direct address too. Each site: its
 *   address, who can open it ("Live", "Password" or "People" — a click on it
 *   changes that, SiteAccessDialog), Open, Copy
 *   link, "Change with Uno", "Made in chat …" (one click back to the chat that published
 *   it, when it was made on this computer) and Unpublish (asks first; the
 *   person's own Uno session takes it down — `unpublishSite.ts`).
 *
 * A plain site goes up without an Allow (Misha 02.10); taking it down is the
 * person's own click here, or their Allow of the agent's `site_unpublish`.
 */
import type { EnvironmentId, ThreadId, UnoWorkSites } from "@t3tools/contracts";
import { type UseQueryResult, useMutation, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  CopyIcon,
  EllipsisIcon,
  ExternalLinkIcon,
  GlobeIcon,
  InboxIcon,
  LayoutGridIcon,
  MessageSquareIcon,
  PinIcon,
  SearchIcon,
  SparklesIcon,
  SquarePenIcon,
  Trash2Icon,
  UsersIcon,
} from "lucide-react";
import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";

import { consoleLinks } from "../../account/accountOverview";
import { isElectron } from "../../env";
import { useActiveMachine } from "../../hooks/useActiveMachine";
import { cn } from "../../lib/utils";
import { usePreviewPane } from "../preview/PreviewPaneContext";
import { openInNewTab } from "../../navigation/useOpenApp";
import { selectEnvironmentState, useStore } from "../../store";
import { useWorkspacePins } from "../../blocks/useWorkspacePins";
import { useFeatureFlag } from "../../hooks/useFeatureFlags";
import { useHomeLaunchers } from "../computer/useHomeLaunchers";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { AppsGrid } from "./AppsGrid";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { SidebarInset } from "../ui/sidebar";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { SiteAccessDialog } from "./SiteAccessDialog";
import { SiteStatusPill } from "./SiteStatusPill";
import { unpublishSite } from "./unpublishSite";
import { useWorkSites } from "./useWorkSites";
import {
  type AppsSitesTab,
  changeSitePrompt,
  siteRows,
  siteSubline,
  tabsShowingSite,
  type SiteRow,
} from "./sitesModel";

const NEW_SITE_PROMPT = "Make me a website. Ask me what it's for.";

function openConsoleSites() {
  const url = consoleLinks.sites;
  if (isElectron) window.open(url, "_blank");
  else window.open(url, "_blank", "noopener,noreferrer");
}

export function SitesListView() {
  const search = useSearch({ strict: false }) as { tab?: AppsSitesTab };
  const navigate = useNavigate();
  const tab: AppsSitesTab = search.tab ?? "apps";
  const machine = useActiveMachine();
  const environmentId = machine.environmentId;
  const sites = useWorkSites(environmentId);
  const siteCount = sites.data?.availability === "ok" ? sites.data.sites.length : null;
  const setTab = (next: AppsSitesTab) => void navigate({ to: "/sites", search: { tab: next } });

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background">
        <header className="shrink-0 border-b border-border px-3 py-2 sm:px-5 sm:py-3">
          <div className="flex items-center gap-3">
            <SidebarShowButton />
            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-emerald-400 to-teal-600 text-white">
              <LayoutGridIcon className="size-4.5" />
            </span>
            <div className="min-w-0">
              <h1 className="text-base font-semibold leading-tight">Apps &amp; sites</h1>
              <p className="truncate text-xs text-muted-foreground">
                What runs on your computer, and your websites on Uno
              </p>
            </div>
          </div>
          <div
            role="tablist"
            aria-label="Apps and sites"
            className="mt-3 -mb-2 flex gap-1 sm:-mb-3"
          >
            {(
              [
                { id: "apps", label: "Apps", count: null },
                { id: "sites", label: "Sites", count: siteCount },
              ] as const
            ).map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                aria-selected={tab === entry.id}
                data-testid={`apps-sites-tab-${entry.id}`}
                onClick={() => setTab(entry.id)}
                className={cn(
                  "-mb-px inline-flex cursor-pointer items-center gap-1.5 border-b-2 px-3 pb-2 text-sm transition-colors",
                  tab === entry.id
                    ? "border-foreground font-medium text-foreground"
                    : "border-transparent text-muted-foreground hover:text-foreground",
                )}
              >
                {entry.label}
                {entry.count !== null ? (
                  <span className="text-xs text-muted-foreground tabular-nums">{entry.count}</span>
                ) : null}
              </button>
            ))}
          </div>
        </header>
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3 py-4 sm:px-5">
          <div
            className={cn(
              "mx-auto flex w-full flex-1 flex-col",
              tab === "apps" ? "max-w-5xl" : "max-w-3xl",
            )}
          >
            {tab === "apps" ? (
              <div className="flex flex-1 flex-col" data-testid="apps-list">
                <AppsGrid />
              </div>
            ) : (
              <SitesList environmentId={environmentId} sites={sites} />
            )}
          </div>
        </div>
      </div>
    </SidebarInset>
  );
}

export function SitesList({
  environmentId,
  sites,
}: {
  environmentId: EnvironmentId | null;
  sites: UseQueryResult<UnoWorkSites>;
}) {
  const launchers = useHomeLaunchers(environmentId);
  const queryClient = useQueryClient();
  const { files: previewFiles, closeFile: closePreviewFile } = usePreviewPane();
  const navigate = useNavigate();
  const rows = useMemo(() => siteRows(sites.data?.sites ?? []), [sites.data]);
  // The chats of "Made in chat …" as the sidebar names them now (a chat can
  // be renamed after it published; a deleted one is no link any more).
  const madeInIds = useMemo(
    () => rows.flatMap((row) => (row.madeIn ? [row.madeIn.threadId] : [])),
    [rows],
  );
  const threadTitles = useStore(
    useShallow((state) => {
      const out: Record<string, string> = {};
      if (environmentId === null) return out;
      const summaries = selectEnvironmentState(state, environmentId).sidebarThreadSummaryById;
      for (const id of madeInIds) {
        const summary = summaries[id as ThreadId];
        if (summary) out[id] = summary.title;
      }
      return out;
    }),
  );
  const madeInTitle = (row: SiteRow): string | null =>
    row.madeIn ? threadTitles[row.madeIn.threadId] || row.madeIn.title || "Chat" : null;
  const [query, setQuery] = useState("");
  const [confirming, setConfirming] = useState<SiteRow | null>(null);
  const filteredRows = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter(
      (row) =>
        row.host.toLowerCase().includes(q) ||
        row.slug.toLowerCase().includes(q) ||
        row.url.toLowerCase().includes(q),
    );
  }, [query, rows]);
  const [accessOf, setAccessOf] = useState<SiteRow | null>(null);
  const unpublish = useMutation({
    mutationFn: (row: SiteRow) => unpublishSite(environmentId, row.slug),
    onSuccess: (result, row) => {
      setConfirming(null);
      if (!result.ok) {
        toastManager.add({
          type: "warning",
          title: `Unpublish ${row.host} in the Uno console`,
          description: result.message ?? undefined,
          actionProps: { children: "Open Sites", onClick: openConsoleSites },
        });
        return;
      }
      toastManager.add({ type: "success", title: `${row.host} is off the internet` });
      // A tab that still shows the site would show a page that is gone.
      for (const tabId of tabsShowingSite(previewFiles, row.url)) closePreviewFile(tabId);
      void queryClient.invalidateQueries({ queryKey: ["uno-sites", environmentId] });
    },
    onError: (error) => {
      setConfirming(null);
      toastManager.add({
        type: "error",
        title: "Couldn't unpublish",
        description: error instanceof Error ? error.message : undefined,
        actionProps: { children: "Open Sites", onClick: openConsoleSites },
      });
    },
  });

  if (sites.isLoading) {
    return (
      <div className="flex flex-col gap-2">
        {[0, 1, 2].map((i) => (
          <Skeleton key={i} className="h-16 w-full rounded-xl" />
        ))}
      </div>
    );
  }
  if (sites.data && sites.data.availability !== "ok") {
    return <p className="py-10 text-center text-sm text-muted-foreground">{sites.data.message}</p>;
  }
  if (sites.isError) {
    return (
      <p className="py-10 text-center text-sm text-muted-foreground">
        Couldn't load your sites. Try again in a moment.
      </p>
    );
  }
  if (rows.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <p className="text-sm text-muted-foreground">No sites yet.</p>
        <Button size="sm" onClick={() => void launchers.sendToUno(NEW_SITE_PROMPT)}>
          <SparklesIcon />
          Make a site with Uno
        </Button>
      </div>
    );
  }
  return (
    <>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        {rows.length > 5 ? (
          <div className="relative min-w-[200px] flex-1">
            <SearchIcon
              aria-hidden
              className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground"
            />
            <Input
              size="sm"
              type="search"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
              placeholder={`Search ${rows.length} sites`}
              aria-label="Search sites"
              data-testid="sites-search"
              className="pl-8"
            />
          </div>
        ) : (
          <div className="flex-1" />
        )}
        <Button
          size="xs"
          variant="outline"
          data-testid="sites-new"
          onClick={() => void launchers.sendToUno(NEW_SITE_PROMPT)}
        >
          <SquarePenIcon />
          New site
        </Button>
      </div>
      {filteredRows.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">
          No sites match “{query.trim()}”.
        </p>
      ) : (
        <ul className="flex flex-col gap-2" data-testid="sites-list">
          {filteredRows.map((row) => (
            <SiteItem
              key={row.slug}
              row={row}
              madeInTitle={madeInTitle(row)}
              onOpenChat={
                row.madeIn &&
                environmentId !== null &&
                threadTitles[row.madeIn.threadId] !== undefined
                  ? () =>
                      void navigate({
                        to: "/$environmentId/$threadId",
                        params: { environmentId, threadId: row.madeIn!.threadId as ThreadId },
                      })
                  : null
              }
              onChange={() => void launchers.sendToUno(changeSitePrompt(row))}
              onAccess={() => setAccessOf(row)}
              onUnpublish={() => setConfirming(row)}
            />
          ))}
        </ul>
      )}
      <SiteAccessDialog
        environmentId={environmentId}
        site={accessOf}
        onOpenChange={(open) => {
          if (!open) setAccessOf(null);
        }}
        onAskUno={(prompt) => void launchers.sendToUno(prompt)}
      />
      <Dialog
        open={confirming !== null}
        onOpenChange={(open) => {
          if (!open && !unpublish.isPending) setConfirming(null);
        }}
      >
        <DialogPopup className="max-w-sm">
          <DialogHeader>
            <DialogTitle>Unpublish {confirming?.host}?</DialogTitle>
            <DialogDescription>
              The address stops working for everyone and the site's files are removed from Uno. The
              folder on your computer stays — publish it again any time.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button
              variant="outline"
              disabled={unpublish.isPending}
              onClick={() => setConfirming(null)}
            >
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={unpublish.isPending}
              data-testid="site-unpublish-confirm"
              onClick={() => {
                if (confirming) unpublish.mutate(confirming);
              }}
            >
              Unpublish
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </>
  );
}

function SiteItem({
  row,
  madeInTitle,
  onOpenChat,
  onChange,
  onAccess,
  onUnpublish,
}: {
  row: SiteRow;
  /** The chat that published it, by its current name; null = made elsewhere. */
  madeInTitle: string | null;
  /** Opens that chat; null when the chat is gone (the line stays as text). */
  onOpenChat: (() => void) | null;
  onChange: () => void;
  /** "Who can open": everyone, password or listed people. */
  onAccess: () => void;
  onUnpublish: () => void;
}) {
  const subline = siteSubline(row);
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const pins = useWorkspacePins();
  const pinned = unoWorkV2 && pins.isPinned({ kind: "site", url: row.url });
  return (
    <li
      className="flex min-w-0 items-center gap-3 rounded-xl border border-border/80 bg-card px-3.5 py-2.5"
      data-testid="site-row"
    >
      <GlobeIcon className="size-4 shrink-0 text-primary" />
      <div className="min-w-0 flex-1 leading-tight">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-sm font-medium">{row.host}</span>
        </div>
        {subline ? (
          <div className="truncate text-xs text-muted-foreground">{subline}</div>
        ) : null}
        {madeInTitle !== null ? (
          onOpenChat ? (
            <button
              type="button"
              onClick={onOpenChat}
              data-testid="site-made-in"
              title="Open the chat that made this site"
              className="mt-0.5 flex max-w-full cursor-pointer items-center gap-1 text-xs text-primary hover:underline"
            >
              <MessageSquareIcon className="size-3 shrink-0" />
              <span className="truncate">Made in chat “{madeInTitle}”</span>
            </button>
          ) : (
            <div
              data-testid="site-made-in"
              className="mt-0.5 flex max-w-full items-center gap-1 text-xs text-muted-foreground"
            >
              <MessageSquareIcon className="size-3 shrink-0" />
              <span className="truncate">Made in chat “{madeInTitle}”</span>
            </div>
          )
        ) : null}
      </div>
      {/* The pill says who can open it; a click changes that. */}
      <Button
        size="xs"
        variant="ghost"
        className="shrink-0 px-1"
        onClick={onAccess}
        aria-label={`Who can open ${row.host}`}
        data-testid="site-access"
      >
        <SiteStatusPill site={row} />
      </Button>
      <Button size="xs" variant="outline" onClick={() => openInNewTab(row.url)}>
        <ExternalLinkIcon />
        Open
      </Button>
      <Menu>
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`More actions for ${row.host}`}
              data-testid={`site-more-${row.slug}`}
            />
          }
        >
          <EllipsisIcon />
        </MenuTrigger>
        <MenuPopup align="end" className="w-48">
          <MenuItem
            onClick={() => {
              void navigator.clipboard
                ?.writeText(row.url)
                .then(() => toastManager.add({ type: "success", title: "Link copied" }))
                .catch(() => undefined);
            }}
          >
            <CopyIcon />
            Copy link
          </MenuItem>
          <MenuItem data-testid="site-access-menu" onClick={onAccess}>
            <UsersIcon />
            Who can open
          </MenuItem>
          <MenuItem
            data-testid="site-entries"
            onClick={() => openInNewTab(consoleLinks.siteEntries(row.slug))}
          >
            <InboxIcon />
            Form entries
          </MenuItem>
          <MenuItem onClick={onChange}>
            <SparklesIcon />
            Change with Uno
          </MenuItem>
          {unoWorkV2 ? (
            <MenuItem
              data-testid="site-pin"
              onClick={() =>
                pins.toggle({
                  kind: "site",
                  url: row.url,
                  label: row.host,
                  subtitle: "Your site on Uno",
                })
              }
            >
              <PinIcon className={cn(pinned && "fill-current")} />
              {pinned ? "Unpin from sidebar" : "Pin to sidebar"}
            </MenuItem>
          ) : null}
          <MenuSeparator />
          <MenuItem
            variant="destructive"
            data-testid="site-unpublish"
            onClick={onUnpublish}
          >
            <Trash2Icon />
            Unpublish
          </MenuItem>
        </MenuPopup>
      </Menu>
    </li>
  );
}
