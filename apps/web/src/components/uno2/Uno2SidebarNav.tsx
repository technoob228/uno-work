/**
 * Uno Work 2.0 sidebar body (BLUEPRINT.md §4), calm like Settings:
 *
 *   Inbox                •2     ← decisions waiting across all bots
 *
 *   BOTS                 +      ← `+` menu: New bot · Import existing assistant
 *   (C) Cooper           •      ← dot = waiting for you; muted count = running
 *   (U) Uno
 *
 *   Apps · Files · AI · Computers  ← plain nav rows, one quiet counter at most
 *
 *   › Threads                   ← manual threads, collapsed by default
 *
 * No boxed buttons in the middle of the sidebar, no pills, no emoji, no
 * colored side stripes. Connected computers live on the Computers screen.
 *
 * @module components/uno2/Uno2SidebarNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  FolderIcon,
  InboxIcon,
  LayoutGridIcon,
  MonitorIcon,
  PlusIcon,
  SparklesIcon,
  UploadIcon,
} from "lucide-react";
import { memo, type ReactNode, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  resolveDefaultBotId,
  resolveWorkbenchExpanded,
  summarizeComputersForSidebar,
  type Uno2TopEntityId,
} from "../../uno2/sidebar2.logic";
import {
  readLastBotId,
  useAllBotTasksMap,
  useBotInbox,
  useConnectedComputers,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { sidebarDPanel } from "../sidebar/sidebarDState";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { SidebarContent, SidebarGroup, useSidebar } from "../ui/sidebar";
import { BotMonogram } from "./uno2Layout";
import { BotDialogsHost } from "./Uno2SidebarDialogs";

const ROW_CLASS =
  "flex h-8 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-[13px] transition-colors";

function rowStateClass(active: boolean) {
  return active
    ? "bg-sidebar-row-active font-medium text-foreground"
    : "bg-transparent text-sidebar-foreground/80 hover:bg-sidebar-row-hover hover:text-foreground";
}

const NAV_ITEMS: readonly {
  readonly id: Exclude<Uno2TopEntityId, "bots" | "inbox">;
  readonly label: string;
  readonly to: "/apps" | "/files" | "/ai-sources" | "/computers";
  readonly icon: typeof LayoutGridIcon;
}[] = [
  { id: "apps", label: "Apps", to: "/apps", icon: LayoutGridIcon },
  { id: "files", label: "Files", to: "/files", icon: FolderIcon },
  { id: "ai-sources", label: "AI", to: "/ai-sources", icon: SparklesIcon },
  { id: "computers", label: "Computers", to: "/computers", icon: MonitorIcon },
];

export const Uno2SidebarNav = memo(function Uno2SidebarNav(props: {
  readonly workbenchSlot: ReactNode;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();

  const { bots } = useFluidBots();
  const tasksQuery = useAllBotTasksMap(bots);
  const computers = useConnectedComputers();
  const { inbox } = useBotInbox();

  const [workbenchChoice, setWorkbenchChoice] = useState<boolean | null>(null);
  const [createBotOpen, setCreateBotOpen] = useState(false);
  const [importHermesOpen, setImportHermesOpen] = useState(false);

  const activeEntity = activeUno2EntityForPath(pathname);
  const workbenchExpanded = resolveWorkbenchExpanded({ userChoice: workbenchChoice, pathname });

  const botsSummary = useMemo(
    () => buildSidebarBotsSummary({ bots, tasksByBotId: tasksQuery.data ?? {} }),
    [bots, tasksQuery.data],
  );
  const computersSummary = useMemo(() => summarizeComputersForSidebar(computers), [computers]);
  // `/bots` opens the last bot you talked to, else Cooper — light that row.
  const defaultBotId = useMemo(
    () =>
      resolveDefaultBotId(
        botsSummary.items.map((item) => item.bot),
        readLastBotId(),
      ) ?? "",
    [botsSummary.items],
  );

  const closeOverlay = () => {
    if (isMobile) setOpenMobile(false);
    sidebarDPanel.closeNow();
  };

  return (
    <>
      <SidebarContent className="min-h-full gap-0" data-testid="uno2-sidebar">
        <SidebarGroup className="flex flex-col gap-5 px-[var(--sidebar-content-inset)] pt-2 pb-2">
          <button
            type="button"
            onClick={() => {
              closeOverlay();
              void navigate({ to: "/inbox" });
            }}
            aria-current={activeEntity === "inbox" ? "page" : undefined}
            data-testid="uno2-nav-inbox"
            className={cn(ROW_CLASS, rowStateClass(activeEntity === "inbox"))}
          >
            <InboxIcon className="size-4 shrink-0 text-muted-foreground" />
            <span className="min-w-0 flex-1 truncate">Inbox</span>
            {inbox.waiting_count > 0 ? (
              <span
                className="inline-flex items-center gap-1.5 text-xs font-medium tabular-nums text-foreground"
                data-testid="uno2-inbox-count"
                title={`${inbox.waiting_count} waiting for you`}
              >
                <span aria-hidden className="size-1.5 rounded-full bg-foreground" />
                {inbox.waiting_count}
              </span>
            ) : null}
          </button>

          <section className="flex flex-col gap-0.5" data-testid="uno2-nav-bots">
            <div className="flex h-7 items-center px-2">
              <button
                type="button"
                onClick={() => {
                  closeOverlay();
                  void navigate({ to: "/bots" });
                }}
                className="min-w-0 flex-1 cursor-pointer text-left text-[11px] font-medium uppercase tracking-[0.06em] text-muted-foreground transition-colors hover:text-foreground"
              >
                Bots
              </button>
              <Menu>
                <MenuTrigger
                  aria-label="Add a bot"
                  data-testid="uno2-sidebar-new-bot"
                  className="-me-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground data-[popup-open]:bg-sidebar-row-hover"
                >
                  <PlusIcon className="size-3.5" />
                </MenuTrigger>
                <MenuPopup align="end" side="bottom" className="min-w-48">
                  <MenuItem onClick={() => setCreateBotOpen(true)}>
                    <PlusIcon />
                    New bot
                  </MenuItem>
                  <MenuItem
                    onClick={() => setImportHermesOpen(true)}
                    data-testid="uno2-sidebar-import-hermes"
                  >
                    <UploadIcon />
                    Import existing assistant
                  </MenuItem>
                </MenuPopup>
              </Menu>
            </div>

            <ul role="list" className="flex flex-col gap-px">
              {botsSummary.items.map((item) => {
                const botPath = `/bots/${item.bot.id}`;
                const isActive =
                  pathname === botPath || (pathname === "/bots" && item.bot.id === defaultBotId);
                return (
                  <li key={item.bot.id} className="list-none">
                    <button
                      type="button"
                      onClick={() => {
                        closeOverlay();
                        void navigate({ to: "/bots/$botId", params: { botId: item.bot.id } });
                      }}
                      data-testid={`uno2-bot-row-${item.bot.id}`}
                      aria-current={isActive ? "page" : undefined}
                      className={cn(ROW_CLASS, rowStateClass(isActive))}
                    >
                      <BotMonogram name={item.bot.name} />
                      <span className="min-w-0 flex-1 truncate">{item.bot.name}</span>
                      {item.waitingUserCount > 0 ? (
                        <span
                          aria-label={`${item.waitingUserCount} waiting for you`}
                          title={`${item.waitingUserCount} waiting for you`}
                          data-testid={`uno2-bot-waiting-${item.bot.id}`}
                          className="me-1 size-1.5 shrink-0 rounded-full bg-foreground"
                        />
                      ) : item.activeTaskCount > 0 ? (
                        <span
                          className="text-xs font-normal tabular-nums text-muted-foreground"
                          data-testid={`uno2-bot-tasks-${item.bot.id}`}
                          title={`${item.activeTaskCount} active`}
                        >
                          {item.activeTaskCount}
                        </span>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>

          <nav className="flex flex-col gap-px" aria-label="Uno Work">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              const active = activeEntity === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    closeOverlay();
                    void navigate({ to: item.to });
                  }}
                  aria-current={active ? "page" : undefined}
                  data-testid={`uno2-nav-${item.id}`}
                  className={cn(ROW_CLASS, rowStateClass(active))}
                >
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className="min-w-0 flex-1 truncate">{item.label}</span>
                  {item.id === "computers" && computersSummary.total > 0 ? (
                    <span
                      className="text-xs font-normal tabular-nums text-muted-foreground"
                      title={`${computersSummary.online} of ${computersSummary.total} online`}
                    >
                      {computersSummary.online}/{computersSummary.total}
                    </span>
                  ) : null}
                </button>
              );
            })}
          </nav>
        </SidebarGroup>

        <div
          className="mt-auto px-[var(--sidebar-content-inset)] pt-2 pb-1"
          data-testid="uno2-workbench-section"
        >
          <button
            type="button"
            onClick={() => setWorkbenchChoice(!workbenchExpanded)}
            aria-expanded={workbenchExpanded}
            data-testid="uno2-workbench-toggle"
            className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
          >
            <ChevronRightIcon
              className={cn(
                "size-3.5 shrink-0 transition-transform",
                workbenchExpanded && "rotate-90",
              )}
            />
            <span className="min-w-0 flex-1 truncate">Threads</span>
          </button>

          {workbenchExpanded ? (
            // No height cap: Threads scrolls with the sidebar, one column, one scrollbar.
            <div className="mt-1" data-testid="uno2-workbench-body">
              {props.workbenchSlot}
            </div>
          ) : null}
        </div>
      </SidebarContent>

      <BotDialogsHost
        createBotOpen={createBotOpen}
        onCreateBotOpenChange={setCreateBotOpen}
        importHermesOpen={importHermesOpen}
        onImportHermesOpenChange={setImportHermesOpen}
        onBotOpened={(botId) => {
          closeOverlay();
          void navigate({ to: "/bots/$botId", params: { botId } });
        }}
      />
    </>
  );
});
