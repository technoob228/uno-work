/**
 * Lazy-loaded Excel workbook preview for PreviewPane.
 * Keeps SheetJS (`xlsx`) completely out of the initial root bundle and protects
 * formulas, formatting, and leading zeros via read-only inspection + "Open in Office".
 */
import { useNavigate } from "@tanstack/react-router";
import { ExternalLinkIcon, Loader2Icon, LockIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { MetadataPlaceholder } from "./PreviewBodyRenderers";
import type { PreviewFile } from "./PreviewPaneContext";
import {
  inspectXlsxWorkbook,
  VirtualizedTableGrid,
  type XlsxInspectionResult,
} from "./TableEditor";

export function SpreadsheetPreviewBody({
  file,
  content,
  sourceTruncated,
}: {
  readonly file: PreviewFile;
  readonly content: string;
  readonly sourceTruncated?: boolean | undefined;
}) {
  const navigate = useNavigate();
  const [result, setResult] = useState<XlsxInspectionResult | null>(null);
  const [activeSheetIndex, setActiveSheetIndex] = useState(0);

  useEffect(() => {
    let cancelled = false;
    setResult(null);
    void inspectXlsxWorkbook(content).then((parsed) => {
      if (!cancelled) {
        setResult(parsed);
        setActiveSheetIndex(0);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [content]);

  if (!result) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        <Loader2Icon className="mr-2 size-4 animate-spin" />
        Reading spreadsheet…
      </div>
    );
  }
  if (result.error) {
    return <MetadataPlaceholder file={file} label={result.error} />;
  }
  if (result.sheets.length === 0) {
    return <MetadataPlaceholder file={file} label="No sheets to preview" />;
  }

  const selectedSheet = result.sheets[Math.min(activeSheetIndex, result.sheets.length - 1)]!;
  const openInOffice = () => {
    if (!file.path) return;
    void navigate({ to: "/office", search: { path: file.path } });
  };

  return (
    <div className="flex h-full flex-col bg-background">
      <div
        data-testid="xlsx-preview-banner"
        className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/50 px-3 py-1.5 text-xs text-muted-foreground"
      >
        <LockIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="min-w-0 flex-1 text-foreground">
          {sourceTruncated
            ? "File > 5 MB (showing beginning) — open in Office to edit safely."
            : result.hasFormulas
              ? `Read-only Excel preview (${result.formulaCount} formula${result.formulaCount === 1 ? "" : "s"} preserved).`
              : "Read-only Excel preview — open in Office to edit with full formatting."}
        </span>
        {file.path ? (
          <Button size="xs" variant="outline" onClick={openInOffice}>
            <ExternalLinkIcon className="size-3" />
            Open in Office
          </Button>
        ) : null}
      </div>
      {result.sheets.length > 1 ? (
        <div className="scrollbar-hide flex shrink-0 gap-1 overflow-x-auto border-b border-border bg-card px-2 py-1">
          {result.sheets.map((sheet, index) => (
            <button
              key={sheet.name}
              type="button"
              role="tab"
              aria-selected={index === activeSheetIndex}
              onClick={() => setActiveSheetIndex(index)}
              className={cn(
                "h-7 shrink-0 rounded px-2 text-xs",
                index === activeSheetIndex
                  ? "bg-accent text-accent-foreground"
                  : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
              )}
              title={sheet.name}
            >
              <span className="block max-w-32 truncate">{sheet.name}</span>
            </button>
          ))}
        </div>
      ) : null}
      <VirtualizedTableGrid
        key={`${file.id}:${activeSheetIndex}`}
        scrollKey={`${file.id}:sheet:${activeSheetIndex}`}
        rows={selectedSheet.rows}
        editable={false}
        onCommitCell={() => undefined}
        onDeleteRow={() => undefined}
        onDeleteColumn={() => undefined}
      />
    </div>
  );
}

export default SpreadsheetPreviewBody;
