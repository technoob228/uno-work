/**
 * Home (`/computer`) — the start screen of the user's computer in Uno Work.
 *
 * Start work first: a greeting, the composer (a task typed here starts a chat
 * that sends it), what needs the person, "Continue", and widgets they arrange
 * (files, apps, recent chats…; see `home/`). The computer itself is one pill in
 * the header — on or asleep, how busy, Boost, Memory / cores, Sleep — and
 * "What's using my computer" (`?look=`) holds the live drill-down, what the
 * computer's apps wrote lately and the "For engineers" door.
 *
 * The apps: Uno, Files, Terminal, the App Store, then everything on the
 * computer — apps installed from the store, apps the person or Uno made
 * (registered in `~/.uno/apps`), and whatever the daemon found running: a VPN
 * in docker, a service, a web page on a port.
 *
 * Everything goes through this environment's daemon (`uno.computer.*`); the
 * browser never holds the account key. Discovery and the launchers work even
 * without an Uno account — only the cloud parts (power, App Store, showing on
 * the internet) need one.
 *
 * On a laptop daemon the home screen is the laptop's own; the account's cloud
 * computers can be picked to look at, which shows that computer's cloud view.
 */
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useRouter, useRouterState, useSearch } from "@tanstack/react-router";
import { isUsefulBackTarget, previousEntryPath } from "../../navigation/inAppBack";
import { ArrowLeftIcon, HouseIcon, MonitorIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useStore } from "../../store";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { useSpaceScope } from "../../spaces";
import { BoostControl } from "./BoostControl";
import { ChatInFolderDialog } from "./ChatInFolderDialog";
import { ComputerActivityCard } from "./ComputerActivityCard";
import { ComputerEngineersDoor } from "./ComputerEngineersDoor";
import type { BuiltInPrograms } from "./ComputerPrograms";
import { computerActivityQueryOptions } from "./computerQueries";
import { ComputerPill } from "./home/ComputerPill";
import { useOverviewComputers } from "./home/ComputersOverview";
import { HomeTerminalButton } from "./home/HomeTerminalButton";
import { useComputerLinkDown } from "./home/useComputerConnection";
import { useHomeComputer } from "./home/useHomeComputer";
import { HomeStart, useHomeLayout } from "./home/HomeStart";
import { HomeAgentSignIn } from "./home/HomeAgentSignIn";
import { isWebLite } from "../../lite/webLite";
import { ResourcesView } from "./resources/ResourcesView";
import type { ResourceLook } from "./resources/resourceModel";
import { NotetakerConfirmDialog, useNotetakerApp } from "./NotetakerBuiltIn";
import { hiddenMachineApps } from "./programModel";
import { catalogTemplates } from "./useProgramTiles";
import { useComputerProgramsDialogs } from "./useComputerProgramsDialogs";
import { useHomeLaunchers } from "./useHomeLaunchers";
import { useUnoAiArrivals } from "../../unoai/useUnoAiArrivals";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { useDevMode } from "../../devMode";

/** What `/computer` (and `/` in Work 2.0) accepts: `routes/_chat.computer.tsx`. */
interface HomeRouteSearch {
  readonly store?: "1";
  readonly app?: string;
  readonly look?: ResourceLook;
}

export function ComputerView() {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const activeEnvironmentId = useStore((state) => state.activeEnvironmentId);
  const environmentId = activeEnvironmentId ?? primaryEnvironmentId;
  const router = useRouter();
  // Back only to a screen inside Work — never to /setup, the landing or the console (WG-22).
  const canGoBack = useRouterState({
    select: (state) =>
      isUsefulBackTarget(
        previousEntryPath(state.location.state.__TSR_index),
        state.location.pathname,
      ),
  });
  const devMode = useDevMode();
  /** Only set when the daemon is not an Uno computer and the user picked one. */
  const linkDown = useComputerLinkDown(environmentId);

  // Home renders at `/` (Work 2.0) and at `/computer`: read the search loosely.
  const routeSearch = useSearch({ strict: false }) as HomeRouteSearch;
  const navigate = useNavigate();
  // "What's using your computer": this machine's own daemon reads it.
  const look = routeSearch.look;
  const openLook = (next: ResourceLook, replace = false) =>
    void navigate({ to: "/computer", search: { look: next }, replace });

  const home = useHomeComputer({
    environmentId,
    boxId: null,
    onOpenLook: (next) => openLook(next),
  });
  const {
    stateQuery,
    computer,
    box,
    computerOn,
    load,
    boostControls,
    boosting,
    openResize,
    homeComputer,
  } = home;
  const hasBox = box !== null;
  const activityQuery = useQuery(computerActivityQueryOptions(environmentId, null, hasBox));
  const launchers = useHomeLaunchers(environmentId);
  const overviewComputers = useOverviewComputers();
  // A space is its computer: its Terminal has nowhere else to go.
  const terminalComputers = useSpaceScope() === null ? overviewComputers : [];
  // The console's first message / a Uno AI chat moving to this computer.
  useUnoAiArrivals(environmentId, launchers.startTask);
  const [folderOpen, setFolderOpen] = useState(false);
  const layout = useHomeLayout();
  const hasDriveApp = "/drive" in (router.routesByPath as unknown as Record<string, unknown>);
  const onDrive = hasDriveApp
    ? computer?.linked
      ? () => router.history.push("/drive")
      : null
    : undefined;
  const programs = useComputerProgramsDialogs({
    environmentId,
    hasBox,
    computerOn,
    // The machine's size (what the console compares against), else what it reports.
    memTotalMb: box?.ramMb || load?.memTotalMb || null,
    onOpenDrive: onDrive,
  });
  const {
    tiles,
    catalog,
    machineAppsQuery,
    appAction,
    installs,
    setStoreOpen,
    openDetails,
    openTile,
  } = programs;

  const hasFilesApp = "/files" in (router.routesByPath as unknown as Record<string, unknown>);
  // Uno Notetaker next to Uno Drive: added with one click, then an app like the others.
  const notetaker = useNotetakerApp({
    installs,
    tiles,
    computer: {
      loading: stateQuery.isPending,
      linked: computer?.linked === true,
      hasBox,
      computerOn,
      templates: catalogTemplates(catalog),
    },
    onOpen: (tile) => openTile(tile),
    onDetails: (tile) => openDetails(tile.key),
  });
  const builtIns: BuiltInPrograms = {
    onNewChat: () => void launchers.newChat(),
    onChatInFolder: () => setFolderOpen(true),
    onFiles: hasFilesApp ? () => router.history.push("/files") : null,
    onDrive,
    notetaker,
    onTerminal: () => void launchers.openTerminal(),
    onAppStore: programs.storeAvailable ? () => setStoreOpen(true) : null,
    appStoreHint: !computer?.linked
      ? "Needs your Uno account"
      : !hasBox
        ? "On Uno computers"
        : catalog?.availability === "unavailable"
          ? "Coming soon"
          : null,
  };

  // ⚙ of an app from the sidebar / Apps & sites lands here with ?app=<tile key>.
  useEffect(() => {
    if (!routeSearch.app) return;
    openDetails(routeSearch.app);
    void navigate({ to: "/computer", search: {}, replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once per arrival
  }, [navigate, routeSearch.app]);

  // The sidebar's "App Store" row lands here with ?store=1.
  const storeAvailable = builtIns.onAppStore !== null;
  useEffect(() => {
    if (routeSearch.store !== "1" || !storeAvailable) return;
    setStoreOpen(true);
    void navigate({ to: "/computer", search: {}, replace: true });
  }, [navigate, routeSearch.store, setStoreOpen, storeAvailable]);

  const boostNode =
    boostControls && (home.power === "on" || boosting) ? (
      <BoostControl controls={boostControls} computerName={home.name} />
    ) : null;

  const pill = (
    <ComputerPill
      computer={homeComputer}
      loading={stateQuery.isPending || home.nameLoading}
      environmentId={environmentId}
      computers={overviewComputers}
    />
  );

  const notices = (
    <>
      {/* While the link is down the chip in the header says so — no big notice for a reconnect. */}
      {stateQuery.isError && !linkDown ? (
        <Notice title="This screen can't reach your computer right now">
          {stateQuery.error instanceof Error ? stateQuery.error.message : null} It will try again by
          itself.
        </Notice>
      ) : null}
      {stateQuery.isSuccess && !computer?.linked ? <UnlinkedNote /> : null}
    </>
  );

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-x-hidden bg-background">
        <header className="border-b border-border px-3 py-2 sm:px-5 sm:py-3">
          <div className="flex min-h-8 items-center gap-2">
            <SidebarShowButton />
            {canGoBack && !look ? (
              // Rama 26.09: "from Home there's no way back to where I was".
              <Button
                size="xs"
                variant="ghost"
                onClick={() => window.history.back()}
                aria-label="Back"
                data-testid="home-back"
              >
                <ArrowLeftIcon className="size-3.5" />
                <span className="hidden sm:inline">Back</span>
              </Button>
            ) : null}
            <>
              {/* 01.10: no "Home" title in the simple start screen — it's the
                    logo and "New chat"; Dev mode keeps it. */}
              {devMode ? (
                <>
                  <HouseIcon className="size-4 text-muted-foreground" />
                  <span className="text-sm font-medium text-foreground">Home</span>
                </>
              ) : null}
              <div className="ml-auto flex min-w-0 items-center gap-1.5">
                <HomeTerminalButton
                  computers={terminalComputers}
                  homeId={environmentId}
                  linkDown={linkDown}
                  onOpen={() => void launchers.openTerminal()}
                />
                {pill}
              </div>
            </>
          </div>
        </header>

        <div className="flex-1 overflow-y-auto p-4 sm:p-6">
          {look ? (
            <ResourcesView
              environmentId={environmentId}
              look={look}
              onLookChange={(next) => openLook(next, true)}
              onBack={() => void navigate({ to: "/computer", search: {} })}
              onResize={openResize}
              onAskUno={launchers.askUno}
              boost={boostNode}
              footer={
                box ? (
                  <>
                    <ComputerActivityCard
                      activity={activityQuery.data}
                      loading={activityQuery.isPending}
                    />
                    <ComputerEngineersDoor box={box} />
                  </>
                ) : null
              }
            />
          ) : (
            <>
              {isWebLite ? null : <HomeAgentSignIn />}
              <HomeStart
                environmentId={environmentId}
                layout={layout}
                computer={homeComputer}
                notices={notices}
                builtIns={builtIns}
                tiles={tiles}
                machineApps={machineAppsQuery.data?.apps ?? []}
                appsLoading={machineAppsQuery.isPending}
                machineAppsLoaded={machineAppsQuery.isSuccess}
                onOpenTile={openTile}
                onTileDetails={(tile) => openDetails(tile.key)}
                hiddenApps={hiddenMachineApps(machineAppsQuery.data?.apps ?? [])}
                unhidingId={
                  appAction.isPending && appAction.variables?.action === "unhide"
                    ? appAction.variables.appId
                    : null
                }
                onUnhide={(appId) => appAction.mutate({ appId, action: "unhide" })}
                onStartTask={launchers.startTask}
                onAskUno={launchers.askUno}
              />
            </>
          )}
        </div>
      </div>

      {home.dialogs}

      <NotetakerConfirmDialog notetaker={notetaker} />

      {programs.dialogs}

      <ChatInFolderDialog
        environmentId={environmentId}
        open={folderOpen}
        onOpenChange={setFolderOpen}
        onStart={launchers.chatInFolder}
      />
    </SidebarInset>
  );
}

function UnlinkedNote() {
  return (
    <p className="text-xs text-muted-foreground">
      This computer has no access to your Uno account right now, so it can't turn itself on and off
      or add apps. Give it access in{" "}
      <Link
        to="/settings/computer-access"
        className="text-primary underline-offset-4 hover:underline"
      >
        Settings → Computer access
      </Link>
      .
    </p>
  );
}

function Notice({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <div className="rounded-3xl border border-border/60 bg-card/40 p-7">
      <div className="flex size-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
        <MonitorIcon className="size-6" />
      </div>
      <h1 className="mt-4 text-xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-muted-foreground">{children}</p>
    </div>
  );
}
