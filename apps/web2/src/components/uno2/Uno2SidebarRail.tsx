/**
 * Collapsed icon rail for Uno Work 2.0 (Misha 15.12):
 *
 *   ⌂  Home (with waiting dot)
 *   ⌕  Search (⌘K)
 *   ▢  Files (opens fullscreen Files)
 *   ──
 *   ◉  Each bot by its own avatar (click switches straight to that bot;
 *      active highlighted with background fill, never a side stripe)
 *   ──
 *   ★  Pinned items & running cloud apps by icon (tooltip with name)
 *   ──
 *   ⚙  Settings
 *   ◫  Expand sidebar
 *   ●  Account
 *
 * @module components/uno2/Uno2SidebarRail
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  FolderIcon,
  HouseIcon,
  LayoutGridIcon,
  PanelLeftIcon,
  PlusIcon,
  SearchIcon,
  SettingsIcon,
} from "lucide-react";
import { memo, type ReactNode, useMemo } from "react";

import { PinnedWidgetPopover, widgetIdOfPin } from "../../blocks/PinnedBlock";
import { PinnedItemIcon } from "../../blocks/PinnedItemIcon";
import { partitionSidebarApps } from "../../blocks/SidebarBlocks";
import { liveAppUrl, useConnectedMachineApps, type WidgetApp } from "../../blocks/catalog";
import { useOpenPinnedItem } from "../../blocks/useOpenPinnedItem";
import { useCommandPaletteStore } from "../../commandPaletteStore";
import { cn, isMacPlatform } from "../../lib/utils";
import { pinnedWidgetId } from "../../navigation/pins";
import { useOpenApp } from "../../navigation/useOpenApp";
import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  resolveDefaultBotId,
} from "../../uno2/sidebar2.logic";
import type { PinnedItem } from "../../uno2/types";
import { readLastBotId, useAllBotTasksMap, useFluidBots } from "../../uno2/useUno2Data";
import {
  selectBotOrder,
  selectPinnedItems,
  useWorkspaceUiStore,
} from "../../uno2/workspaceUiStore";
import { ProgramIcon } from "../computer/ComputerPrograms";
import { useOpenFullscreenFiles } from "../files/filesPanelTab";
import { InboxBell } from "../inbox/InboxBell";
import { DeployFreezeControl } from "../inbox/DeployFreezeControl";
import { SidebarDAccountMenu, useSidebarDComputerName } from "../sidebar/SidebarDParts";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { NewBotPopover } from "./BotDialogs";
import { BotMonogram } from "./uno2Layout";

function Uno2RailButton(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly onClick?: () => void;
  readonly testId: string;
  readonly children: ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            onClick={props.onClick}
            data-testid={props.testId}
            aria-current={props.active ? "page" : undefined}
            className={cn(
              "relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[18px]",
              props.active
                ? "bg-sidebar-row-active text-foreground"
                : "text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
            )}
          />
        }
      >
        {props.children}
      </TooltipTrigger>
      <TooltipPopup side="right">{props.label}</TooltipPopup>
    </Tooltip>
  );
}

function matchConnectedApp(
  pin: PinnedItem,
  apps: ReadonlyArray<WidgetApp>,
): WidgetApp | null {
  if (pin.app_id) {
    const exact = apps.find(
      (item) =>
        item.app.id === pin.app_id && (pin.env_id === undefined || item.environmentId === pin.env_id),
    );
    if (exact) return exact;
    const byId = apps.find((item) => item.app.id === pin.app_id);
    if (byId) return byId;
  }
  if (pin.url) {
    return (
      apps.find((item) => liveAppUrl(item) === pin.url || item.app.url === pin.url) ?? null
    );
  }
  return null;
}

const searchShortcut = () =>
  typeof navigator !== "undefined" && isMacPlatform(navigator.platform) ? "⌘K" : "Ctrl+K";

export const Uno2SidebarRail = memo(function Uno2SidebarRail(props: {
  readonly isElectron: boolean;
  readonly width: string;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const computerName = useSidebarDComputerName();
  const openPalette = useCommandPaletteStore((store) => store.setOpen);
  const { setOpen } = useSidebar();
  const activeEntity = activeUno2EntityForPath(pathname);
  const openFullscreenFiles = useOpenFullscreenFiles();
  const { openHere } = useOpenApp();
  const openPinnedItem = useOpenPinnedItem();

  const botsQuery = useFluidBots();
  const { bots } = botsQuery;
  const tasksQuery = useAllBotTasksMap(bots);
  const botOrder = useWorkspaceUiStore(selectBotOrder);
  const botsSummary = useMemo(
    () => buildSidebarBotsSummary({ bots, tasksByBotId: tasksQuery.data ?? {}, botOrder }),
    [botOrder, bots, tasksQuery.data],
  );
  const defaultBotId = useMemo(
    () =>
      resolveDefaultBotId(
        botsSummary.items.map((item) => item.bot),
        readLastBotId(),
      ) ?? "",
    [botsSummary.items],
  );

  const pinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const connectedApps = useConnectedMachineApps();
  const { cloudApps } = useMemo(() => partitionSidebarApps(connectedApps), [connectedApps]);

  // Cloud apps not already shown via a pin, so app icons stay reachable without duplicates.
  const extraApps = useMemo(() => {
    const pinnedAppIds = new Set(
      pinnedItems
        .filter((pin) => pin.kind === "app" && pin.app_id)
        .map((pin) => pin.app_id!),
    );
    const pinnedUrls = new Set(
      pinnedItems
        .filter((pin) => pin.kind === "app" && pin.url)
        .map((pin) => pin.url!),
    );
    return cloudApps.filter(
      ({ item, url }) =>
        !pinnedAppIds.has(item.app.id) && (!url || !pinnedUrls.has(url)),
    );
  }, [cloudApps, pinnedItems]);

  const hasPinsOrApps = pinnedItems.length > 0 || extraApps.length > 0;

  return (
    <aside
      aria-label="Uno Work 2.0"
      data-testid="uno2-sidebar-rail"
      style={{ width: props.width }}
      className={cn(
        "relative z-20 flex h-dvh shrink-0 flex-col items-center gap-1.5 border-r border-border bg-sidebar pb-2",
        props.isElectron ? "drag-region pt-[60px] fullscreen:pt-2" : "pt-2",
      )}
    >
      <div className="no-drag flex shrink-0 flex-col items-center gap-1">
        <Uno2RailButton
          label="Home"
          active={activeEntity === "home"}
          onClick={() => void navigate({ to: "/" })}
          testId="uno2-rail-home"
        >
          <HouseIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label="Apps"
          active={activeEntity === "apps"}
          onClick={() => void navigate({ to: "/apps" })}
          testId="uno2-rail-apps"
        >
          <LayoutGridIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label="Files"
          active={activeEntity === "files"}
          onClick={openFullscreenFiles}
          testId="uno2-rail-files"
        >
          <FolderIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label={`Search · ${searchShortcut()}`}
          onClick={() => openPalette(true)}
          testId="uno2-rail-search"
        >
          <SearchIcon />
        </Uno2RailButton>
        <InboxBell variant="rail" />
        <DeployFreezeControl variant="rail" />
      </div>

      <div className="no-drag scrollbar-hide flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto py-0.5">
        {botsSummary.items.length > 0 ? (
          <>
            <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-border" />
            {botsSummary.items.map((item) => {
              const botPath = `/bots/${item.bot.id}`;
              const isActive =
                pathname === botPath ||
                pathname.startsWith(`${botPath}/`) ||
                (pathname === "/bots" && item.bot.id === defaultBotId);
              return (
                <Uno2RailButton
                  key={item.bot.id}
                  label={item.bot.name}
                  active={isActive}
                  onClick={() =>
                    void navigate({ to: "/bots/$botId", params: { botId: item.bot.id } })
                  }
                  testId={`uno2-rail-bot-${item.bot.id}`}
                >
                  <BotMonogram name={item.bot.name} bot={item.bot} className="size-6" />
                  {item.waitingUserCount > 0 ? (
                    <span
                      aria-hidden
                      className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-foreground"
                    />
                  ) : null}
                </Uno2RailButton>
              );
            })}
            <NewBotPopover
              side="right"
              align="start"
              sideOffset={10}
              trigger={
                <button
                  type="button"
                  aria-label="New bot"
                  title="New bot"
                  data-testid="uno2-rail-new-bot"
                  className="relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground [&_svg]:size-[18px]"
                >
                  <PlusIcon />
                </button>
              }
              onCreated={(botId) =>
                void navigate({ to: "/bots/$botId", params: { botId } })
              }
            />
          </>
        ) : (
          <>
            <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-border" />
            <NewBotPopover
              side="right"
              align="start"
              sideOffset={10}
              trigger={
                <button
                  type="button"
                  aria-label="New bot"
                  title="New bot"
                  data-testid="uno2-rail-new-bot"
                  className="relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground [&_svg]:size-[18px]"
                >
                  <PlusIcon />
                </button>
              }
              onCreated={(botId) =>
                void navigate({ to: "/bots/$botId", params: { botId } })
              }
            />
          </>
        )}

        {hasPinsOrApps ? (
          <>
            <span aria-hidden className="my-1 h-px w-6 shrink-0 bg-border" />
            {pinnedItems.map((pin) => {
              const widgetId = widgetIdOfPin(pin);
              if (widgetId) {
                return (
                  <PinnedWidgetPopover
                    key={pin.id}
                    item={pin}
                    widgetId={widgetId}
                    side="right"
                    align="start"
                    sideOffset={10}
                    trigger={
                      <button
                        type="button"
                        aria-label={pin.label}
                        data-testid={`uno2-rail-pin-${pin.id}`}
                        className="relative grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted-foreground outline-hidden transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground [&_svg]:size-[18px]"
                      >
                        <PinnedItemIcon kind={pin.kind} appId={pin.app_id} className="size-[18px]" />
                      </button>
                    }
                  />
                );
              }
              const isWidgetPin = Boolean(
                pin.kind === "app" &&
                  pin.app_id &&
                  pinnedWidgetId({ kind: "app", target: pin.app_id }),
              );
              const matched =
                pin.kind === "app" && !isWidgetPin ? matchConnectedApp(pin, connectedApps) : null;
              return (
                <Uno2RailButton
                  key={pin.id}
                  label={pin.label}
                  onClick={() => openPinnedItem(pin)}
                  testId={`uno2-rail-pin-${pin.id}`}
                >
                  {pin.kind === "app" && !isWidgetPin ? (
                    <ProgramIcon
                      name={pin.label}
                      icon={matched?.app.icon ?? null}
                      iconImage={matched?.app.iconImage ?? null}
                      className="size-5 rounded-[6px] text-2xs shadow-none"
                    />
                  ) : (
                    <PinnedItemIcon kind={pin.kind} appId={pin.app_id} className="size-[18px]" />
                  )}
                </Uno2RailButton>
              );
            })}
            {extraApps.map(({ item, url }) => (
              <Uno2RailButton
                key={item.blockId}
                label={item.app.name}
                onClick={() => {
                  if (url) openHere({ url, name: item.app.name });
                  else void navigate({ to: "/apps" });
                }}
                testId={`uno2-rail-app-${item.app.id}`}
              >
                <ProgramIcon
                  name={item.app.name}
                  icon={item.app.icon}
                  iconImage={item.app.iconImage}
                  className="size-5 rounded-[6px] text-2xs shadow-none"
                />
              </Uno2RailButton>
            ))}
          </>
        ) : null}
      </div>

      <div className="no-drag mt-auto flex shrink-0 flex-col items-center gap-1 pt-1">
        <Uno2RailButton
          label="Settings"
          active={pathname.startsWith("/settings")}
          onClick={() => void navigate({ to: "/settings/account" })}
          testId="uno2-rail-settings"
        >
          <SettingsIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label="Show sidebar · ⌘B"
          onClick={() => setOpen(true)}
          testId="sidebar-expand"
        >
          <PanelLeftIcon />
        </Uno2RailButton>
        <SidebarDAccountMenu computerName={computerName} variant="rail" />
      </div>
    </aside>
  );
});
