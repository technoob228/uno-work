/**
 * Files 2.0 — what the picked item looks like before opening it: a picture,
 * the first lines of a text, a doc's excerpt, a project's computers, and the
 * few facts Finder shows (kind, size, modified, where). The same view sits in
 * the pane on the right, at the end of the columns, and in Quick Look (Space).
 *
 * @module components/files2/FinderPreview
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { filesApi, readFileBytes } from "../files/filesApi";
import { FILE_KIND_LABEL, formatFileSize, formatModified } from "../files/fileTypes";
import { MarkdownDocument } from "../files/openers/textOpeners";
import { FinderItemIcon } from "./FinderChrome";
import type { FinderItem } from "./useFinderData";

/** Pictures up to this size are drawn in the preview; bigger ones show their icon. */
const IMAGE_PREVIEW_MAX_BYTES = 15 * 1024 * 1024;
/** Text files up to this size show their first lines. */
const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;
const TEXT_PREVIEW_CHARS = 6_000;
const UNKNOWN_TEXT_MAX_BYTES = 64 * 1024;

export function kindLabel(item: FinderItem): string {
  switch (item.kind) {
    case "project":
      return "Project";
    case "bot":
      return "Bot";
    case "doc":
      return "Doc";
    default:
      return FILE_KIND_LABEL[item.kind];
  }
}

/** A picture or the start of a text, read only when the item is on screen. */
function usePreviewContent(
  item: FinderItem,
  hand: EnvironmentId | null,
  driveBucket: number | null,
) {
  const fs = item.target.type === "fs" ? item.target : null;
  const size = item.size ?? 0;
  const image = item.kind === "image" && size <= IMAGE_PREVIEW_MAX_BYTES;
  const text =
    (item.kind === "text" ||
      item.kind === "markdown" ||
      item.kind === "code" ||
      item.kind === "csv") &&
    size <= TEXT_PREVIEW_MAX_BYTES;
  // go.mod, Makefile, LICENSE: no telling extension, so small ones are read and kept if they are text.
  const maybeText = item.kind === "other" && size > 0 && size <= UNKNOWN_TEXT_MAX_BYTES;
  const fsBytes = useQuery({
    queryKey: ["files2", "preview", fs?.environmentId ?? null, fs?.path ?? "", item.modifiedAt],
    queryFn: async () => {
      const bytes = await readFileBytes(fs!.environmentId, fs!.path);
      if (image) {
        // SVG needs its type to be drawn; raster pictures are recognised by their bytes.
        const type = item.name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "";
        return { kind: "image" as const, url: URL.createObjectURL(new Blob([bytes], { type })) };
      }
      const head = new Uint8Array(bytes.slice(0, TEXT_PREVIEW_CHARS * 2));
      // A zero byte: not text after all.
      if (maybeText && head.includes(0)) return null;
      return { kind: "text" as const, text: new TextDecoder("utf-8").decode(head) };
    },
    enabled: fs !== null && (image || text || maybeText),
    staleTime: 60_000,
    gcTime: 60_000,
    retry: 0,
  });
  const drive = item.target.type === "drive" && !item.target.folder ? item.target : null;
  const driveImage = useQuery({
    queryKey: ["files2", "preview", "drive", driveBucket, drive?.key ?? ""],
    queryFn: () => filesApi(hand).cloudDownloadUrl({ bucketId: driveBucket!, key: drive!.key }),
    enabled: drive !== null && image && hand !== null && driveBucket !== null,
    staleTime: 5 * 60_000,
    retry: 0,
  });
  if (fsBytes.data?.kind === "image") return { image: fsBytes.data.url, text: null };
  if (fsBytes.data?.kind === "text")
    return { image: null, text: fsBytes.data.text.slice(0, TEXT_PREVIEW_CHARS) };
  if (driveImage.data) return { image: driveImage.data.url, text: null };
  if (item.target.type === "doc") return { image: null, text: item.target.doc.excerpt || null };
  return { image: null, text: null };
}

export function ItemPreview(props: {
  readonly item: FinderItem;
  readonly hand: EnvironmentId | null;
  readonly driveBucket: number | null;
  /** Lines under the facts (a project's computers). */
  readonly details?: ReactNode;
  /** Open, Share, Download — what can be done with it. */
  readonly actions?: ReactNode;
  readonly large?: boolean;
}) {
  const { item } = props;
  const content = usePreviewContent(item, props.hand, props.driveBucket);
  const [broken, setBroken] = useState(false);
  const facts: Array<[string, string]> = [["Kind", kindLabel(item)]];
  if (item.size !== null && !item.isFolder) facts.push(["Size", formatFileSize(item.size)]);
  if (item.modifiedAt) facts.push(["Modified", formatModified(item.modifiedAt)]);
  if (item.where) facts.push(["Where", item.where]);
  return (
    <div
      className={cn("flex min-h-0 flex-col items-stretch gap-4", props.large ? "p-6" : "p-4")}
      data-testid="files2-preview"
    >
      <div
        className={cn(
          "flex items-center justify-center overflow-hidden rounded-lg",
          props.large ? "min-h-64" : "min-h-36",
          content.text !== null && !content.image ? "items-stretch justify-stretch" : "",
        )}
      >
        {content.image && !broken ? (
          <img
            src={content.image}
            alt={item.name}
            onError={() => setBroken(true)}
            className={cn(
              "max-w-full rounded-md object-contain shadow-sm",
              props.large ? "max-h-[60vh]" : "max-h-56",
            )}
          />
        ) : content.text !== null ? (
          item.kind === "markdown" || item.kind === "doc" ? (
            <div
              className={cn(
                "w-full overflow-y-auto rounded-md border border-border bg-card p-4 text-sm",
                props.large ? "max-h-[60vh]" : "max-h-56",
              )}
            >
              <MarkdownDocument markdown={content.text} />
            </div>
          ) : (
            <pre
              className={cn(
                "w-full overflow-hidden rounded-md border border-border bg-muted/30 p-3 font-mono text-2xs leading-relaxed whitespace-pre-wrap text-muted-foreground",
                props.large ? "max-h-[60vh] overflow-y-auto" : "max-h-56",
              )}
            >
              {content.text}
            </pre>
          )
        ) : (
          <FinderItemIcon item={item} size="lg" />
        )}
      </div>
      <div className="min-w-0 text-center">
        <div className="text-sm font-semibold break-words text-foreground">{item.name}</div>
      </div>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
        {facts.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 truncate text-right text-foreground" title={value}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      {props.details}
      {props.actions ? <div className="grid grid-cols-2 gap-1.5">{props.actions}</div> : null}
    </div>
  );
}

/** Space: the picked item, big, over the files; Space or Esc puts it away. */
export function QuickLook(props: {
  readonly item: FinderItem | null;
  readonly hand: EnvironmentId | null;
  readonly driveBucket: number | null;
  readonly actions?: ReactNode;
  readonly onClose: () => void;
}) {
  return (
    <Dialog open={props.item !== null} onOpenChange={(open) => !open && props.onClose()}>
      {props.item ? (
        <DialogPopup
          className="max-w-2xl"
          data-testid="files2-quicklook"
          onKeyDown={(event) => {
            if (event.key === " ") {
              event.preventDefault();
              props.onClose();
            }
          }}
        >
          <DialogTitle className="sr-only">{props.item.name}</DialogTitle>
          <ItemPreview
            item={props.item}
            hand={props.hand}
            driveBucket={props.driveBucket}
            actions={props.actions}
            large
          />
        </DialogPopup>
      ) : null}
    </Dialog>
  );
}
