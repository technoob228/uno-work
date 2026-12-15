/**
 * Uno Work 2.0 sidebar body (WORK_V2_SIMPLIFICATION.md), calm like Settings:
 *
 *   ⌂  ▦  ▢              •2     ← Home · Apps · Files as one row of icons (the
 *                                 name grows on hover, as v1's top row); the
 *                                 count is everything that needs you. Files
 *                                 beside a bot or a thread opens in the panel.
 *
 *   BOTS                 +      ← `+`: New bot (a name, Create)
 *   (C) Cooper           •      ← dot = waiting for you; muted count = running
 *   (U) Uno
 *
 *   › Threads          ⫶ +      ← manual threads, collapsed by default;
 *                                 ⫶ = sort, group, filter (the old chats bar's
 *                                 menu) — only while Threads is open
 *   ─────────────────────
 *   Settings
 *
 * No boxed buttons in the middle of the sidebar, no pills, no emoji, no
 * colored side stripes. AI and Computers live in Settings.
 *
 * Block-driven (WORKSPACE_CUSTOMIZATION_SPEC.md): the account's
 * `ui.sidebar` orders Places, Bots, Threads and any other block (Needs you,
 * Apps, Pinned, app widgets, bot docs, links). The default layout renders
 * exactly the calm picture above; the sliders icon beside Settings opens the
 * edit mode (presets, drag, hide, S / M / L, the block catalog).
 *
 * @module components/uno2/Uno2SidebarNav
 */
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  FolderIcon,
  HouseIcon,
  LayoutGridIcon,
  PlusIcon,
  RotateCwIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
} from "lucide-react";
import { Fragment, memo, type ReactNode, useMemo, useRef, useState } from "react";

import { BotDocSidebarBlock } from "../../blocks/BotDocBlocks";
import {
  BlockCatalog,
  CustomViewSidebarBlock,
  NeedsYouSidebarBlock,
  PinnedSidebarBlock,
  RunningAppsSidebarBlock,
  SidebarAddBlockButton,
  SidebarBlocksEditor,
  SidebarEditBar,
  SidebarLayoutUndoNote,
  WidgetSidebarBlock,
} from "../../blocks/SidebarBlocks";
import {
  SIDEBAR_ICON_BUTTON_CLASS as ICON_BUTTON_CLASS,
  SIDEBAR_ROW_CLASS as ROW_CLASS,
  SIDEBAR_SECTION_LABEL_CLASS as SECTION_LABEL_CLASS,
  sidebarRowStateClass as rowStateClass,
} from "../../blocks/sidebarRow";
import { cn } from "../../lib/utils";
import { homeSectionShown } from "../../uno2/homeBlocksSync";
import type { WorkspaceBlock } from "../../uno2/types";
import { useWorkspaceUiStore } from "../../uno2/workspaceUiStore";
import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  resolveDefaultBotId,
  resolveWorkbenchExpanded,
  type Uno2TopEntityId,
} from "../../uno2/sidebar2.logic";
import { useUnifiedNeedsYouCount } from "../../uno2/useUnifiedNeedsYou";
import { useSummonShortcuts } from "../../uno2/useSummonShortcuts";
import { readLastBotId, useAllBotTasksMap, useFluidBots } from "../../uno2/useUno2Data";
import { formatSummonShortcutLabel } from "./summonBar.logic";
import { useOpenFilesInPanel } from "../files/filesPanelTab";
import { PlaceIcon, usePlaceNamesFit } from "../sidebar/SidebarDParts";
import { sidebarDPanel } from "../sidebar/sidebarDState";
import { SidebarContent, SidebarGroup, useSidebar } from "../ui/sidebar";
import { BotMonogram } from "./uno2Layout";
import { NewBotPopover } from "./BotDialogs";

const NAV_ITEMS: readonly {
  readonly id: Exclude<Uno2TopEntityId, "bots">;
  readonly label: string;
  readonly to: "/" | "/apps" | "/files";
  readonly icon: typeof HouseIcon;
}[] = [
  { id: "home", label: "Home", to: "/", icon: HouseIcon },
  // Apps opens the Launchpad: every app on every connected computer, each with its ⋯.
  { id: "apps", label: "Apps", to: "/apps", icon: LayoutGridIcon },
  { id: "files", label: "Files", to: "/files", icon: FolderIcon },
];

export const Uno2SidebarNav = memo(function Uno2SidebarNav(props: {
  readonly workbenchSlot: ReactNode;
  readonly onNewThread: () => void;
  /** The threads' sort / group / filter menu (the old chats bar as one quiet icon). */
  readonly threadsControls?: ReactNode;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { isMobile, setOpenMobile } = useSidebar();

  const botsQuery = useFluidBots();
  const { state: summonState } = useSummonShortcuts();
  const { bots } = botsQuery;
  const tasksQuery = useAllBotTasksMap(bots);
  const needsYouCount = useUnifiedNeedsYouCount();
  const openFilesInPanel = useOpenFilesInPanel(isMobile);

  const [workbenchChoice, setWorkbenchChoice] = useState<boolean | null>(null);

  const sidebarBlocks = useWorkspaceUiStore((state) => state.ui.sidebar);
  // Needs you on Home already (a Home block): the sidebar's copy steps aside there.
  const homeHasNeedsYou = useWorkspaceUiStore((state) =>
    homeSectionShown(state.ui.home, "needs-you"),
  );
  const placesRow = useRef<HTMLElement>(null);
  const placeNameFits = usePlaceNamesFit(placesRow, NAV_ITEMS.map((item) => item.id).join(" "));
  const preset = useWorkspaceUiStore((state) => state.ui.preset);
  const editingSidebar = useWorkspaceUiStore((state) => state.editingSidebar);
  const setEditingSidebar = useWorkspaceUiStore((state) => state.setEditingSidebar);

  const activeEntity = activeUno2EntityForPath(pathname);

  const botsSummary = useMemo(
    () => buildSidebarBotsSummary({ bots, tasksByBotId: tasksQuery.data ?? {} }),
    [bots, tasksQuery.data],
  );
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

  const openPlace = (item: (typeof NAV_ITEMS)[number]) => {
    closeOverlay();
    // Beside a bot or a thread, Files opens in the right panel; elsewhere, its screen.
    if (item.id === "files" && openFilesInPanel()) return;
    void navigate({ to: item.to });
  };

  const botsConnecting = botsQuery.connecting && bots.length === 0;
  const botsUnavailable =
    botsQuery.isError && !botsQuery.authRequired && !botsQuery.connecting && bots.length === 0;

  // Developer preset: Threads in reach (open until the person folds it).
  const workbenchExpanded = resolveWorkbenchExpanded({
    userChoice: workbenchChoice ?? (preset === "developer" ? true : null),
    pathname,
  });

  // One row of icons, as v1's top row (Misha 14.12: "как у нас было до этого").
  const places = (
    <nav
      ref={placesRow}
      className="flex w-full min-w-0 items-center gap-0.5 px-0.5"
      aria-label="Uno Work"
      data-testid="uno2-places"
    >
      {NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const testId = `uno2-nav-${item.id}`;
        return (
          <PlaceIcon
            key={item.id}
            icon={<Icon />}
            label={item.label}
            active={activeEntity === item.id}
            onClick={() => openPlace(item)}
            testId={testId}
            nameFits={placeNameFits(testId)}
          />
        );
      })}
      {needsYouCount > 0 ? (
        <span
          className="ms-auto inline-flex items-center gap-1.5 pe-1.5 text-xs font-medium tabular-nums text-foreground"
          data-testid="uno2-home-needs-you-count"
          title={`${needsYouCount} waiting for you`}
        >
          <span aria-hidden className="size-1.5 rounded-full bg-foreground" />
          {needsYouCount}
        </span>
      ) : null}
    </nav>
  );

  const botsSection = (
    <section className="flex flex-col gap-0.5" data-testid="uno2-nav-bots">
      <div className="flex h-7 items-center px-2">
        <button
          type="button"
          onClick={() => {
            closeOverlay();
            void navigate({ to: "/bots" });
          }}
          className={cn(
            SECTION_LABEL_CLASS,
            "min-w-0 flex-1 cursor-pointer text-left transition-colors hover:text-foreground",
          )}
        >
          Bots
        </button>
        {/* + is New bot at once: a name and Create, then its conversation with its settings. */}
        <NewBotPopover
          trigger={
            <button
              type="button"
              aria-label="New bot"
              title="New bot"
              data-testid="uno2-sidebar-new-bot"
              className={cn(ICON_BUTTON_CLASS, "-me-1")}
            >
              <PlusIcon className="size-3.5" />
            </button>
          }
          onCreated={(botId) => {
            closeOverlay();
            void navigate({ to: "/bots/$botId/settings", params: { botId } });
          }}
        />
      </div>

      {botsConnecting ? (
        <div
          className="flex h-[var(--uno-row-h,2rem)] items-center gap-2 px-2 text-xs text-muted-foreground"
          data-testid="uno2-bots-connecting"
        >
          <span className="min-w-0 flex-1 truncate">Connecting your bots…</span>
        </div>
      ) : botsQuery.authRequired ? (
        <button
          type="button"
          onClick={() => {
            closeOverlay();
            void navigate({ to: "/bots" });
          }}
          data-testid="uno2-bots-sign-in"
          className={cn(ROW_CLASS, "text-muted-foreground hover:bg-sidebar-row-hover")}
        >
          <span className="min-w-0 flex-1 truncate">Sign in required</span>
        </button>
      ) : botsUnavailable ? (
        <div
          className="flex h-[var(--uno-row-h,2rem)] items-center gap-2 px-2 text-[13px] text-muted-foreground"
          data-testid="uno2-bots-unavailable"
        >
          <span className="min-w-0 flex-1 truncate">Bots unavailable</span>
          <button
            type="button"
            onClick={() => void botsQuery.refetch()}
            disabled={botsQuery.isFetching}
            data-testid="uno2-bots-retry"
            className="-me-1 inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-1.5 text-xs transition-colors hover:bg-sidebar-row-hover hover:text-foreground disabled:cursor-default disabled:opacity-60"
          >
            <RotateCwIcon
              aria-hidden
              className={cn("size-3", botsQuery.isFetching && "animate-spin")}
            />
            Retry
          </button>
        </div>
      ) : null}

      <ul role="list" className="flex flex-col gap-px">
        {botsSummary.items.map((item) => {
          const botPath = `/bots/${item.bot.id}`;
          const isActive =
            pathname === botPath || (pathname === "/bots" && item.bot.id === defaultBotId);
          const shortcut = summonState?.shortcuts.botShortcuts[item.bot.id];
          const shortcutLabel = shortcut ? formatSummonShortcutLabel(shortcut) : "";
          return (
            <li key={item.bot.id} className="list-none">
              <button
                type="button"
                onClick={() => {
                  closeOverlay();
                  void navigate({ to: "/bots/$botId", params: { botId: item.bot.id } });
                }}
                title={shortcutLabel ? `${item.bot.name} (${shortcutLabel})` : item.bot.name}
                data-testid={`uno2-bot-row-${item.bot.id}`}
                aria-current={isActive ? "page" : undefined}
                className={cn(ROW_CLASS, rowStateClass(isActive))}
              >
                <BotMonogram name={item.bot.name} bot={item.bot} />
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
  );

  const threadsBody = (
    <>
      <div className="flex h-[var(--uno-row-h,2rem)] items-center gap-1 pe-1">
        <button
          type="button"
          onClick={() => setWorkbenchChoice(!workbenchExpanded)}
          aria-expanded={workbenchExpanded}
          data-testid="uno2-workbench-toggle"
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-lg px-2 text-left text-[13px] text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
        >
          <ChevronRightIcon
            className={cn(
              "size-3.5 shrink-0 transition-transform",
              workbenchExpanded && "rotate-90",
            )}
          />
          <span className="min-w-0 flex-1 truncate">Threads</span>
        </button>
        {/* Sort and filter only for what is in sight (Misha 14.12). */}
        {workbenchExpanded ? (props.threadsControls ?? null) : null}
        <button
          type="button"
          onClick={() => {
            closeOverlay();
            props.onNewThread();
          }}
          aria-label="New thread"
          title="New thread"
          data-testid="uno2-sidebar-new-thread"
          className={ICON_BUTTON_CLASS}
        >
          <PlusIcon className="size-3.5" />
        </button>
      </div>

      {workbenchExpanded ? (
        // No height cap: Threads scrolls with the sidebar, one column, one scrollbar.
        <div className="mt-1" data-testid="uno2-workbench-body">
          {props.workbenchSlot}
        </div>
      ) : null}
    </>
  );

  const renderBlock = (block: WorkspaceBlock): ReactNode => {
    switch (block.type) {
      case "places":
        return places;
      case "bots":
        return botsSection;
      case "threads":
        return <div data-testid="uno2-workbench-section">{threadsBody}</div>;
      case "needs-you":
        // On Home the same list is a Home block: one copy on the page (QA 14.12).
        return activeEntity === "home" && homeHasNeedsYou && !editingSidebar ? null : (
          <NeedsYouSidebarBlock />
        );
      case "apps":
        return <RunningAppsSidebarBlock />;
      case "pinned":
        return <PinnedSidebarBlock />;
      case "widget":
        return <WidgetSidebarBlock block={block} />;
      case "bot-doc":
        return <BotDocSidebarBlock block={block} />;
      case "custom-view":
        return <CustomViewSidebarBlock block={block} />;
    }
  };

  const visibleBlocks = sidebarBlocks.filter((block) => !block.hidden);
  // Threads last (the default): pushed to the bottom, exactly as before blocks.
  const trailingThreads =
    !editingSidebar && visibleBlocks.at(-1)?.type === "threads" ? visibleBlocks.at(-1) : undefined;
  const stackedBlocks = trailingThreads ? visibleBlocks.slice(0, -1) : visibleBlocks;

  return (
    <>
      {editingSidebar ? (
        <div className="shrink-0 px-[var(--sidebar-content-inset)] pt-2 pb-1">
          <SidebarEditBar />
        </div>
      ) : null}

      <SidebarContent className="min-h-full gap-0" data-testid="uno2-sidebar">
        <SidebarGroup
          className={cn(
            "flex flex-col gap-5 px-[var(--sidebar-content-inset)] pb-2",
            editingSidebar ? "pt-1" : "pt-2",
          )}
        >
          {editingSidebar ? (
            <SidebarBlocksEditor render={renderBlock} />
          ) : (
            <>
              <SidebarLayoutUndoNote />
              {stackedBlocks.map((block) => (
                <Fragment key={block.id}>{renderBlock(block)}</Fragment>
              ))}
            </>
          )}
        </SidebarGroup>

        {trailingThreads ? (
          <div
            className="mt-3 border-t border-border/50 px-[var(--sidebar-content-inset)] pt-2.5 pb-1"
            data-testid="uno2-workbench-section"
          >
            {threadsBody}
          </div>
        ) : null}
      </SidebarContent>
      {editingSidebar ? (
        <div className="shrink-0 px-[var(--sidebar-content-inset)] pt-1 pb-2">
          <SidebarAddBlockButton />
        </div>
      ) : null}
      {editingSidebar ? <BlockCatalog /> : null}

      <div
        className="flex shrink-0 items-center gap-1 border-t border-border/60 px-[var(--sidebar-content-inset)] py-1.5"
        data-testid="uno2-sidebar-footer"
      >
        <button
          type="button"
          onClick={() => {
            closeOverlay();
            void navigate({ to: "/settings/account" });
          }}
          aria-current={pathname.startsWith("/settings") ? "page" : undefined}
          data-testid="uno2-sidebar-settings"
          className={cn(ROW_CLASS, "flex-1", rowStateClass(pathname.startsWith("/settings")))}
        >
          <SettingsIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">Settings</span>
        </button>
        <button
          type="button"
          onClick={() => setEditingSidebar(!editingSidebar)}
          aria-label="Customize sidebar"
          title="Customize sidebar"
          aria-pressed={editingSidebar}
          data-testid="uno2-sidebar-customize"
          className={cn(
            ICON_BUTTON_CLASS,
            "size-7",
            editingSidebar && "bg-sidebar-row-hover text-foreground",
          )}
        >
          <SlidersHorizontalIcon className="size-4" />
        </button>
      </div>
    </>
  );
});
