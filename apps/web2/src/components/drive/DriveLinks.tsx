/**
 * Drive's "Shared links": the links that work, each with Turn off, and the
 * copies links leave behind. A copy stays in the Drive, taking space, until
 * the person deletes it, so it is looked up there: after a reload, on another
 * computer and for a link that ran out "Delete copy" is still in the list.
 */
import type { EnvironmentId, FilesDriveShare } from "@t3tools/contracts";
import { linkDay, linkTime, turnOffLink, withoutCopyFolder } from "@t3tools/shared/sharedCopy";
import { describeSharePeople } from "@t3tools/shared/sharePeople";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { LinkIcon } from "lucide-react";
import { useState } from "react";

import { filesApi } from "../files/filesApi";
import { rowsWithTurnedOff, TurnedOffLink, type TurnedOff } from "../share/TurnedOffLink";
import { Button } from "../ui/button";
import { copiesWithoutLinkQueryOptions, driveQueryKeys, driveSharesQueryOptions } from "./driveApi";
import { DriveBusy, DriveEmpty } from "./DriveNotice";

/** What a row of a link that is off needs; a copy found in the Drive goes by its key. */
interface OffLink {
  readonly id: number | string;
  readonly key: string;
}

const idOf = (link: OffLink) => link.id;

/** When made comes first: it is what tells apart two links to one file. */
function describeLink(share: FilesDriveShare): string {
  return [
    share.createdAt ? `Made ${linkTime(share.createdAt)}` : null,
    share.expiresAt ? `until ${linkDay(share.expiresAt)}` : "no end date",
    `${share.downloads} ${share.downloads === 1 ? "open" : "opens"}`,
    share.hasPassword ? "password" : null,
    share.access === "people"
      ? `only ${describeSharePeople({
          emailsCount: share.emails?.length ?? 0,
          emails: share.emails ?? [],
          domains: share.domains ?? [],
        })}`
      : null,
    share.createdVia === "telegram"
      ? "from Telegram"
      : share.createdVia === "agent"
        ? "made by an agent"
        : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

export function DriveLinks({ environmentId }: { environmentId: EnvironmentId | null }) {
  const queryClient = useQueryClient();
  const shares = useQuery(driveSharesQueryOptions(environmentId, true));
  const copies = useQuery(copiesWithoutLinkQueryOptions(environmentId));
  const [turnedOff, setTurnedOff] = useState<ReadonlyArray<TurnedOff<OffLink>>>([]);
  const revoke = useMutation({
    mutationFn: ({ link }: { link: FilesDriveShare; at: number }) =>
      turnOffLink(filesApi(environmentId), link),
    onSuccess: (copy, row) => {
      setTurnedOff((rows) => [...rows, { ...row, copy }]);
      void queryClient.invalidateQueries({ queryKey: driveQueryKeys.shares(environmentId) });
      // The row just turned off shows its copy itself: ask the Drive next time.
      void queryClient.invalidateQueries({
        queryKey: driveQueryKeys.copiesWithoutLink(environmentId),
        refetchType: "none",
      });
    },
  });

  const live = shares.data?.shares ?? [];
  const shown = new Set([...live, ...turnedOff.map((row) => row.link)].map((link) => link.key));
  const left = (copies.data?.copies ?? [])
    .filter((copy) => !shown.has(copy.key))
    .map((copy): TurnedOff<OffLink> => {
      const made = Date.parse(copy.modifiedAt ?? "");
      return {
        link: { id: copy.key, key: copy.key },
        // Among the links by time, newest first: where its own link was.
        at: live.filter((share) => !(Date.parse(share.createdAt ?? "") < made)).length,
        copy,
      };
    });
  const rows = rowsWithTurnedOff<OffLink, FilesDriveShare>(live, [...turnedOff, ...left], idOf);

  if (shares.isPending) return <DriveBusy text="Loading…" />;
  if (shares.isError) {
    return (
      <DriveEmpty
        title="Couldn't load links"
        detail={shares.error instanceof Error ? shares.error.message : "Something went wrong."}
      />
    );
  }
  if (rows.length === 0) {
    return copies.isLoading ? (
      <DriveBusy text="Loading…" />
    ) : (
      <DriveEmpty
        title="No shared links"
        detail="Share a file to get a link anyone can download from — it works even while your computer is asleep."
      />
    );
  }
  return (
    <ul className="divide-y divide-border/60">
      {rows.map((row, at) => (
        <li key={row.link.id} className="flex items-center gap-3 px-3 py-2.5 sm:px-5">
          <LinkIcon className="size-4 shrink-0 text-sky-500" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium">
              {withoutCopyFolder(row.link.key)}
            </span>
            {row.off === null ? (
              <span className="block text-xs text-muted-foreground">{describeLink(row.link)}</span>
            ) : null}
          </span>
          {row.off === null ? (
            <Button
              size="xs"
              variant="ghost"
              disabled={revoke.isPending}
              onClick={() => revoke.mutate({ link: row.link, at })}
            >
              Turn off
            </Button>
          ) : (
            <TurnedOffLink environmentId={environmentId} copy={row.off.copy} />
          )}
        </li>
      ))}
      {copies.data && copies.data.more > 0 ? (
        <li className="px-5 py-3 text-xs text-muted-foreground">
          {copies.data.more} more {copies.data.more === 1 ? "copy" : "copies"} of links that are off
          {copies.data.more === 1 ? " is" : " are"} in My files → Shared.
        </li>
      ) : null}
      <li className="px-5 py-3 text-xs text-muted-foreground">
        A link is shown once, when it's made. To send it again, share the file again.
      </li>
    </ul>
  );
}
