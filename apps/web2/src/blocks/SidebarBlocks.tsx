/**
 * The Work 2.0 sidebar's blocks beyond Places / Bots / Threads, and its edit
 * mode (WORKSPACE_CUSTOMIZATION_SPEC.md, adapted from T55):
 *
 * - blocks: Needs you (movable, Misha's rule 4), running Apps, Pinned, an
 *   app's live widget, a bot's pinned doc, a custom link;
 * - "Updated by <Bot> · Undo" — a bot's (or a preset's) change, one click back;
 * - edit mode: presets and Done on top, every block in a frame that drags,
 *   hides, resizes (S / M / L) and goes away; "Add block" opens the catalog.
 *
 * No widget limit anywhere. Monochrome, full borders only — no side stripes,
 * no emoji, no colored badges.
 *
 * @module blocks/SidebarBlocks
 */
import {
  closestCenter,
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import { restrictToFirstScrollableAncestor, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
  CheckIcon,
  ChevronRightIcon,
  ExternalLinkIcon,
  EyeIcon,
  EyeOffIcon,
  FileTextIcon,
  GripVerticalIcon,
  LayoutGridIcon,
  MessageCircleQuestionIcon,
  PanelRightIcon,
  PinIcon,
  PlusIcon,
  RotateCcwIcon,
  SlidersHorizontalIcon,
  SparklesIcon,
  XIcon,
} from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { memo, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn, isMacPlatform } from "../lib/utils";
import { isElectron } from "../env";
import { useOpenApp } from "../navigation/useOpenApp";
import { useWorkspacePins } from "./useWorkspacePins";
import { HomeAppWidget } from "../components/computer/home/HomeAppWidget";
import { ProgramIcon } from "../components/computer/ComputerPrograms";
import { machineAppActionMutationOptions } from "../components/computer/computerQueries";
import { toastManager } from "../components/ui/toast";
import {
  AppActionsMenu,
  AppDialogsHost,
  type AppDialogRequest,
  type AppMenuActions,
} from "../components/uno2/AppActions";
import {
  useOpenThread,
} from "../components/computer/home/HomeThreads";
import { BotDocKindIcon } from "../components/uno2/BotDynamicBlocks";
import { BotMonogram, PrimaryButton } from "../components/uno2/uno2Layout";
import { botErrorText } from "../uno2/botErrorText";
import { resolveDefaultBotId } from "../uno2/sidebar2.logic";
import type { WorkspaceBlock, WorkspaceBlockSize, WorkspacePinItemOp } from "../uno2/types";
import { useInboxBellStore } from "../inbox/inboxBellStore";
import { useOpenInboxItem } from "../inbox/useOpenInboxItem";
import { askPlace } from "../personAsks/personAsks.logic";
import { useUnifiedNeedsYou } from "../uno2/useUnifiedNeedsYou";
import { DEFAULT_BOT_ID, readLastBotId, useFluidBots } from "../uno2/useUno2Data";
import {
  isPinnedWorkspaceBlock,
  isResizableWorkspaceBlock,
  isSafeWorkspaceUrl,
  sidebarWidgetHeight,
  widgetRefOf,
  workspacePresetTemplate,
} from "../uno2/workspaceUiModel";
import { selectWorkspaceChangeBanner, useWorkspaceUiStore } from "../uno2/workspaceUiStore";
import {
  BUILT_IN_SIDEBAR_INFO,
  BUILT_IN_SIDEBAR_TYPES,
  botDocWorkspaceBlock,
  builtInSidebarBlock,
  isBuiltInSidebarType,
  liveAppUrl,
  useCatalogBotDocs,
  useConnectedMachineApps,
  useWidgetApps,
  widgetAppOf,
  widgetWorkspaceBlock,
  type WidgetApp,
} from "./catalog";
import { QuickPinPopover } from "./QuickPinPopover";
import { SIDEBAR_ROW_CLASS, SIDEBAR_SECTION_LABEL_CLASS, sidebarRowStateClass } from "./sidebarRow";
import { threadDisplayTitle } from "../components/sidebar/threadDisplayTitle";

const MODIFIERS = [restrictToVerticalAxis, restrictToFirstScrollableAncestor];

/** Needs you lists this many rows; the rest is one quiet "N more" row to Home. */
const NEEDS_YOU_SIDEBAR_ROWS = 5;

function BlockHeader(props: { readonly label: string; readonly action?: ReactNode }) {
  return (
    <div className="flex h-7 items-center px-2">
      <span className={cn(SIDEBAR_SECTION_LABEL_CLASS, "min-w-0 flex-1 truncate")}>
        {props.label}
      </span>
      {props.action}
    </div>
  );
}

// ── "Updated by <Bot> · Undo" ────────────────────────────────────────────────

export function SidebarLayoutUndoNote() {
  const banner = useWorkspaceUiStore(selectWorkspaceChangeBanner);
  const undo = useWorkspaceUiStore((state) => state.undo);
  const dismiss = useWorkspaceUiStore((state) => state.dismissChangeBanner);
  if (!banner) return null;
  const Icon = banner.kind === "bot" ? SparklesIcon : SlidersHorizontalIcon;
  return (
    <div
      className="flex items-center gap-2 rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs"
      data-testid="sidebar-layout-undo"
    >
      <Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate text-foreground/85">
        {banner.kind === "bot" ? `Updated by ${banner.label}` : banner.label}
      </span>
      <button
        type="button"
        onClick={() => void undo()}
        data-testid="sidebar-layout-undo-btn"
        className="shrink-0 cursor-pointer font-medium text-foreground hover:underline"
      >
        Undo
      </button>
      <button
        type="button"
        aria-label="Dismiss"
        onClick={dismiss}
        className="inline-flex size-4 shrink-0 cursor-pointer items-center justify-center text-muted-foreground hover:text-foreground"
      >
        <XIcon className="size-3" />
      </button>
    </div>
  );
}

// ── Needs you ────────────────────────────────────────────────────────────────

export const NeedsYouSidebarBlock = memo(function NeedsYouSidebarBlock() {
  const navigate = useNavigate();
  const { bots: botItems, threads, inbox, asks, summary } = useUnifiedNeedsYou();
  const openThread = useOpenThread();
  const openInboxItem = useOpenInboxItem();
  const openList = useInboxBellStore((state) => state.setOpen);

  const rows: ReactNode[] = [
    ...botItems.map((item) => (
      <li key={`bot:${item.id}`} className="list-none">
        <button
          type="button"
          onClick={() => void navigate({ to: "/bots/$botId", params: { botId: item.bot_id } })}
          data-testid={`sidebar-needs-you-bot-${item.task_id}`}
          className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false))}
        >
          <BotMonogram name={item.bot_name} />
          <span className="min-w-0 flex-1 truncate">
            <span className="font-medium text-foreground">{item.bot_name}</span>
            <span className="text-muted-foreground"> · {item.summary || item.title}</span>
          </span>
        </button>
      </li>
    )),
    ...threads.map((thread) => (
      <li key={`thread:${thread.environmentId}:${thread.id}`} className="list-none">
        <button
          type="button"
          onClick={() => openThread(thread)}
          data-testid={`sidebar-needs-you-thread-${thread.id}`}
          className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false))}
        >
          <MessageCircleQuestionIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{threadDisplayTitle(thread.title)}</span>
        </button>
      </li>
    )),
    ...inbox.map((item) => (
      <li key={`inbox:${item.environmentId}:${item.id}`} className="list-none">
        <button
          type="button"
          // Nowhere to go (a request without a chat): the list, where it is answered.
          onClick={() => (item.open === null ? openList(true) : void openInboxItem(item))}
          title={item.body ?? item.title}
          data-testid={`sidebar-needs-you-inbox-${item.id}`}
          className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false))}
        >
          <MessageCircleQuestionIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{item.title}</span>
        </button>
      </li>
    )),
    // From a computer this window isn't connected to: the list says where to answer.
    ...asks.map((ask) => (
      <li key={`ask:${ask.id}`} className="list-none">
        <button
          type="button"
          onClick={() => openList(true)}
          title={askPlace(ask)}
          data-testid={`sidebar-needs-you-ask-${ask.id}`}
          className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false))}
        >
          <MessageCircleQuestionIcon className="size-4 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{ask.title}</span>
        </button>
      </li>
    )),
  ];
  const shown = rows.slice(0, NEEDS_YOU_SIDEBAR_ROWS);
  const more = rows.length - shown.length + summary.deploys + summary.chatRequests + summary.team;

  return (
    <section className="flex flex-col gap-0.5" data-testid="block-needs-you" aria-label="Needs you">
      <BlockHeader label="Needs you" />
      {rows.length === 0 && more === 0 ? (
        <p className="flex h-[var(--uno-row-h,2rem)] items-center px-2 text-[13px] text-muted-foreground">
          Nothing waits for you
        </p>
      ) : (
        <ul role="list" className="flex flex-col gap-px">
          {shown}
          {more > 0 ? (
            <li className="list-none">
              <button
                type="button"
                onClick={() => openList(true)}
                data-testid="sidebar-needs-you-more"
                className={cn(
                  SIDEBAR_ROW_CLASS,
                  "text-muted-foreground hover:bg-sidebar-row-hover",
                )}
              >
                <span className="size-4 shrink-0" aria-hidden />
                <span className="min-w-0 flex-1 truncate">
                  {shown.length > 0 ? `${more} more` : `${more} waiting`}
                </span>
              </button>
            </li>
          ) : null}
        </ul>
      )}
    </section>
  );
});

// ── Apps ─────────────────────────────────────────────────────────────────────

const appOpenUrl = liveAppUrl;

const PORT_NOISE_NAME_RE =
  /^(?:content shell remote debugging|directory listing for\b|uno-net$|uno work$|port\s+\d+$)/i;

export interface SidebarAppEntry {
  readonly item: WidgetApp;
  readonly url: string | null;
}

export interface PartitionedSidebarApps {
  readonly cloudApps: ReadonlyArray<SidebarAppEntry>;
  readonly localApps: ReadonlyArray<SidebarAppEntry>;
}

/**
 * Separates Uno cloud apps (shown first) from local desktop apps (shown below
 * in a collapsed group). On local desktop machines, only explicit Uno manifest
 * apps belong in the sidebar — raw discovered ports, Docker containers and
 * system processes are excluded so the Mac's background processes never flood
 * the list.
 */
export function partitionSidebarApps(apps: ReadonlyArray<WidgetApp>): PartitionedSidebarApps {
  const cloudApps: SidebarAppEntry[] = [];
  const localApps: SidebarAppEntry[] = [];

  for (const item of apps) {
    if (item.app.hidden === true) continue;
    if (!item.cloud && item.app.source !== "manifest") continue;
    if (item.app.source === "systemd") continue;
    if (item.app.source === "port" && PORT_NOISE_NAME_RE.test(item.app.name.trim())) continue;

    const running = item.app.status === "running";
    const url = running ? appOpenUrl(item) : null;
    let entry: SidebarAppEntry | null = null;
    if (running && url) {
      entry = { item, url };
    } else if (!running && item.app.status === "stopped" && item.app.canStart) {
      entry = { item, url: null };
    }
    if (!entry) continue;

    if (item.cloud) {
      cloudApps.push(entry);
    } else {
      localApps.push(entry);
    }
  }

  return { cloudApps, localApps };
}

/**
 * The sidebar's apps: cloud Uno apps first, then the person's local Uno apps —
 * running ones with an address, plus stopped ones that can start again.
 */
export function sidebarAppItems(apps: ReadonlyArray<WidgetApp>): ReadonlyArray<SidebarAppEntry> {
  const { cloudApps, localApps } = partitionSidebarApps(apps);
  return [...cloudApps, ...localApps];
}

/**
 * The name of the folded group of apps that run on the person's own computers.
 * The web isn't on any computer: the group is named after the computer the apps
 * run on, or "On your computers" when there are several. Only the macOS desktop
 * app — which does sit on that Mac — says "Mac apps".
 */
export function localAppsGroupLabel(
  localApps: ReadonlyArray<SidebarAppEntry>,
  desktopMac: boolean,
): string {
  if (desktopMac) return "Mac apps";
  const names = new Set(
    localApps.map((entry) => entry.item.computer.trim()).filter((name) => name.length > 0),
  );
  const [only] = names;
  return names.size === 1 && only ? only : "On your computers";
}

export const RunningAppsSidebarBlock = memo(function RunningAppsSidebarBlock() {
  const apps = useConnectedMachineApps();
  const editing = useWorkspaceUiStore((state) => state.editingSidebar);
  const { cloudApps, localApps } = useMemo(() => partitionSidebarApps(apps), [apps]);
  const totalCount = cloudApps.length + localApps.length;
  const [localOpen, setLocalOpen] = useState(false);
  const [dialog, setDialog] = useState<AppDialogRequest | null>(null);
  const closeDialog = useCallback(() => setDialog(null), []);
  const localLabel = localAppsGroupLabel(
    localApps,
    isElectron && typeof navigator !== "undefined" && isMacPlatform(navigator.platform),
  );

  if (totalCount === 0 && !editing) return null;
  return (
    <section className="flex flex-col gap-0.5" data-testid="block-apps" aria-label="Apps">
      <BlockHeader label="Apps" />
      {totalCount === 0 ? (
        <p className="flex h-[var(--uno-row-h,2rem)] items-center px-2 text-[0.8125rem] text-muted-foreground">
          No running apps
        </p>
      ) : (
        <>
          {cloudApps.length > 0 ? (
            <ul role="list" className="flex flex-col gap-px" data-testid="sidebar-apps-cloud">
              {cloudApps.map(({ item, url }) => (
                <SidebarAppRow key={item.blockId} item={item} url={url} onDialog={setDialog} />
              ))}
            </ul>
          ) : null}
          {localApps.length > 0 ? (
            <div className={cn("flex flex-col gap-px", cloudApps.length > 0 && "mt-1")}>
              <button
                type="button"
                aria-expanded={localOpen}
                onClick={() => setLocalOpen((open) => !open)}
                data-testid="sidebar-apps-local-toggle"
                className="flex h-7 w-full cursor-pointer items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
              >
                <ChevronRightIcon
                  aria-hidden
                  className={cn(
                    "size-3 shrink-0 transition-transform",
                    localOpen && "rotate-90",
                  )}
                />
                <span className="min-w-0 flex-1 truncate">{localLabel}</span>
                <span className="tabular-nums text-muted-foreground/70">{localApps.length}</span>
              </button>
              {localOpen ? (
                <ul role="list" className="flex flex-col gap-px" data-testid="sidebar-apps-local">
                  {localApps.map(({ item, url }) => (
                    <SidebarAppRow key={item.blockId} item={item} url={url} onDialog={setDialog} />
                  ))}
                </ul>
              ) : null}
            </div>
          ) : null}
        </>
      )}
      <AppDialogsHost request={dialog} onDone={closeDialog} />
    </section>
  );
});

function SidebarAppRow(props: {
  readonly item: WidgetApp;
  readonly url: string | null;
  readonly onDialog: (request: AppDialogRequest) => void;
}) {
  const { item, url, onDialog } = props;
  const { app, environmentId } = item;
  const { openHere } = useOpenApp();
  const workspacePins = useWorkspacePins();
  const queryClient = useQueryClient();
  const action = useMutation(machineAppActionMutationOptions(environmentId, queryClient));
  const running = app.status === "running";
  const fail = (title: string) => (error: unknown) =>
    toastManager.add({
      type: "error",
      title,
      description: botErrorText(error),
    });
  const open = url ? () => openHere({ url, name: app.name }) : null;
  const pinOp: WorkspacePinItemOp | null = url
    ? {
        kind: "app",
        app_id: app.id,
        env_id: environmentId,
        url,
        label: app.name,
      }
    : null;
  const actions: AppMenuActions = {
    onOpen: open,
    pin: pinOp
      ? {
          pinned: workspacePins.isPinned(pinOp),
          onToggle: () => workspacePins.toggle(pinOp),
        }
      : null,
    power:
      (running && app.canStop) || (!running && app.canStart)
        ? {
            running,
            busy: action.isPending,
            onToggle: () =>
              action.mutate(
                { appId: app.id, action: running ? "stop" : "start" },
                {
                  onError: fail(
                    running ? `Couldn't stop ${app.name}` : `Couldn't start ${app.name}`,
                  ),
                },
              ),
          }
        : null,
    onHide: () =>
      action.mutate(
        { appId: app.id, action: "hide" },
        {
          onSuccess: () =>
            toastManager.add({
              type: "info",
              title: `${app.name} is hidden`,
              description: "It keeps running. Find it on Apps under Hidden apps.",
            }),
          onError: fail(`Couldn't hide ${app.name}`),
        },
      ),
    onDetails: () => onDialog({ environmentId, appId: app.id, intent: "details" }),
    onRemove:
      app.canRemove === true
        ? () => onDialog({ environmentId, appId: app.id, intent: "remove" })
        : null,
  };
  return (
    <li className="group/app relative list-none">
      <button
        type="button"
        onClick={() => (open ? open() : actions.onDetails())}
        title={`${app.name} · ${item.computer}`}
        className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false), "pe-8")}
      >
        <ProgramIcon
          name={app.name}
          icon={app.icon}
          iconImage={app.iconImage}
          className="size-5 rounded-[6px] text-2xs shadow-none ring-0"
        />
        <span className={cn("min-w-0 flex-1 truncate", running ? null : "text-muted-foreground")}>
          {app.name}
        </span>
        {running ? (
          <span
            aria-label="Running"
            className="me-1 size-1.5 shrink-0 rounded-full bg-emerald-500 group-hover/app:opacity-0"
          />
        ) : null}
      </button>
      <AppActionsMenu
        name={app.name}
        actions={actions}
        testId={`sidebar-app-menu-${app.id}`}
        className="absolute top-1/2 right-1 -translate-y-1/2 opacity-0 group-hover/app:opacity-100 focus-visible:opacity-100 max-md:opacity-100"
      />
    </li>
  );
}

// ── Pinned (PinnedBlock.tsx) ─────────────────────────────────────────────────

export { PinnedSidebarBlock } from "./PinnedBlock";

// ── An app's widget ──────────────────────────────────────────────────────────

export function WidgetSidebarBlock(props: { readonly block: WorkspaceBlock }) {
  const apps = useWidgetApps();
  const { openHere } = useOpenApp();
  const item = widgetAppOf(apps, props.block);
  const appId = item?.app.id ?? widgetRefOf(props.block)?.appId ?? props.block.id;
  const title = item?.app.widget?.title ?? item?.app.name ?? props.block.label ?? "App widget";
  const openUrl = item ? appOpenUrl(item) : null;
  return (
    <section
      className="flex flex-col gap-0.5"
      data-testid={`block-widget-${appId}`}
      aria-label={title}
    >
      <BlockHeader
        label={title}
        action={
          item && openUrl ? (
            <button
              type="button"
              aria-label={`Open ${item.app.name}`}
              onClick={() => openHere({ url: openUrl, name: item.app.name })}
              className="-me-1 inline-flex size-6 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground"
            >
              <ExternalLinkIcon className="size-3.5" />
            </button>
          ) : null
        }
      />
      <div className="mx-0.5 overflow-hidden rounded-lg border border-border bg-card">
        {item ? (
          <HomeAppWidget
            app={item.app}
            environmentId={item.environmentId}
            heightPx={sidebarWidgetHeight(props.block.size)}
          />
        ) : (
          <p className="px-2.5 py-2 text-xs text-muted-foreground">
            Its computer is asleep. The widget comes back when it wakes.
          </p>
        )}
      </div>
    </section>
  );
}

// ── A custom link ────────────────────────────────────────────────────────────

export function CustomViewSidebarBlock(props: { readonly block: WorkspaceBlock }) {
  const router = useRouter();
  const { openHere } = useOpenApp();
  const url = props.block.url && isSafeWorkspaceUrl(props.block.url) ? props.block.url : null;
  const label = props.block.label ?? url ?? "Link";
  const external = url?.startsWith("https://") ?? false;
  const Icon = external ? ExternalLinkIcon : PanelRightIcon;
  return (
    <section data-testid={`block-custom-view-${props.block.id}`} aria-label={label}>
      <button
        type="button"
        disabled={!url}
        onClick={() => {
          if (!url) return;
          if (external) openHere({ url, name: label });
          else router.history.push(url);
        }}
        className={cn(SIDEBAR_ROW_CLASS, sidebarRowStateClass(false), "disabled:opacity-60")}
      >
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
      </button>
    </section>
  );
}

// ── Edit mode ────────────────────────────────────────────────────────────────

const SIZES: readonly WorkspaceBlockSize[] = ["s", "m", "l"];

/** A block's name and icon for its edit frame. */
function useBlockTitle(): (block: WorkspaceBlock) => { title: string; icon: ReactNode } {
  const apps = useWidgetApps();
  return (block) => {
    if (isBuiltInSidebarType(block.type)) {
      const info = BUILT_IN_SIDEBAR_INFO[block.type];
      return { title: info.title, icon: info.icon };
    }
    switch (block.type) {
      case "widget": {
        const item = widgetAppOf(apps, block);
        return {
          title: item?.app.widget?.title ?? item?.app.name ?? block.label ?? "App widget",
          icon: <LayoutGridIcon />,
        };
      }
      case "bot-doc":
        return { title: block.label ?? "Doc", icon: <FileTextIcon /> };
      default:
        return {
          title: block.label ?? block.url ?? "Link",
          icon: block.url?.startsWith("https://") ? <ExternalLinkIcon /> : <PanelRightIcon />,
        };
    }
  };
}

const FRAME_BUTTON_CLASS =
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground";

function SortableBlock(props: {
  readonly block: WorkspaceBlock;
  readonly title: string;
  readonly icon: ReactNode;
  readonly children: ReactNode;
}) {
  const { block } = props;
  const resize = useWorkspaceUiStore((state) => state.resizeSidebarBlock);
  const toggleHidden = useWorkspaceUiStore((state) => state.toggleSidebarBlockHidden);
  const remove = useWorkspaceUiStore((state) => state.removeSidebarBlock);
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: block.id });
  const pinned = isPinnedWorkspaceBlock(block, "sidebar");
  const longList = block.type === "threads" || block.type === "bots";
  // "Pinned" stays live in edit mode: its rows drag to reorder and unpin by their own handles.
  const interactive = block.type === "pinned";
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "relative list-none rounded-xl bg-muted/45 p-1.5 transition-colors",
        block.hidden && !isDragging && "opacity-55",
        isDragging && "z-20 bg-card shadow-lg ring-1 ring-border",
      )}
      data-testid={`block-frame-${block.id}`}
    >
      <div className="flex h-7 items-center gap-1">
        <button
          type="button"
          ref={setActivatorNodeRef}
          {...attributes}
          {...listeners}
          aria-label={`Move ${props.title}`}
          className={cn(FRAME_BUTTON_CLASS, isDragging ? "cursor-grabbing" : "cursor-grab")}
        >
          <GripVerticalIcon className="size-3.5" />
        </button>
        <span className="text-muted-foreground [&_svg]:size-3.5">{props.icon}</span>
        <span className="min-w-0 flex-1 truncate text-xs font-medium text-foreground/85">
          {props.title}
        </span>
        {isResizableWorkspaceBlock(block) ? (
          <div
            className="flex items-center rounded-md border border-border bg-background p-px"
            role="group"
            aria-label={`${props.title} height`}
          >
            {SIZES.map((size) => {
              const active = (block.size ?? "m") === size;
              return (
                <button
                  key={size}
                  type="button"
                  aria-pressed={active}
                  onClick={() => resize(block.id, size)}
                  data-testid={`block-size-${block.id}-${size}`}
                  className={cn(
                    "h-5 w-5 cursor-pointer rounded-[5px] text-[10px] font-semibold uppercase",
                    active
                      ? "bg-foreground text-background"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {size}
                </button>
              );
            })}
          </div>
        ) : null}
        {pinned ? (
          <span className="px-1 text-[10px] text-muted-foreground">always on</span>
        ) : (
          <>
            <button
              type="button"
              onClick={() => toggleHidden(block.id)}
              aria-label={block.hidden ? `Show ${props.title}` : `Hide ${props.title}`}
              title={block.hidden ? "Show" : "Hide"}
              data-testid={`block-toggle-hidden-${block.id}`}
              className={FRAME_BUTTON_CLASS}
            >
              {block.hidden ? (
                <EyeIcon className="size-3.5" />
              ) : (
                <EyeOffIcon className="size-3.5" />
              )}
            </button>
            <button
              type="button"
              onClick={() => remove(block.id)}
              aria-label={`Remove ${props.title}`}
              title="Remove"
              data-testid={`block-remove-${block.id}`}
              className={FRAME_BUTTON_CLASS}
            >
              <XIcon className="size-3.5" />
            </button>
          </>
        )}
      </div>
      <div
        className={cn(
          !interactive && "pointer-events-none select-none",
          (block.type === "bots" || block.type === "apps" || block.type === "pinned") &&
            "[&>section>div:first-child]:hidden",
          block.type === "threads" && "[&>div>div:first-child]:hidden",
          // Show up to ~5 bots without clipping the last; cap only genuinely long lists.
          longList &&
            "max-h-48 overflow-hidden [mask-image:linear-gradient(to_bottom,black_82%,transparent)]",
        )}
        aria-hidden={interactive ? undefined : true}
      >
        {props.children}
      </div>
    </li>
  );
}

/** The blocks in edit mode: every block (hidden ones dimmed) in a frame that drags. */
export function SidebarBlocksEditor(props: {
  readonly render: (block: WorkspaceBlock) => ReactNode;
}) {
  const blocks = useWorkspaceUiStore((state) => state.ui.sidebar);
  const move = useWorkspaceUiStore((state) => state.moveSidebarBlock);
  const titleOf = useBlockTitle();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    move(String(active.id), String(over.id));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={MODIFIERS}
      onDragEnd={onDragEnd}
    >
      <SortableContext
        items={blocks.map((block) => block.id)}
        strategy={verticalListSortingStrategy}
      >
        <ul role="list" className="flex flex-col gap-2" data-testid="sidebar-blocks-editor">
          {blocks.map((block) => {
            const { title, icon } = titleOf(block);
            return (
              <SortableBlock key={block.id} block={block} title={title} icon={icon}>
                {props.render(block)}
              </SortableBlock>
            );
          })}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

/** On top in edit mode: Done, concise guidance, Appearance/CSS and Reset (no bulky preset pills). */
export function SidebarEditBar() {
  const navigate = useNavigate();
  const updateSidebar = useWorkspaceUiStore((state) => state.updateSidebar);
  const setEditing = useWorkspaceUiStore((state) => state.setEditingSidebar);
  return (
    <div className="rounded-xl border border-border bg-card p-2.5" data-testid="sidebar-edit-bar">
      <div className="flex items-center gap-1.5">
        <span className="min-w-0 flex-1 truncate text-[13px] font-medium">Customize sidebar</span>
        <button
          type="button"
          onClick={() => setEditing(false)}
          data-testid="sidebar-edit-done"
          className="inline-flex h-6 cursor-pointer items-center gap-1 rounded-md bg-primary px-2 text-[11px] font-medium text-primary-foreground hover:bg-primary/90"
        >
          <CheckIcon className="size-3" />
          Done
        </button>
      </div>
      <p className="mt-1.5 text-[11px] leading-snug text-muted-foreground">
        Drag blocks to reorder, add more below, or ask any bot to restyle your workspace.
      </p>
      <div className="mt-2 flex items-center gap-2">
        <button
          type="button"
          onClick={() => {
            setEditing(false);
            void navigate({ to: "/settings/app/general", search: { tab: "appearance" } });
          }}
          data-testid="sidebar-edit-appearance"
          className="min-w-0 flex-1 cursor-pointer truncate text-left text-[11px] text-muted-foreground transition-colors hover:text-foreground"
        >
          Appearance &amp; CSS →
        </button>
        <button
          type="button"
          onClick={() => updateSidebar(workspacePresetTemplate("default").sidebar)}
          data-testid="sidebar-edit-reset"
          className="inline-flex shrink-0 cursor-pointer items-center gap-1 text-[11px] text-muted-foreground hover:text-foreground"
        >
          <RotateCcwIcon className="size-3" />
          Reset
        </button>
      </div>
    </div>
  );
}

/** At the bottom in edit mode: opens the catalog. */
export function SidebarAddBlockButton() {
  const setCatalogOpen = useWorkspaceUiStore((state) => state.setCatalogOpen);
  return (
    <button
      type="button"
      onClick={() => setCatalogOpen(true)}
      data-testid="sidebar-add-block"
      className="flex h-9 w-full cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-dashed border-border text-[13px] font-medium text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground"
    >
      <PlusIcon className="size-4" />
      Add block
    </button>
  );
}

// ── Catalog ──────────────────────────────────────────────────────────────────

type CatalogState = "add" | "show" | "added";

function CatalogRow(props: {
  readonly icon: ReactNode;
  readonly title: string;
  readonly hint: string;
  readonly badge?: string | undefined;
  readonly state: CatalogState;
  readonly onAdd: () => void;
  readonly testId: string;
  /** A quiet extra control beside Add / Added (Pinned's quick pin). */
  readonly extra?: ReactNode;
}) {
  return (
    <div
      className="flex items-center gap-3 rounded-xl border border-border bg-card px-3 py-2.5"
      data-testid={props.testId}
    >
      <span className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground/80 [&_svg]:size-4">
        {props.icon}
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-[13px] font-medium">{props.title}</span>
          {props.badge ? (
            <span className="shrink-0 truncate text-[11px] text-muted-foreground">
              · {props.badge}
            </span>
          ) : null}
        </div>
        <p className="truncate text-xs text-muted-foreground">{props.hint}</p>
      </div>
      {props.extra}
      {props.state === "added" ? (
        <span className="inline-flex h-7 shrink-0 items-center gap-1 px-2 text-xs text-muted-foreground">
          <CheckIcon className="size-3.5" />
          Added
        </span>
      ) : (
        <button
          type="button"
          onClick={props.onAdd}
          data-testid={`${props.testId}-add`}
          className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-md border border-border bg-background px-2.5 text-xs font-medium transition-colors hover:bg-accent"
        >
          {props.state === "show" ? (
            <EyeIcon className="size-3.5" />
          ) : (
            <PlusIcon className="size-3.5" />
          )}
          {props.state === "show" ? "Show" : "Add"}
        </button>
      )}
    </div>
  );
}

function CatalogSection(props: {
  readonly title: string;
  readonly empty?: string | undefined;
  readonly children: ReactNode;
}) {
  const hasChildren = Array.isArray(props.children) ? props.children.length > 0 : true;
  return (
    <section className="flex flex-col gap-2">
      <h3 className="text-[11px] font-medium tracking-[0.06em] text-muted-foreground uppercase">
        {props.title}
      </h3>
      {hasChildren ? (
        props.children
      ) : (
        <p className="text-xs text-muted-foreground">{props.empty}</p>
      )}
    </section>
  );
}

/** Where a new block goes: just above Threads (it stays at the bottom), else at the end. */
function insertIndex(sidebar: readonly WorkspaceBlock[]): number | undefined {
  const threads = sidebar.findIndex((block) => block.type === "threads");
  return threads === -1 ? undefined : threads;
}

/** The catalog: Work's own blocks, bots' docs, apps' widgets, and "ask a bot to build one". */
export function BlockCatalog(props: { readonly left?: string }) {
  const open = useWorkspaceUiStore((state) => state.catalogOpen);
  if (!open) return null;
  return <BlockCatalogPanel left={props.left} />;
}

function BlockCatalogPanel(props: { readonly left?: string | undefined }) {
  const navigate = useNavigate();
  const sidebar = useWorkspaceUiStore((state) => state.ui.sidebar);
  const setOpen = useWorkspaceUiStore((state) => state.setCatalogOpen);
  const setEditing = useWorkspaceUiStore((state) => state.setEditingSidebar);
  const addBlock = useWorkspaceUiStore((state) => state.addSidebarBlock);
  const toggleHidden = useWorkspaceUiStore((state) => state.toggleSidebarBlockHidden);
  const docs = useCatalogBotDocs();
  const apps = useWidgetApps();
  const { bots } = useFluidBots();
  const [ask, setAsk] = useState("");

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [setOpen]);

  const defaultBotId = resolveDefaultBotId(bots, readLastBotId()) ?? DEFAULT_BOT_ID;
  const defaultBotName = bots.find((bot) => bot.id === defaultBotId)?.name ?? "your bot";
  const at = insertIndex(sidebar);
  const has = (id: string) => sidebar.some((block) => block.id === id);

  const submitAsk = () => {
    const text = ask.trim();
    if (!text) return;
    setEditing(false);
    void navigate({
      to: "/bots/$botId",
      params: { botId: defaultBotId },
      search: { draft: `Build me a sidebar block that shows: ${text}` },
    });
  };

  return createPortal(
    <div
      role="dialog"
      aria-label="Add to sidebar"
      className="fixed inset-y-3 z-40 flex w-[380px] max-w-[calc(100vw-24px)] flex-col overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl"
      style={{ left: props.left ?? "calc(var(--sidebar-width, 16rem) + 12px)" }}
      data-testid="block-catalog"
    >
      <div className="flex items-center gap-2 border-b border-border px-4 py-3">
        <p className="min-w-0 flex-1 text-sm font-medium">Add to sidebar</p>
        <button
          type="button"
          aria-label="Close"
          onClick={() => setOpen(false)}
          className="inline-flex size-7 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
        >
          <XIcon className="size-4" />
        </button>
      </div>
      <div className="flex flex-1 flex-col gap-5 overflow-y-auto px-4 py-3">
        <CatalogSection title="Uno Work">
          {BUILT_IN_SIDEBAR_TYPES.map((type) => {
            const existing = sidebar.find((block) => block.type === type);
            const state: CatalogState = existing ? (existing.hidden ? "show" : "added") : "add";
            const info = BUILT_IN_SIDEBAR_INFO[type];
            return (
              <CatalogRow
                key={type}
                icon={info.icon}
                title={info.title}
                hint={info.hint}
                state={state}
                onAdd={() =>
                  existing ? toggleHidden(existing.id) : addBlock(builtInSidebarBlock(type), at)
                }
                testId={`catalog-${type}`}
                extra={
                  type === "pinned" ? (
                    <QuickPinPopover
                      testId="catalog-pinned-quick-pin"
                      side="right"
                      className="h-7 gap-1 border border-border bg-background px-2 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                      <PinIcon className="size-3" />
                      <span>Pin…</span>
                    </QuickPinPopover>
                  ) : undefined
                }
              />
            );
          })}
        </CatalogSection>

        <CatalogSection title="Bot docs & mini-widgets" empty="Docs your bots make show up here.">
          {docs.map((item) => (
            <CatalogRow
              key={item.blockId}
              icon={<BotDocKindIcon kind={item.doc.kind} />}
              title={item.doc.title}
              hint={item.doc.kind === "html" ? "A live page" : item.doc.excerpt || "A doc"}
              badge={item.botName}
              state={
                has(item.blockId) ||
                sidebar.some((block) => block.type === "bot-doc" && block.doc_id === item.doc.id)
                  ? "added"
                  : "add"
              }
              onAdd={() => addBlock(botDocWorkspaceBlock(item), at)}
              testId={`catalog-doc-${item.doc.id}`}
            />
          ))}
        </CatalogSection>

        <CatalogSection title="From your apps" empty="Apps with a widget show up here.">
          {apps.map((item) => (
            <CatalogRow
              key={item.blockId}
              icon={<LayoutGridIcon />}
              title={item.app.widget?.title ?? item.app.name}
              hint={item.app.description ?? item.app.name}
              badge={item.computer}
              state={
                sidebar.some((block) => {
                  const ref = widgetRefOf(block);
                  return ref?.envId === item.environmentId && ref.appId === item.app.id;
                })
                  ? "added"
                  : "add"
              }
              onAdd={() => addBlock(widgetWorkspaceBlock(item), at)}
              testId={`catalog-widget-${item.app.id}`}
            />
          ))}
        </CatalogSection>

        <section
          className="flex flex-col gap-2 rounded-xl border border-border bg-muted/30 p-3"
          data-testid="catalog-ask-bot"
        >
          <div className="flex items-center gap-1.5">
            <SparklesIcon className="size-4 text-muted-foreground" />
            <h3 className="text-[13px] font-medium">Ask a bot to build a block</h3>
          </div>
          <form
            className="flex gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              submitAsk();
            }}
          >
            <input
              value={ask}
              onChange={(event) => setAsk(event.target.value)}
              placeholder="Today's Stripe revenue & refunds"
              aria-label="What the block should show"
              data-testid="catalog-ask-input"
              className="h-8 min-w-0 flex-1 rounded-md border border-border bg-background px-2.5 text-xs outline-none focus:border-foreground/30"
            />
            <PrimaryButton
              type="submit"
              disabled={!ask.trim()}
              data-testid="catalog-ask-submit"
            >
              Ask {defaultBotName}
            </PrimaryButton>
          </form>
        </section>
      </div>
    </div>,
    document.body,
  );
}
