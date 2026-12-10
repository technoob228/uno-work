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
  useSettingsTargetMachine,
} from "../components/settings/SettingsScopeContext";
import {
  SettingsOwnerLine,
  SettingsScopeSentence,
} from "../components/settings/SettingsScopeSentence";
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
} from "../components/settings/settingsNavGroups";
import {
  SettingsScopeBadgeContext,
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
      Reset app preferences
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
 * The single scope indicator under the title bar: either a picker sentence
 * ("Applying settings for ... on ...") where a page can be scoped, or a plain
 * statement of who owns it (Uno account, all computers, or this device).
 */
function SettingsScopeLine({ pathname }: { readonly pathname: string }) {
  const { environmentId: targetEnvironmentId } = useSettingsTargetMachine();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const { allEnvironments } = useSettingsScope();
  const pageScope = settingsPageScope(pathname);
  if (pageScope === null) return null;
  // Skills and Extensions read from the primary daemon; other pages follow the target computer.
  const ownerComputerId =
    pageScope.kind === "owned" && (pageScope.owner === "skills" || pageScope.owner === "extensions")
      ? primaryEnvironmentId
      : targetEnvironmentId;
  const ownerComputerLabel =
    allEnvironments.find((entry) => entry.environmentId === ownerComputerId)?.label ??
    "this computer";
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
  const pageScope = settingsPageScope(location.pathname);
  const rawSearch = Route.useSearch();
  const pathEnvironmentId =
    scopeModel.location.kind === "environment" ? scopeModel.location.environmentId : null;
  const { environmentId: activeEnvironmentId } = useActiveMachine();
  const scopeSearch = useMemo<SettingsScopeSearch>(() => {
    if (pageScope?.kind === "scoped") {
      return effectiveScopeSearch(rawSearch, pathEnvironmentId);
    }
    if (pathEnvironmentId !== null) return { machine: pathEnvironmentId };
    // A page about one computer outside /settings/environment/$id/*:
    // use the picked computer in the URL, falling back to the active computer.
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

  // Restoring defaults resets only this device's app preferences, so it lives
  // exclusively on App & Appearance (never on Account).
  const showRestoreDefaults = location.pathname === SIMPLE_SETTINGS_PATHS.appGeneral;
  const handleRestored = () => setRestoreSignal((value) => value + 1);
  const navigateBackWithinApp = useCallback(() => {
    if (canGoBack) {
      window.history.back();
      return;
    }
    void navigate({ to: "/" });
  }, [canGoBack, navigate]);

  useEffect(() => {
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
  }, [navigateBackWithinApp]);

  return (
    <SidebarInset className="h-dvh min-h-0 overflow-hidden overscroll-y-none bg-background text-foreground isolate">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground">
        {!isElectron && (
          <header className="border-b border-border px-3 py-2 sm:px-5">
            <div className="flex min-h-7 flex-wrap items-center gap-2 sm:min-h-6">
              <SidebarShowButton />
              <span className="text-sm font-medium text-foreground">Settings</span>
              {showRestoreDefaults ? (
                <div className="ms-auto flex items-center gap-2">
                  <RestoreDefaultsButton onRestored={handleRestored} />
                </div>
              ) : null}
            </div>
          </header>
        )}

        {isElectron && (
          <div className="drag-region flex h-[52px] shrink-0 items-center border-b border-border px-5 wco:h-[env(titlebar-area-height)] wco:pr-[calc(100vw-env(titlebar-area-width)-env(titlebar-area-x)+1em)]">
            <div className="no-drag me-2 empty:hidden">
              <SidebarShowButton />
            </div>
            <span className="text-xs font-medium tracking-wide text-muted-foreground/70">
              Settings
            </span>
            {showRestoreDefaults ? (
              <div className="no-drag ms-auto flex items-center gap-2">
                <RestoreDefaultsButton onRestored={handleRestored} />
              </div>
            ) : null}
          </div>
        )}

        <ScopeSwitchNotice pathname={location.pathname} />

        <SettingsScopeProvider search={scopeSearch} onChange={selectScope}>
          <SettingsScopeLine pathname={location.pathname} />
          <SettingsScopeBadgeContext.Provider value={null}>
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

    if (location.pathname === "/settings") {
      throw redirect({ to: SIMPLE_SETTINGS_LANDING, replace: true });
    }
  },
  component: SettingsRouteLayout,
});
