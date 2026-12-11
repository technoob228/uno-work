/**
 * Apps (`/apps`, Work 2.0 — WORK_V2_SIMPLIFICATION.md §2): the Launchpad grid
 * Misha approved (`AppsGrid`: Uno Drive, Uno Notetaker, Terminal, App Store,
 * then every real app on the computer) and, on the second tab, the sites on
 * Uno Hosting (`SitesList`). Only real apps — nothing is listed that isn't
 * there.
 *
 * The App Store and an app's settings (⚙) open right here as dialogs
 * (`useComputerProgramsDialogs`, the same ones Home opens), also from a link:
 * `/apps?store=1`, `/apps?app=<tile key>`. Tabs stay on `/apps`
 * (`?tab=sites`), never bouncing through `/sites`.
 *
 * @module components/uno2/FluidAppsView
 */
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useEffect } from "react";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import { cn } from "../../lib/utils";
import { computerPowerState } from "../computer/computerFormat";
import { computerStateQueryOptions } from "../computer/computerQueries";
import { useComputerProgramsDialogs } from "../computer/useComputerProgramsDialogs";
import { AppsGrid } from "../sites/AppsGrid";
import { SitesList } from "../sites/SitesListView";
import type { AppsRouteSearch, AppsSitesTab } from "../sites/sitesModel";
import { useWorkSites } from "../sites/useWorkSites";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import { Uno2TopBar } from "./uno2Layout";
import { WorkspaceComputerControls } from "./WorkspaceComputerControls";

const TABS: ReadonlyArray<{ readonly id: AppsSitesTab; readonly label: string }> = [
  { id: "apps", label: "Apps" },
  { id: "sites", label: "Sites" },
];

/** Calm segmented control: the active tab sits on a muted chip, no underline, no color. */
function AppsTabs(props: {
  readonly tab: AppsSitesTab;
  readonly siteCount: number | null;
  readonly onPick: (tab: AppsSitesTab) => void;
}) {
  return (
    <div
      role="tablist"
      aria-label="Apps and sites"
      className="no-drag inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-border p-0.5"
    >
      {TABS.map((entry) => {
        const active = props.tab === entry.id;
        const count = entry.id === "sites" ? props.siteCount : null;
        return (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={active}
            data-testid={`apps-sites-tab-${entry.id}`}
            onClick={() => props.onPick(entry.id)}
            className={cn(
              "inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-[13px] transition-colors",
              active
                ? "bg-muted font-medium text-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {entry.label}
            {count !== null ? (
              <span className="text-xs text-muted-foreground tabular-nums">{count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export function FluidAppsView() {
  const search = useSearch({ strict: false }) as AppsRouteSearch;
  const tab: AppsSitesTab = search.tab ?? "apps";
  const navigate = useNavigate();
  const router = useRouter();
  const machine = useActiveMachine();
  const environmentId = machine.environmentId;

  const stateQuery = useQuery(computerStateQueryOptions(environmentId, null));
  const box = stateQuery.data?.box ?? null;
  const hasBox = box !== null;
  const linked = stateQuery.data?.linked === true;
  const hasDriveApp = "/drive" in (router.routesByPath as unknown as Record<string, unknown>);
  const programs = useComputerProgramsDialogs({
    environmentId,
    hasBox,
    computerOn: box ? computerPowerState(box.status) === "on" : true,
    memTotalMb: box?.ramMb || null,
    onOpenDrive: hasDriveApp && linked ? () => void navigate({ to: "/drive" }) : null,
  });
  const { openDetails, setStoreOpen, storeAvailable } = programs;

  const sites = useWorkSites(environmentId);
  const siteCount = sites.data?.availability === "ok" ? sites.data.sites.length : null;

  const tabSearch = (next: AppsSitesTab) => (next === "sites" ? { tab: "sites" as const } : {});
  const pickTab = (next: AppsSitesTab) => void navigate({ to: "/apps", search: tabSearch(next) });

  const openStore = () => {
    if (storeAvailable) {
      setStoreOpen(true);
      return;
    }
    toastManager.add({
      type: "info",
      title: hasBox
        ? "The App Store isn't answering right now"
        : "The App Store is on Uno computers",
    });
  };

  // `?app=<tile key>`: an app's settings, in place. The dialog opens once its tile is known.
  useEffect(() => {
    if (!search.app) return;
    openDetails(search.app);
    void navigate({ to: "/apps", search: tabSearch(tab), replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival
  }, [navigate, openDetails, search.app]);

  // `?store=1`: the App Store, once it is known whether this computer has one.
  const storeKnown =
    storeAvailable || (stateQuery.isFetched && (!hasBox || programs.appsQuery.isFetched));
  useEffect(() => {
    if (search.store !== "1" || !storeKnown) return;
    if (storeAvailable) setStoreOpen(true);
    void navigate({ to: "/apps", search: tabSearch(tab), replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival
  }, [navigate, search.store, setStoreOpen, storeAvailable, storeKnown]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="fluid-apps-view">
        <Uno2TopBar bordered actions={<WorkspaceComputerControls terminal />}>
          <h1 className="sr-only">Apps</h1>
          <AppsTabs tab={tab} siteCount={siteCount} onPick={pickTab} />
        </Uno2TopBar>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div
            className={cn(
              "mx-auto flex w-full flex-col px-4 pt-6 pb-16 sm:px-6",
              tab === "apps" ? "max-w-5xl" : "max-w-3xl",
            )}
          >
            {tab === "apps" ? (
              <div data-testid="apps-list">
                <AppsGrid onOpenStore={openStore} onOpenDetails={(tile) => openDetails(tile.key)} />
              </div>
            ) : (
              <div data-testid="sites-tab">
                <SitesList environmentId={environmentId} sites={sites} />
              </div>
            )}
          </div>
        </div>
      </div>
      {programs.dialogs}
    </SidebarInset>
  );
}
