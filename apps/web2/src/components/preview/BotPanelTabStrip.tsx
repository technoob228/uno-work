/**
 * The tabs beside `Tasks` in a bot's right panel: documents, pages, reports.
 * Only whole tabs stand in the row (`botPanelTabs.logic`); when some don't fit,
 * a button beside them lists all. Arrows move between tabs, Delete and the
 * middle button close one, a right click keeps it in other chats too, the full
 * name is in the tooltip.
 *
 * @module components/preview/BotPanelTabStrip
 */
import { CheckIcon, ChevronDownIcon, FileTextIcon, XIcon } from "lucide-react";
import {
  type ComponentType,
  type KeyboardEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

import { cn } from "../../lib/utils";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { reportPlaceOf } from "../uno2/tasks/taskTabs";
import { fitPanelTabs, TAB_GAP, TAB_LIST_BUTTON } from "./botPanelTabs.logic";
import { type PreviewFile, type PreviewFileKind, usePreviewPaneActions } from "./PreviewPaneContext";

type KindIcon = ComponentType<{ className?: string }>;

let ruler: CanvasRenderingContext2D | null | undefined;

/** How wide a tab's name is, in the font the row is drawn with. */
function nameWidth(name: string, font: string | null): number {
  if (ruler === undefined) {
    ruler = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
  }
  if (!ruler || !font) return name.length * 7;
  ruler.font = font;
  return ruler.measureText(name).width;
}

export function BotPanelTabStrip(props: {
  readonly files: ReadonlyArray<PreviewFile>;
  readonly activeId: string | null;
  readonly kindIcon: Readonly<Record<PreviewFileKind, KindIcon>>;
  readonly kindLabel: Readonly<Record<PreviewFileKind, string>>;
  readonly onSelect: (id: string) => void;
  /** The right click on a tab, at this point of the window. */
  readonly onMenu: (file: PreviewFile, position: { readonly x: number; readonly y: number }) => void;
}) {
  const { files, activeId, onSelect } = props;
  const { closeFile } = usePreviewPaneActions();
  const rowRef = useRef<HTMLDivElement | null>(null);
  const [row, setRow] = useState<{ readonly width: number; readonly font: string | null }>({
    width: 0,
    font: null,
  });
  const empty = files.length === 0;

  useLayoutEffect(() => {
    const node = rowRef.current;
    if (!node) return;
    const measure = () => {
      const style = getComputedStyle(node);
      const font = `500 ${style.fontSize} ${style.fontFamily}`;
      const width = node.clientWidth;
      setRow((prev) => (prev.width === width && prev.font === font ? prev : { width, font }));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [empty]);

  const fit = useMemo(
    () =>
      fitPanelTabs({
        available: row.width,
        names: files.map((file) => nameWidth(file.name, row.font)),
        activeIndex: files.findIndex((file) => file.id === activeId),
      }),
    [activeId, files, row],
  );

  if (empty) return null;

  const iconOf = (file: PreviewFile): KindIcon =>
    reportPlaceOf(file) ? FileTextIcon : (props.kindIcon[file.kind] ?? FileTextIcon);
  const kindOf = (file: PreviewFile) =>
    reportPlaceOf(file) ? "Task report" : props.kindLabel[file.kind];

  const focusTab = (id: string) =>
    window.requestAnimationFrame(() =>
      rowRef.current
        ?.querySelector<HTMLElement>(`[data-preview-tab="${CSS.escape(id)}"] [role="tab"]`)
        ?.focus(),
    );
  const onTabKey = (event: KeyboardEvent, index: number) => {
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: files.length - 1 }[
      event.key
    ];
    if (to !== undefined) {
      const next = files[to];
      event.preventDefault();
      if (!next) return;
      onSelect(next.id);
      focusTab(next.id);
    } else if (event.key === "Delete") {
      event.preventDefault();
      const next = files[index + 1] ?? files[index - 1];
      closeFile(files[index]!.id);
      if (next) focusTab(next.id);
    }
  };

  return (
    <div
      ref={rowRef}
      data-testid="bot-panel-tab-strip"
      className="flex min-w-0 flex-1 items-center overflow-hidden text-xs"
      style={{ gap: TAB_GAP }}
    >
      {files.slice(fit.start, fit.end).map((file, i) => {
        const Icon = iconOf(file);
        const isActive = file.id === activeId;
        return (
          <div
            key={file.id}
            data-preview-tab={file.id}
            title={`${file.name} (${kindOf(file)})`}
            style={{ width: fit.widths[i] }}
            onAuxClick={(event) => {
              if (event.button !== 1) return;
              event.preventDefault();
              closeFile(file.id);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              props.onMenu(file, { x: event.clientX, y: event.clientY });
            }}
            className={cn(
              "group relative flex h-7 shrink-0 items-center gap-1 rounded-md px-2 font-medium transition-colors focus-within:ring-1 focus-within:ring-ring",
              isActive
                ? "bg-accent text-accent-foreground"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              tabIndex={isActive || (activeId === null && i === 0) ? 0 : -1}
              onClick={() => onSelect(file.id)}
              onKeyDown={(event) => onTabKey(event, fit.start + i)}
              className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
            >
              <Icon className="size-3.5 shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
            </button>
            <button
              type="button"
              tabIndex={-1}
              aria-label={`Close ${file.name}`}
              onClick={() => closeFile(file.id)}
              // ui-primitives-ok: the small cross of a tab, smaller than any shared button
              className={cn(
                "grid shrink-0 cursor-pointer place-items-center rounded p-0.5 hover:bg-muted hover:opacity-100",
                // On a tab that isn't open it lies over the name, only under the pointer.
                isActive
                  ? "opacity-75"
                  : "absolute right-1.5 bg-accent opacity-0 group-hover:opacity-75",
              )}
            >
              <XIcon className="size-3" />
            </button>
          </div>
        );
      })}
      {fit.listed ? (
        <Menu>
          <MenuTrigger
            aria-label={`All tabs, ${files.length}`}
            title="All tabs"
            data-testid="bot-panel-all-tabs"
            style={{ width: TAB_LIST_BUTTON }}
            className="inline-flex h-7 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded-md tabular-nums text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
          >
            {files.length}
            <ChevronDownIcon className="size-3.5" />
          </MenuTrigger>
          <MenuPopup align="end" className="max-w-80">
            {files.map((file) => {
              const Icon = iconOf(file);
              return (
                <MenuItem key={file.id} title={file.name} onClick={() => onSelect(file.id)}>
                  <Icon />
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  {file.id === activeId ? <CheckIcon /> : null}
                </MenuItem>
              );
            })}
          </MenuPopup>
        </Menu>
      ) : null}
    </div>
  );
}
