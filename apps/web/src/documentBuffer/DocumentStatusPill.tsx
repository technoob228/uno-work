/**
 * Calm Google Docs-style status pill & inline safety banners backed by
 * `DocumentBufferStore`. Zero colored side stripes; Light & Dark theme ready.
 */
import {
  AlertTriangleIcon,
  CheckIcon,
  CloudOffIcon,
  Loader2Icon,
  LockIcon,
  RefreshCwIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../lib/utils";
import { Button } from "../components/ui/button";
import {
  flushDocument,
  resolveConflictKeepMine,
  resolveConflictLoadExternal,
  useDocumentBufferStore,
} from "./documentBufferStore";

/**
 * Whose copy the draft disagrees with, from the buffer key: a cloud file
 * (`cloud:…`), a bot's doc (`botDoc::…`) or a file on a computer.
 */
export function conflictSourceLine(docId: string): string {
  if (docId.startsWith("cloud:")) return "Conflict with the cloud copy";
  if (docId.startsWith("botDoc::")) return "Conflict with the bot's copy";
  return "Conflict on disk";
}

/** Compact status pill placed inside the document header bar (PathBar / BotDocPathBar / TextEditor). */
export function DocumentStatusPill({
  docId,
  className,
  conflictLabel,
}: {
  readonly docId: string | null;
  readonly className?: string;
  /** Names the other side of a conflict ("Conflict with Anna's edit"); by default from the key. */
  readonly conflictLabel?: string;
}) {
  const entry = useDocumentBufferStore((state) => (docId ? state.entries[docId] : undefined));
  if (!entry) return null;

  const { status, errorMessage, readonlyReason, restoredFromDraft } = entry;

  if (status === "idle") return null;

  if (status === "saving" || status === "dirty") {
    return (
      <span
        data-testid="document-status-pill"
        data-status={status}
        aria-live="polite"
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-2xs text-muted-foreground",
          className,
        )}
      >
        <Loader2Icon className="size-3 animate-spin" aria-hidden />
        <span>Saving…</span>
      </span>
    );
  }

  if (status === "saved") {
    return (
      <span
        data-testid="document-status-pill"
        data-status="saved"
        aria-live="polite"
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/60 px-2 py-0.5 text-2xs text-muted-foreground",
          className,
        )}
      >
        <CheckIcon className="size-3 text-emerald-600 dark:text-emerald-400" aria-hidden />
        <span>Saved</span>
      </span>
    );
  }

  if (status === "offline-draft") {
    return (
      <button
        type="button"
        onClick={() => void flushDocument(entry.docId, { reason: "manual-retry" })}
        data-testid="document-status-pill"
        data-status="offline-draft"
        title={
          errorMessage
            ? `Saved locally — waiting to reconnect (${errorMessage}). Click to retry.`
            : "Saved locally — waiting to reconnect. Click to retry."
        }
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-amber-500/12 px-2 py-0.5 text-2xs font-medium text-amber-700 hover:bg-amber-500/20 dark:text-amber-300",
          className,
        )}
      >
        <CloudOffIcon className="size-3" aria-hidden />
        <span>Local draft</span>
      </button>
    );
  }

  if (status === "conflict") {
    return (
      <span
        data-testid="document-status-pill"
        data-status="conflict"
        aria-live="assertive"
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full bg-amber-500/15 px-2 py-0.5 text-2xs font-medium text-amber-800 dark:text-amber-200",
          className,
        )}
      >
        <AlertTriangleIcon className="size-3" aria-hidden />
        <span>{conflictLabel ?? conflictSourceLine(entry.docId)}</span>
      </span>
    );
  }

  if (status === "error") {
    return (
      <button
        type="button"
        onClick={() => void flushDocument(entry.docId, { reason: "manual-retry" })}
        data-testid="document-status-pill"
        data-status="error"
        title={errorMessage ? `Couldn't save: ${errorMessage}. Click to retry.` : "Click to retry"}
        className={cn(
          "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full bg-destructive/12 px-2 py-0.5 text-2xs font-medium text-destructive hover:bg-destructive/20",
          className,
        )}
      >
        <RefreshCwIcon className="size-3" aria-hidden />
        <span>{restoredFromDraft ? "Local draft · retry" : "Retry save"}</span>
      </button>
    );
  }

  if (status === "readonly") {
    return (
      <span
        data-testid="document-status-pill"
        data-status="readonly"
        title={readonlyReason ?? "Read-only"}
        className={cn(
          "inline-flex shrink-0 items-center gap-1 rounded-full bg-muted/70 px-2 py-0.5 text-2xs text-muted-foreground",
          className,
        )}
      >
        <LockIcon className="size-3" aria-hidden />
        <span>View only</span>
      </span>
    );
  }

  return null;
}

/** Calm inline banner shown when the file or BotDoc changed externally while user has local edits. */
export function DocumentConflictBanner({
  docId,
  sourceLabel = "disk",
}: {
  readonly docId: string | null;
  readonly sourceLabel?: string;
}) {
  const entry = useDocumentBufferStore((state) => (docId ? state.entries[docId] : undefined));
  const [resolving, setResolving] = useState(false);

  if (!entry || entry.status !== "conflict" || !entry.conflict) return null;

  const handleKeepMine = async () => {
    setResolving(true);
    try {
      await resolveConflictKeepMine(entry.docId);
    } finally {
      setResolving(false);
    }
  };

  return (
    <div
      data-testid="document-conflict-banner"
      role="alert"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-amber-500/10 px-3 py-2 text-xs text-foreground"
    >
      <AlertTriangleIcon className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
      <span className="min-w-0 flex-1">
        Changed on {sourceLabel} while you had unsaved edits. Your draft is safe.
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        <Button
          size="xs"
          variant="outline"
          disabled={resolving}
          onClick={() => resolveConflictLoadExternal(entry.docId)}
          data-testid="document-conflict-load-external"
        >
          Load from {sourceLabel}
        </Button>
        <Button
          size="xs"
          disabled={resolving}
          onClick={() => void handleKeepMine()}
          data-testid="document-conflict-keep-mine"
        >
          {resolving ? <Loader2Icon className="size-3 animate-spin" /> : null}
          Keep my version
        </Button>
      </div>
    </div>
  );
}

/** Calm inline banner shown when a file was truncated at 5 MB (refusing unsafe overwrite). */
export function DocumentTruncatedBanner({
  sizeBytes,
  canLoadFull,
  loadingFull,
  onLoadFull,
}: {
  readonly sizeBytes?: number | undefined;
  readonly canLoadFull?: boolean | undefined;
  readonly loadingFull?: boolean | undefined;
  readonly onLoadFull?: (() => void) | undefined;
}) {
  const sizeLabel =
    typeof sizeBytes === "number" && sizeBytes > 0
      ? `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`
      : "> 5 MB";

  return (
    <div
      data-testid="document-truncated-banner"
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-muted/60 px-3 py-2 text-xs text-muted-foreground"
    >
      <LockIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 text-foreground">
        File {sizeLabel} (showing beginning) — view only so nothing gets cut off.
      </span>
      {canLoadFull && onLoadFull ? (
        <Button
          size="xs"
          variant="outline"
          disabled={loadingFull}
          onClick={onLoadFull}
          data-testid="document-load-full"
        >
          {loadingFull ? <Loader2Icon className="size-3 animate-spin" /> : null}
          Load full file
        </Button>
      ) : null}
    </div>
  );
}
