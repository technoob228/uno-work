/**
 * Full-width horizontal tab strip for a bot's right panel (Variant B, Point 5).
 *
 * Uses 100% of the remaining width beside the pinned `Tasks` tab:
 * - 1–2 tabs expand across the full strip (`flex-1 basis-0`) with clean `truncate` ellipsis
 * - 3–4 tabs share width down to a legible 96px floor, then scroll smoothly
 * - 5–8+ tabs hold a legible 108px minimum width with smooth horizontal scroll,
 *   always scrolling the active tab cleanly into view (`max-w-full` prevents edge clipping)
 * - Inactive tabs hide `×` until hover (`hidden group-hover:grid`) so zero width is wasted
 * - Every tab exposes its full title in a tooltip (`title`)
 *
 * @module components/preview/BotPanelTabStrip
 */
import { FileTextIcon, XIcon } from "lucide-react";
import { type ComponentType, useEffect, useRef } from "react";

import { cn } from "../../lib/utils";
import { parseTaskReportTabId } from "../../uno2/botWorkPanelStore";
import { type PreviewFile, type PreviewFileKind, usePreviewPaneActions } from "./PreviewPaneContext";

type KindIcon = ComponentType<{ className?: string }>;

export function BotPanelTabStrip(props: {
  readonly files: ReadonlyArray<PreviewFile>;
  readonly activeId: string | null;
  readonly kindIcon: Readonly<Record<PreviewFileKind, KindIcon>>;
  readonly kindLabel: Readonly<Record<PreviewFileKind, string>>;
  readonly onSelect: (id: string) => void;
}) {
  const { files, activeId, kindIcon, kindLabel, onSelect } = props;
  const { closeFile } = usePreviewPaneActions();
  const stripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const strip = stripRef.current;
    if (!strip || !activeId) return;
    const el = strip.querySelector(`[data-preview-tab="${CSS.escape(activeId)}"]`);
    el?.scrollIntoView({ inline: "end", block: "nearest" });
  }, [activeId, files.length]);

  if (files.length === 0) return null;

  // Natural content sizing (`shrink`) lets short tabs like "Pult" take only what they need
  // so longer sibling titles ("Launch Plan.md", "Holiday pricing report") use all remaining width.
  const sizingClass =
    files.length <= 2
      ? "min-w-[56px] max-w-full shrink"
      : files.length <= 4
        ? "min-w-[84px] max-w-[190px] shrink"
        : "min-w-[108px] max-w-[168px] shrink-0";

  return (
    <div
      ref={stripRef}
      role="tablist"
      aria-label="Open tabs"
      data-testid="bot-panel-tab-strip"
      className="scrollbar-hide flex min-w-0 flex-1 items-center gap-1 overflow-x-auto overflow-y-hidden"
    >
      {files.map((file) => {
        const isReport = Boolean(parseTaskReportTabId(file.id));
        const Icon = isReport ? FileTextIcon : (kindIcon[file.kind] ?? FileTextIcon);
        const isActive = file.id === activeId;
        const fullTitle = `${file.name} (${isReport ? "Task report" : kindLabel[file.kind]})`;
        return (
          <div
            key={file.id}
            data-preview-tab={file.id}
            title={fullTitle}
            className={cn(
              "group relative flex h-7 max-w-full items-center gap-1 rounded-md border px-2 text-xs transition-colors",
              sizingClass,
              isActive
                ? "border-border/80 bg-accent font-medium text-accent-foreground"
                : "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground",
            )}
          >
            <button
              type="button"
              role="tab"
              aria-selected={isActive}
              title={fullTitle}
              onClick={() => onSelect(file.id)}
              className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left outline-none"
            >
              <Icon className="size-3.5 shrink-0 opacity-80" />
              <span className="min-w-0 flex-1 truncate">{file.name}</span>
            </button>
            <button
              type="button"
              aria-label={`Close ${file.name}`}
              title={`Close ${file.name}`}
              onClick={(event) => {
                event.stopPropagation();
                closeFile(file.id);
              }}
              className={cn(
                "shrink-0 cursor-pointer place-items-center rounded p-0.5 hover:bg-muted",
                isActive ? "grid opacity-75 hover:opacity-100" : "hidden group-hover:grid opacity-75 hover:opacity-100",
              )}
            >
              <XIcon className="size-3" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
