/**
 * Files 2.0 — the same place of a cloud file was just changed elsewhere:
 * Compare / Keep mine / Take theirs. Both versions stay in the project's
 * history whatever the pick.
 *
 * @module components/files2/CloudConflictChoice
 */
import { useMemo, useState } from "react";

import {
  resolveConflictKeepMine,
  resolveConflictLoadExternal,
  useDocumentBufferStore,
} from "../../documentBuffer/documentBufferStore";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { cloudConflictBy, takeCloudTheirs } from "./cloudProjectSave";
import { lineDiff } from "./cloudProjects";

export function CloudConflictChoice(props: { readonly docId: string }) {
  const entry = useDocumentBufferStore((state) => state.entries[props.docId]);
  const [comparing, setComparing] = useState(false);
  const conflict = entry?.status === "conflict" ? entry.conflict : null;
  const rows = useMemo(
    () =>
      comparing && conflict && entry ? lineDiff(conflict.externalContent, entry.draftContent) : [],
    [comparing, conflict, entry],
  );
  if (!conflict || !entry) return null;
  const by = cloudConflictBy(props.docId);

  return (
    <div className="shrink-0 border-b border-border bg-muted/50" data-testid="cloud-conflict">
      <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
        <span className="min-w-0 flex-1">
          {by ? `This part was just changed by ${by}.` : "This part was just changed elsewhere."}
        </span>
        <Button size="xs" variant="ghost" onClick={() => setComparing((open) => !open)}>
          {comparing ? "Hide" : "Compare"}
        </Button>
        <Button
          size="xs"
          variant="outline"
          onClick={() => {
            takeCloudTheirs(props.docId);
            resolveConflictLoadExternal(props.docId);
          }}
        >
          Take theirs
        </Button>
        <Button size="xs" onClick={() => void resolveConflictKeepMine(props.docId)}>
          Keep mine
        </Button>
      </div>
      {comparing ? (
        <div
          className="max-h-64 overflow-auto border-t border-border font-mono text-xs leading-relaxed"
          data-testid="cloud-conflict-compare"
        >
          {rows.map((row, index) => (
            <div
              // Lines repeat; their order is the identity here.
              // oxlint-disable-next-line react/no-array-index-key
              key={index}
              className={cn(
                "px-4 whitespace-pre-wrap",
                row.kind === "theirs" && "bg-destructive/10 text-muted-foreground line-through",
                row.kind === "mine" && "bg-primary/10",
              )}
            >
              {row.text || " "}
            </div>
          ))}
        </div>
      ) : null}
    </div>
  );
}
