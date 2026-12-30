import { RecordingAutoSend } from "../screenRecording/RecordingAutoSend";
import { ScreenRecordingBar } from "../screenRecording/ScreenRecordingBar";
import { AppCommandRuntime } from "../appCommands/AppCommandRuntime";
import { DocumentDictationHost } from "../appCommands/DocumentDictationHost";
import {
  type EnvironmentId,
  type ServerLifecycleWelcomePayload,
  type ThreadId,
} from "@t3tools/contracts";
import { scopedProjectKey, scopeProjectRef } from "@t3tools/client-runtime";
import {
  Navigate,
  Outlet,
  createRootRouteWithContext,
  type ErrorComponentProps,
  useChildMatches,
  useLocation,
  useMatches,
  useNavigate,
} from "@tanstack/react-router";
import { usePlanLimitsFollowSignIns } from "../planRoom/usePlanLimitsFollowSignIns";
import { useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from "react";
import { QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";

import { APP_DISPLAY_NAME } from "../branding";
import { hideBootShell } from "../lib/bootShell";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { PageNotFound } from "../components/RouteDeadEnd";
import { DevModeSync } from "../components/DevModeSync";
import { SplashScreen } from "../components/SplashScreen";
import { StaleBundleNotice } from "../components/StaleBundleNotice";
import { UiUpdatedNotice } from "../components/UiUpdatedNotice";
import { CommandPalette } from "../components/CommandPalette";
import { SetupTourCoach } from "../components/setup/SetupTour";
import { ConnectComputerDialog } from "../components/localComputer/ConnectComputerDialog";
import { AddComputerWindow } from "../components/computersLifecycle/AddComputerWindow";
import { LifecycleConfirmDialogs } from "../components/computersLifecycle/ComputerActions";
import { useComputersLifecycleOn } from "../computersLifecycle/flag";
import { AccountComputersSync } from "../accountComputers/AccountComputersSync";
import { CloudAutoUpdateSync } from "../selfUpdate/CloudAutoUpdateSync";
import { ComputersLifecycleSync } from "../computersLifecycle/useComputers";
import { MacProjectChatsSync } from "../uno2/MacProjectChatsSync";
import { ImportProgress } from "../components/localComputer/ImportScreens";
import { NewProjectDialog } from "../components/newProject/NewProjectDialog";
import { ProjectUploadsPanel } from "../components/newProject/ProjectUploadsPanel";
import { WorkIntentBridge } from "../components/newProject/uploadAndAsk";
import {
  PreviewPaneProvider,
  useOptionalPreviewPane,
} from "../components/preview/PreviewPaneContext";
import { LinkRequestPromptDialog } from "../components/desktop/LinkRequestPromptDialog";
import { SshPasswordPromptDialog } from "../components/desktop/SshPasswordPromptDialog";
import { isElectron } from "../env";
import {
  SlowRpcAckToastCoordinator,
  WebSocketConnectionCoordinator,
  WebSocketConnectionSurface,
} from "../components/WebSocketConnectionSurface";
import { Button } from "../components/ui/button";
import {
  AnchoredToastProvider,
  stackedThreadToast,
  ToastProvider,
  toastManager,
} from "../components/ui/toast";
import { resolveAndPersistPreferredEditor } from "../editorPreferences";
import { readLocalApi } from "../localApi";
import "../reloadGuards";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  useSettings,
  useUpdateSettings,
} from "../hooks/useSettings";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { resolveFeatureFlag } from "../featureFlags";
import {
  decideDeviceSetup,
  decideFirstRunSetup,
  hasSeenWork2Setup,
  work2SetupSeenPatch,
} from "../components/onboarding/work2SetupOnce";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKeyFromPath,
} from "../logicalProject";
import {
  getServerConfigUpdatedNotification,
  ServerConfigUpdatedNotification,
  startServerStateSync,
  useServerConfig,
  useServerConfigUpdatedSubscription,
  useServerWelcomeSubscription,
} from "../rpc/serverState";
import { selectEnvironmentState, useStore } from "../store";
import { DraftId, useComposerDraftStore } from "../composerDraftStore";
import { useUiStateStore } from "../uiStateStore";
import { syncBrowserChromeTheme } from "../hooks/useTheme";
import {
  ensureEnvironmentConnectionBootstrapped,
  getPrimaryEnvironmentConnection,
  listSavedEnvironmentRecords,
  waitForSavedEnvironmentRegistryHydration,
  startEnvironmentConnectionService,
  useSavedEnvironmentRegistryStore,
} from "../environments/runtime";
import { startOutboxFlusher } from "../outbox/outboxFlusher";
import { startQueuedMessageSender } from "../queuedMessageSender";
import { configureClientTracing } from "../observability/clientTracing";
import {
  ensurePrimaryEnvironmentReady,
  getPrimaryKnownEnvironment,
  resolveInitialServerAuthGateState,
  updatePrimaryEnvironmentDescriptor,
  usePrimaryEnvironmentId,
} from "../environments/primary";
import { hasHostedPairingRequest, isHostedStaticApp } from "../hostedPairing";
import { isWebLite } from "../lite/flag";
import { isWebApp } from "../webMode";
import { LookApplier } from "../blocks/LookSettings";
import { LiteRoot } from "../lite/LiteShell";
import { EconomyPresenceBootstrap } from "../components/economy/EconomyPresence";
import { hasUnoAiArrival } from "../unoai/useUnoAiArrivals";
import { hasWorkIntent } from "../unoai/workIntent";
// `?agent=claude|codex` from /enter is read when this module loads, before
// any redirect drops it (Home opens that CLI's sign-in: HomeAgentSignIn).
import "../unoai/arrivedAgent";
import { isStageChannel, setServerUpdateChannel, useIsStageChannel } from "../unoChannel";
import { uno2QueryKeys, useFluidBots } from "../uno2/useUno2Data";
import { resolveBotProjectCwd } from "../mediaCapture/rawMediaRuntime";
import { useReportSummonProjectRoot } from "../components/uno2/useReportSummonProjectRoot";
import {
  DESKTOP_ACCOUNT_STATUS_QUERY_KEY,
  DesktopSignInGate,
  shouldUseDesktopStageSignInGate,
} from "../components/uno2/DesktopSignInGate";
import { UnsentMessagesResender } from "../components/uno2/UnsentMessagesResender";
import { pushSummonVisual, summonVisualToPreviewFile } from "../components/uno2/summonVisualStore";
import { WorkHotkeysBridge } from "../components/uno2/WorkHotkeysBridge";
import { botPanelThreadId } from "../components/uno2/useBotWorkspacePanel";

export const Route = createRootRouteWithContext<{
  queryClient: QueryClient;
}>()({
  beforeLoad: async ({ location }) => {
    // Web lite: the account is the whole app — no machine to wait for, no
    // server auth, no saved environments (see lite/webLite.ts).
    if (isWebLite) {
      return {
        authGateState: {
          status: "account-only",
        } as const,
      };
    }

    if (location.pathname === "/pair" && hasHostedPairingRequest(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-pairing",
        } as const,
      };
    }

    if (isHostedStaticApp(new URL(window.location.href))) {
      await waitForSavedEnvironmentRegistryHydration();
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    const [primaryDescriptor, , authGateState] = await Promise.all([
      ensurePrimaryEnvironmentReady(),
      ensureClientSettingsHydrated(),
      resolveInitialServerAuthGateState(),
    ]);
    // The welcome / server config pick this same computer ~0.5 s later
    // (EventRouter); until then every screen keyed on the active computer drew
    // its "none yet" state first — the sidebar's "Add a project" that turned
    // into grey rows, then into the list (S6 29.10). Pick it now; a computer
    // the person already switched to is kept.
    if (
      authGateState.status === "authenticated" &&
      useStore.getState().activeEnvironmentId === null
    ) {
      useStore.getState().setActiveEnvironmentId(primaryDescriptor.environmentId);
    }

    // Not a `throw redirect(...)`: after pairing, the client navigates
    // /pair → / with the root match reused, and a redirect thrown from the
    // ROOT beforeLoad left a match TanStack Router renders by throwing its
    // (already cleared) load promise — `throw undefined`, uncaught, and React
    // unmounted the whole app. That was the blank first visit that a reload
    // "fixed". RootRouteView navigates instead.
    const skipDesktopStageOnboarding =
      isElectron && isStageChannel() && Boolean(window.desktopBridge?.unoAccount);
    const clientSettings = getClientSettings();
    const setupDecision = decideFirstRunSetup({
      authenticated: authGateState.status === "authenticated",
      skipDesktopStageOnboarding,
      // A Uno AI chat moving here / the console's first message / the console's
      // "Upload a project" (?do=upload): straight to Home, which acts on it.
      arrivingWithIntent: hasUnoAiArrival() || hasWorkIntent(),
      pathname: location.pathname,
      onboardingCompleted: clientSettings.onboardingCompleted,
      featureFlags: clientSettings.featureFlags,
      unoWorkV2: resolveFeatureFlag(clientSettings.featureFlags, "unoWorkV2"),
    });

    return {
      authGateState,
      needsOnboarding: setupDecision === "first-run",
      // Onboarded before the Work 2.0 setup existed: it opens once, as a re-run.
      needsWork2SetupOnce: setupDecision === "work2-once",
    };
  },
  component: RootRouteView,
  // While beforeLoad talks to the machine, keep showing the same splash as
  // index.html's boot shell — React has already replaced it, and without a
  // pending view the first visit rendered a blank page until it resolved.
  pendingComponent: SplashScreen,
  pendingMs: 0,
  pendingMinMs: 0,
  errorComponent: RootRouteErrorView,
  notFoundComponent: PageNotFound,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

/** Every screen wears the account's look (Lite, onboarding and the app shell alike). */
function RootRouteView() {
  return (
    <>
      <LookApplier />
      <RootRouteScreens />
    </>
  );
}

function RootRouteScreens() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const childRouteId = useChildMatches({ select: (matches) => matches[0]?.routeId });
  const lifecycleOn = useComputersLifecycleOn();
  const stageChannel = useIsStageChannel();
  const context = Route.useRouteContext();
  const { authGateState } = context;
  const useDesktopStageSignInGate = shouldUseDesktopStageSignInGate({
    isElectron,
    stageChannel,
    hasDesktopAccount: Boolean(window.desktopBridge?.unoAccount),
    pathname,
  });
  const desktopAccountQuery = useQuery({
    queryKey: DESKTOP_ACCOUNT_STATUS_QUERY_KEY,
    queryFn: () => window.desktopBridge!.unoAccount!.status(),
    enabled: useDesktopStageSignInGate,
    staleTime: 0,
  });
  // The context is computed when the app loads; finishing the welcome screen
  // flips the live setting, which wins (otherwise the first navigation after
  // the welcome bounced back to it).
  const onboardingCompleted = useSettings((settings) => settings.onboardingCompleted);
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const needsOnboarding =
    !useDesktopStageSignInGate &&
    "needsOnboarding" in context &&
    context.needsOnboarding === true &&
    !onboardingCompleted;
  // Live too: the setup marks itself seen as it opens, so later navigations pass.
  const work2SetupSeen = useSettings((settings) => hasSeenWork2Setup(settings.featureFlags));
  const needsWork2SetupOnce =
    !needsOnboarding &&
    !useDesktopStageSignInGate &&
    unoWorkV2 &&
    "needsWork2SetupOnce" in context &&
    context.needsWork2SetupOnce === true &&
    onboardingCompleted &&
    !work2SetupSeen;
  const primaryEnvironmentAuthenticated = authGateState.status === "authenticated";

  // The first real screen is in this commit: the index.html splash goes
  // before the browser paints it (lib/bootShell.ts).
  useLayoutEffect(() => {
    hideBootShell();
    // The real app shell is up (not the error/fatal screen): the desktop
    // shell's over-the-air UI health check reads this (apps/desktop/src/uiOta).
    document.documentElement.dataset.unoMounted = "1";
  }, []);

  useEffect(() => {
    const frame = window.requestAnimationFrame(() => {
      syncBrowserChromeTheme();
    });
    return () => {
      window.cancelAnimationFrame(frame);
    };
  }, [pathname]);

  if (authGateState.status === "account-only") {
    return <LiteRoot />;
  }

  if (useDesktopStageSignInGate) {
    if (desktopAccountQuery.isPending) {
      return <SplashScreen />;
    }
    if (desktopAccountQuery.data?.signedIn !== true) {
      return (
        <ToastProvider>
          <AnchoredToastProvider>
            {primaryEnvironmentAuthenticated ? <ServerStateBootstrap /> : null}
            <EnvironmentConnectionManagerBootstrap />
            <DesktopSignInGate onSignedIn={() => void desktopAccountQuery.refetch()} />
          </AnchoredToastProvider>
        </ToastProvider>
      );
    }
  }

  // Work 2.0 unifies Web & Desktop on `/onboarding`; v1 browser keeps `/setup`.
  if (
    needsOnboarding &&
    pathname !== "/onboarding" &&
    pathname !== "/pair" &&
    pathname !== "/summon"
  ) {
    if (isWebApp && !unoWorkV2) {
      if (pathname !== "/setup") {
        return <Navigate to="/setup" search={{ step: "welcome" }} replace />;
      }
    } else {
      return (
        <ToastProvider>
          <AnchoredToastProvider>
            {primaryEnvironmentAuthenticated ? <ServerStateBootstrap /> : null}
            <EnvironmentConnectionManagerBootstrap />
            <FirstRunOnThisDevice />
          </AnchoredToastProvider>
        </ToastProvider>
      );
    }
  }
  if (
    needsWork2SetupOnce &&
    pathname !== "/onboarding" &&
    pathname !== "/pair" &&
    pathname !== "/summon"
  ) {
    return <Navigate to="/onboarding" search={{ rerun: "1" }} replace />;
  }

  // Pairing and onboarding render without the app shell, but they still need
  // a live connection to the primary machine: onboarding shows the machine's
  // label, probes and installs agents, and validates the Uno key over RPC.
  // Without these bootstraps every step sat on "connecting…" forever.
  // Gate on the committed child match (not pending `pathname`) so the outgoing
  // `_chat` / `/settings` route never loses `<SidebarProvider>` mid-transition.
  const isBareShellRoute =
    childRouteId === "/pair" ||
    childRouteId === "/onboarding" ||
    childRouteId === "/summon" ||
    (childRouteId === undefined &&
      (pathname === "/pair" || pathname === "/onboarding" || pathname === "/summon"));
  if (isBareShellRoute) {
    return (
      <ToastProvider>
        <AnchoredToastProvider>
          {primaryEnvironmentAuthenticated ? <ServerStateBootstrap /> : null}
          <EnvironmentConnectionManagerBootstrap />
          <Outlet />
        </AnchoredToastProvider>
      </ToastProvider>
    );
  }

  if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
    return <Outlet />;
  }

  // PreviewPaneProvider выше палитры: команда «Upload files into project»
  // открывает файловый браузер превью-панели прямо из палитры.
  const appShell = (
    <PreviewPaneProvider>
      <CommandPalette>
        <AppSidebarLayout>
          <Outlet />
        </AppSidebarLayout>
        <NewProjectDialog />
        <ConnectComputerDialog />
        <AccountComputersSync />
        <MacProjectChatsSync />
        <CloudAutoUpdateSync />
        <ComputersLifecycleSync />
        {lifecycleOn ? (
          <>
            <AddComputerWindow />
            <LifecycleConfirmDialogs />
          </>
        ) : null}
        <ImportProgress />
        <ProjectUploadsPanel />
        <ScreenRecordingBar />
        <RecordingAutoSend />
        <WorkIntentBridge />
        <SetupTourCoach />
        {isElectron ? <SummonMainWindowBridge /> : null}
        <WorkHotkeysBridge />
        <AppCommandRuntime />
        <DocumentDictationHost />
      </CommandPalette>
    </PreviewPaneProvider>
  );

  return (
    <ToastProvider>
      <AnchoredToastProvider>
        {primaryEnvironmentAuthenticated ? <AuthenticatedTracingBootstrap /> : null}
        {primaryEnvironmentAuthenticated ? <ServerStateBootstrap /> : null}
        <EnvironmentConnectionManagerBootstrap />
        <SshPasswordPromptDialog />
        {isElectron && primaryEnvironmentAuthenticated ? <LinkRequestPromptDialog /> : null}
        <HostedStaticEnvironmentBootstrap />
        <DevModeSync />
        {primaryEnvironmentAuthenticated ? <EventRouter /> : null}
        {primaryEnvironmentAuthenticated ? <WebSocketConnectionCoordinator /> : null}
        {primaryEnvironmentAuthenticated ? <EconomyPresenceBootstrap /> : null}
        {primaryEnvironmentAuthenticated ? <SlowRpcAckToastCoordinator /> : null}
        {primaryEnvironmentAuthenticated ? <StaleBundleNotice /> : null}
        <UiUpdatedNotice />
        <UnsentMessagesResender />
        {primaryEnvironmentAuthenticated ? (
          <WebSocketConnectionSurface>{appShell}</WebSocketConnectionSurface>
        ) : (
          appShell
        )}
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

/** How long a new device waits for the computer to say whether it is set up. */
const DEVICE_SETUP_WAIT_MS = 6_000;

/**
 * This browser has never been through the setup. The computer may have been:
 * then remember it here too, and the screen the person opened shows itself.
 */
function FirstRunOnThisDevice() {
  const { updateSettings } = useUpdateSettings();
  const machineOnboarded = useServerConfig()?.settings.machineOnboarded ?? null;
  const [gaveUp, setGaveUp] = useState(false);
  useEffect(() => {
    const timer = window.setTimeout(() => setGaveUp(true), DEVICE_SETUP_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, []);
  const decision = decideDeviceSetup({ machineOnboarded, gaveUp });
  useEffect(() => {
    if (decision !== "enter") return;
    void updateSettings({
      onboardingCompleted: true,
      ...work2SetupSeenPatch(getClientSettings().featureFlags),
    });
  }, [decision, updateSettings]);
  return decision === "setup" ? <Navigate to="/onboarding" replace /> : <SplashScreen />;
}

function SummonMainWindowBridge() {
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const pane = useOptionalPreviewPane();
  const matches = useMatches();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const primaryEnvState = useStore((state) => selectEnvironmentState(state, primaryEnvironmentId));

  const routeTarget = useMemo(() => {
    for (let i = matches.length - 1; i >= 0; i -= 1) {
      const match = matches[i];
      if (!match) continue;
      const params = match.params as {
        readonly environmentId?: string;
        readonly threadId?: string;
        readonly draftId?: string;
        readonly botId?: string;
      };
      if (
        match.routeId === "/_chat/$environmentId/$threadId" &&
        params.environmentId &&
        params.threadId
      ) {
        return {
          kind: "thread" as const,
          environmentId: params.environmentId as EnvironmentId,
          threadId: params.threadId as ThreadId,
        };
      }
      if (match.routeId === "/_chat/draft/$draftId" && params.draftId) {
        return { kind: "draft" as const, draftId: DraftId.make(params.draftId) };
      }
      if (match.routeId.startsWith("/_chat/bots/$botId") && params.botId) {
        return { kind: "bot" as const, botId: params.botId };
      }
    }
    return null;
  }, [matches]);

  const draftSession = useComposerDraftStore((store) =>
    routeTarget?.kind === "draft" ? store.getDraftSession(routeTarget.draftId) : null,
  );
  const { bots } = useFluidBots({ enabled: routeTarget?.kind === "bot" });

  const activeLocalProjectRoot = useMemo(() => {
    if (!primaryEnvironmentId || !routeTarget) return null;
    if (routeTarget.kind === "thread") {
      if (routeTarget.environmentId !== primaryEnvironmentId) return null;
      const shell = primaryEnvState.threadShellById[routeTarget.threadId];
      return shell ? (primaryEnvState.projectById[shell.projectId]?.cwd ?? null) : null;
    }
    if (routeTarget.kind === "draft") {
      if (!draftSession || draftSession.environmentId !== primaryEnvironmentId) return null;
      return primaryEnvState.projectById[draftSession.projectId]?.cwd ?? null;
    }
    const activeBot = bots.find((bot) => bot.id === routeTarget.botId) ?? null;
    return resolveBotProjectCwd(
      activeBot,
      primaryEnvironmentId,
      Object.values(primaryEnvState.projectById),
    );
  }, [bots, draftSession, primaryEnvState, primaryEnvironmentId, routeTarget]);

  useReportSummonProjectRoot(window.desktopBridge?.summon, activeLocalProjectRoot, {
    clearOnUnmount: true,
  });

  useEffect(() => {
    const summon = window.desktopBridge?.summon;
    if (!summon) return;
    const stopOpen = summon.onOpenBotInMain((botId) => {
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) });
      void navigate({ to: "/bots/$botId", params: { botId } });
    });
    const stopUpdated = summon.onBotUpdated((botId) => {
      void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) });
    });
    const stopVisual = summon.onShowVisualInMain?.((payload) => {
      pushSummonVisual(payload);
      const scopeId = botPanelThreadId(payload.botId);
      pane?.openFileForTarget(
        { projectKey: scopeId, threadId: scopeId },
        "chat",
        summonVisualToPreviewFile(payload),
        "agent",
      );
      if (payload.openWork !== false) {
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(payload.botId) });
        void navigate({ to: "/bots/$botId", params: { botId: payload.botId } });
      }
    });
    return () => {
      stopOpen();
      stopUpdated();
      stopVisual?.();
    };
  }, [navigate, pane, queryClient]);

  return null;
}

function HostedStaticEnvironmentBootstrap() {
  const savedEnvironmentCount = useSavedEnvironmentRegistryStore(
    (state) => Object.keys(state.byId).length,
  );

  useEffect(() => {
    if (getPrimaryKnownEnvironment()) {
      return;
    }

    const currentActiveEnvironmentId = useStore.getState().activeEnvironmentId;
    if (currentActiveEnvironmentId) {
      return;
    }

    const firstSavedEnvironment = listSavedEnvironmentRecords()[0];
    if (!firstSavedEnvironment) {
      return;
    }

    useStore.getState().setActiveEnvironmentId(firstSavedEnvironment.environmentId);
  }, [savedEnvironmentCount]);

  return null;
}

function RootRouteErrorView({ error, reset }: ErrorComponentProps) {
  useLayoutEffect(() => {
    hideBootShell();
  }, []);
  const message = errorMessage(error);
  const details = errorDetails(error);

  return (
    <div className="relative flex min-h-screen items-center justify-center overflow-hidden bg-background px-4 py-10 text-foreground sm:px-6">
      <div className="pointer-events-none absolute inset-0 opacity-80">
        <div className="absolute inset-x-0 top-0 h-44 bg-[radial-gradient(44rem_16rem_at_top,color-mix(in_srgb,var(--color-red-500)_16%,transparent),transparent)]" />
        <div className="absolute inset-0 bg-[linear-gradient(145deg,color-mix(in_srgb,var(--background)_90%,var(--color-black))_0%,var(--background)_55%)]" />
      </div>

      <section className="relative w-full max-w-xl rounded-2xl border border-border/80 bg-card/90 p-6 shadow-2xl shadow-black/20 backdrop-blur-md sm:p-8">
        <p className="text-[11px] font-semibold tracking-[0.18em] text-muted-foreground uppercase">
          {APP_DISPLAY_NAME}
        </p>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight sm:text-3xl">
          Something went wrong.
        </h1>
        <p className="mt-2 text-sm leading-relaxed text-muted-foreground">{message}</p>

        <div className="mt-5 flex flex-wrap gap-2">
          <Button size="sm" onClick={() => reset()}>
            Try again
          </Button>
          <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
            Reload app
          </Button>
        </div>

        <details className="group mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
          <summary className="cursor-pointer list-none px-3 py-2 text-xs font-medium text-muted-foreground">
            <span className="group-open:hidden">Show error details</span>
            <span className="hidden group-open:inline">Hide error details</span>
          </summary>
          <pre className="max-h-56 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs text-foreground/85">
            {details}
          </pre>
        </details>
      </section>
    </div>
  );
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message;
  }

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return "An unexpected router error occurred.";
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    return "No additional error details are available.";
  }
}

function ServerStateBootstrap() {
  useEffect(() => {
    if (!getPrimaryKnownEnvironment()) {
      return;
    }

    return startServerStateSync(getPrimaryEnvironmentConnection().client.server);
  }, []);

  return null;
}

function AuthenticatedTracingBootstrap() {
  useEffect(() => {
    void configureClientTracing();
  }, []);

  return null;
}

function EnvironmentConnectionManagerBootstrap() {
  const queryClient = useQueryClient();

  useEffect(() => {
    return startEnvironmentConnectionService(queryClient);
  }, [queryClient]);
  // Messages written offline go out once their computer is back (outbox/).
  useEffect(() => startOutboxFlusher(), []);
  // "Up next" of the chats not on screen goes once their agent is done (T48).
  useEffect(() => startQueuedMessageSender(), []);

  return null;
}

function EventRouter() {
  usePlanLimitsFollowSignIns();
  const setActiveEnvironmentId = useStore((store) => store.setActiveEnvironmentId);
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const projectGroupingSettings = useSettings((settings) => ({
    sidebarProjectGroupingMode: settings.sidebarProjectGroupingMode,
    sidebarProjectGroupingOverrides: settings.sidebarProjectGroupingOverrides,
  }));
  const readPathname = useEffectEvent(() => pathname);
  const handledBootstrapThreadIdRef = useRef<string | null>(null);
  const seenServerConfigUpdateIdRef = useRef(getServerConfigUpdatedNotification()?.id ?? 0);
  const disposedRef = useRef(false);
  const serverConfig = useServerConfig();
  // The stage computer says so (environment.channel): its Labs defaults follow.
  const serverChannel = serverConfig?.environment.channel;
  useEffect(() => {
    if (serverConfig) setServerUpdateChannel(serverChannel);
  }, [serverChannel, serverConfig]);

  const handleWelcome = useEffectEvent((payload: ServerLifecycleWelcomePayload | null) => {
    if (!payload) return;

    updatePrimaryEnvironmentDescriptor(payload.environment);
    // Welcome переизлучается при каждом реконнекте WS — не перетираем выбор
    // пользователя, только инициализируем при первом подключении.
    if (useStore.getState().activeEnvironmentId === null) {
      setActiveEnvironmentId(payload.environment.environmentId);
    }
    void (async () => {
      await ensureEnvironmentConnectionBootstrapped(payload.environment.environmentId);
      if (disposedRef.current) {
        return;
      }

      if (!payload.bootstrapProjectId || !payload.bootstrapThreadId) {
        return;
      }
      const bootstrapEnvironmentState =
        useStore.getState().environmentStateById[payload.environment.environmentId];
      const bootstrapProject =
        bootstrapEnvironmentState?.projectById[payload.bootstrapProjectId] ?? null;
      const bootstrapProjectKey =
        (bootstrapProject
          ? deriveLogicalProjectKeyFromSettings(bootstrapProject, projectGroupingSettings)
          : null) ??
        (serverConfig?.cwd
          ? derivePhysicalProjectKeyFromPath(payload.environment.environmentId, serverConfig.cwd)
          : null) ??
        scopedProjectKey(
          scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
        );
      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);

      if (readPathname() !== "/") {
        return;
      }
      if (handledBootstrapThreadIdRef.current === payload.bootstrapThreadId) {
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: payload.environment.environmentId,
          threadId: payload.bootstrapThreadId,
        },
        replace: true,
      });
      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
    })().catch(() => undefined);
  });

  const handleServerConfigUpdated = useEffectEvent(
    (notification: ServerConfigUpdatedNotification | null) => {
      if (!notification) return;

      const { id, payload, source } = notification;
      if (id <= seenServerConfigUpdateIdRef.current) {
        return;
      }
      seenServerConfigUpdateIdRef.current = id;
      if (source !== "keybindingsUpdated") {
        return;
      }

      const issue = payload.issues.find((entry) => entry.kind.startsWith("keybindings."));
      if (!issue) {
        toastManager.add({
          type: "success",
          title: "Keybindings updated",
          description: "Keybindings configuration reloaded successfully.",
        });
        return;
      }

      toastManager.add(
        stackedThreadToast({
          type: "warning",
          title: "Invalid keybindings configuration",
          description: issue.message,
          actionVariant: "outline",
          actionProps: {
            children: "Open keybindings.json",
            onClick: () => {
              const api = readLocalApi();
              if (!api) {
                return;
              }

              void Promise.resolve(serverConfig ?? api.server.getConfig())
                .then((config) => {
                  const editor = resolveAndPersistPreferredEditor(config.availableEditors);
                  if (!editor) {
                    throw new Error("No available editors found.");
                  }
                  return api.shell.openInEditor(config.keybindingsConfigPath, editor);
                })
                .catch((error) => {
                  toastManager.add(
                    stackedThreadToast({
                      type: "error",
                      title: "Unable to open keybindings file",
                      description:
                        error instanceof Error ? error.message : "Unknown error opening file.",
                    }),
                  );
                });
            },
          },
        }),
      );
    },
  );

  useEffect(() => {
    if (!serverConfig) {
      return;
    }

    updatePrimaryEnvironmentDescriptor(serverConfig.environment);
    // serverConfig получает новый объект при каждом событии конфига
    // (providerStatuses/settingsUpdated/...) — инициализируем окружение
    // один раз, дальше выбор пользователя не трогаем.
    if (useStore.getState().activeEnvironmentId === null) {
      setActiveEnvironmentId(serverConfig.environment.environmentId);
    }
  }, [serverConfig, setActiveEnvironmentId]);

  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
    };
  }, []);

  useServerWelcomeSubscription(handleWelcome);
  useServerConfigUpdatedSubscription(handleServerConfigUpdated);

  return null;
}
