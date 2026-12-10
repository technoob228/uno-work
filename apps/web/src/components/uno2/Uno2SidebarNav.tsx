/**
 * Uno Work 2.0 top-level sidebar (BLUEPRINT.md §4):
 *
 * Replaces the "20 threads + 3 bots" paralysis with 4 clear top-level entities:
 *   1. Боты (renamed from Assistants & lifted to #1) — 3–6 persistent bots
 *      with active task counts, "+ Новый бот", and "Импорт из Hermes"
 *   2. Приложения — fluid apps showcase (Uno Cut + computer apps)
 *   3. AI Sources — unified account-level token/subscription pool
 *   4. Компьютеры — unified list of connected hands (Mac, external VPS, cloud
 *      VMs) with `online / idle / offline` dots and 1-command connect
 *
 * Legacy manual threads are removed from the primary creation button and folded
 * into a secondary collapsible "Сессии / Верстак" drawer at the bottom.
 *
 * Strictly zero colored side stripes.
 *
 * @module components/uno2/Uno2SidebarNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CpuIcon,
  LayoutGridIcon,
  MonitorIcon,
  PlusIcon,
  SparklesIcon,
  TerminalSquareIcon,
  UploadIcon,
} from "lucide-react";
import { memo, type ReactNode, useMemo, useState } from "react";

import { cn } from "../../lib/utils";
import { BUILTIN_FLUID_APPS } from "../../uno2/fluidApps";
import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  resolveWorkbenchExpanded,
  summarizeAISourcesForSidebar,
  summarizeComputersForSidebar,
} from "../../uno2/sidebar2.logic";
import {
  useAISources,
  useAllBotTasksMap,
  useConnectedComputers,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { sidebarDPanel } from "../sidebar/sidebarDState";
import { Badge } from "../ui/badge";
import { SidebarContent, SidebarGroup, useSidebar } from "../ui/sidebar";
import { BotDialogsHost } from "./Uno2SidebarDialogs";

const HAND_DOT_CLASS = {
  online: "bg-success",
  idle: "bg-warning",
  offline: "bg-muted-foreground/45",
} as const;

export const Uno2SidebarNav = memo(function Uno2SidebarNav(props: {
  readonly threadCount: number;
  readonly workbenchSlot: ReactNode;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();

  const { bots } = useFluidBots();
  const tasksQuery = useAllBotTasksMap(bots);
  const { sources } = useAISources();
  const computers = useConnectedComputers();

  const [workbenchChoice, setWorkbenchChoice] = useState<boolean | null>(null);
  const [createBotOpen, setCreateBotOpen] = useState(false);
  const [importHermesOpen, setImportHermesOpen] = useState(false);
  const [connectComputerOpen, setConnectComputerOpen] = useState(false);

  const activeEntity = activeUno2EntityForPath(pathname);
  const workbenchExpanded = resolveWorkbenchExpanded({
    userChoice: workbenchChoice,
    pathname,
  });

  const botsSummary = useMemo(
    () =>
      buildSidebarBotsSummary({
        bots,
        tasksByBotId: tasksQuery.data ?? {},
      }),
    [bots, tasksQuery.data],
  );

  const aiSummary = useMemo(() => summarizeAISourcesForSidebar(sources), [sources]);
  const computersSummary = useMemo(() => summarizeComputersForSidebar(computers), [computers]);

  const closeOverlay = () => {
    if (isMobile) setOpenMobile(false);
    sidebarDPanel.closeNow();
  };

  return (
    <>
      <SidebarContent className="min-h-full gap-0" data-testid="uno2-sidebar">
        <SidebarGroup className="flex flex-col gap-3 px-[var(--sidebar-content-inset)] pt-1.5 pb-2">
          {/* 1. БОТЫ (primary entry #1) */}
          <section className="flex flex-col gap-1" data-testid="uno2-nav-bots">
            <div className="flex items-center gap-1 px-1.5">
              <button
                type="button"
                onClick={() => {
                  closeOverlay();
                  void navigate({ to: "/bots" });
                }}
                className={cn(
                  "flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 rounded-md py-1 text-left text-[11px] font-semibold uppercase tracking-[0.06em] transition-colors",
                  activeEntity === "bots"
                    ? "text-foreground"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                <BotIcon className="size-3.5 shrink-0" />
                <span>Боты</span>
                {botsSummary.totalActiveTasks > 0 ? (
                  <Badge
                    variant={botsSummary.totalWaitingUser > 0 ? "warning" : "info"}
                    size="sm"
                    data-testid="uno2-bots-active-total"
                  >
                    {botsSummary.totalActiveTasks}
                  </Badge>
                ) : null}
              </button>
              <button
                type="button"
                aria-label="Импорт из Hermes"
                title="Импорт из Hermes"
                onClick={() => setImportHermesOpen(true)}
                data-testid="uno2-sidebar-import-hermes"
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
              >
                <UploadIcon className="size-3.5" />
              </button>
              <button
                type="button"
                aria-label="Новый бот"
                title="Новый бот"
                onClick={() => setCreateBotOpen(true)}
                data-testid="uno2-sidebar-new-bot"
                className="inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
              >
                <PlusIcon className="size-3.5" />
              </button>
            </div>

            <ul role="list" className="flex flex-col gap-0.5">
              {botsSummary.items.map((item) => {
                const botPath = `/bots/${item.bot.id}`;
                const isActive =
                  pathname === botPath ||
                  (pathname === "/bots" && item.bot.id === (botsSummary.items[0]?.bot.id ?? ""));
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
                      className={cn(
                        "flex h-9 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-sm transition-colors",
                        isActive
                          ? "bg-sidebar-row-active font-medium text-foreground"
                          : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-foreground",
                      )}
                    >
                      <span className="grid size-6 shrink-0 place-items-center rounded-md bg-muted/70 text-sm">
                        {item.bot.emoji}
                      </span>
                      <span className="min-w-0 flex-1 truncate">{item.bot.name}</span>
                      {item.activeTaskCount > 0 ? (
                        <Badge
                          variant={item.waitingUserCount > 0 ? "warning" : "info"}
                          size="sm"
                          data-testid={`uno2-bot-tasks-${item.bot.id}`}
                        >
                          {item.activeTaskCount}
                        </Badge>
                      ) : null}
                    </button>
                  </li>
                );
              })}
            </ul>

            <div className="mt-0.5 flex items-center gap-1 px-1">
              <button
                type="button"
                onClick={() => setCreateBotOpen(true)}
                className="flex h-7 flex-1 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border/80 bg-background/60 px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
              >
                <PlusIcon className="size-3.5" />
                Новый бот
              </button>
              <button
                type="button"
                onClick={() => setImportHermesOpen(true)}
                className="flex h-7 cursor-pointer items-center justify-center gap-1 rounded-lg border border-border/80 bg-background/60 px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
              >
                <UploadIcon className="size-3" />
                Hermes
              </button>
            </div>
          </section>

          {/* 2. ПРИЛОЖЕНИЯ */}
          <section className="flex flex-col gap-0.5" data-testid="uno2-nav-apps">
            <button
              type="button"
              onClick={() => {
                closeOverlay();
                void navigate({ to: "/apps" });
              }}
              aria-current={activeEntity === "apps" ? "page" : undefined}
              className={cn(
                "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors",
                activeEntity === "apps"
                  ? "bg-sidebar-row-active font-medium text-foreground"
                  : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-foreground",
              )}
            >
              <LayoutGridIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">Приложения</span>
              <Badge variant="secondary" size="sm">
                {BUILTIN_FLUID_APPS.length}
              </Badge>
            </button>
          </section>

          {/* 3. AI SOURCES */}
          <section className="flex flex-col gap-0.5" data-testid="uno2-nav-ai-sources">
            <button
              type="button"
              onClick={() => {
                closeOverlay();
                void navigate({ to: "/ai-sources" });
              }}
              aria-current={activeEntity === "ai-sources" ? "page" : undefined}
              className={cn(
                "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors",
                activeEntity === "ai-sources"
                  ? "bg-sidebar-row-active font-medium text-foreground"
                  : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-foreground",
              )}
            >
              <SparklesIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">AI Sources</span>
              <span className="truncate text-[11px] text-muted-foreground">{aiSummary.label}</span>
            </button>
          </section>

          {/* 4. КОМПЬЮТЕРЫ */}
          <section className="flex flex-col gap-1" data-testid="uno2-nav-computers">
            <button
              type="button"
              onClick={() => {
                closeOverlay();
                void navigate({ to: "/computers" });
              }}
              aria-current={activeEntity === "computers" ? "page" : undefined}
              className={cn(
                "flex h-9 w-full cursor-pointer items-center gap-2.5 rounded-lg px-2 text-left text-sm transition-colors",
                activeEntity === "computers"
                  ? "bg-sidebar-row-active font-medium text-foreground"
                  : "text-sidebar-foreground/85 hover:bg-sidebar-row-hover hover:text-foreground",
              )}
            >
              <MonitorIcon className="size-4 shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1 truncate">Компьютеры</span>
              <Badge variant={computersSummary.online > 0 ? "success" : "secondary"} size="sm">
                {computersSummary.online}/{computersSummary.total}
              </Badge>
            </button>

            {computersSummary.ordered.length > 0 ? (
              <ul role="list" className="flex flex-col gap-0.5 pl-2">
                {computersSummary.ordered.slice(0, 4).map((comp) => (
                  <li key={comp.id} className="list-none">
                    <button
                      type="button"
                      onClick={() => {
                        closeOverlay();
                        void navigate({ to: "/computers" });
                      }}
                      className="flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
                    >
                      <span
                        className={cn(
                          "size-1.5 shrink-0 rounded-full",
                          HAND_DOT_CLASS[comp.status],
                        )}
                      />
                      <span className="min-w-0 flex-1 truncate">{comp.name}</span>
                      <span className="shrink-0 text-[10px] opacity-75">{comp.status}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}

            <button
              type="button"
              onClick={() => setConnectComputerOpen(true)}
              data-testid="uno2-sidebar-connect-computer"
              className="mx-1 mt-0.5 flex h-7 cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-border/80 bg-background/60 px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
            >
              <CpuIcon className="size-3.5" />
              Подключить компьютер (1 команда)
            </button>
          </section>
        </SidebarGroup>

        {/* Secondary collapsible drawer: Сессии / Верстак (legacy manual threads) */}
        <div
          className="mt-auto border-t border-border/70 px-[var(--sidebar-content-inset)] pt-1.5 pb-1"
          data-testid="uno2-workbench-section"
        >
          <button
            type="button"
            onClick={() => setWorkbenchChoice(!workbenchExpanded)}
            aria-expanded={workbenchExpanded}
            data-testid="uno2-workbench-toggle"
            className="flex h-8 w-full cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
          >
            {workbenchExpanded ? (
              <ChevronDownIcon className="size-3.5 shrink-0" />
            ) : (
              <ChevronRightIcon className="size-3.5 shrink-0" />
            )}
            <TerminalSquareIcon className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate">Сессии / Верстак</span>
            {props.threadCount > 0 ? (
              <Badge variant="outline" size="sm">
                {props.threadCount}
              </Badge>
            ) : null}
          </button>

          {workbenchExpanded ? (
            <div className="mt-1 max-h-[42vh] overflow-y-auto" data-testid="uno2-workbench-body">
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
        connectComputerOpen={connectComputerOpen}
        onConnectComputerOpenChange={setConnectComputerOpen}
        onBotOpened={(botId) => {
          closeOverlay();
          void navigate({ to: "/bots/$botId", params: { botId } });
        }}
      />
    </>
  );
});
