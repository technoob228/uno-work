/**
 * A link just turned off. Its copy in Uno Drive stays and takes space until
 * the person deletes it: turning a link off can be undone by sharing again,
 * deleting a file can't, and the copy may be the only one left.
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { type CopyLeft, deleteLinkCopy } from "@t3tools/shared/sharedCopy";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";

import { filesApi } from "../files/filesApi";
import { formatFileSize } from "../files/fileTypes";
import { Button } from "../ui/button";

export interface TurnedOff<Row> {
  readonly link: Row;
  /** Where the row was in the list: it stays there. */
  readonly at: number;
  /** The copy left behind; null when there is none that may be deleted here. */
  readonly copy: CopyLeft | null;
}

type LinkRow<Row, Live extends Row> =
  | { readonly link: Live; readonly off: null }
  | { readonly link: Row; readonly off: TurnedOff<Row> };

/** The links that work and, at their old places, the ones just turned off. */
export function rowsWithTurnedOff<Row, Live extends Row>(
  live: ReadonlyArray<Live>,
  off: ReadonlyArray<TurnedOff<Row>>,
  idOf: (link: Row) => string | number,
): LinkRow<Row, Live>[] {
  const gone = new Set(off.map((row) => idOf(row.link)));
  const rows: LinkRow<Row, Live>[] = live
    .filter((link) => !gone.has(idOf(link)))
    .map((link) => ({ link, off: null }));
  for (const row of off.toSorted((a, b) => a.at - b.at)) {
    rows.splice(row.at, 0, { link: row.link, off: row });
  }
  return rows;
}

/** What is left of the link: a line, and "Delete copy" while there is a copy to delete. */
export function TurnedOffLink({
  environmentId,
  copy,
}: {
  environmentId: EnvironmentId | null;
  copy: CopyLeft | null;
}) {
  const queryClient = useQueryClient();
  const remove = useMutation({
    mutationFn: (key: string) => deleteLinkCopy(filesApi(environmentId), key),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: ["files", "cloud"] }),
  });
  return (
    <>
      <span className="min-w-0 flex-1 text-xs text-muted-foreground" data-testid="link-is-off">
        {copy === null
          ? "Link is off"
          : remove.isSuccess
            ? "Link is off. The copy is deleted"
            : remove.error
              ? `The copy stays: ${remove.error instanceof Error ? remove.error.message : "try again."}`
              : copy.size === null
                ? "Link is off. The copy is still in Uno Drive"
                : `Link is off. The copy still takes ${formatFileSize(copy.size)}`}
      </span>
      {copy !== null && !remove.isSuccess ? (
        <Button
          size="xs"
          variant="destructive-outline"
          disabled={remove.isPending}
          onClick={() => remove.mutate(copy.key)}
        >
          {remove.isPending ? <Loader2Icon className="animate-spin" /> : null}
          Delete copy
        </Button>
      ) : null}
    </>
  );
}
