/**
 * Home as a 4-column grid of blocks the person arranges (see homeLayout.ts):
 * the greeting, the composer and Continue (full width, no card), the built-in
 * widgets, and apps' own widgets (manifest `widget`). Customize: drag to
 * reorder, × to hide (the composer only moves), "Add widget" to bring one
 * back or to ask Uno for a custom one. Kept on this device.
 */
import {
  closestCenter,
  DndContext,
  pointerWithin,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type CollisionDetection,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  rectSortingStrategy,
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  ArrowLeftIcon,
  CloudIcon,
  HandIcon,
  ListChecksIcon,
  MessageSquarePlusIcon,
  SparklesIcon,
  SquarePenIcon,
  FolderIcon,
  GaugeIcon,
  GlobeIcon,
  GripVerticalIcon,
  LayoutGridIcon,
  MessageCircleQuestionIcon,
  MessagesSquareIcon,
  MonitorIcon,
  PlusIcon,
  WalletIcon,
  XIcon,
} from "lucide-react";
import { useState, type ReactNode } from "react";

import { cn } from "~/lib/utils";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../../ui/dialog";
import { Button } from "../../ui/button";
import { ProgramIcon } from "../ComputerPrograms";
import {
  addableBlocks,
  type HomeBlockId,
  type HomeFixedBlockId,
  type HomeLayoutAction,
} from "./homeLayout";
import type { HomeBlockWidth } from "./homeBlockSize";
import type { HomeWidgetId } from "./homeModel";

export interface WidgetMeta {
  readonly title: string;
  readonly description: string;
  readonly icon: ReactNode;
  /** Columns out of 4 on a wide screen (4 = the whole row). */
  readonly span: 1 | 2 | 4;
  /** Shown without a card and title outside Customize (greeting, composer, Continue). */
  readonly bare?: boolean;
  /** × in Customize; false only for the composer. */
  readonly removable?: boolean;
  /** More classes of the bare frame outside Customize (e.g. gone while it has nothing to show). */
  readonly bareClassName?: string;
  /**
   * As a half, sits at the top of its row instead of taking the row's height
   * (the message box: beside a taller card it isn't stretched into an empty frame).
   */
  readonly topAligned?: boolean;
}

export const HOME_FIXED_BLOCK_META: Record<HomeFixedBlockId, WidgetMeta> = {
  greeting: {
    title: "Greeting",
    description: "Good morning, and your name",
    icon: <HandIcon />,
    span: 4,
    bare: true,
    removable: true,
  },
  composer: {
    title: "Ask Uno",
    description: "Type a task; the suggestions under it",
    icon: <SquarePenIcon />,
    span: 4,
    bare: true,
    removable: false,
  },
  continue: {
    title: "In progress and done",
    description: "What Uno is doing, what waits for you, what's done",
    icon: <ListChecksIcon />,
    span: 4,
    bare: true,
    removable: true,
  },
};

const SPAN_CLASS: Record<WidgetMeta["span"], string> = {
  1: "col-span-1",
  2: "col-span-2",
  4: "col-span-2 md:col-span-4",
};

export const HOME_WIDGETS: Record<HomeWidgetId, WidgetMeta> = {
  files: {
    title: "Files",
    description: "What changed lately in your home folder, and your cloud",
    icon: <FolderIcon />,
    span: 2,
  },
  apps: {
    title: "Apps",
    description: "Uno, Files, Terminal, the App Store and your apps",
    icon: <LayoutGridIcon />,
    span: 2,
  },
  computer: {
    title: "Computer",
    description: "On or asleep, how busy, Boost",
    icon: <MonitorIcon />,
    span: 2,
  },
  "needs-you": {
    title: "Needs you",
    description: "Chats waiting for your OK or an answer",
    icon: <MessageCircleQuestionIcon />,
    span: 2,
  },
  "recent-chats": {
    title: "Recent chats",
    description: "Your latest chats",
    icon: <MessagesSquareIcon />,
    span: 2,
  },
  cloud: {
    title: "Cloud",
    description: "How much of your cloud storage is used",
    icon: <CloudIcon />,
    span: 1,
  },
  sites: {
    title: "Sites",
    description: "Your sites on Uno Hosting",
    icon: <GlobeIcon />,
    span: 1,
  },
  "ai-spend": {
    title: "Uno AI",
    description: "AI time left and today's use, or spend and credits left",
    icon: <WalletIcon />,
    span: 1,
  },
  "plan-limits": {
    title: "AI plan limits",
    description: "How much of your Claude and ChatGPT plan is used, and when it resets",
    icon: <GaugeIcon />,
    span: 2,
  },
};

/** The block under the pointer wins; the nearest one only when the pointer is in a gap. */
const pointerFirst: CollisionDetection = (args) => {
  const within = pointerWithin(args);
  return within.length > 0 ? within : closestCenter(args);
};

/** What the grid asks of its layout: a drag and a ×. */
export type HomeGridAction<Id extends string> =
  | { readonly type: "move"; readonly from: Id; readonly to: Id }
  | { readonly type: "remove"; readonly id: Id };

/**
 * Work 2.0's Home sizes: two columns, each block a half or the whole row
 * (homeBlockSize.ts), picked in Customize; one column on a narrow screen.
 */
export interface HomeGridSizing<Id extends string> {
  readonly widthOf: (id: Id) => HomeBlockWidth;
  readonly onResize: (id: Id, width: HomeBlockWidth) => void;
}

const HALVES_SPAN_CLASS: Record<HomeBlockWidth, string> = {
  half: "col-span-1",
  full: "col-span-1 md:col-span-2",
};

export function HomeWidgetGrid<Id extends string = HomeBlockId>({
  blocks,
  editing,
  dispatch,
  metaOf,
  render,
  sizing,
}: {
  blocks: ReadonlyArray<Id>;
  editing: boolean;
  dispatch: (action: HomeGridAction<Id>) => void;
  metaOf: (id: Id) => WidgetMeta;
  /** The block's body and an optional link at the right of its title. */
  render: (id: Id) => { body: ReactNode; action?: ReactNode };
  /** Work 2.0: halves and whole rows the person picks (the classic Home: the 4-column grid). */
  sizing?: HomeGridSizing<Id>;
}) {
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (!over || active.id === over.id) return;
    const from = blocks.find((id) => id === active.id);
    const to = blocks.find((id) => id === over.id);
    if (from === undefined || to === undefined) return;
    dispatch({ type: "move", from, to });
  };
  return (
    <DndContext sensors={sensors} collisionDetection={pointerFirst} onDragEnd={onDragEnd}>
      <SortableContext items={[...blocks]} strategy={rectSortingStrategy}>
        <div
          className={
            sizing
              ? // In order, no dense packing: two halves share a row, a whole row stands alone.
                "grid grid-cols-1 gap-x-4 gap-y-5 md:grid-cols-2"
              : "grid grid-flow-row-dense grid-cols-2 gap-x-4 gap-y-6 md:grid-cols-4"
          }
          data-testid="home-widgets"
          data-sizing={sizing ? "halves" : undefined}
        >
          {blocks.map((id) => {
            const { body, action } = render(id);
            const width = sizing?.widthOf(id);
            return (
              <WidgetFrame
                key={id}
                id={id}
                meta={metaOf(id)}
                editing={editing}
                action={action}
                onRemove={() => dispatch({ type: "remove", id })}
                {...(sizing && width
                  ? {
                      width,
                      onResize: (next: HomeBlockWidth) => sizing.onResize(id, next),
                    }
                  : {})}
              >
                {body}
              </WidgetFrame>
            );
          })}
        </div>
      </SortableContext>
    </DndContext>
  );
}

function WidgetFrame({
  id,
  meta,
  editing,
  action,
  onRemove,
  width,
  onResize,
  children,
}: {
  id: string;
  meta: WidgetMeta;
  editing: boolean;
  action?: ReactNode;
  onRemove: () => void;
  /** Work 2.0: the block's width, and the switch that changes it in Customize. */
  width?: HomeBlockWidth;
  onResize?: (width: HomeBlockWidth) => void;
  children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id,
    disabled: !editing,
  });
  const removable = meta.removable !== false;
  const spanClass = width ? HALVES_SPAN_CLASS[width] : SPAN_CLASS[meta.span];
  // Cards keep the row's height, so two halves stay even; the message box
  // keeps its own (QA 15.12).
  const alignClass = width === "half" && meta.topAligned ? "self-start" : undefined;
  if (meta.bare && !editing) {
    return (
      <div
        ref={setNodeRef}
        data-testid={`home-widget-${id}`}
        data-width={width}
        className={cn(
          "@container flex min-w-0 flex-col gap-2.5",
          spanClass,
          alignClass,
          meta.bareClassName,
        )}
      >
        {id === "continue" ? <h2 className="text-sm font-semibold">{meta.title}</h2> : null}
        {children}
      </div>
    );
  }
  return (
    <section
      ref={setNodeRef}
      // Translate only: blocks differ a lot in size, and the sorting strategy's
      // scale would squash a full-width block into a small slot mid-drag.
      style={{ transform: CSS.Translate.toString(transform), transition }}
      data-testid={`home-widget-${id}`}
      data-width={width}
      aria-label={meta.title}
      className={cn(
        "@container group/widget relative flex min-w-0 flex-col gap-3 rounded-2xl p-4",
        meta.bare ? "bg-transparent" : "border border-border/70 bg-card shadow-xs/5",
        spanClass,
        alignClass,
        editing && "cursor-grab border border-dashed border-primary/40",
        isDragging && "z-10 cursor-grabbing bg-background shadow-xl",
      )}
      {...(editing ? { ...attributes, ...listeners } : {})}
    >
      <header className="flex min-w-0 items-center gap-2 text-sm font-semibold [&>svg]:size-4 [&>svg]:shrink-0 [&>svg]:text-muted-foreground">
        {editing ? <GripVerticalIcon className="-ml-1" /> : null}
        {meta.icon}
        <h2 className="truncate">{meta.title}</h2>
        <div className="ml-auto flex min-w-0 items-center gap-1 text-xs font-normal text-muted-foreground">
          {editing ? (removable ? null : "Can move, can't be removed") : action}
        </div>
        {editing && width && onResize ? (
          <WidthSwitch id={id} title={meta.title} width={width} onResize={onResize} />
        ) : null}
        {editing && removable ? (
          <button
            type="button"
            onPointerDown={(event) => event.stopPropagation()}
            onKeyDown={(event) => event.stopPropagation()}
            onClick={onRemove}
            aria-label={`Remove ${meta.title}`}
            className="-mr-1 flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
          >
            <XIcon className="size-3.5" />
          </button>
        ) : null}
      </header>
      <div className={cn("min-w-0 flex-1", editing && "pointer-events-none select-none")}>
        {children}
      </div>
    </section>
  );
}

const WIDTH_OPTIONS: ReadonlyArray<{
  readonly width: HomeBlockWidth;
  readonly label: string;
  readonly short: string;
}> = [
  { width: "half", label: "Half the row", short: "Half" },
  { width: "full", label: "Whole row", short: "Full" },
];

/** Customize: a block's width — a half or the whole row — in two small toggles. */
function WidthSwitch(props: {
  id: string;
  title: string;
  width: HomeBlockWidth;
  onResize: (width: HomeBlockWidth) => void;
}) {
  return (
    <div
      role="group"
      aria-label={`${props.title} width`}
      className="flex shrink-0 items-center gap-0.5 rounded-full bg-muted p-0.5"
      onPointerDown={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      {WIDTH_OPTIONS.map((option) => {
        const on = props.width === option.width;
        return (
          <button
            key={option.width}
            type="button"
            aria-pressed={on}
            aria-label={`${option.label}: ${props.title}`}
            title={option.label}
            onClick={() => {
              if (!on) props.onResize(option.width);
            }}
            data-testid={`home-size-${option.width}-${props.id}`}
            className={cn(
              "flex h-5 items-center justify-center rounded-full px-2 text-2xs font-medium transition-colors",
              on
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {option.short}
          </button>
        );
      })}
    </div>
  );
}

/** One more thing "Add widget" offers (Work 2.0: a hidden section, a bot's doc). */
export interface AddWidgetExtraRow {
  readonly key: string;
  readonly icon: ReactNode;
  readonly title: string;
  readonly description: string;
  readonly onAdd: () => void;
  readonly testId?: string;
}

/** An app that declares a Home widget, for "Add widget". */
export interface AddableAppWidget {
  readonly id: HomeBlockId;
  readonly name: string;
  readonly icon: string | null;
  readonly iconImage: string | null;
  readonly title: string;
}

export function AddWidgetDialog({
  open,
  onOpenChange,
  blocks,
  available,
  metaOf,
  appWidgets,
  customIdeas,
  onAskForWidget,
  dispatch,
  extraRows = [],
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  blocks: ReadonlyArray<HomeBlockId>;
  /** Built-in blocks available here (fixed ones and widgets). */
  available: ReadonlyArray<HomeBlockId>;
  metaOf: (id: HomeBlockId) => WidgetMeta;
  /** Apps on this computer that declare a widget. */
  appWidgets: ReadonlyArray<AddableAppWidget>;
  /** Ideas for "Add custom widget", from the person's apps. */
  customIdeas: ReadonlyArray<string>;
  /** Opens a new chat with `prompt` typed in (not sent). */
  onAskForWidget: (prompt: string) => void;
  dispatch: (action: HomeLayoutAction) => void;
  /** Rows before "Add custom widget" (each closes the dialog after its own add). */
  extraRows?: ReadonlyArray<AddWidgetExtraRow>;
}) {
  const [custom, setCustom] = useState(false);
  const missing = addableBlocks(blocks, available);
  const missingApps = appWidgets.filter((app) => !blocks.includes(app.id));
  const close = (next: boolean) => {
    if (!next) setCustom(false);
    onOpenChange(next);
  };
  const add = (id: HomeBlockId) => {
    dispatch({ type: "add", id });
    close(false);
  };
  const example = "Make a Home widget that shows today's orders from my shop site";
  return (
    <Dialog open={open} onOpenChange={close}>
      <DialogPopup className="max-w-md">
        {custom ? (
          <>
            <DialogHeader>
              <DialogTitle>Add a custom widget</DialogTitle>
              <DialogDescription>
                Ask Uno to make a widget, e.g. “{example}”. Once it's ready, it appears on your Home
                by itself.
              </DialogDescription>
            </DialogHeader>
            <DialogPanel className="flex flex-col gap-3" data-testid="custom-widget-panel">
              <Button
                onClick={() => {
                  onAskForWidget(`${example}.`);
                  close(false);
                }}
                data-testid="custom-widget-ask"
              >
                <MessageSquarePlusIcon />
                Ask Uno to make a widget
              </Button>
              <p className="text-xs font-medium text-muted-foreground">Or start from an idea</p>
              {customIdeas.map((idea) => (
                <button
                  key={idea}
                  type="button"
                  onClick={() => {
                    onAskForWidget(`${idea}.`);
                    close(false);
                  }}
                  className="flex items-start gap-2 rounded-xl border border-border/70 p-3 text-left text-sm transition-colors hover:bg-accent/50"
                >
                  <SparklesIcon className="mt-0.5 size-4 shrink-0 text-primary" />
                  {idea}
                </button>
              ))}
              <p className="text-xs text-muted-foreground">
                Uno builds a small page in one of your apps and puts it on your Home; it runs on
                your computer and stays private. You check the chat before anything is sent.
              </p>
              <Button
                variant="ghost"
                size="sm"
                className="self-start"
                onClick={() => setCustom(false)}
              >
                <ArrowLeftIcon />
                Back
              </Button>
            </DialogPanel>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>Add a widget</DialogTitle>
              <DialogDescription>Pick what else you want to see on Home.</DialogDescription>
            </DialogHeader>
            <DialogPanel className="flex flex-col gap-2">
              {missing.map((id) => {
                const meta = metaOf(id);
                return (
                  <AddRow
                    key={id}
                    icon={meta.icon}
                    title={meta.title}
                    description={meta.description}
                    onClick={() => add(id)}
                  />
                );
              })}
              {missingApps.map((app) => (
                <AddRow
                  key={app.id}
                  icon={
                    <ProgramIcon
                      name={app.name}
                      icon={app.icon}
                      iconImage={app.iconImage}
                      className="size-8 rounded-lg text-sm"
                    />
                  }
                  bareIcon
                  title={app.title}
                  description={`A widget of ${app.name}`}
                  onClick={() => add(app.id)}
                />
              ))}
              {extraRows.map((row) => (
                <AddRow
                  key={row.key}
                  icon={row.icon}
                  title={row.title}
                  description={row.description}
                  onClick={() => {
                    row.onAdd();
                    close(false);
                  }}
                  {...(row.testId ? { testId: row.testId } : {})}
                />
              ))}
              <AddRow
                icon={<SparklesIcon />}
                title="Add custom widget"
                description="Ask Uno to make one — from your apps, your files, anything"
                onClick={() => setCustom(true)}
                testId="add-custom-widget"
              />
            </DialogPanel>
          </>
        )}
      </DialogPopup>
    </Dialog>
  );
}

function AddRow({
  icon,
  bareIcon,
  title,
  description,
  onClick,
  testId,
}: {
  icon: ReactNode;
  bareIcon?: boolean;
  title: string;
  description: string;
  onClick: () => void;
  testId?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-testid={testId}
      className="flex items-center gap-3 rounded-xl border border-border/70 p-3 text-left transition-colors hover:bg-accent/50"
    >
      {bareIcon ? (
        icon
      ) : (
        <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted [&_svg]:size-4">
          {icon}
        </span>
      )}
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium">{title}</span>
        <span className="block text-xs text-muted-foreground">{description}</span>
      </span>
      <PlusIcon className="size-4 text-muted-foreground" />
    </button>
  );
}
