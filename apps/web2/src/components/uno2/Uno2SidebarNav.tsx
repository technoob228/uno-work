/**
 * Uno Work 2.0 sidebar body (WORK_V2_SIMPLIFICATION.md), calm like Settings:
 *
 *   ⌂  ▦  ▢                   ← Home · Apps · Files as one row of icons (the
 *                                 name grows on hover, as v1's top row). Files
 *                                 beside a bot or a thread opens in the panel.
 *                                 What waits for you is the bell above, beside
 *                                 Search (`SidebarDHeader`).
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
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useLocation, useNavigate } from "@tanstack/react-router";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronRightIcon,
  FolderIcon,
  HouseIcon,
  LayoutGridIcon,
  MoreHorizontalIcon,
  PinOffIcon,
  PlusIcon,
  RotateCwIcon,
  SettingsIcon,
  SlidersHorizontalIcon,
  XIcon,
} from "lucide-react";
import {
  memo,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { BotDocSidebarBlock } from "../../blocks/BotDocBlocks";
import {
  PinnedWidgetPopover,
  stopActivationKeyPropagation,
  widgetIdOfPin,
} from "../../blocks/PinnedBlock";
import { PinnedItemIcon } from "../../blocks/PinnedItemIcon";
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
import { liveAppUrl, useConnectedMachineApps, type WidgetApp } from "../../blocks/catalog";
import { useOpenPinnedItem } from "../../blocks/useOpenPinnedItem";
import { useDevMode } from "../../devMode";
import { cn, isMacPlatform } from "../../lib/utils";
import { readLocalApi } from "../../localApi";
import { homeSectionShown } from "../../uno2/homeBlocksSync";
import type { PinnedItem, WorkspaceBlock } from "../../uno2/types";
import {
  selectBotOrder,
  selectPinnedItems,
  useWorkspaceUiStore,
} from "../../uno2/workspaceUiStore";
import {
  activeUno2EntityForPath,
  buildSidebarBotsSummary,
  isManualWorkbenchThreadPath,
  resolveDefaultBotId,
  resolveWorkbenchExpanded,
  type SidebarBotItem,
  type Uno2TopEntityId,
} from "../../uno2/sidebar2.logic";
import { isPickupOffered, putPickupOfferAway } from "../../uno2/onboarding/pickup/pickupOffer";
import { matchingSidebarPreset } from "../../uno2/workspaceUiModel";
import { useSummonShortcuts } from "../../uno2/useSummonShortcuts";
import { readLastBotId, useAllBotTasksMap, useFluidBots } from "../../uno2/useUno2Data";
import {
  botJumpBadgeLabel,
  botJumpBadgesStore,
  workBotOrderStore,
} from "../../uno2/workHotkeys";
import { formatSummonShortcutLabel } from "./summonBar.logic";
import { ProgramIcon } from "../computer/ComputerPrograms";
import { useOpenFullscreenFiles } from "../files/filesPanelTab";
import { PlaceIcon, usePlaceNamesFit } from "../sidebar/SidebarDParts";
import { UnsentCount } from "../sidebar/SidebarDraftsBlock";
import { sidebarDPanel } from "../sidebar/sidebarDState";
import { useBotChatDrop } from "../sidebar/useSidebarChatDrag";
import { Kbd } from "../ui/kbd";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { SidebarContent, SidebarGroup, useSidebar } from "../ui/sidebar";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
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

const SIDEBAR_DND_MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

const stopPointer = (event: ReactPointerEvent) => event.stopPropagation();

function ReorderDotsMenu(props: {
  readonly label: string;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
  readonly testId: string;
  readonly className?: string;
}) {
  if (!props.canMoveUp && !props.canMoveDown) return null;
  return (
    <Menu>
      <MenuTrigger
        onPointerDown={stopPointer}
        onClick={(event) => event.stopPropagation()}
        aria-label={props.label}
        title={props.label}
        data-testid={props.testId}
        className={cn(
          ICON_BUTTON_CLASS,
          "opacity-0 transition-opacity focus-visible:opacity-100 data-[popup-open]:opacity-100",
          props.className,
        )}
      >
        <MoreHorizontalIcon className="size-3.5" />
      </MenuTrigger>
      <MenuPopup align="end" className="w-40">
        <MenuItem disabled={!props.canMoveUp} onClick={props.onMoveUp}>
          <ArrowUpIcon />
          Move up
        </MenuItem>
        <MenuItem disabled={!props.canMoveDown} onClick={props.onMoveDown}>
          <ArrowDownIcon />
          Move down
        </MenuItem>
      </MenuPopup>
    </Menu>
  );
}

function DropLine(props: { readonly edge: "top" | "bottom" }) {
  return (
    <span
      aria-hidden
      data-testid={`sidebar-drop-line-${props.edge}`}
      className={cn(
        "pointer-events-none absolute inset-x-1.5 z-30 h-0.5 rounded-full bg-primary",
        props.edge === "top" ? "-top-0.5" : "-bottom-0.5",
      )}
    />
  );
}

function SortableBotRow(props: {
  readonly item: SidebarBotItem;
  readonly isActive: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly dropEdge: "top" | "bottom" | null;
  readonly onOpen: () => void;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
  readonly shortcutLabel?: string;
  /** "⌃1" while ⌃ is held: the in-app jump key for this bot. */
  readonly jumpBadge?: string | null;
}) {
  const { item } = props;
  const chatDrop = useBotChatDrop(item.bot.id, props.onOpen);
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.bot.id });

  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      onPointerDown={(event) => {
        event.stopPropagation();
        listeners?.onPointerDown?.(event);
      }}
      {...attributes}
      {...listeners}
      {...chatDrop}
      className={cn(
        "group/bot relative list-none rounded-lg select-none",
        "data-[chat-drop-target]:bg-sidebar-row-hover data-[chat-drop-target]:ring-1 data-[chat-drop-target]:ring-primary/60",
        isDragging && "z-20 bg-card shadow-md ring-1 ring-border",
      )}
      data-testid={`uno2-bot-item-${item.bot.id}`}
    >
      {props.dropEdge ? <DropLine edge={props.dropEdge} /> : null}
      <button
        type="button"
        onClick={props.onOpen}
        title={props.shortcutLabel ? `${item.bot.name} (${props.shortcutLabel})` : item.bot.name}
        data-testid={`uno2-bot-row-${item.bot.id}`}
        aria-current={props.isActive ? "page" : undefined}
        className={cn(
          ROW_CLASS,
          rowStateClass(props.isActive),
          "select-none group-hover/bot:pe-7 group-focus-within/bot:pe-7",
          isDragging ? "cursor-grabbing" : "cursor-pointer",
        )}
      >
        <BotMonogram name={item.bot.name} bot={item.bot} />
        <span className="min-w-0 flex-1 truncate">{item.bot.name}</span>
        {props.jumpBadge ? (
          <Kbd className="me-0.5 shrink-0" data-testid={`uno2-bot-jump-${item.bot.id}`}>
            {props.jumpBadge}
          </Kbd>
        ) : item.waitingUserCount > 0 ? (
          <span
            aria-label={`${item.waitingUserCount} waiting for you`}
            title={`${item.waitingUserCount} waiting for you`}
            data-testid={`uno2-bot-waiting-${item.bot.id}`}
            className="me-1 size-1.5 shrink-0 rounded-full bg-foreground transition-opacity group-hover/bot:opacity-0 group-focus-within/bot:opacity-0"
          />
        ) : item.activeTaskCount > 0 ? (
          <span
            className="text-xs font-normal tabular-nums text-muted-foreground transition-opacity group-hover/bot:opacity-0 group-focus-within/bot:opacity-0"
            data-testid={`uno2-bot-tasks-${item.bot.id}`}
            title={`${item.activeTaskCount} active`}
          >
            {item.activeTaskCount}
          </span>
        ) : props.shortcutLabel ? (
          // Faint: the key that calls this bot from anywhere.
          <span
            data-testid={`uno2-bot-key-${item.bot.id}`}
            className="text-xs font-normal text-muted-foreground/60 transition-opacity group-hover/bot:opacity-0 group-focus-within/bot:opacity-0"
          >
            {props.shortcutLabel}
          </span>
        ) : null}
      </button>
      <div className="absolute inset-y-0 end-1 flex items-center">
        <ReorderDotsMenu
          label={`Reorder ${item.bot.name}`}
          canMoveUp={props.canMoveUp}
          canMoveDown={props.canMoveDown}
          onMoveUp={props.onMoveUp}
          onMoveDown={props.onMoveDown}
          testId={`uno2-bot-menu-${item.bot.id}`}
          className="group-hover/bot:opacity-100 group-focus-within/bot:opacity-100"
        />
      </div>
    </li>
  );
}

/**
 * The section drags from anywhere inside it, except from a row that is itself
 * something to drag (a chat, carried onto another chat or a bot): dnd-kit
 * cancels every native drag that starts after it took the pointer.
 */
export function startsOnNativeDragSource(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('[draggable="true"]') !== null;
}

export function SortableSidebarSection(props: {
  readonly block: WorkspaceBlock;
  readonly isTrailingThreads: boolean;
  readonly canMoveUp: boolean;
  readonly canMoveDown: boolean;
  readonly dropEdge: "top" | "bottom" | null;
  readonly onMoveUp: () => void;
  readonly onMoveDown: () => void;
  readonly hasInlineMenu: boolean;
  readonly children: ReactNode;
}) {
  const { block } = props;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id });

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      {...attributes}
      {...listeners}
      onPointerDown={(event) => {
        if (startsOnNativeDragSource(event.target)) return;
        listeners?.onPointerDown?.(event);
      }}
      data-testid={`uno2-section-${block.id}`}
      className={cn(
        "group/sec relative rounded-lg select-none outline-none focus-visible:ring-1 focus-visible:ring-ring",
        props.isTrailingThreads && "mt-1 border-t border-border/50 pt-2.5",
        isDragging && "z-20 bg-card/95 shadow-lg ring-1 ring-border",
      )}
    >
      {props.dropEdge ? <DropLine edge={props.dropEdge} /> : null}
      {props.children}
      {!props.hasInlineMenu ? (
        <div
          className={cn(
            "pointer-events-none absolute z-10 flex items-center group-hover/sec:pointer-events-auto group-focus-within/sec:pointer-events-auto",
            block.type === "places"
              ? "inset-y-0 end-1"
              : block.type === "pinned"
                ? "top-0.5 end-7"
                : "top-0.5 end-1",
          )}
        >
          <ReorderDotsMenu
            label={`Reorder ${block.label ?? block.type}`}
            canMoveUp={props.canMoveUp}
            canMoveDown={props.canMoveDown}
            onMoveUp={props.onMoveUp}
            onMoveDown={props.onMoveDown}
            testId={`uno2-section-menu-${block.id}`}
            className="pointer-events-none group-hover/sec:pointer-events-auto group-hover/sec:opacity-100 group-focus-within/sec:pointer-events-auto group-focus-within/sec:opacity-100 data-[popup-open]:pointer-events-auto"
          />
        </div>
      ) : null}
    </div>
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

function TopBarPinnedApps(props: {
  readonly pins: ReadonlyArray<PinnedItem>;
  readonly apps: ReadonlyArray<WidgetApp>;
  readonly maxInline: number;
  readonly onOpen: (pin: PinnedItem) => void;
  readonly onUnpin: (id: string) => void;
}) {
  const { pins, apps, maxInline, onOpen, onUnpin } = props;
  const [moreOpen, setMoreOpen] = useState(false);
  if (pins.length === 0) return null;

  const inlineCount = pins.length <= maxInline ? pins.length : Math.max(1, maxInline - 1);
  const inline = pins.slice(0, inlineCount);
  const overflow = pins.slice(inlineCount);

  const showContextMenu = async (
    pin: PinnedItem,
    position: { x: number; y: number },
  ) => {
    const choice = await readLocalApi()?.contextMenu.show(
      [{ id: "unpin" as const, label: "Unpin from top bar", destructive: true }],
      position,
    );
    if (choice === "unpin") onUnpin(pin.id);
  };

  return (
    <>
      <span aria-hidden className="mx-0.5 h-4 w-px shrink-0 bg-border/80" />
      {inline.map((pin) => {
        const widgetId = widgetIdOfPin(pin);
        if (widgetId) {
          return (
            <PinnedWidgetPopover
              key={pin.id}
              item={pin}
              widgetId={widgetId}
              side="bottom"
              align="start"
              sideOffset={8}
              trigger={
                <button
                  type="button"
                  aria-label={pin.label}
                  data-testid={`uno2-top-app-${pin.id}`}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    void showContextMenu(pin, { x: event.clientX, y: event.clientY });
                  }}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground"
                >
                  <PinnedItemIcon kind={pin.kind} appId={pin.app_id} className="size-4" />
                </button>
              }
            />
          );
        }
        const matched = matchConnectedApp(pin, apps);
        return (
          <Tooltip key={pin.id}>
            <TooltipTrigger
              render={
                <button
                  type="button"
                  aria-label={pin.label}
                  data-testid={`uno2-top-app-${pin.id}`}
                  onClick={() => onOpen(pin)}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    void showContextMenu(pin, { x: event.clientX, y: event.clientY });
                  }}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover focus-visible:ring-2"
                />
              }
            >
              <ProgramIcon
                name={pin.label}
                icon={matched?.app.icon ?? null}
                iconImage={matched?.app.iconImage ?? null}
                className="size-5 rounded-[6px] text-2xs shadow-none"
              />
            </TooltipTrigger>
            <TooltipPopup side="bottom">{pin.label}</TooltipPopup>
          </Tooltip>
        );
      })}
      {overflow.length > 0 ? (
        <Popover open={moreOpen} onOpenChange={setMoreOpen}>
          <Tooltip disabled={moreOpen}>
            <TooltipTrigger
              render={
                <PopoverTrigger
                  aria-label="More pinned apps"
                  data-testid="uno2-top-apps-more"
                  onKeyDown={stopActivationKeyPropagation}
                  className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-hidden ring-ring transition-colors hover:bg-sidebar-row-hover hover:text-foreground focus-visible:ring-2 data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground"
                />
              }
            >
              <MoreHorizontalIcon className="size-4" />
            </TooltipTrigger>
            <TooltipPopup side="bottom">More pinned apps</TooltipPopup>
          </Tooltip>
          <PopoverPopup side="bottom" align="start" className="w-56 p-1.5">
            <div className="flex flex-col gap-0.5" data-testid="uno2-top-apps-more-list">
              {overflow.map((pin) => {
                const widgetId = widgetIdOfPin(pin);
                const matched = widgetId ? null : matchConnectedApp(pin, apps);
                return (
                  <div key={pin.id} className="group/top-pin flex items-center gap-1">
                    {widgetId ? (
                      <PinnedWidgetPopover
                        item={pin}
                        widgetId={widgetId}
                        side="right"
                        align="start"
                        sideOffset={8}
                        trigger={
                          <button
                            type="button"
                            aria-label={pin.label}
                            data-testid={`uno2-top-app-more-${pin.id}`}
                            className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-foreground transition-colors hover:bg-accent data-[popup-open]:bg-accent"
                          >
                            <PinnedItemIcon
                              kind={pin.kind}
                              appId={pin.app_id}
                              className="size-4 shrink-0 text-muted-foreground"
                            />
                            <span className="min-w-0 flex-1 truncate">{pin.label}</span>
                          </button>
                        }
                      />
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setMoreOpen(false);
                          onOpen(pin);
                        }}
                        className="flex h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 text-left text-xs text-foreground transition-colors hover:bg-accent"
                      >
                        <ProgramIcon
                          name={pin.label}
                          icon={matched?.app.icon ?? null}
                          iconImage={matched?.app.iconImage ?? null}
                          className="size-5 rounded-[6px] text-2xs shadow-none ring-0"
                        />
                        <span className="min-w-0 flex-1 truncate">{pin.label}</span>
                      </button>
                    )}
                    <button
                      type="button"
                      aria-label={`Unpin ${pin.label}`}
                      onClick={() => onUnpin(pin.id)}
                      className="inline-flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-accent hover:text-foreground group-hover/top-pin:opacity-100 focus-visible:opacity-100"
                    >
                      <PinOffIcon className="size-3.5" />
                    </button>
                  </div>
                );
              })}
            </div>
          </PopoverPopup>
        </Popover>
      ) : null}
    </>
  );
}

export const Uno2SidebarNav = memo(function Uno2SidebarNav(props: {
  readonly workbenchSlot: ReactNode;
  readonly onNewThread: () => void;
  /** The threads' sort / group / filter menu (the old chats bar as one quiet icon). */
  readonly threadsControls?: ReactNode;
  /** How many chats bots lead: with any, the list folds and stays within reach. */
  readonly ledChats: number;
  /** There are chats a bot could take over, and none was handed over yet. */
  readonly offerBots: boolean;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (location) => location.pathname });
  const { open: sidebarOpen, openMobile: sidebarOpenMobile, isMobile, setOpenMobile } = useSidebar();
  const sidebarVisible = isMobile ? sidebarOpenMobile : sidebarOpen;
  const [newBotOpen, setNewBotOpen] = useState(false);
  useEffect(() => {
    if (!sidebarVisible) setNewBotOpen(false);
  }, [sidebarVisible]);
  const devMode = useDevMode();

  const botsQuery = useFluidBots();
  const { state: summonState } = useSummonShortcuts();
  const { bots } = botsQuery;
  const tasksQuery = useAllBotTasksMap(bots);
  const openFullscreenFiles = useOpenFullscreenFiles();

  const [workbenchChoice, setWorkbenchChoice] = useState<boolean | null>(null);
  const [threadWasOpen, setThreadWasOpen] = useState(false);
  const [pickupPutAway, setPickupPutAway] = useState(() => !isPickupOffered());
  const [draggingBotId, setDraggingBotId] = useState<string | null>(null);
  const [overBotId, setOverBotId] = useState<string | null>(null);
  const [draggingSectionId, setDraggingSectionId] = useState<string | null>(null);
  const [overSectionId, setOverSectionId] = useState<string | null>(null);

  const sidebarBlocks = useWorkspaceUiStore((state) => state.ui.sidebar);
  const moveSidebarBlock = useWorkspaceUiStore((state) => state.moveSidebarBlock);
  const botOrder = useWorkspaceUiStore(selectBotOrder);
  const setBotOrder = useWorkspaceUiStore((state) => state.setBotOrder);
  const allPinnedItems = useWorkspaceUiStore(selectPinnedItems);
  const unpinItem = useWorkspaceUiStore((state) => state.unpinItem);
  const dndSensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const pinnedAppItems = useMemo(
    () => allPinnedItems.filter((item) => item.kind === "app"),
    [allPinnedItems],
  );
  const connectedApps = useConnectedMachineApps();
  const openPinnedItem = useOpenPinnedItem();
  // Needs you on Home already (a Home block): the sidebar's copy steps aside there.
  const homeHasNeedsYou = useWorkspaceUiStore((state) =>
    homeSectionShown(state.ui.home, "needs-you"),
  );
  const placesRow = useRef<HTMLElement>(null);
  const placeNameFits = usePlaceNamesFit(
    placesRow,
    `${NAV_ITEMS.map((item) => item.id).join(" ")}:${pinnedAppItems.length}`,
  );
  const preset = useWorkspaceUiStore((state) => state.ui.preset);
  const uiVersion = useWorkspaceUiStore((state) => state.ui.version);
  const directThreadUsed = useWorkspaceUiStore((state) => state.directThreadUsed);
  const editingSidebar = useWorkspaceUiStore((state) => state.editingSidebar);
  const setEditingSidebar = useWorkspaceUiStore((state) => state.setEditingSidebar);

  const onThreadPath = isManualWorkbenchThreadPath(pathname);
  useEffect(() => {
    if (onThreadPath) setThreadWasOpen(true);
  }, [onThreadPath]);
  // Handed to a bot, a chat needs no list any more: it folds by itself.
  const ledBefore = useRef(props.ledChats);
  useEffect(() => {
    if (props.ledChats > ledBefore.current) {
      setWorkbenchChoice(null);
      setThreadWasOpen(false);
    }
    ledBefore.current = props.ledChats;
  }, [props.ledChats]);
  const isUntouchedDefault =
    uiVersion <= 1 && matchingSidebarPreset(sidebarBlocks) === "default";
  // Keep an untouched default sidebar calm when Dev Mode is off, but always
  // honor an explicit Threads block in a customized sidebar, Dev Mode, Edit
  // mode, or any active/started Direct thread so threads never vanish. Those
  // the bots took over can always be opened.
  const noBots = botsQuery.isSuccess && bots.length === 0;
  const allowThreadsBlock =
    noBots ||
    devMode ||
    onThreadPath ||
    editingSidebar ||
    directThreadUsed ||
    !isUntouchedDefault ||
    props.ledChats > 0;

  const activeEntity = activeUno2EntityForPath(pathname);

  const botsSummary = useMemo(
    () => buildSidebarBotsSummary({ bots, tasksByBotId: tasksQuery.data ?? {}, botOrder }),
    [botOrder, bots, tasksQuery.data],
  );
  const orderedBotIds = useMemo(
    () => botsSummary.items.map((item) => item.bot.id),
    [botsSummary.items],
  );
  // ⌃1…⌃9 inside Work follow exactly this order; hold ⌃ to see the numbers.
  useEffect(() => {
    workBotOrderStore.set(orderedBotIds);
  }, [orderedBotIds]);
  useEffect(() => () => workBotOrderStore.set([]), []);
  const showJumpBadges = useSyncExternalStore(
    botJumpBadgesStore.subscribe,
    botJumpBadgesStore.get,
    botJumpBadgesStore.get,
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
    // Sidebar Files always opens fullscreen Files (transferring any panel Files state).
    if (item.id === "files") {
      openFullscreenFiles();
      return;
    }
    void navigate({ to: item.to });
  };

  const moveBotByOffset = (botId: string, delta: -1 | 1) => {
    const from = orderedBotIds.indexOf(botId);
    const to = from + delta;
    if (from === -1 || to < 0 || to >= orderedBotIds.length) return;
    setBotOrder(arrayMove(orderedBotIds, from, to));
  };

  const onBotDragStart = ({ active }: DragStartEvent) => {
    setDraggingBotId(String(active.id));
    setOverBotId(null);
  };
  const onBotDragOver = ({ over }: DragOverEvent) => {
    setOverBotId(over ? String(over.id) : null);
  };
  const onBotDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingBotId(null);
    setOverBotId(null);
    if (!over || active.id === over.id) return;
    const from = orderedBotIds.indexOf(String(active.id));
    const to = orderedBotIds.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    setBotOrder(arrayMove(orderedBotIds, from, to));
  };

  const botsConnecting = botsQuery.connecting && bots.length === 0;
  const botsUnavailable =
    botsQuery.isError && !botsQuery.authRequired && !botsQuery.connecting && bots.length === 0;

  const workbenchExpanded = resolveWorkbenchExpanded({
    userChoice: workbenchChoice,
    pathname,
    threadWasOpen,
    noBots,
    openByLayout: preset === "developer",
    ledByBots: props.ledChats > 0,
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
      <TopBarPinnedApps
        pins={pinnedAppItems}
        apps={connectedApps}
        maxInline={4}
        onOpen={(pin) => {
          closeOverlay();
          openPinnedItem(pin);
        }}
        onUnpin={unpinItem}
      />
    </nav>
  );

  const renderBotsSection = (sectionMenu?: ReactNode) => (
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
        {sectionMenu}
        {/* + is New bot at once: a name and Create, then its conversation with its settings. */}
        <NewBotPopover
          open={sidebarVisible ? newBotOpen : false}
          onOpenChange={setNewBotOpen}
          trigger={
            <button
              type="button"
              onPointerDown={stopPointer}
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
            void navigate({ to: "/bots/$botId", params: { botId } });
          }}
        />
      </div>

      {botsQuery.signInNeeded && bots.length === 0 ? (
        <button
          type="button"
          onClick={() => {
            closeOverlay();
            void navigate({ to: "/settings/account" });
          }}
          data-testid="uno2-bots-sign-in-uno"
          className={cn(ROW_CLASS, "text-muted-foreground hover:bg-sidebar-row-hover")}
        >
          <span className="min-w-0 flex-1 truncate">Sign in to Uno to see your bots</span>
        </button>
      ) : botsConnecting ? (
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
      ) : noBots ? (
        // Setup shows by itself only once: after "Set up later" this is the way back.
        <button
          type="button"
          onClick={() => {
            closeOverlay();
            void navigate({ to: "/onboarding", search: { rerun: "1" } });
          }}
          data-testid="uno2-bots-empty-setup"
          className={cn(ROW_CLASS, "text-muted-foreground hover:bg-sidebar-row-hover")}
        >
          <span className="min-w-0 flex-1 truncate">Set up your bots</span>
        </button>
      ) : null}

      <DndContext
        sensors={dndSensors}
        collisionDetection={closestCenter}
        modifiers={SIDEBAR_DND_MODIFIERS}
        onDragStart={onBotDragStart}
        onDragOver={onBotDragOver}
        onDragEnd={onBotDragEnd}
        onDragCancel={() => {
          setDraggingBotId(null);
          setOverBotId(null);
        }}
      >
        <SortableContext items={orderedBotIds} strategy={verticalListSortingStrategy}>
          <ul role="list" className="flex flex-col gap-px">
            {botsSummary.items.map((item, index) => {
              const botPath = `/bots/${item.bot.id}`;
              const isActive =
                pathname === botPath || (pathname === "/bots" && item.bot.id === defaultBotId);
              const rawShortcut = summonState?.shortcuts.botShortcuts[item.bot.id];
              const shortcut = Array.isArray(rawShortcut) ? rawShortcut[0] : rawShortcut;
              const shortcutLabel =
                typeof shortcut === "string" && shortcut ? formatSummonShortcutLabel(shortcut) : "";
              const activeIdx = draggingBotId ? orderedBotIds.indexOf(draggingBotId) : -1;
              const dropEdge: "top" | "bottom" | null =
                draggingBotId && overBotId === item.bot.id && draggingBotId !== item.bot.id
                  ? activeIdx > index
                    ? "top"
                    : "bottom"
                  : null;
              return (
                <SortableBotRow
                  key={item.bot.id}
                  item={item}
                  isActive={isActive}
                  canMoveUp={index > 0}
                  canMoveDown={index < botsSummary.items.length - 1}
                  dropEdge={dropEdge}
                  {...(shortcutLabel ? { shortcutLabel } : {})}
                  jumpBadge={showJumpBadges ? botJumpBadgeLabel(index, isMacPlatform(navigator.platform)) : null}
                  onOpen={() => {
                    closeOverlay();
                    void navigate({ to: "/bots/$botId", params: { botId: item.bot.id } });
                  }}
                  onMoveUp={() => moveBotByOffset(item.bot.id, -1)}
                  onMoveDown={() => moveBotByOffset(item.bot.id, 1)}
                />
              );
            })}
          </ul>
        </SortableContext>
      </DndContext>
      {props.offerBots && bots.length > 0 && !pickupPutAway ? (
        <div className="group/offer flex items-center">
          <button
            type="button"
            onClick={() => {
              closeOverlay();
              void navigate({ to: "/onboarding", search: { rerun: "1" } });
            }}
            data-testid="uno2-offer-pickup"
            className={cn(ROW_CLASS, "flex-1 text-muted-foreground hover:bg-sidebar-row-hover")}
          >
            <span className="min-w-0 flex-1 truncate">Let bots run your open chats</span>
          </button>
          <button
            type="button"
            onClick={() => {
              putPickupOfferAway();
              setPickupPutAway(true);
            }}
            aria-label="Don’t show this again"
            title="Don’t show this again"
            data-testid="uno2-offer-pickup-close"
            className={cn(
              ICON_BUTTON_CLASS,
              "opacity-0 group-focus-within/offer:opacity-100 group-hover/offer:opacity-100 pointer-coarse:opacity-100",
            )}
          >
            <XIcon className="size-3.5" />
          </button>
        </div>
      ) : null}
    </section>
  );

  const renderThreadsBody = (sectionMenu?: ReactNode) => (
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
          <span className="min-w-0 flex-1 truncate">Chats</span>
          {workbenchExpanded ? null : <UnsentCount />}
        </button>
        {sectionMenu}
        {/* Sort and filter only for what is in sight (Misha 14.12). */}
        {workbenchExpanded ? (props.threadsControls ?? null) : null}
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => {
            closeOverlay();
            props.onNewThread();
          }}
          aria-label="New chat"
          title="New chat"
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

  const renderBlock = (block: WorkspaceBlock, sectionMenu?: ReactNode): ReactNode => {
    switch (block.type) {
      case "places":
        return places;
      case "bots":
        return renderBotsSection(sectionMenu);
      case "threads":
        return allowThreadsBlock ? (
          <div data-testid="uno2-workbench-section">{renderThreadsBody(sectionMenu)}</div>
        ) : null;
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

  const visibleBlocks = sidebarBlocks.filter((block) => {
    if (block.type === "threads") {
      if (onThreadPath) return true;
      return !block.hidden && allowThreadsBlock;
    }
    return !block.hidden;
  });
  const visibleBlockIds = useMemo(
    () => visibleBlocks.map((block) => block.id),
    [visibleBlocks],
  );
  const onSectionDragStart = ({ active }: DragStartEvent) => {
    setDraggingSectionId(String(active.id));
    setOverSectionId(null);
  };
  const onSectionDragOver = ({ over }: DragOverEvent) => {
    setOverSectionId(over ? String(over.id) : null);
  };
  const onSectionDragEnd = ({ active, over }: DragEndEvent) => {
    setDraggingSectionId(null);
    setOverSectionId(null);
    if (!over || active.id === over.id) return;
    moveSidebarBlock(String(active.id), String(over.id));
  };
  const moveSectionByOffset = (blockId: string, delta: -1 | 1) => {
    const idx = visibleBlockIds.indexOf(blockId);
    const targetId = visibleBlockIds[idx + delta];
    if (idx === -1 || !targetId) return;
    moveSidebarBlock(blockId, targetId);
  };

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
            "flex flex-col gap-4 px-[var(--sidebar-content-inset)] pb-2",
            editingSidebar ? "pt-1" : "pt-2",
          )}
        >
          {editingSidebar ? (
            <SidebarBlocksEditor render={(block) => renderBlock(block)} />
          ) : (
            <>
              <SidebarLayoutUndoNote />
              <DndContext
                sensors={dndSensors}
                collisionDetection={closestCenter}
                modifiers={SIDEBAR_DND_MODIFIERS}
                onDragStart={onSectionDragStart}
                onDragOver={onSectionDragOver}
                onDragEnd={onSectionDragEnd}
                onDragCancel={() => {
                  setDraggingSectionId(null);
                  setOverSectionId(null);
                }}
              >
                <SortableContext items={visibleBlockIds} strategy={verticalListSortingStrategy}>
                  <div className="flex flex-col gap-4" data-testid="uno2-sidebar-sections">
                    {visibleBlocks.map((block, index) => {
                      const canMoveUp = index > 0;
                      const canMoveDown = index < visibleBlocks.length - 1;
                      const hasInlineMenu = block.type === "bots" || block.type === "threads";
                      const inlineMenu = hasInlineMenu ? (
                        <ReorderDotsMenu
                          label={`Reorder ${block.type === "threads" ? "Chats" : (block.label ?? block.type)}`}
                          canMoveUp={canMoveUp}
                          canMoveDown={canMoveDown}
                          onMoveUp={() => moveSectionByOffset(block.id, -1)}
                          onMoveDown={() => moveSectionByOffset(block.id, 1)}
                          testId={`uno2-section-menu-${block.id}`}
                          className="group-hover/sec:opacity-100 group-focus-within/sec:opacity-100"
                        />
                      ) : undefined;
                      const rendered = renderBlock(block, inlineMenu);
                      if (rendered === null) return null;
                      const activeIdx = draggingSectionId
                        ? visibleBlockIds.indexOf(draggingSectionId)
                        : -1;
                      const dropEdge: "top" | "bottom" | null =
                        draggingSectionId &&
                        overSectionId === block.id &&
                        draggingSectionId !== block.id
                          ? activeIdx > index
                            ? "top"
                            : "bottom"
                          : null;
                      return (
                        <SortableSidebarSection
                          key={block.id}
                          block={block}
                          isTrailingThreads={
                            block.type === "threads" && index === visibleBlocks.length - 1
                          }
                          canMoveUp={canMoveUp}
                          canMoveDown={canMoveDown}
                          dropEdge={dropEdge}
                          onMoveUp={() => moveSectionByOffset(block.id, -1)}
                          onMoveDown={() => moveSectionByOffset(block.id, 1)}
                          hasInlineMenu={hasInlineMenu}
                        >
                          {rendered}
                        </SortableSidebarSection>
                      );
                    })}
                  </div>
                </SortableContext>
              </DndContext>
            </>
          )}
        </SidebarGroup>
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
