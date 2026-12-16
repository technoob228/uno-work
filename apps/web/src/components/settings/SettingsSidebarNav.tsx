import { useCallback, useMemo } from "react";
import { ArrowLeftIcon, ChevronDownIcon, CodeIcon } from "lucide-react";
import { useCanGoBack, useNavigate } from "@tanstack/react-router";

import { isWebApp } from "../../webMode";
import { setDevMode, useDevMode } from "../../devMode";
import { type FeatureFlagKey, resolveFeatureFlag } from "../../featureFlags";
import { useFeatureFlagOverrides } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";
import {
  SIDEBAR_ROW_CLASS,
  SIDEBAR_SECTION_LABEL_CLASS,
  sidebarRowStateClass,
} from "../../blocks/sidebarRow";

import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import {
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarSeparator,
  useSidebar,
} from "../ui/sidebar";
import { Switch } from "../ui/switch";
import { MachineMenuItems, MachineStatusDot } from "./SettingsScopeSwitcher";
import {
  activeSettingsNavPath,
  buildSettingsNavGroups,
  SIMPLE_SETTINGS_PATHS,
  type SettingsNavGroup,
} from "./settingsNavGroups";
import { useThisComputerSettingShown } from "../computersLifecycle/WhereAgentsRun";
import { useSettingsScopeModel, type SettingsScopeModel } from "./useSettingsScope";

/**
 * The nav (overhaul 09.12): the same four groups with and without Dev mode —
 * Uno account, AI, Computers, This app — each heading saying what its pages
 * belong to. Dev mode adds Developer tools and the raw pages of the machine
 * being configured, headed by that machine's name. Routes are unchanged.
 */
export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const { isMobile, setOpenMobile } = useSidebar();
  const flagOverrides = useFeatureFlagOverrides();
  const model = useSettingsScopeModel(pathname);
  const { location, selectedMachine, unknownMachine } = model;
  const devMode = useDevMode();
  const unoWorkV2 = resolveFeatureFlag(flagOverrides, "unoWorkV2");
  const activePath = activeSettingsNavPath(pathname, devMode, unoWorkV2);
  // Computers lifecycle, variants b/c: in the desktop app "Computer" is this computer.
  const thisComputer = useThisComputerSettingShown();
  const builtGroups = useMemo(() => {
    const isFlagEnabled = (flag: FeatureFlagKey | undefined) =>
      flag === undefined || resolveFeatureFlag(flagOverrides, flag);
    // A URL naming a machine this device no longer has still gets its group,
    // so the nav matches the page rather than pretending the page is not open.
    const machine =
      unknownMachine && location.environmentId
        ? { environmentId: location.environmentId, label: "Unknown machine" }
        : selectedMachine
          ? { environmentId: selectedMachine.environmentId, label: selectedMachine.label }
          : null;
    return buildSettingsNavGroups({
      isWebApp,
      isFlagEnabled,
      machine,
      mode: devMode ? "developer" : "simple",
    });
  }, [devMode, flagOverrides, location.environmentId, selectedMachine, unknownMachine]);
  const groups = useMemo(
    () =>
      thisComputer
        ? builtGroups.map((group) => ({
            ...group,
            entries: group.entries.map((entry) =>
              entry.to === SIMPLE_SETTINGS_PATHS.computer
                ? { ...entry, label: "Your computer" } // the desktop app's own computer
                : entry,
            ),
          }))
        : builtGroups,
    [builtGroups, thisComputer],
  );

  const handleSectionClick = useCallback(
    (to: string) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      // An entry outside Settings: a normal step in history, without Settings' scope.
      if (!to.startsWith("/settings")) {
        void navigate({ to });
        return;
      }
      // The scope picked in the sentence follows the person between pages; a
      // page's own tab does not (Work 2.0 pages read `?tab=`).
      void navigate({
        to,
        search: (previous) => {
          const { tab: _tab, ...rest } = previous as Record<string, unknown>;
          return rest;
        },
        replace: true,
      });
    },
    [isMobile, navigate, setOpenMobile],
  );
  const handleBackClick = useCallback(() => {
    if (isMobile) {
      setOpenMobile(false);
    }
    if (canGoBack) {
      window.history.back();
      return;
    }
    void navigate({ to: "/" });
  }, [canGoBack, isMobile, navigate, setOpenMobile]);

  // Work 2.0 (Misha 14.12, "consistency"): the list reads as the same sidebar —
  // its rows, section labels and insets; Back sits in the footer row where
  // Settings sits everywhere else, so you leave the way you came in.
  if (unoWorkV2) {
    return (
      <>
        <SidebarContent className="min-h-full gap-0 overflow-x-hidden" data-testid="settings-nav">
          <SidebarGroup className="flex flex-col gap-5 px-[var(--sidebar-content-inset)] pt-2 pb-2">
            {groups.map((group) => (
              <section key={group.kind} className="flex flex-col gap-0.5">
                {group.heading === "" ? null : (
                  <NavGroupHeading
                    group={group}
                    model={model}
                    headingClass={UNO2_GROUP_HEADING_CLASS}
                  />
                )}
                <ul role="list" className="flex flex-col gap-px">
                  {group.entries.map((item) => {
                    const Icon = item.icon;
                    const isActive = activePath === item.to;
                    return (
                      <li key={item.to} className="list-none">
                        <button
                          type="button"
                          aria-current={isActive ? "page" : undefined}
                          data-testid={`settings-nav-${item.to}`}
                          className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(isActive))}
                          onClick={() => handleSectionClick(item.to)}
                        >
                          <Icon
                            aria-hidden
                            className={cn(
                              "size-4 shrink-0",
                              isActive ? "text-foreground" : "text-muted-foreground",
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate">{item.label}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </section>
            ))}
          </SidebarGroup>
        </SidebarContent>

        <div
          className="flex shrink-0 flex-col gap-0.5 overflow-hidden border-t border-border/60 px-[var(--sidebar-content-inset)] py-1.5"
          data-testid="settings-nav-footer"
        >
          <label
            className={cn(
              SIDEBAR_ROW_CLASS,
              sidebarRowStateClass(false),
              "justify-between text-muted-foreground",
            )}
          >
            <span className="flex min-w-0 items-center gap-2.5">
              <CodeIcon aria-hidden className="size-4 shrink-0" />
              <span className="truncate">Dev mode</span>
            </span>
            <Switch
              checked={devMode}
              onCheckedChange={(value) => setDevMode(Boolean(value))}
              aria-label="Dev mode"
              data-testid="settings-sidebar-dev-mode"
            />
          </label>
          <button
            type="button"
            onClick={handleBackClick}
            data-testid="settings-nav-back"
            className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false))}
          >
            <ArrowLeftIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">Back</span>
          </button>
        </div>
      </>
    );
  }

  return (
    <>
      <SidebarContent className="overflow-x-hidden">
        {groups.map((group) => (
          <SidebarGroup key={group.kind} className="px-2 py-2 first:pt-3">
            {group.heading === "" ? null : <NavGroupHeading group={group} model={model} />}
            <SidebarMenu>
              {group.entries.map((item) => {
                const Icon = item.icon;
                const isActive = activePath === item.to;
                return (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      size="sm"
                      isActive={isActive}
                      className={
                        isActive
                          ? "gap-2.5 px-2.5 py-2 text-left text-[13px] font-medium text-foreground"
                          : "gap-2.5 px-2.5 py-2 text-left text-[13px] text-muted-foreground/70 hover:text-foreground/80"
                      }
                      onClick={() => handleSectionClick(item.to)}
                    >
                      <Icon
                        className={
                          isActive
                            ? "size-4 shrink-0 text-foreground"
                            : "size-4 shrink-0 text-muted-foreground/60"
                        }
                      />
                      <span className="truncate">{item.label}</span>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                );
              })}
            </SidebarMenu>
          </SidebarGroup>
        ))}
      </SidebarContent>

      <SidebarSeparator />
      <SidebarFooter className="p-2">
        <SidebarMenu>
          {unoWorkV2 ? (
            <SidebarMenuItem>
              <label className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground">
                <CodeIcon className="size-4" />
                <span className="flex-1">Dev mode</span>
                <Switch
                  className="data-checked:bg-foreground"
                  checked={devMode}
                  onCheckedChange={(value) => setDevMode(Boolean(value))}
                  aria-label="Dev mode"
                  data-testid="settings-sidebar-dev-mode"
                />
              </label>
            </SidebarMenuItem>
          ) : null}
          <SidebarMenuItem>
            <SidebarMenuButton
              size="sm"
              className="gap-2 px-2 py-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
              onClick={handleBackClick}
            >
              <ArrowLeftIcon className="size-4" />
              <span>Back</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarFooter>
    </>
  );
}

const GROUP_HEADING_CLASS =
  "h-6 px-2.5 text-[10.5px] font-semibold uppercase tracking-[0.08em] text-muted-foreground/60";
/** Work 2.0: the section label of the main sidebar (`BlockHeader`). */
const UNO2_GROUP_HEADING_CLASS = cn("h-7 px-2", SIDEBAR_SECTION_LABEL_CLASS);

/**
 * The machine group's heading doubles as a picker when there is more than one
 * machine, so the selector at the top of Settings is reflected right where
 * the per-machine entries live.
 */
function NavGroupHeading({
  group,
  model,
  headingClass = GROUP_HEADING_CLASS,
}: {
  readonly group: SettingsNavGroup;
  readonly model: SettingsScopeModel;
  readonly headingClass?: string;
}) {
  if (group.kind !== "machine") {
    return <SidebarGroupLabel className={headingClass}>{group.heading}</SidebarGroupLabel>;
  }

  const machine =
    model.machines.find((candidate) => candidate.environmentId === group.environmentId) ?? null;
  const heading = (
    <>
      <span className="truncate">{group.heading}</span>
      {machine ? <MachineStatusDot status={machine.status} className="ms-1.5" /> : null}
    </>
  );

  if (model.machines.length <= 1) {
    return <SidebarGroupLabel className={cn(headingClass, "gap-0")}>{heading}</SidebarGroupLabel>;
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarGroupLabel
            render={<button type="button" aria-label="Choose which machine to configure" />}
            className={cn(
              headingClass,
              "w-full cursor-pointer gap-0 hover:text-foreground/80 focus-visible:ring-2",
            )}
          />
        }
      >
        {heading}
        <ChevronDownIcon className="ms-auto size-3.5 shrink-0" />
      </MenuTrigger>
      <MenuPopup align="start" className="min-w-64">
        <MenuGroup>
          <MenuGroupLabel>Configure which machine?</MenuGroupLabel>
          <MachineMenuItems
            machines={model.machines}
            activeEnvironmentId={group.environmentId}
            onPick={(picked) =>
              model.switchTo({ kind: "environment", environmentId: picked.environmentId })
            }
          />
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
