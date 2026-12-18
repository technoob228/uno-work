import type { EnvironmentId } from "@t3tools/contracts";
import { RotateCcwIcon } from "lucide-react";
import {
  Outlet,
  createFileRoute,
  redirect,
  useCanGoBack,
  useLocation,
  useNavigate,
} from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";

import { useSettingsRestore } from "../components/settings/SettingsPanels";
import {
  SettingsScopeProvider,
  useSettingsScope,
} from "../components/settings/SettingsScopeContext";
import {
  SettingsOwnerLine,
  SettingsScopeSentence,
} from "../components/settings/SettingsScopeSentence";
import { SettingsScopeSwitcher } from "../components/settings/SettingsScopeSwitcher";
import { settingsPageScope } from "../components/settings/settingsPageScope";
import {
  ALL_COMPUTERS_VALUE,
  effectiveScopeSearch,
  type SettingsScopeSearch,
  validateSettingsScopeSearch,
} from "../components/settings/settingsScope";
import {
  environmentSettingsPath,
  type EnvironmentSettingsSection,
} from "../components/settings/settingsScopeRoutes";
import {
  SIMPLE_SETTINGS_LANDING,
  SIMPLE_SETTINGS_PATHS,
  isSimpleSettingsPath,
  isV2UnifiedSettingsPath,
} from "../components/settings/settingsNavGroups";
import { useFeatureFlag } from "../hooks/useFeatureFlags";
import { useDevMode } from "../devMode";
import {
  SettingsScopeBadgeContext,
  settingsScopeBadgeInfo,
  useSettingsScopeModel,
} from "../components/settings/useSettingsScope";
import { Button } from "../components/ui/button";
import { SidebarInset } from "../components/ui/sidebar";
import { isElectron } from "../env";
import { usePrimaryEnvironmentId } from "../environments/primary";
import { useActiveMachine } from "../hooks/useActiveMachine";
import { useUiStateStore } from "../uiStateStore";
import { LITE_HOME_PATH } from "../lite/webLite";
import { SidebarShowButton } from "../components/sidebar/SidebarShowButton";

function RestoreDefaultsButton({ onRestored }: { onRestored: () => void }) {
  const { changedSettingLabels, restoreDefaults } = useSettingsRestore(onRestored);

  return (
    <Button
      size="xs"
      variant="outline"
      disabled={changedSettingLabels.length === 0}
      onClick={() => void restoreDefaults()}
    >
      <RotateCcwIcon className="size-3.5" />
      Restore defaults
    </Button>
  );
}

/**
 * The one-line hint queued by a scope switch that could not keep the section.
 * Shown only on the page the switch landed on; moving anywhere else clears it.
 */
function ScopeSwitchNotice({ pathname }: { readonly pathname: string }) {
  const notice = useUiStateStore((state) => state.settingsScopeNotice);
  const setNotice = useUiStateStore((state) => state.setSettingsScopeNotice);
  const isForThisPage = notice !== null && notice.pathname === pathname;

  useEffect(() => {
    if (notice !== null && !isForThisPage) setNotice(null);
  }, [isForThisPage, notice, setNotice]);

  if (!isForThisPage) return null;
  return (
    <p
      role="status"
      className="border-b border-border bg-muted/40 px-5 py-1.5 text-xs text-muted-foreground"
    >
      {notice.message}
    </p>
  );
}

/**
 * The line under the title bar: the sentence where a page can be scoped, a
 * plain statement of who owns it where it can't.
 */
function SettingsScopeLine({ pathname }: { readonly pathname: string }) {
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { allEnvironments } = useSettingsScope();
  const pageScope = settingsPageScope(pathname);
  if (pageScope === null) return null;
  // Skills go to the computer serving this window; the other pages follow the active one.
  const ownerComputerId =
    pageScope.kind === "owned" && pageScope.owner === "skills"
      ? primaryEnvironmentId
      : activeEnvironmentId;
  const ownerComputerLabel =
    allEnvironments.find((entry) => entry.environmentId === ownerComputerId)?.label ??
    "the computer";
  return (
    <div className="px-6 pt-5 sm:px-8">
      <div className="mx-auto w-full max-w-3xl px-1">
        {pageScope.kind === "owned" ? (
          <SettingsOwnerLine owner={pageScope.owner} computerLabel={ownerComputerLabel} />
        ) : (
          <SettingsScopeSentence mode={pageScope.kind} />
        )}
      </div>
    </div>
  );
}

function SettingsContentLayout() {
  const location = useLocation();
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const [restoreSignal, setRestoreSignal] = useState(0);
  const scopeModel = useSettingsScopeModel(location.pathname);
  // 01.10: the five simple pages mix this app and the computer on purpose, so
  // they carry no "applies to" badge or switcher; nor does anything without
  // Dev mode.
  const devMode = useDevMode();
  const unoWorkV2 = useFeatureFlag("unoWorkV2");
  const simplePage = isSimpleSettingsPath(location.pathname);
  const pageScope = settingsPageScope(location.pathname);
  // Work 2.0: the five unified pages carry their own header (and their own
  // computer picker where one matters); no scope line above them.
  const showScopeLine = !(unoWorkV2 && isV2UnifiedSettingsPath(location.pathname));
  // Pages with the sentence or an owner line say it once, at the top. Work 2.0
  // keeps the header calm: no "applies to" switcher there.
  const showScope =
    !unoWorkV2 &&
    devMode &&
    !simplePage &&
    pageScope?.kind !== "scoped" &&
    pageScope?.kind !== "computer";
  const badgeInfo = showScope && pageScope === null ? settingsScopeBadgeInfo(scopeModel) : null;
  const rawSearch = Route.useSearch();
  const pathEnvironmentId =
    scopeModel.location.kind === "environment" ? scopeModel.location.environmentId : null;
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const scopeSearch = useMemo<SettingsScopeSearch>(() => {
    if (pageScope?.kind === "scoped") return effectiveScopeSearch(rawSearch, pathEnvironmentId);
    if (pathEnvironmentId !== null) return { machine: pathEnvironmentId };
    // A page about one computer outside the machine paths (Settings → Computer
    // settings): the computer picked in its sentence, else the active one.
    if (pageScope?.kind === "computer") {
      const picked = effectiveScopeSearch(rawSearch, null).machine ?? activeEnvironmentId;
      return picked ? { machine: picked } : {};
    }
    return {};
  }, [activeEnvironmentId, pageScope?.kind, pathEnvironmentId, rawSearch]);
  const section = scopeModel.location.section;
  const selectScope = useCallback(
    (next: SettingsScopeSearch) => {
      const project = next.project === undefined ? {} : { project: next.project };
      const machine = next.machine;
      // Machine pages keep their computer in the path, so a reload stays on it.
      if (pathEnvironmentId !== null && machine !== undefined && machine !== ALL_COMPUTERS_VALUE) {
        void navigate({
          to: environmentSettingsPath(
            machine as EnvironmentId,
            (section ?? "general") as EnvironmentSettingsSection,
          ),
          search: project,
          replace: true,
        });
        return;
      }
      void navigate({
        to: location.pathname,
        search: { ...project, ...(machine === undefined ? {} : { machine }) },
        replace: true,
      });
    },
    [location.pathname, navigate, pathEnvironmentId, section],
  );
  // Restoring defaults only ever resets this device's own preferences, so it
  // is offered on the app's General page and nowhere else — a button that
  // could mean "reset a daemon" (or the account) depending on the page would
  // be worse than no button.
  const appTab =
    typeof location.search === "object" && location.search !== null && "tab" in location.search
      ? (location.search as { tab?: unknown }).tab
      : undefined;
  const showRestoreDefaults =
    location.pathname === SIMPLE_SETTINGS_PATHS.general && (!appTab || appTab === "general");
  const handleRestored = () => setRestoreSignal((value) => value + 1);
  const navigateBackWithinApp = useCallback(() => {
    if (canGoBack) {
      window.history.back();
      return;
    }
    void navigate({ to: "/" });
  }, [canGoBack, navigate]);

  // v1: a bare Escape leaves Settings. Work 2.0: Escape only closes an open
  // dialog or menu (they handle it themselves) — never the page.
  useEffect(() => {
    if (unoWorkV2) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === "Escape") {
        event.preventDefault();
        navigateBackWithinApp();
      }
    };

    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [navigateBackWithinApp, unoWorkV2]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        {!isElectron && (
          <header className="border-b border-border px-3 py-2 sm:px-5">
            <div className="flex min-h-7 flex-wrap items-center gap-2 sm:min-h-6">
              <SidebarShowButton />
              <span className="text-sm font-medium text-foreground">Settings</span>
              {/* The browser build serves one machine, so the control mostly
                  reads "This app | <that box>" — still the one place that
                  says which of the two a page belongs to. */}
              {showScope ? (
                <div className="ms-1 min-w-0">
                  <SettingsScopeSwitcher model={scopeModel} />
                </div>
              ) : null}
              {showRestoreDefaults ? (
                <div className="ms-auto flex items-center gap-2">
                  <RestoreDefaultsButton onRestored={handleRestored} />
                </div>
              ) : null}
            </div>
          </header>
        )}

        {isElectron && (
          <div className="drag-region flex h-[40px] shrink-0 items-center border-b border-border px-5 wco:h-[env(titlebar-area-height)] wco:pr-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)]">
            <div className="no-drag me-2 empty:hidden">
              <SidebarShowButton />
            </div>
            <span className="text-xs font-medium tracking-wide text-muted-foreground/70">
              Settings
            </span>
            {showScope ? (
              <div className="no-drag ms-3 min-w-0">
                <SettingsScopeSwitcher model={scopeModel} />
              </div>
            ) : null}
            {showRestoreDefaults ? (
              <div className="no-drag ms-auto flex items-center gap-2">
                <RestoreDefaultsButton onRestored={handleRestored} />
              </div>
            ) : null}
          </div>
        )}

        <ScopeSwitchNotice pathname={location.pathname} />

        <SettingsScopeProvider search={scopeSearch} onChange={selectScope}>
          {showScopeLine ? <SettingsScopeLine pathname={location.pathname} /> : null}
          <SettingsScopeBadgeContext.Provider value={badgeInfo}>
            <div key={restoreSignal} className="min-h-0 flex flex-1 flex-col">
              <Outlet />
            </div>
          </SettingsScopeBadgeContext.Provider>
        </SettingsScopeProvider>
      </div>
    </SidebarInset>
  );
}

function SettingsRouteLayout() {
  return <SettingsContentLayout />;
}

export const Route = createFileRoute("/settings")({
  validateSearch: validateSettingsScopeSearch,
  beforeLoad: async ({ context, location }) => {
    // Web lite: settings belong to a machine; the account lives in My Uno.
    if (context.authGateState.status === "account-only") {
      throw redirect({ to: LITE_HOME_PATH, replace: true });
    }
    if (
      context.authGateState.status !== "authenticated" &&
      context.authGateState.status !== "hosted-static"
    ) {
      throw redirect({ to: "/pair", replace: true });
    }

    // One door, with or without Dev mode (09.12): Settings opens on Account.
    if (location.pathname === "/settings") {
      throw redirect({ to: SIMPLE_SETTINGS_LANDING, replace: true });
    }
  },
  component: SettingsRouteLayout,
});
