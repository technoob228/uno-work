/**
 * "Pinned" — the account's own shortlist (`ui.pinned_items`): files, folders,
 * sites, bots' docs and apps, pinned by the person or a bot, the same on every
 * device.
 *
 * - Sidebar: nothing at all while empty (outside edit mode); a header with a
 *   quiet `+`, one calm row per pin, an open-in-new-tab and an unpin on hover.
 *   In edit mode the rows drag to reorder (their own handles: the block's
 *   grip still moves the whole block).
 * - Home: a compact shelf of the same pins.
 *
 * A click opens the pin where the person works (`useOpenPinnedItem`).
 * Monochrome, full borders only — no side stripes, no badges.
 *
 * @module blocks/PinnedBlock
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
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import {
  arrayMove,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ExternalLinkIcon, GripVerticalIcon, XIcon } from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactElement,
  type ReactNode,
} from "react";

import {
  AiSpendWidget,
  CloudWidget,
  PlanLimitsWidget,
  SitesWidget,
} from "../components/computer/home/HomeWidgetBodies";
import {
  isPinnableHomeWidget,
  type PinnableHomeWidgetId,
} from "../components/computer/home/homeModel";
import { Popover, PopoverPopup, PopoverTrigger } from "../components/ui/popover";
import { useActiveMachine } from "../hooks/useActiveMachine";
import { cn } from "../lib/utils";
import { pinnedWidgetId } from "../navigation/pins";
import type { PinnedItem } from "../uno2/types";
import { selectPinnedItems, useWorkspaceUiStore } from "../uno2/workspaceUiStore";
import { PinnedItemIcon } from "./PinnedItemIcon";
import { QuickPinPopover } from "./QuickPinPopover";
import { SIDEBAR_ROW_CLASS, SIDEBAR_SECTION_LABEL_CLASS, sidebarRowStateClass } from "./sidebarRow";
import { openPinnedExternally, useOpenPinnedItem } from "./useOpenPinnedItem";

const PIN_MODIFIERS = [restrictToVerticalAxis, restrictToParentElement];

const HOVER_BUTTON_CLASS =
  "inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-sidebar-row-hover hover:text-foreground";

/** Where a pin points, for its tooltip. */
export function pinnedItemTooltip(item: PinnedItem): string {
  const where = item.path ?? item.url ?? item.subtitle;
  return where && where !== item.label ? `${item.label} — ${where}` : item.label;
}

/** Keeps a press on a pin's own control from reaching the block around it. */
const stopPointer = (event: PointerEvent) => event.stopPropagation();

/**
 * Keeps Enter / Space on a pinned row from bubbling to an ancestor dnd-kit
 * KeyboardSensor (e.g. a sortable sidebar section), which would otherwise
 * preventDefault() and hijack keyboard activation.
 */
export function stopActivationKeyPropagation(
  event: Pick<KeyboardEvent, "key" | "stopPropagation">,
) {
  if (event.key === "Enter" || event.key === " ") {
    event.stopPropagation();
  }
}

function PinnedHeader(props: { readonly action?: ReactNode }) {
  return (
    <div className="flex h-7 items-center px-2">
      <span className={cn(SIDEBAR_SECTION_LABEL_CLASS, "min-w-0 flex-1 truncate")}>Pinned</span>
      {props.action}
    </div>
  );
}

function PinActions(props: { readonly item: PinnedItem; readonly onUnpin: (id: string) => void }) {
  const { item } = props;
  return (
    <>
      {item.kind === "site" && item.url ? (
        <button
          type="button"
          onPointerDown={stopPointer}
          onClick={() => openPinnedExternally(item)}
          aria-label={`Open ${item.label} in a new tab`}
          title="Open in a new tab"
          className={HOVER_BUTTON_CLASS}
        >
          <ExternalLinkIcon className="size-3.5" />
        </button>
      ) : null}
      <button
        type="button"
        onPointerDown={stopPointer}
        onClick={() => props.onUnpin(item.id)}
        aria-label={`Unpin ${item.label}`}
        title="Unpin"
        data-testid={`pinned-unpin-${item.id}`}
        className={HOVER_BUTTON_CLASS}
      >
        <XIcon className="size-3.5" />
      </button>
    </>
  );
}

export function widgetIdOfPin(item: PinnedItem): PinnableHomeWidgetId | null {
  if (item.kind !== "app" || !item.app_id) return null;
  const id = pinnedWidgetId({ kind: "app", target: item.app_id });
  return isPinnableHomeWidget(id) ? id : null;
}

export const WIDGET_HOVER_OPEN_DELAY_MS = 160;
export const WIDGET_HOVER_CLOSE_DELAY_MS = 200;

export interface HoverClickPopoverState {
  readonly open: boolean;
  /** Locked open by click / Enter / Space so pointer leave does not dismiss it. */
  readonly pinned: boolean;
}

export const CLOSED_HOVER_CLICK_POPOVER: HoverClickPopoverState = {
  open: false,
  pinned: false,
};

/**
 * Pure transition for a popover that opens on hover and locks open on click
 * (even after Base UI's 500 ms patient-click window). A second click, Escape,
 * or an outside press closes it. While another pin's popover is locked open
 * (`otherLocked`), hovering this one doesn't take its place; a click does.
 */
export function transitionHoverClickPopover(
  state: HoverClickPopoverState,
  nextOpen: boolean,
  reason: string | undefined,
  otherLocked = false,
): { readonly next: HoverClickPopoverState; readonly cancel: boolean } {
  if (reason === "trigger-hover") {
    if (nextOpen) {
      if (otherLocked) return { next: state, cancel: true };
      return state.open
        ? { next: state, cancel: false }
        : { next: { open: true, pinned: false }, cancel: false };
    }
    if (state.pinned) {
      return { next: state, cancel: true };
    }
    return { next: CLOSED_HOVER_CLICK_POPOVER, cancel: false };
  }
  if (reason === "trigger-press") {
    if (!state.open || !state.pinned) {
      return { next: { open: true, pinned: true }, cancel: !nextOpen };
    }
    return { next: CLOSED_HOVER_CLICK_POPOVER, cancel: false };
  }
  if (!nextOpen) {
    return { next: CLOSED_HOVER_CLICK_POPOVER, cancel: false };
  }
  return { next: { open: true, pinned: state.pinned }, cancel: false };
}

/** Only one pinned-widget popover stays open at a time when sweeping across rows. */
let activeWidgetPopover: {
  readonly close: () => void;
  readonly isLocked: () => boolean;
} | null = null;

export function useHoverClickPopover() {
  const [state, setState] = useState<HoverClickPopoverState>(CLOSED_HOVER_CLICK_POPOVER);
  const stateRef = useRef(state);
  stateRef.current = state;

  const close = useCallback(() => {
    if (activeWidgetPopover?.close === close) activeWidgetPopover = null;
    stateRef.current = CLOSED_HOVER_CLICK_POPOVER;
    setState(CLOSED_HOVER_CLICK_POPOVER);
  }, []);

  useEffect(
    () => () => {
      if (activeWidgetPopover?.close === close) activeWidgetPopover = null;
    },
    [close],
  );

  const onOpenChange = useCallback(
    (
      nextOpen: boolean,
      eventDetails?: { readonly reason?: string; readonly cancel?: () => void },
    ) => {
      const other = activeWidgetPopover?.close === close ? null : activeWidgetPopover;
      const { next, cancel } = transitionHoverClickPopover(
        stateRef.current,
        nextOpen,
        eventDetails?.reason,
        other?.isLocked() ?? false,
      );
      if (cancel) eventDetails?.cancel?.();
      if (next.open && !stateRef.current.open) {
        other?.close();
        activeWidgetPopover = { close, isLocked: () => stateRef.current.pinned };
      } else if (!next.open && activeWidgetPopover?.close === close) {
        activeWidgetPopover = null;
      }
      stateRef.current = next;
      setState(next);
    },
    [close],
  );

  return {
    open: state.open,
    pinned: state.pinned,
    close,
    onOpenChange,
  };
}

function PinnedWidgetPopoverBody(props: { readonly widgetId: PinnableHomeWidgetId }) {
  const { environmentId } = useActiveMachine();
  switch (props.widgetId) {
    case "plan-limits":
      return <PlanLimitsWidget environmentId={environmentId} />;
    case "cloud":
      return <CloudWidget environmentId={environmentId} />;
    case "sites":
      return <SitesWidget />;
    case "ai-spend":
      return <AiSpendWidget environmentId={environmentId} />;
  }
}

export function PinnedWidgetPopover(props: {
  readonly item: PinnedItem;
  readonly widgetId: PinnableHomeWidgetId;
  readonly trigger: ReactElement;
  readonly side?: "right" | "bottom" | "top" | "left";
  readonly align?: "start" | "center" | "end";
  readonly sideOffset?: number;
}) {
  const popover = useHoverClickPopover();
  return (
    <Popover open={popover.open} onOpenChange={popover.onOpenChange}>
      <PopoverTrigger
        openOnHover
        delay={WIDGET_HOVER_OPEN_DELAY_MS}
        closeDelay={WIDGET_HOVER_CLOSE_DELAY_MS}
        onKeyDown={stopActivationKeyPropagation}
        render={props.trigger}
      />
      <PopoverPopup
        side={props.side ?? "right"}
        align={props.align ?? "start"}
        sideOffset={props.sideOffset ?? 8}
        // `relative!`: opened upwards, Base UI takes the popup out of the flow, its
        // positioner measures 0 px and flips back down, up, down… on every frame.
        className="relative! w-[min(22rem,calc(100vw-2rem))]"
        data-testid={`pinned-widget-popover-${props.widgetId}`}
        data-pinned-open={popover.pinned ? "true" : "false"}
        onClickCapture={(event) => {
          if (event.target instanceof Element && event.target.closest("a[href]")) {
            popover.close();
          }
        }}
      >
        <div className="mb-3 flex items-center gap-2 text-xs font-semibold text-foreground">
          <PinnedItemIcon
            kind={props.item.kind}
            appId={props.item.app_id}
            className="size-3.5 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate">{props.item.label}</span>
        </div>
        <PinnedWidgetPopoverBody widgetId={props.widgetId} />
      </PopoverPopup>
    </Popover>
  );
}

const PinnedRow = memo(function PinnedRow(props: {
  readonly item: PinnedItem;
  readonly onOpen: (item: PinnedItem) => void;
  readonly onUnpin: (id: string) => void;
}) {
  const { item } = props;
  const widgetId = widgetIdOfPin(item);
  const triggerClass = cn(
    SIDEBAR_ROW_CLASS,
    sidebarRowStateClass(false),
    "group-focus-within/pin:pe-14 group-hover/pin:pe-14 data-[popup-open]:bg-sidebar-row-hover data-[popup-open]:text-foreground",
  );
  return (
    <li className="group/pin relative list-none" data-testid={`pinned-row-${item.id}`}>
      {widgetId ? (
        <PinnedWidgetPopover
          item={item}
          widgetId={widgetId}
          side="right"
          align="start"
          sideOffset={8}
          trigger={
            <button type="button" aria-label={item.label} className={triggerClass}>
              <PinnedItemIcon
                kind={item.kind}
                appId={item.app_id}
                className="size-4 shrink-0 text-muted-foreground"
              />
              <span className="min-w-0 flex-1 truncate">{item.label}</span>
            </button>
          }
        />
      ) : (
        <button
          type="button"
          onClick={() => props.onOpen(item)}
          onKeyDown={stopActivationKeyPropagation}
          title={pinnedItemTooltip(item)}
          className={triggerClass}
        >
          <PinnedItemIcon
            kind={item.kind}
            appId={item.app_id}
            className="size-4 shrink-0 text-muted-foreground"
          />
          <span className="min-w-0 flex-1 truncate">{item.label}</span>
        </button>
      )}
      <div className="absolute inset-y-0 end-1 flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within/pin:opacity-100 group-hover/pin:opacity-100">
        <PinActions item={item} onUnpin={props.onUnpin} />
      </div>
    </li>
  );
});

function SortablePinnedRow(props: {
  readonly item: PinnedItem;
  readonly onUnpin: (id: string) => void;
}) {
  const { item } = props;
  const {
    attributes,
    listeners,
    setActivatorNodeRef,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: item.id });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      className={cn(
        "flex h-[var(--uno-row-h,2rem)] list-none items-center gap-1.5 rounded-lg px-1 text-[13px] text-sidebar-foreground/80",
        isDragging && "z-10 bg-card shadow-md",
      )}
      data-testid={`pinned-sortable-${item.id}`}
    >
      <button
        type="button"
        ref={setActivatorNodeRef}
        {...attributes}
        {...listeners}
        onPointerDown={(event) => {
          event.stopPropagation();
          listeners?.onPointerDown?.(event);
        }}
        aria-label={`Move ${item.label}`}
        className={cn(HOVER_BUTTON_CLASS, isDragging ? "cursor-grabbing" : "cursor-grab")}
      >
        <GripVerticalIcon className="size-3.5" />
      </button>
      <PinnedItemIcon
        kind={item.kind}
        appId={item.app_id}
        className="size-4 shrink-0 text-muted-foreground"
      />
      <span className="min-w-0 flex-1 truncate" title={pinnedItemTooltip(item)}>
        {item.label}
      </span>
      <PinActions item={item} onUnpin={props.onUnpin} />
    </li>
  );
}

function SortablePinnedList(props: {
  readonly items: readonly PinnedItem[];
  readonly onUnpin: (id: string) => void;
}) {
  const reorder = useWorkspaceUiStore((state) => state.reorderPinnedItems);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const ids = props.items.map((item) => item.id);
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = ids.indexOf(String(active.id));
    const to = ids.indexOf(String(over.id));
    if (from === -1 || to === -1) return;
    reorder(arrayMove(ids, from, to));
  };
  return (
    <DndContext
      sensors={sensors}
      collisionDetection={closestCenter}
      modifiers={PIN_MODIFIERS}
      onDragEnd={onDragEnd}
    >
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ul role="list" className="flex flex-col gap-px" data-testid="pinned-sortable-list">
          {props.items.map((item) => (
            <SortablePinnedRow key={item.id} item={item} onUnpin={props.onUnpin} />
          ))}
        </ul>
      </SortableContext>
    </DndContext>
  );
}

function PinnedSidebarList(props: {
  readonly items: readonly PinnedItem[];
  readonly editing: boolean;
}) {
  const unpin = useWorkspaceUiStore((state) => state.unpinItem);
  const open = useOpenPinnedItem();
  return (
    <section className="flex flex-col gap-0.5" data-testid="block-pinned" aria-label="Pinned">
      <PinnedHeader action={<QuickPinPopover className="-me-1" />} />
      {props.items.length === 0 ? (
        <p
          className="flex h-[var(--uno-row-h,2rem)] items-center px-2 text-[13px] text-muted-foreground"
          data-testid="pinned-empty-hint"
        >
          No pinned items yet
        </p>
      ) : props.editing ? (
        <SortablePinnedList items={props.items} onUnpin={unpin} />
      ) : (
        <ul role="list" className="flex flex-col gap-px">
          {props.items.map((item) => (
            <PinnedRow key={item.id} item={item} onOpen={open} onUnpin={unpin} />
          ))}
        </ul>
      )}
    </section>
  );
}

/** The sidebar's "Pinned": nothing while empty, unless the sidebar is being edited. */
export function PinnedSidebarBlock() {
  const items = useWorkspaceUiStore(selectPinnedItems);
  const editing = useWorkspaceUiStore((state) => state.editingSidebar);
  if (items.length === 0 && !editing) return null;
  return <PinnedSidebarList items={items} editing={editing} />;
}

// ── Home ─────────────────────────────────────────────────────────────────────

/** Home's "Pinned" card body: the pins as a shelf of calm pills. */
export function HomePinnedWidget() {
  const items = useWorkspaceUiStore(selectPinnedItems);
  const unpin = useWorkspaceUiStore((state) => state.unpinItem);
  const open = useOpenPinnedItem();
  if (items.length === 0) {
    return (
      <p className="py-2 text-[13px] text-muted-foreground" data-testid="home-pinned-empty">
        Pin files, folders, sites, docs and apps with + to keep them one click away.
      </p>
    );
  }
  return (
    <ul role="list" className="flex flex-wrap gap-1.5" data-testid="home-pinned">
      {items.map((item) => {
        const widgetId = widgetIdOfPin(item);
        const pillButtonClass =
          "flex min-w-0 cursor-pointer items-center gap-2 py-1.5 ps-2.5 pe-1 text-[13px] text-foreground outline-hidden focus-visible:ring-2 focus-visible:ring-ring rounded-lg";
        return (
          <li
            key={item.id}
            className="group/pin relative flex max-w-full list-none items-center rounded-lg border border-border bg-card transition-colors hover:bg-accent/40"
            data-testid={`home-pinned-${item.id}`}
          >
            {widgetId ? (
              <PinnedWidgetPopover
                item={item}
                widgetId={widgetId}
                side="bottom"
                align="start"
                sideOffset={8}
                trigger={
                  <button type="button" aria-label={item.label} className={pillButtonClass}>
                    <PinnedItemIcon
                      kind={item.kind}
                      appId={item.app_id}
                      className="size-3.5 shrink-0 text-muted-foreground"
                    />
                    <span className="max-w-48 truncate">{item.label}</span>
                  </button>
                }
              />
            ) : (
              <button
                type="button"
                onClick={() => open(item)}
                title={pinnedItemTooltip(item)}
                className={pillButtonClass}
              >
                <PinnedItemIcon
                  kind={item.kind}
                  appId={item.app_id}
                  className="size-3.5 shrink-0 text-muted-foreground"
                />
                <span className="max-w-48 truncate">{item.label}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => unpin(item.id)}
              aria-label={`Unpin ${item.label}`}
              title="Unpin"
              className="me-1 inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity group-focus-within/pin:opacity-100 group-hover/pin:opacity-100 hover:text-foreground"
            >
              <XIcon className="size-3" />
            </button>
          </li>
        );
      })}
    </ul>
  );
}

/** The `+` in Home's "Pinned" card header. */
export function HomePinnedAction() {
  return <QuickPinPopover testId="home-pinned-quick-add" />;
}
