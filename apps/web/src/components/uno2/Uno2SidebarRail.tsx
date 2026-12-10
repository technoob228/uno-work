/**
 * Collapsed 56px icon rail for Uno Work 2.0 (4 top-level entities + Workbench
 * hover/click drawer).
 *
 * @module components/uno2/Uno2SidebarRail
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  LayoutGridIcon,
  MonitorIcon,
  PanelLeftIcon,
  SearchIcon,
  SparklesIcon,
  TerminalSquareIcon,
} from "lucide-react";
import { memo, type ReactNode } from "react";

import { useCommandPaletteStore } from "../../commandPaletteStore";
import { cn, isMacPlatform } from "../../lib/utils";
import { activeUno2EntityForPath } from "../../uno2/sidebar2.logic";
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
  const { setOpen } = useSidebar();
  const activeEntity = activeUno2EntityForPath(pathname);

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
        "relative z-20 flex h-dvh shrink-0 flex-col items-center gap-1 border-r border-border bg-card pb-2",
        props.isElectron ? "drag-region pt-[52px] fullscreen:pt-2" : "pt-2",
      )}
    >
      <div className="no-drag flex flex-col items-center gap-1">
        <Uno2RailButton
          label={`Поиск · ${searchShortcut()}`}
          onClick={() => openPalette(true)}
          testId="uno2-rail-search"
        >
          <SearchIcon />
        </Uno2RailButton>
        <span aria-hidden className="my-1 h-px w-6 bg-border" />
        <Uno2RailButton
          label="Боты"
          active={activeEntity === "bots"}
          onClick={() => void navigate({ to: "/bots" })}
          testId="uno2-rail-bots"
        >
          <BotIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label="Приложения"
          active={activeEntity === "apps"}
          onClick={() => void navigate({ to: "/apps" })}
          testId="uno2-rail-apps"
        >
          <LayoutGridIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label="AI Sources"
          active={activeEntity === "ai-sources"}
          onClick={() => void navigate({ to: "/ai-sources" })}
          testId="uno2-rail-ai-sources"
        >
          <SparklesIcon />
        </Uno2RailButton>
        <Uno2RailButton
          label="Компьютеры"
          active={activeEntity === "computers"}
          onClick={() => void navigate({ to: "/computers" })}
          testId="uno2-rail-computers"
        >
          <MonitorIcon />
        </Uno2RailButton>
        <span aria-hidden className="my-1 h-px w-6 bg-border" />
        <Uno2RailButton label="Сессии / Верстак" testId="uno2-rail-workbench" {...hoverWorkbench}>
          <TerminalSquareIcon />
        </Uno2RailButton>
      </div>
      <div className="no-drag mt-auto flex flex-col items-center gap-1">
        <Uno2RailButton
          label="Развернуть сайдбар · ⌘B"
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
