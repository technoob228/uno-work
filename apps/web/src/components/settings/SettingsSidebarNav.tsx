import { useCallback, useMemo } from "react";
import { ArrowLeftIcon, ChevronDownIcon, CodeIcon } from "lucide-react";
import { useCanGoBack, useNavigate } from "@tanstack/react-router";

import { isWebApp } from "../../webMode";
import { setDevMode, useDevMode } from "../../devMode";
import { type FeatureFlagKey, resolveFeatureFlag } from "../../featureFlags";
import { useFeatureFlagOverrides } from "../../hooks/useFeatureFlags";
import { cn } from "../../lib/utils";

import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuTrigger } from "../ui/menu";
import { Switch } from "../ui/switch";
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
import { MachineMenuItems, MachineStatusDot } from "./SettingsScopeSwitcher";
import {
  buildSettingsNavGroups,
  isNavEntryActive,
  type SettingsNavGroup,
} from "./settingsNavGroups";
import { useSettingsScopeModel, type SettingsScopeModel } from "./useSettingsScope";

/**
 * The Settings sidebar, grouped cleanly by scope:
 *  - Uno account (Account, Connectors, Security)
 *  - AI & workspace (AI & Agents, Skills, Assistants & Messengers, Computers, Projects)
 *  - This app (App & Appearance, Browser, Credentials, Keyboard, Developer)
 *  - Developer tools (shown only when Dev mode is ON, with zero duplicates)
 */
export function SettingsSidebarNav({ pathname }: { pathname: string }) {
  const navigate = useNavigate();
  const canGoBack = useCanGoBack();
  const { isMobile, setOpenMobile } = useSidebar();
  const flagOverrides = useFeatureFlagOverrides();
  const model = useSettingsScopeModel(pathname);
  const { location, selectedMachine, unknownMachine } = model;
  const devMode = useDevMode();

  const groups = useMemo(() => {
    const isFlagEnabled = (flag: FeatureFlagKey | undefined) =>
      flag === undefined || resolveFeatureFlag(flagOverrides, flag);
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

  const handleSectionClick = useCallback(
    (to: string) => {
      if (isMobile) {
        setOpenMobile(false);
      }
      void navigate({ to, search: (previous) => previous, replace: true });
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

  return (
    <>
      <SidebarContent className="overflow-x-hidden">
        {groups.map((group) => (
          <SidebarGroup key={group.kind} className="px-2 py-1.5 first:pt-3">
            <NavGroupHeading group={group} model={model} />
            <SidebarMenu>
              {group.entries.map((item) => {
                const Icon = item.icon;
                const isActive = isNavEntryActive(item, pathname);
                return (
                  <SidebarMenuItem key={item.to}>
                    <SidebarMenuButton
                      size="sm"
                      isActive={isActive}
                      className={
                        isActive
                          ? "gap-2.5 px-2.5 py-2 text-left text-[13px] font-medium text-foreground"
                          : "gap-2.5 px-2.5 py-2 text-left text-[13px] text-muted-foreground/75 hover:text-foreground/90"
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
      <SidebarFooter className="gap-1 p-2">
        <div className="flex items-center justify-between gap-2 rounded-md px-2 py-1.5 text-xs text-muted-foreground">
          <span className="inline-flex items-center gap-2 font-medium">
            <CodeIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
            <span>Dev mode</span>
          </span>
          <Switch
            checked={devMode}
            onCheckedChange={(checked) => setDevMode(Boolean(checked))}
            aria-label="Dev mode"
            data-testid="settings-dev-mode"
          />
        </div>
        <SidebarMenu>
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

/**
 * The Developer tools heading doubles as a computer picker when more than one
 * computer is connected, so per-machine developer links target the chosen one.
 */
function NavGroupHeading({
  group,
  model,
}: {
  readonly group: SettingsNavGroup;
  readonly model: SettingsScopeModel;
}) {
  if (group.kind !== "developer" || group.environmentId === null) {
    return <SidebarGroupLabel className={GROUP_HEADING_CLASS}>{group.heading}</SidebarGroupLabel>;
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
    return (
      <SidebarGroupLabel className={cn(GROUP_HEADING_CLASS, "gap-0")}>{heading}</SidebarGroupLabel>
    );
  }

  return (
    <Menu>
      <MenuTrigger
        render={
          <SidebarGroupLabel
            render={<button type="button" aria-label="Choose which machine to configure" />}
            className={cn(
              GROUP_HEADING_CLASS,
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
          <MenuGroupLabel>Developer tools for computer</MenuGroupLabel>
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
