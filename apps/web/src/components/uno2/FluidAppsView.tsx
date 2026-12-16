/**
 * Apps (`/apps`, Work 2.0 — WORK_V2_SIMPLIFICATION.md §2): the Launchpad grid
 * Misha approved (`AppsGrid`: Uno Drive, Uno Notetaker, Terminal, App Store,
 * then every real app) and, on the second tab, the sites on Uno Hosting
 * (`SitesList`). Only real apps — nothing is listed that isn't there.
 *
 * Every connected computer's apps are here (Misha 14.12: the account, not one
 * computer): this computer's first, then the others'; with more than one
 * computer each tile says, small, where it lives. Every tile has the same ⋯
 * as the sidebar (Open · Stop / Start · Details… · Remove…).
 *
 * The App Store and an app's settings (⚙) open right here as dialogs
 * (`useComputerProgramsDialogs`, the same ones Home opens), also from a link:
 * `/apps?store=1`, `/apps?app=<tile key>`. Tabs stay on `/apps`
 * (`?tab=sites`), never bouncing through `/sites`.
 *
 * @module components/uno2/FluidAppsView
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import { cn } from "../../lib/utils";
import { useInvisibleBaseHost } from "../../uno2/useCloudSession";
import { isInvisibleBaseHost, useConnectedComputersSummary } from "../../uno2/useUno2Computers";
import type { ConnectedComputer } from "../../uno2/types";
import { HiddenPrograms, ProgramIcon, TileShell } from "../computer/ComputerPrograms";
import { appPrimaryAction } from "../computer/appPrimaryAction";
import { hiddenMachineApps, type ProgramTile } from "../computer/programModel";
import { AppsGrid } from "../sites/AppsGrid";
import { isNotetakerTile } from "../computer/notetakerApp";
import { filterAppsBySearch, isTerminalApp, looksLikeNotetakerApp } from "../sites/appsGridModel";
import { SitesList } from "../sites/SitesListView";
import type { AppsRouteSearch, AppsSitesTab } from "../sites/sitesModel";
import { useWorkSites } from "../sites/useWorkSites";
import { useWorkspacePins } from "../../blocks/useWorkspacePins";
import type { WorkspacePinItemOp } from "../../uno2/types";
import { SidebarInset } from "../ui/sidebar";
import { toastManager } from "../ui/toast";
import {
  AppActionsMenu,
  AppDialogsHost,
  type AppDialogRequest,
  programTileActions,
  useComputerPrograms,
} from "./AppActions";
import { Uno2TopBar } from "./uno2Layout";

/**
 * The account's computers whose apps the Launchpad lists besides this one:
 * connected and on, not the machines that only keep AI sign-ins.
 */
export function otherAppComputers(
  computers: readonly ConnectedComputer[],
  activeEnvironmentId: string | null,
  isBaseHost: (computer: ConnectedComputer) => boolean = isInvisibleBaseHost,
): readonly (ConnectedComputer & { readonly environmentId: string })[] {
  return computers.flatMap((computer) => {
    const environmentId = computer.environmentId ?? null;
    if (environmentId === null || environmentId === activeEnvironmentId) return [];
    if (isBaseHost(computer) || computer.source !== "daemon") return [];
    if (computer.status !== "online") return [];
    return [{ ...computer, environmentId }];
  });
}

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

/** Another computer's apps, as tiles in the same grid: its name under each. */
function OtherComputerTiles(props: {
  readonly environmentId: EnvironmentId;
  readonly name: string;
  readonly query: string;
  readonly onDialog: (request: AppDialogRequest) => void;
  /** What is installed here that a built-in tile would repeat (Notetaker, a terminal). */
  readonly onInstalled: (
    environmentId: string,
    installed: { readonly notetaker: boolean; readonly terminal: boolean },
  ) => void;
}) {
  const { environmentId, onDialog, onInstalled } = props;
  const programs = useComputerPrograms(environmentId);
  const workspacePins = useWorkspacePins();
  const shown = filterAppsBySearch(programs.tiles, props.query);
  const notetaker = programs.tiles.some(
    (tile) => isNotetakerTile(tile) || looksLikeNotetakerApp(tile),
  );
  const terminal = programs.tiles.some((tile) => isTerminalApp(tile));
  useEffect(() => {
    onInstalled(environmentId, { notetaker, terminal });
  }, [environmentId, notetaker, onInstalled, terminal]);
  const power = (appId: string, action: "start" | "stop") =>
    programs.appAction.mutate({ appId, action });
  return (
    <>
      {shown.map((tile) => {
        const action = appPrimaryAction(tile);
        const pinOp: WorkspacePinItemOp | null = tile.openUrl
          ? {
              kind: "app",
              app_id: tile.machineApp?.id ?? tile.key,
              url: tile.openUrl,
              label: tile.name,
              env_id: environmentId,
            }
          : null;
        const pin = pinOp
          ? {
              pinned: workspacePins.isPinned(pinOp),
              onToggle: () => workspacePins.toggle(pinOp),
            }
          : null;
        return (
          <TileShell
            key={`${environmentId}:${tile.key}`}
            label={tile.name}
            caption={props.name}
            captionWithStatus
            status={tile.status}
            title={[tile.name, props.name, tile.openUrl].filter(Boolean).join("\n")}
            action={action}
            icon={
              <ProgramIcon
                name={tile.name}
                icon={tile.icon}
                iconImage={tile.iconImage}
                templateId={tile.templateId}
              />
            }
            onClick={() => programs.openTile(tile)}
            onDetails={() => onDialog({ environmentId, appId: tile.key, intent: "details" })}
            {...(pin ? { pin } : {})}
            menu={
              <AppActionsMenu
                name={tile.name}
                actions={programTileActions(tile, {
                  open: (target) => programs.primary.run(target),
                  pin: () => pin,
                  power,
                  busy: programs.appAction.isPending,
                  details: (target) =>
                    onDialog({ environmentId, appId: target.key, intent: "details" }),
                  remove: (target) =>
                    onDialog({ environmentId, appId: target.key, intent: "remove" }),
                })}
              />
            }
          />
        );
      })}
    </>
  );
}

export function FluidAppsView() {
  const search = useSearch({ strict: false }) as AppsRouteSearch;
  const tab: AppsSitesTab = search.tab ?? "apps";
  const navigate = useNavigate();
  const router = useRouter();
  const machine = useActiveMachine();
  const environmentId = machine.environmentId;

  const hasDriveApp = "/drive" in (router.routesByPath as unknown as Record<string, unknown>);
  const openDrive = useCallback(() => void navigate({ to: "/drive" }), [navigate]);
  const programs = useComputerPrograms(environmentId, hasDriveApp ? openDrive : null);
  const workspacePins = useWorkspacePins();
  const { openDetails, setStoreOpen, storeAvailable, stateQuery, hasBox } = programs;

  // Every connected computer of the account, not only this one (Misha 14.12).
  const { computers } = useConnectedComputersSummary();
  const isBaseHost = useInvisibleBaseHost();
  const others = useMemo(
    () => otherAppComputers(computers, environmentId, isBaseHost),
    [computers, environmentId, isBaseHost],
  );
  // Only show the per-tile computer caption when apps from multiple online computers are mixed in the grid.
  const shortComputerLabel = (name: string | null | undefined): string | null => {
    const trimmed = name?.trim();
    if (!trimmed) return null;
    return trimmed.replace(/\s*\(\d+\)$/, "");
  };
  const where =
    others.length > 0
      ? shortComputerLabel(
          computers.find((computer) => computer.environmentId === environmentId)?.name,
        )
      : null;
  const [dialog, setDialog] = useState<AppDialogRequest | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);
  const [unhidingId, setUnhidingId] = useState<string | null>(null);
  const [installedByComputer, setInstalledByComputer] = useState<
    Readonly<Record<string, { readonly notetaker: boolean; readonly terminal: boolean }>>
  >({});
  const onInstalled = useCallback(
    (id: string, installed: { readonly notetaker: boolean; readonly terminal: boolean }) =>
      setInstalledByComputer((prev) => {
        const was = prev[id];
        if (was && was.notetaker === installed.notetaker && was.terminal === installed.terminal) {
          return prev;
        }
        return { ...prev, [id]: installed };
      }),
    [],
  );
  const shownOthers = new Set(others.map((computer) => computer.environmentId));
  const installedElsewhere = Object.entries(installedByComputer).reduce(
    (acc, [id, installed]) =>
      shownOthers.has(id)
        ? {
            notetaker: acc.notetaker || installed.notetaker,
            terminal: acc.terminal || installed.terminal,
          }
        : acc,
    { notetaker: false, terminal: false },
  );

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

  // This computer's tiles: Details in place; Remove through v1's dialog.
  const tileMenu = (tile: ProgramTile): ReactNode => (
    <AppActionsMenu
      name={tile.name}
      actions={programTileActions(tile, {
        open: (target) => programs.primary.run(target),
        pin: (target) => {
          if (!target.openUrl) return null;
          const op: WorkspacePinItemOp = {
            kind: "app",
            app_id: target.machineApp?.id ?? target.key,
            url: target.openUrl,
            label: target.name,
            ...(environmentId ? { env_id: environmentId } : {}),
          };
          return {
            pinned: workspacePins.isPinned(op),
            onToggle: () => workspacePins.toggle(op),
          };
        },
        power: (appId, action) => programs.appAction.mutate({ appId, action }),
        busy: programs.appAction.isPending,
        details: (target) => openDetails(target.key),
        remove: (target) =>
          environmentId
            ? setDialog({ environmentId, appId: target.key, intent: "remove" })
            : openDetails(target.key),
      })}
    />
  );

  const hidden = hiddenMachineApps(programs.machineAppsQuery.data?.apps ?? []);
  const unhide = (appId: string) => {
    setUnhidingId(appId);
    programs.appAction.mutate(
      { appId, action: "unhide" },
      { onSettled: () => setUnhidingId(null) },
    );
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
        <Uno2TopBar bordered>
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
              <div data-testid="apps-list" className="flex flex-col gap-4">
                <AppsGrid
                  onOpenStore={openStore}
                  onOpenDetails={(tile) => openDetails(tile.key)}
                  tileMenu={tileMenu}
                  where={where}
                  installedElsewhere={installedElsewhere}
                  {...(others.length > 0
                    ? {
                        moreTiles: (query: string) =>
                          others.map((computer) => (
                            <OtherComputerTiles
                              key={computer.environmentId}
                              environmentId={computer.environmentId as EnvironmentId}
                              name={computer.name}
                              query={query}
                              onDialog={setDialog}
                              onInstalled={onInstalled}
                            />
                          )),
                      }
                    : {})}
                />
                <HiddenPrograms
                  hidden={hidden}
                  unhidingId={unhidingId}
                  onUnhide={unhide}
                  appWords
                  className="px-1 text-xs text-muted-foreground"
                />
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
      <AppDialogsHost request={dialog} onDone={closeDialog} />
    </SidebarInset>
  );
}
