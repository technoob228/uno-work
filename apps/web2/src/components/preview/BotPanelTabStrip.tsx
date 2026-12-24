/**
 * Full-width horizontal tab strip for a bot's right panel (Variant B, Point 5).
 *
 * Unlike `PanelTabStrip` (which draws Chrome-style scope boxes and folds
 * inactive tabs into icon-only stubs early), this strip uses 100% of the
 * remaining width beside the pinned `Tasks` tab:
 * - 1–3 tabs expand generously up to 220px so full titles stay readable
 * - 4+ tabs share width smoothly down to a legible 104px floor, then scroll horizontally
 * - Every title truncates cleanly with CSS ellipsis (`truncate`) and exposes
 *   the full title in a tooltip (`title`)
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
    el?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [activeId, files.length]);

  if (files.length === 0) return null;

  // Give tabs generous room when few are open; keep a legible minimum floor when 4-8+ are open.
  const sizingClass =
    files.length <= 2
      ? "min-w-0 max-w-[240px] flex-1 basis-0"
      : files.length <= 4
        ? "min-w-[92px] max-w-[180px] flex-1 basis-0"
        : "min-w-[104px] max-w-[164px] shrink-0";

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
        const fullTitle = `${file.name}${isReport ? " (Task report)" : ` (${kindLabel[file.kind]})`}`;
        return (
          <div
            key={file.id}
            data-preview-tab={file.id}
            title={fullTitle}
            className={cn(
              "group relative flex h-7 items-center gap-1.5 rounded-md border px-2 text-xs transition-colors",
              sizingClass,
              isActive
                ? "border-border/80 bg-accent text-accent-foreground font-medium"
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
                "shrink-0 cursor-pointer rounded p-0.5 transition-opacity hover:bg-muted",
                isActive ? "opacity-70 hover:opacity-100" : "opacity-0 group-hover:opacity-75 hover:!opacity-100",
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
