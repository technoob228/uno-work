/**
 * `/app?url=…&name=…` — one of the computer's apps, open inside Uno Work.
 *
 * The bar above the app keeps the way back and the ways out in one place:
 * Home (the computer's desktop), the app's name and address, then Reload,
 * Pin, "Beside a chat" (moves it to the right panel next to your last chat),
 * "New tab" and "Full screen". Full screen covers the whole window and leaves
 * a small pill with Home and "Exit full screen" — never a dead end.
 *
 * Only addresses of this computer's apps (or pinned apps) are framed: a
 * crafted link can't dress an arbitrary site in Uno's chrome.
 *
 * `/app?app=<tile key>` opens one of the computer's apps by its tile, like a
 * PC (Misha 16.10): "Starting…" while it starts, then the app — framed when
 * this browser reaches its address; an app only the computer reaches comes
 * from its port's address (ComputerAppFrame, P16 28.10 — never the agent's
 * browser by itself). Its settings are the ⚙ in the bar.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { getRouteApi, useNavigate } from "@tanstack/react-router";
import {
  ExternalLinkIcon,
  HouseIcon,
  Maximize2Icon,
  Minimize2Icon,
  PanelRightIcon,
  PinIcon,
  PinOffIcon,
  RotateCwIcon,
  SettingsIcon,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";

import { cn } from "../../lib/utils";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { useActiveMachine } from "../../hooks/useActiveMachine";
import { useNavStore } from "../../navigation/navStore";
import { useGoHome } from "../../navigation/useGoHome";
import { useOpenApp } from "../../navigation/useOpenApp";
import { usePins } from "../../navigation/usePins";
import { ProgramIcon } from "../computer/ComputerPrograms";
import { computerLocalUrl } from "../computer/appPrimaryAction";
import {
  appSignInApi,
  MACHINE_APPS_ON_SCREEN_MS,
  machineAppActionMutationOptions,
} from "../computer/computerQueries";
import { useStartingAppId } from "../computer/useAppPrimaryAction";
import { isNotetakerTile } from "../computer/notetakerApp";
import { useProgramTiles } from "../computer/useProgramTiles";
import { Button } from "../ui/button";
import { SidebarInset } from "../ui/sidebar";
import { Spinner } from "../ui/spinner";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { AppFrame } from "./AppFrame";
import { ComputerAppFrame } from "./ComputerAppFrame";
import { appHost, belongsToComputer } from "./appAddress";
import { useWorkspaceComputers } from "./useWorkspaceComputers";
import { placeApp, type AppInstance } from "./workspaceApps";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";

const routeApi = getRouteApi("/_chat/app");

export function AppView() {
  const search = routeApi.useSearch();
  const active = useActiveMachine();
  // One big computer: the app opens on whichever computer it is, not only the active one.
  const workspace = useWorkspaceComputers();
  const placement = useMemo(
    () =>
      placeApp({
        key: search.app,
        url: search.url,
        explicit: search.env as EnvironmentId | undefined,
        active: active.environmentId,
        computers: workspace.computers,
      }),
    [active.environmentId, search.app, search.env, search.url, workspace.computers],
  );
  const environmentId = placement.environmentId;
  const here =
    placement.instances[0]?.environmentId === environmentId ? placement.instances[0] : null;
  const elsewhere = placement.instances.filter((entry) => entry.environmentId !== environmentId);
  const programTiles = useProgramTiles(environmentId, MACHINE_APPS_ON_SCREEN_MS);
  const { tiles } = programTiles;
  const loading = programTiles.loading || workspace.loading;
  const navigate = useNavigate();
  const startingId = useStartingAppId();
  // Opened by its tile: the address comes from the app once it runs.
  const byKey = search.app
    ? (tiles.find((candidate) => candidate.key === search.app) ?? null)
    : null;
  const running = byKey?.status === "running";
  const localUrl = byKey && running && !byKey.openUrl ? computerLocalUrl(byKey) : null;
  const url = search.url ?? (running ? (byKey?.openUrl ?? localUrl) : null) ?? null;
  const onComputer = url !== null && url === localUrl && environmentId !== null;
  const name = search.name?.trim() || byKey?.name || (url ? appHost(url) : "App");
  const { pins, isPinned, toggle } = usePins();
  const { openBeside, openInNewTab } = useOpenApp();
  const goHome = useGoHome();
  const fullscreen = useNavStore((state) => state.appFullscreen);
  const setFullscreen = useNavStore((state) => state.setAppFullscreen);
  const [reloadKey, setReloadKey] = useState(0);

  const tile = useMemo(() => {
    if (byKey) return byKey;
    if (!url) return null;
    return tiles.find((candidate) => belongsToComputer(url, [candidate.openUrl])) ?? null;
  }, [byKey, tiles, url]);
  const icon = search.icon ?? tile?.icon ?? null;
  // Uno Notetaker's Connect buttons reach Uno Work's sign-in from its frame.
  const notetaker = tile !== null && isNotetakerTile(tile);
  const known = useMemo(
    () =>
      url !== null &&
      (onComputer ||
        belongsToComputer(url, [
          ...tiles.map((candidate) => candidate.openUrl),
          ...pins.filter((pin) => pin.kind === "app").map((pin) => pin.target),
        ])),
    [onComputer, pins, tiles, url],
  );

  // Leaving the app (Home, another screen) always ends full screen.
  useEffect(() => () => setFullscreen(false), [setFullscreen]);

  const pinned = url ? isPinned("app", url) : false;
  const app = url ? { url, name, icon, ...(onComputer ? { environmentId } : {}) } : null;

  const openSettings = byKey
    ? () => void navigate({ to: "/computer", search: { app: byKey.key } })
    : null;
  // Not running and it can start here: the window starts it, once, and says "Starting…".
  const queryClient = useQueryClient();
  const start = useMutation(machineAppActionMutationOptions(environmentId, queryClient));
  const startedFor = useRef<string | null>(null);
  const machineApp = byKey?.machineApp ?? null;
  const canStartHere =
    machineApp !== null &&
    machineApp.canStart &&
    (byKey?.status === "stopped" || byKey?.status === "failed" || byKey?.status === "unknown");
  const startMutate = start.mutate;
  useEffect(() => {
    if (!canStartHere || !machineApp || startedFor.current === machineApp.id) return;
    if (startingId === machineApp.id) return;
    startedFor.current = machineApp.id;
    startMutate({ appId: machineApp.id, action: "start" });
  }, [canStartHere, machineApp, startMutate, startingId]);
  const startError =
    start.isError && startedFor.current === machineApp?.id
      ? start.error instanceof Error
        ? start.error.message
        : String(start.error)
      : null;
  const starting =
    byKey !== null &&
    !running &&
    startError === null &&
    (byKey.status === "installing" ||
      canStartHere ||
      (startingId !== null && startingId === machineApp?.id));

  // An App Store app with Sign in with Uno: the window loads its one-time
  // sign-in link first and lands in the app signed in, no password. Asked at
  // the moment of opening (the link works once, for a minute); no link (older
  // console, app not ready) → the app's own address and its own sign-in.
  const store = tile?.storeApp ?? null;
  const signInDeployment =
    store?.sso && store.deploymentId !== null && known && !onComputer ? store.deploymentId : null;
  const signInLink = useQuery({
    queryKey: ["uno-app-sign-in-link", environmentId, signInDeployment, url],
    queryFn: () => appSignInApi(environmentId, null).openLink(signInDeployment!),
    enabled: signInDeployment !== null && environmentId !== null,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const firstSrc =
    signInLink.data?.signedIn && /^https?:\/\//.test(signInLink.data.url)
      ? signInLink.data.url
      : null;

  const frame =
    search.app && !byKey && loading ? (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    ) : search.app && !byKey ? (
      <Notice
        title={
          elsewhere.length > 0
            ? "It isn't on that computer right now"
            : "This app isn't on any of your computers that are on"
        }
      >
        {elsewhere.length > 0
          ? `It is on ${elsewhere.map((entry) => entry.label).join(", ")}: pick it under the name above.`
          : "Pick an app in the sidebar or on your Home screen."}
      </Notice>
    ) : byKey && starting ? (
      <div className="flex h-full items-center justify-center" data-testid="app-starting">
        <span className="inline-flex items-center gap-2 text-sm text-muted-foreground">
          <Spinner className="size-4" />
          {byKey.status === "installing" ? "Installing…" : "Starting…"}
        </span>
      </div>
    ) : byKey && !url ? (
      <Notice
        title={
          startError !== null || byKey.status === "failed"
            ? `${name} didn't start`
            : running
              ? `${name} has nothing to show`
              : `${name} isn't running`
        }
      >
        {startError ??
          (byKey.status === "failed"
            ? "It stopped with an error. Its settings have the details and Fix with Uno."
            : running
              ? "It runs without a window — a script or a bot. Its settings show what it does."
              : "This computer can't start it by itself. Its settings have Start and Fix with Uno.")}
        {openSettings ? (
          <div className="mt-4">
            <Button variant="outline" onClick={openSettings}>
              <SettingsIcon />
              Settings
            </Button>
          </div>
        ) : null}
      </Notice>
    ) : onComputer && url && environmentId ? (
      <ComputerAppFrame
        environmentId={environmentId}
        url={url}
        name={name}
        icon={icon}
        reloadKey={reloadKey}
        connectRequests={notetaker}
      />
    ) : !url ? (
      <Notice title="No app to open">Pick an app in the sidebar or on your Home screen.</Notice>
    ) : !known && loading ? (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    ) : !known ? (
      <Notice title="This address isn't one of this computer's apps">
        Uno Work only shows this computer's own apps inside it. You can still open{" "}
        <span className="font-mono text-foreground">{appHost(url)}</span> in a new browser tab.
        <div className="mt-4">
          <Button variant="outline" onClick={() => openInNewTab(url)}>
            <ExternalLinkIcon />
            Open in a new tab
          </Button>
        </div>
      </Notice>
    ) : signInDeployment !== null && signInLink.isPending ? (
      <div className="flex h-full items-center justify-center">
        <Spinner className="size-5 text-muted-foreground" />
      </div>
    ) : (
      <AppFrame
        url={url}
        name={name}
        icon={icon}
        reloadKey={reloadKey}
        firstSrc={firstSrc}
        connectRequests={notetaker}
      />
    );

  if (fullscreen && app && known) {
    return (
      <SidebarInset className="h-dvh min-h-0 overflow-hidden bg-background">
        <div className="fixed inset-0 z-50 bg-background">
          {frame}
          <div className="pointer-events-auto absolute top-2 left-1/2 z-10 flex -translate-x-1/2 items-center gap-0.5 rounded-full border border-border bg-popover/95 p-1 shadow-lg backdrop-blur">
            <PillButton label="Home" onClick={goHome}>
              <HouseIcon />
            </PillButton>
            <span className="flex items-center gap-1.5 px-1.5 text-xs font-medium text-foreground">
              <ProgramIcon
                name={name}
                icon={icon}
                iconImage={tile?.iconImage ?? null}
                templateId={tile?.templateId ?? null}
                className="size-5 rounded-md text-xs shadow-none ring-0"
              />
              <span className="max-w-[10rem] truncate">{name}</span>
            </span>
            {onComputer ? null : (
              <PillButton label="Open in a new tab" onClick={() => openInNewTab(app.url)}>
                <ExternalLinkIcon />
              </PillButton>
            )}
            <PillButton label="Exit full screen" onClick={() => setFullscreen(false)}>
              <Minimize2Icon />
            </PillButton>
          </div>
        </div>
      </SidebarInset>
    );
  }

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="drag-region flex h-[52px] shrink-0 items-center gap-1 border-b border-border px-2 sm:gap-1.5 sm:px-3 wco:h-[env(titlebar-area-height)]">
          <SidebarShowButton />
          <Button
            size="xs"
            variant="ghost"
            onClick={goHome}
            className="shrink-0 [-webkit-app-region:no-drag]"
            aria-label="Home"
          >
            <HouseIcon />
            <span className="max-sm:hidden">Home</span>
          </Button>
          <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border" />
          <ProgramIcon
            name={name}
            icon={icon}
            iconImage={tile?.iconImage ?? null}
            templateId={tile?.templateId ?? null}
            className="size-7 rounded-lg text-base shadow-none"
          />
          <div className="min-w-0 flex-1 leading-tight">
            <div className="truncate text-sm font-medium text-foreground">{name}</div>
            {url ? (
              <div className="truncate font-mono text-[11px] text-muted-foreground max-sm:hidden">
                {onComputer
                  ? `${appHost(url)} · on ${here?.label ?? "the computer"}`
                  : appHost(url)}
              </div>
            ) : null}
            <AlsoOn
              instances={elsewhere}
              onPick={(instance) =>
                void navigate({
                  to: "/app",
                  search: { ...search, env: instance.environmentId },
                })
              }
            />
          </div>
          {openSettings && !(app && known) ? (
            <BarButton label="Settings" onClick={openSettings}>
              <SettingsIcon />
            </BarButton>
          ) : null}
          {app && known ? (
            <div className="flex shrink-0 items-center gap-0.5 [-webkit-app-region:no-drag]">
              <BarButton label="Reload" onClick={() => setReloadKey((key) => key + 1)}>
                <RotateCwIcon />
              </BarButton>
              {onComputer ? null : (
                <BarButton
                  label={pinned ? "Unpin from the sidebar" : "Pin to the sidebar"}
                  active={pinned}
                  onClick={() =>
                    toggle({ kind: "app", title: name, target: app.url, icon: icon ?? null })
                  }
                >
                  {pinned ? <PinOffIcon /> : <PinIcon />}
                </BarButton>
              )}
              <BarButton
                label="Open beside a chat"
                className="max-md:hidden"
                onClick={() => openBeside(app)}
              >
                <PanelRightIcon />
              </BarButton>
              {onComputer ? null : (
                <BarButton
                  label="Open in a new tab (if the app can't keep you signed in here)"
                  onClick={() => openInNewTab(app.url)}
                >
                  <ExternalLinkIcon />
                </BarButton>
              )}
              <BarButton label="Full screen" onClick={() => setFullscreen(true)}>
                <Maximize2Icon />
              </BarButton>
              {openSettings ? (
                <BarButton label="Settings" onClick={openSettings}>
                  <SettingsIcon />
                </BarButton>
              ) : null}
            </div>
          ) : null}
        </header>
        <div className="relative min-h-0 flex-1">{frame}</div>
      </div>
    </SidebarInset>
  );
}

/** "Also on Mac": the same app on the person's other computers, one click to switch. */
function AlsoOn({
  instances,
  onPick,
}: {
  instances: ReadonlyArray<AppInstance>;
  onPick: (instance: AppInstance) => void;
}) {
  const reachable = instances.filter((entry) => entry.online);
  if (reachable.length === 0) return null;
  return (
    <div className="flex items-center gap-1 truncate text-[11px] text-muted-foreground [-webkit-app-region:no-drag]">
      <span>Also on</span>
      {reachable.map((instance) => (
        <button
          key={instance.environmentId}
          type="button"
          onClick={() => onPick(instance)}
          className="cursor-pointer rounded px-1 font-medium text-foreground underline-offset-2 hover:underline"
          title={instance.running ? `Running on ${instance.label}` : `Stopped on ${instance.label}`}
        >
          {instance.label}
        </button>
      ))}
    </div>
  );
}

function BarButton({
  label,
  onClick,
  active,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  active?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={label}
            aria-pressed={active}
            onClick={onClick}
            className={cn(active && "text-primary", className)}
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function PillButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={label}
            onClick={onClick}
            className="inline-flex size-7 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-accent hover:text-foreground [&_svg]:size-3.5"
          />
        }
      >
        {children}
      </TooltipTrigger>
      <TooltipPopup side="bottom">{label}</TooltipPopup>
    </Tooltip>
  );
}

function Notice({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="max-w-md text-center">
        <h2 className="text-base font-semibold text-foreground">{title}</h2>
        <div className="mt-2 text-sm leading-relaxed text-muted-foreground">{children}</div>
      </div>
    </div>
  );
}
