/**
 * Files 2.0 — the frame around the files: widths that the person drags and
 * that are remembered, the icon of anything in the browser, and the left
 * column of places.
 *
 * @module components/files2/FinderChrome
 */
import { deriveMachineMonogram } from "@t3tools/contracts";
import {
  ClockIcon,
  CloudIcon,
  Columns3Icon,
  FileTextIcon,
  FolderKanbanIcon,
  HardDriveIcon,
  LaptopIcon,
  LayoutGridIcon,
  Link2Icon,
  ListIcon,
  NotebookTextIcon,
} from "lucide-react";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

import {
  SIDEBAR_ROW_CLASS,
  SIDEBAR_SECTION_LABEL_CLASS,
  sidebarRowStateClass,
} from "../../blocks/sidebarRow";
import { cn } from "../../lib/utils";
import { FILE_KIND_ICON, FILE_KIND_TINT } from "../files/fileTypes";
import { ownStorage } from "../../uno2/ownStorage";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { BotMonogram } from "../uno2/uno2Layout";
import type { FinderViewMode, PlaceEntry } from "./finderModel";
import type { FinderItem, FinderProject } from "./useFinderData";

// ── Remembered values ────────────────────────────────────────────────────────

function readStored(key: string): string | null {
  try {
    return ownStorage()?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string) {
  try {
    ownStorage()?.setItem(key, value);
  } catch {
    // Private mode: the choice lasts for this visit.
  }
}

/** A string choice kept across visits (the view, the filter). */
export function useStoredChoice<T extends string>(
  key: string,
  allowed: ReadonlyArray<T>,
  fallback: T,
): [T, (next: T) => void] {
  const [value, setValue] = useState<T>(() => {
    const stored = readStored(key);
    return stored && (allowed as ReadonlyArray<string>).includes(stored) ? (stored as T) : fallback;
  });
  const set = useCallback(
    (next: T) => {
      setValue(next);
      writeStored(key, next);
    },
    [key],
  );
  return [value, set];
}

/** A width the person dragged, kept across visits. */
export function useStoredWidth(key: string, fallback: number): [number, (next: number) => void] {
  const [value, setValue] = useState<number>(() => {
    const stored = Number(readStored(key));
    return Number.isFinite(stored) && stored > 0 ? stored : fallback;
  });
  const set = useCallback(
    (next: number) => {
      const rounded = Math.round(next);
      setValue(rounded);
      writeStored(key, String(rounded));
    },
    [key],
  );
  return [value, set];
}

export const readStoredJson = (key: string): unknown => {
  const raw = readStored(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

export const writeStoredJson = (key: string, value: unknown) =>
  writeStored(key, JSON.stringify(value));

/** The element's width, kept current. */
export function useElementWidth<T extends HTMLElement>(): [
  React.RefObject<T | null>,
  number | null,
] {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    setWidth(Math.round(element.getBoundingClientRect().width));
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const next = entries[0]?.contentRect.width;
      if (next !== undefined) {
        const rounded = Math.round(next);
        setWidth((previous) => (previous === rounded ? previous : rounded));
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  return [ref, width];
}

export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(Math.max(min, max), value));
}

// ── The drag handle between two panes ────────────────────────────────────────

export interface ResizeCssVarTarget {
  readonly elementRef: RefObject<HTMLElement | null>;
  readonly name: string;
}

/**
 * A thin line the pointer can drag at 60–120fps: mutates width directly via
 * `targetRef` or a CSS custom property during `pointermove` (zero React
 * re-renders or `localStorage.setItem` per pixel) and commits React state +
 * persistence once on `pointerup`. Double-click restores the default width.
 */
export function ResizeHandle(props: {
  readonly width: number;
  readonly min: number;
  readonly max: number;
  readonly side: "left" | "right";
  readonly onChange: (next: number) => void;
  readonly onReset?: () => void;
  /** Optional pane element whose `style.width` is mutated directly during drag. */
  readonly targetRef?: RefObject<HTMLElement | null>;
  /** Optional CSS custom property mutated on an ancestor element during drag. */
  readonly cssVar?: ResizeCssVarTarget;
  readonly label: string;
  readonly className?: string;
}) {
  const [dragging, setDragging] = useState(false);
  const handleRef = useRef<HTMLDivElement | null>(null);
  const start = useRef<{ x: number; width: number; latest: number } | null>(null);
  const { onChange, min, max, side, targetRef, cssVar } = props;

  useEffect(() => {
    if (!dragging) return;
    const applyDomWidth = (next: number) => {
      if (targetRef?.current) {
        targetRef.current.style.width = `${next}px`;
      }
      if (cssVar?.elementRef.current) {
        cssVar.elementRef.current.style.setProperty(cssVar.name, `${next}px`);
      }
      handleRef.current?.setAttribute("aria-valuenow", String(next));
    };
    const move = (event: PointerEvent) => {
      if (!start.current) return;
      const delta = event.clientX - start.current.x;
      const next = Math.round(
        clamp(start.current.width + (side === "left" ? delta : -delta), min, max),
      );
      if (next === start.current.latest) return;
      start.current.latest = next;
      applyDomWidth(next);
    };
    const finish = () => {
      const committed = start.current?.latest;
      start.current = null;
      setDragging(false);
      if (committed !== undefined) {
        onChange(committed);
      }
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", finish);
    window.addEventListener("pointercancel", finish);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", finish);
      window.removeEventListener("pointercancel", finish);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
    };
  }, [cssVar, dragging, max, min, onChange, side, targetRef]);

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label={props.label}
      aria-valuenow={props.width}
      aria-valuemin={props.min}
      aria-valuemax={props.max}
      tabIndex={-1}
      onPointerDown={(event: ReactPointerEvent) => {
        if (event.button !== 0) return;
        event.preventDefault();
        start.current = { x: event.clientX, width: props.width, latest: props.width };
        setDragging(true);
      }}
      onDoubleClick={props.onReset}
      className={cn(
        "group/resize relative z-10 w-px shrink-0 cursor-col-resize bg-border",
        // A wider grab area than the 1px line.
        "before:absolute before:inset-y-0 before:-left-1.5 before:w-3 before:content-['']",
        props.className,
      )}
    >
      <span
        className={cn(
          "pointer-events-none absolute inset-y-0 -left-px w-[3px] bg-primary/50 opacity-0 transition-opacity group-hover/resize:opacity-100",
          dragging && "opacity-100",
        )}
      />
    </div>
  );
}

// ── Icons ────────────────────────────────────────────────────────────────────

export function ProjectIcon(props: {
  readonly project: FinderProject;
  readonly className?: string;
  readonly size?: keyof typeof ICON_SIZE;
}) {
  const FolderIcon = FILE_KIND_ICON.folder;
  return (
    <FolderIcon
      strokeWidth={(props.size ?? "sm") === "sm" ? 2 : 1.25}
      className={cn(FILE_KIND_TINT.folder, "fill-current/15", props.className)}
    />
  );
}

const ICON_SIZE = { sm: "size-4", md: "size-10", lg: "size-20" } as const;

/** The icon of one thing in the browser: a project folder, a bot's face, a file's kind. */
export function FinderItemIcon(props: {
  readonly item: FinderItem;
  readonly size?: keyof typeof ICON_SIZE;
}) {
  const { item } = props;
  const size = props.size ?? "sm";
  const className = cn("shrink-0", ICON_SIZE[size]);
  if (item.target.type === "project") {
    return <ProjectIcon project={item.target.project} size={size} className={className} />;
  }
  if (item.target.type === "bot") {
    return (
      <BotMonogram
        name={item.target.bot.name}
        bot={item.target.bot}
        size={size === "sm" ? "sm" : size === "md" ? "md" : "lg"}
        className={size === "sm" ? "size-4" : size === "md" ? "size-10" : "size-16"}
      />
    );
  }
  if (item.kind === "doc") {
    return <NotebookTextIcon className={cn("text-amber-500", className)} />;
  }
  const kind = item.kind === "project" || item.kind === "bot" ? "folder" : item.kind;
  const Icon = FILE_KIND_ICON[kind] ?? FileTextIcon;
  return (
    <Icon
      strokeWidth={size === "sm" ? 2 : 1.25}
      className={cn(
        FILE_KIND_TINT[kind],
        kind === "folder" && "fill-current/15",
        item.hidden && "opacity-60",
        className,
      )}
    />
  );
}

// ── Places ───────────────────────────────────────────────────────────────────

function PlaceIcon(props: { readonly place: PlaceEntry }) {
  const className = "size-4 shrink-0";
  switch (props.place.kind) {
    case "projects":
      return <FolderKanbanIcon className={cn(className, "text-muted-foreground")} />;
    case "drive":
      return <HardDriveIcon className={cn(className, "text-muted-foreground")} />;
    case "docs":
      return <NotebookTextIcon className={cn(className, "text-muted-foreground")} />;
    case "recents":
      return <ClockIcon className={cn(className, "text-muted-foreground")} />;
    case "shared":
      return <Link2Icon className={cn(className, "text-muted-foreground")} />;
    case "computer":
      return props.place.cloud ? (
        <CloudIcon className={cn(className, "text-muted-foreground")} />
      ) : (
        <LaptopIcon className={cn(className, "text-muted-foreground")} />
      );
  }
}

function CompactPlaceIcon(props: { readonly place: PlaceEntry }) {
  const { place } = props;
  if (place.kind === "computer" && place.cloud) {
    const monogram = deriveMachineMonogram(place.label);
    return (
      <span className="relative grid size-5 place-items-center rounded-md border border-border/80 bg-background/80 text-3xs font-semibold tracking-tight text-foreground/85">
        {monogram}
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full ring-1 ring-background",
            place.unavailable ? "bg-muted-foreground/50" : "bg-emerald-500",
          )}
        />
      </span>
    );
  }
  return <PlaceIcon place={place} />;
}

export function PlacesSidebar(props: {
  readonly places: ReadonlyArray<PlaceEntry>;
  readonly activeKey: string;
  readonly onPick: (place: PlaceEntry) => void;
  /** Optional hover/focus hook used to warm lazy places (e.g. Bot docs). */
  readonly onPrefetchPlace?: (place: PlaceEntry) => void;
  readonly compact?: boolean;
  readonly topClearance?: boolean;
  readonly footer?: ReactNode;
}) {
  const sections: Array<{ id: PlaceEntry["section"]; label: string | null }> = [
    { id: "main", label: null },
    { id: "computers", label: "Computers" },
  ];
  if (props.compact) {
    return (
      <nav
        aria-label="Places"
        className="flex h-full min-h-0 flex-col items-center border-r border-border bg-sidebar/40"
        data-testid="files2-places"
        data-compact="true"
      >
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col items-center gap-1 overflow-y-auto px-1 py-2",
            props.topClearance && "pt-[52px] fullscreen:pt-2",
          )}
        >
          {sections.map((section, sectionIndex) => {
            const rows = props.places.filter((place) => place.section === section.id);
            if (rows.length === 0) return null;
            return (
              <div
                key={section.id}
                className={cn(
                  "flex flex-col items-center gap-1",
                  sectionIndex > 0 && "mt-1 border-t border-border/70 pt-2",
                )}
              >
                {rows.map((place) => {
                  const active = place.key === props.activeKey;
                  const label = place.unavailable ? `${place.label} (Offline)` : place.label;
                  return (
                    <Tooltip key={place.key}>
                      <TooltipTrigger
                        render={
                          <button
                            type="button"
                            aria-label={label}
                            aria-current={active ? "location" : undefined}
                            disabled={place.unavailable}
                            onClick={() => props.onPick(place)}
                            onPointerEnter={() => props.onPrefetchPlace?.(place)}
                            onFocus={() => props.onPrefetchPlace?.(place)}
                            data-testid={`files2-place-${place.kind}`}
                            className={cn(
                              "grid size-8 cursor-pointer place-items-center rounded-lg outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                              active
                                ? "bg-sidebar-row-active text-foreground [&_svg]:text-foreground"
                                : "text-muted-foreground hover:bg-sidebar-row-hover hover:text-foreground",
                              place.unavailable && "cursor-default opacity-45 hover:bg-transparent",
                            )}
                          />
                        }
                      >
                        <CompactPlaceIcon place={place} />
                      </TooltipTrigger>
                      <TooltipPopup side="right">{label}</TooltipPopup>
                    </Tooltip>
                  );
                })}
              </div>
            );
          })}
        </div>
        {props.footer}
      </nav>
    );
  }
  return (
    <nav
      aria-label="Places"
      className="flex h-full min-h-0 flex-col bg-sidebar/40"
      data-testid="files2-places"
    >
      <div className="min-h-0 flex-1 overflow-y-auto px-1.5 py-2">
        {sections.map((section) => {
          const rows = props.places.filter((place) => place.section === section.id);
          if (rows.length === 0) return null;
          return (
            <div key={section.id} className={cn(section.label && "mt-3")}>
              {section.label ? (
                <div className={cn(SIDEBAR_SECTION_LABEL_CLASS, "px-2 pb-1")}>{section.label}</div>
              ) : null}
              {rows.map((place) => {
                const active = place.key === props.activeKey;
                return (
                  <button
                    key={place.key}
                    type="button"
                    aria-current={active ? "location" : undefined}
                    disabled={place.unavailable}
                    title={place.unavailable ? `${place.label} is offline` : place.label}
                    onClick={() => props.onPick(place)}
                    onPointerEnter={() => props.onPrefetchPlace?.(place)}
                    onFocus={() => props.onPrefetchPlace?.(place)}
                    data-testid={`files2-place-${place.kind}`}
                    className={cn(
                      SIDEBAR_ROW_CLASS,
                      sidebarRowStateClass(active),
                      place.unavailable && "cursor-default opacity-50 hover:bg-transparent",
                    )}
                  >
                    <PlaceIcon place={place} />
                    <span className="min-w-0 flex-1 truncate">{place.label}</span>
                    {place.unavailable ? (
                      <span className="shrink-0 text-2xs text-muted-foreground">Offline</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      {props.footer}
    </nav>
  );
}

// ── Icons / List / Columns ───────────────────────────────────────────────────

const VIEW_MODES = [
  ["icons", LayoutGridIcon, "Icons"],
  ["list", ListIcon, "List"],
  ["columns", Columns3Icon, "Columns"],
] as const;

/** The view switch of the header. A phone has no Columns: there is no room for a second one. */
export function FinderViewSwitch(props: {
  readonly mode: FinderViewMode;
  readonly withColumns: boolean;
  readonly onChange: (mode: FinderViewMode) => void;
}) {
  return (
    <div
      className="flex shrink-0 items-center rounded-lg bg-muted/60 p-0.5"
      role="radiogroup"
      aria-label="View"
    >
      {VIEW_MODES.filter(([mode]) => props.withColumns || mode !== "columns").map(
        ([mode, Icon, label]) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={props.mode === mode}
            aria-label={label}
            title={label}
            data-testid={`files2-view-${mode}`}
            onClick={() => props.onChange(mode)}
            className={cn(
              "inline-flex h-6 w-7 cursor-pointer items-center justify-center rounded-md transition-colors [&_svg]:size-3.5",
              props.mode === mode
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon />
          </button>
        ),
      )}
    </div>
  );
}
