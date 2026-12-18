/**
 * Files 2.0 — what the picked item looks like before opening it: a picture,
 * the first lines of a text, a doc's excerpt, a project's computers, and the
 * few facts Finder shows (kind, size, modified, where). The same view sits in
 * the pane on the right, at the end of the columns, and in Quick Look (Space).
 *
 * Performance & safety:
 * - Primary-env images stream directly via `/api/files/raw?path=...&v=...`
 *   (no `readFileBytes`, no Blob URL allocation).
 * - Remote-env images share `filesQueryKeys.bytes` with `FileViewer` and
 *   create/revoke Object URLs strictly inside `useEffect` (zero Blob URL leaks).
 * - Text previews fetch at most 12 KB via `Range: bytes=0-12287`, reusing
 *   already-cached full file bytes when available.
 * - Quick Look Spacebar handler respects `isEditableFocused` so typing Space
 *   in any input/textarea/contentEditable never triggers Quick Look.
 *
 * @module components/files2/FinderPreview
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";

import { isPrimaryEnvironmentId } from "../../environments/http/target";
import { isEditableFocused } from "../../lib/editableFocus";
import { cn } from "../../lib/utils";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import {
  buildPrimaryRawFileUrl,
  filesApi,
  filesQueryKeys,
  readFileBytes,
  readFileBytesRange,
} from "../files/filesApi";
import { FILE_KIND_LABEL, formatFileSize, formatModified } from "../files/fileTypes";
import { MarkdownDocument } from "../files/openers/textOpeners";
import { decodeExcerptEntities } from "../../uno2/docExcerpt";
import { FinderItemIcon } from "./FinderChrome";
import type { FinderItem } from "./useFinderData";
import { cloudFileQueryOptions } from "./useCloudProjects";

/** Pictures up to this size are drawn in the preview; bigger ones show their icon. */
const IMAGE_PREVIEW_MAX_BYTES = 15 * 1024 * 1024;
/** Text files up to this size show their first lines. */
const TEXT_PREVIEW_MAX_BYTES = 512 * 1024;
const TEXT_PREVIEW_CHARS = 6_000;
/** HTTP Range ceiling for text previews (`Range: bytes=0-12287`). */
export const TEXT_PREVIEW_RANGE_BYTES = 12_288;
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

/** Allocate a Blob URL with an idempotent `revoke()` handle. */
export function createRevocableBlobUrl(
  bytes: ArrayBuffer,
  mimeType: string,
): { readonly url: string; readonly revoke: () => void } {
  const url = URL.createObjectURL(new Blob([bytes], { type: mimeType }));
  let revoked = false;
  return {
    url,
    revoke: () => {
      if (revoked) return;
      revoked = true;
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * Create an Object URL for raw bytes inside an effect and revoke it cleanly on
 * unmount or byte change (never creating Object URLs inside React Query queryFn).
 */
export function useRevocableBlobUrl(
  bytes: ArrayBuffer | null | undefined,
  mimeType: string,
): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!bytes) {
      setUrl(null);
      return;
    }
    const handle = createRevocableBlobUrl(bytes, mimeType);
    setUrl(handle.url);
    return handle.revoke;
  }, [bytes, mimeType]);
  return url;
}

/** A picture or the start of a text, read only when the item is on screen. */
function usePreviewContent(
  item: FinderItem,
  hand: EnvironmentId | null,
  driveBucket: number | null,
) {
  const queryClient = useQueryClient();
  const fs = item.target.type === "fs" ? item.target : null;
  const size = item.size ?? 0;
  const modifiedAt = item.modifiedAt ?? "";
  const image = item.kind === "image" && size <= IMAGE_PREVIEW_MAX_BYTES;
  const text =
    (item.kind === "text" ||
      item.kind === "markdown" ||
      item.kind === "code" ||
      item.kind === "csv") &&
    size <= TEXT_PREVIEW_MAX_BYTES;
  // go.mod, Makefile, LICENSE: no telling extension, so small ones are read and kept if they are text.
  const maybeText = item.kind === "other" && size > 0 && size <= UNKNOWN_TEXT_MAX_BYTES;

  // Primary-env images stream straight from `/api/files/raw` without allocating a Blob URL.
  const primaryImageUrl =
    fs !== null && image && isPrimaryEnvironmentId(fs.environmentId)
      ? buildPrimaryRawFileUrl(fs.path, modifiedAt ? { v: modifiedAt } : undefined)
      : null;

  // Remote-env images share `filesQueryKeys.bytes` with `FileViewer`, and the
  // Blob URL is managed & revoked in `useRevocableBlobUrl`.
  const remoteImageBytes = useQuery({
    queryKey: filesQueryKeys.bytes(fs?.environmentId ?? null, fs?.path ?? "", modifiedAt),
    queryFn: () => readFileBytes(fs!.environmentId, fs!.path),
    enabled: fs !== null && image && primaryImageUrl === null,
    staleTime: Infinity,
    gcTime: 60_000,
    retry: 0,
  });
  const imageMime = item.name.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "";
  const remoteImageUrl = useRevocableBlobUrl(
    primaryImageUrl === null ? remoteImageBytes.data : null,
    imageMime,
  );

  // Text previews fetch at most 12 KB via HTTP Range (`bytes=0-12287`),
  // reusing cached full bytes from `FileViewer` / prefetch when already warm.
  const textPreview = useQuery({
    queryKey: ["files2", "preview", fs?.environmentId ?? null, fs?.path ?? "", modifiedAt],
    queryFn: async (): Promise<string | null> => {
      if (size === 0) return "";
      const bytesKey = filesQueryKeys.bytes(fs!.environmentId, fs!.path, modifiedAt);
      const cachedFull = queryClient.getQueryData<ArrayBuffer>(bytesKey);
      const buffer =
        cachedFull !== undefined
          ? cachedFull.slice(0, TEXT_PREVIEW_RANGE_BYTES)
          : await readFileBytesRange(fs!.environmentId, fs!.path, TEXT_PREVIEW_RANGE_BYTES);
      // If the whole file fit inside the 12 KB preview window, warm FileViewer's cache too.
      if (cachedFull === undefined && size > 0 && size <= TEXT_PREVIEW_RANGE_BYTES) {
        queryClient.setQueryData(bytesKey, buffer);
      }
      const head = new Uint8Array(buffer);
      // A zero byte: not text after all.
      if (maybeText && head.includes(0)) return null;
      return new TextDecoder("utf-8").decode(head).slice(0, TEXT_PREVIEW_CHARS);
    },
    enabled: fs !== null && (text || maybeText),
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

  // A cloud project's file: one read gives the text or a link the browser draws.
  const cloud = item.target.type === "cloud" && !item.isFolder ? item.target : null;
  const cloudFile = useQuery({
    ...cloudFileQueryOptions(cloud?.ref ?? "", cloud?.path ?? "", null),
    enabled: cloud !== null && (image || text || maybeText),
  });
  if (cloudFile.data?.content != null) {
    return { image: null, text: cloudFile.data.content.slice(0, TEXT_PREVIEW_CHARS) };
  }
  if (cloudFile.data?.url && image) return { image: cloudFile.data.url, text: null };

  if (primaryImageUrl) return { image: primaryImageUrl, text: null };
  if (remoteImageUrl) return { image: remoteImageUrl, text: null };
  if (typeof textPreview.data === "string") return { image: null, text: textPreview.data };
  if (driveImage.data) return { image: driveImage.data.url, text: null };
  if (item.target.type === "doc") {
    return { image: null, text: decodeExcerptEntities(item.target.doc.excerpt) || null };
  }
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
  useEffect(() => {
    setBroken(false);
  }, [item.id, content.image]);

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
          content.text.length === 0 ? (
            <div className="flex w-full items-center justify-center rounded-md border border-border bg-muted/20 p-6 text-xs text-muted-foreground">
              Empty file
            </div>
          ) : item.kind === "markdown" || item.kind === "doc" ? (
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

/** Whether a Spacebar event should be ignored by Quick Look because focus is in a text editor or control. */
export function shouldIgnoreQuickLookSpace(target: EventTarget | null): boolean {
  if (isEditableFocused(target)) return true;
  if (typeof HTMLElement !== "undefined" && target instanceof HTMLElement) {
    return target.closest("button, a, [role='menuitem']") !== null;
  }
  return false;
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
              if (shouldIgnoreQuickLookSpace(event.target)) return;
              event.preventDefault();
              props.onClose();
            }
          }}
        >
          <DialogTitle className="sr-only">{props.item.name}</DialogTitle>
          <ItemPreview
            key={props.item.id}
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
