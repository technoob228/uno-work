/**
 * Collapsed icon rail for Uno Work 2.0: Home, Bots, Apps, Files, the Threads
 * hover/click drawer, and Settings at the bottom.
 *
 * @module components/uno2/Uno2SidebarRail
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  FolderIcon,
  HouseIcon,
  LayoutGridIcon,
  PanelLeftIcon,
  SearchIcon,
  SettingsIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { memo, type ReactNode } from "react";

import { useCommandPaletteStore } from "../../commandPaletteStore";
import { cn, isMacPlatform } from "../../lib/utils";
import { activeUno2EntityForPath } from "../../uno2/sidebar2.logic";
import { useUnifiedNeedsYouCount } from "../../uno2/useUnifiedNeedsYou";
import { useOpenFilesInPanel } from "../files/filesPanelTab";
import { SidebarDAccountMenu, useSidebarDComputerName } from "../sidebar/SidebarDParts";
import { sidebarDPanel } from "../sidebar/sidebarDState";
import { useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";

function Uno2RailButton(props: {
  readonly label: string;
  readonly active?: boolean;
  readonly onClick?: () => void;
  readonly testId: string;
  readonly children: ReactNode;
  readonly onPointerEnter?: () => void;
  readonly onPointerLeave?: () => void;
}) {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <button
            type="button"
            aria-label={props.label}
            onClick={props.onClick}
            onPointerEnter={props.onPointerEnter}
            onPointerLeave={props.onPointerLeave}
            data-testid={props.testId}
            aria-current={props.active ? "page" : undefined}
            className={cn(
              "relative grid size-9 cursor-pointer place-items-center rounded-lg outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring [&_svg]:size-[18px]",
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
  const { isMobile, setOpen } = useSidebar();
  const activeEntity = activeUno2EntityForPath(pathname);
  const waiting = useUnifiedNeedsYouCount();
  const openFilesInPanel = useOpenFilesInPanel(isMobile);

  const hoverWorkbench = {
    onPointerEnter: () => sidebarDPanel.enterTrigger(),
    onPointerLeave: () => sidebarDPanel.leave(),
    onClick: () => sidebarDPanel.openNow(),
  };

  return (
    <aside
      aria-label="Uno Work 2.0"
      data-testid="uno2-sidebar-rail"
      style={{ width: props.width }}
      className={cn(
        "relative z-20 flex h-dvh shrink-0 flex-col items-center gap-1 border-r border-border bg-sidebar pb-2",
        props.isElectron ? "drag-region pt-[52px] fullscreen:pt-2" : "pt-2",
      )}
    >
      <div className="no-drag flex flex-col items-center gap-1">
        <Uno2RailButton
          label={`Search · ${searchShortcut()}`}
          onClick={() => openPalette(true)}
          testId="uno2-rail-search"
        >
          <SearchIcon />
        </Uno2RailButton>
        <span aria-hidden className="my-1 h-px w-6 bg-border" />
        <Uno2RailButton
          label={waiting > 0 ? `Home · ${waiting} waiting` : "Home"}
          active={activeEntity === "home"}
          onClick={() => void navigate({ to: "/" })}
          testId="uno2-rail-home"
        >
          <HouseIcon />
          {waiting > 0 ? (
            <span
              aria-hidden
              data-testid="uno2-rail-home-waiting"
              className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-foreground"
            />
          ) : null}
        </Uno2RailButton>
        <Uno2RailButton
          label="Bots"
          active={activeEntity === "bots"}
          onClick={() => void navigate({ to: "/bots" })}
          testId="uno2-rail-bots"
        >
          <BotIcon />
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
          onClick={() => {
            if (!openFilesInPanel()) void navigate({ to: "/files" });
          }}
          testId="uno2-rail-files"
        >
          <FolderIcon />
        </Uno2RailButton>
        <span aria-hidden className="my-1 h-px w-6 bg-border" />
        <Uno2RailButton label="Threads" testId="uno2-rail-workbench" {...hoverWorkbench}>
          <TerminalSquareIcon />
        </Uno2RailButton>
      </div>
      <div className="no-drag mt-auto flex flex-col items-center gap-1">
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
