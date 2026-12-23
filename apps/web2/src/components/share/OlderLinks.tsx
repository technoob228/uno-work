/**
 * A link only for some people (or with a password) closes nothing: links made
 * to the same file before keep opening it for whoever has them. So the screen
 * with the new link names the older ones and turns each off in one press;
 * when it can't tell, it says that instead of keeping quiet.
 */
import type { EnvironmentId, FilesDriveShare, FilesShare } from "@t3tools/contracts";
import {
  linkDay,
  linkOpensFor,
  linkTime,
  olderLinksForOthers,
  turnOffLink,
} from "@t3tools/shared/sharedCopy";
import type { SharePeople } from "@t3tools/shared/sharePeople";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";
import { useState } from "react";

import { driveQueryKeys, driveSharesQueryOptions } from "../drive/driveApi";
import { filesApi, filesSharesQueryOptions } from "../files/filesApi";
import { Button } from "../ui/button";
import { rowsWithTurnedOff, TurnedOffLink, type TurnedOff } from "./TurnedOffLink";

export interface NewLink {
  /** The Uno Drive link's id; null when the console or the app didn't say. */
  readonly id: number | null;
  /** Its key in Uno Drive; null when the computer itself answers the link. */
  readonly key: string | null;
  /** The computer's own link, when that is what was made. */
  readonly computerShareId: string | null;
  readonly name: string;
  /** Who it is for; null for a password link. */
  readonly people: SharePeople | null;
}

const idOf = (link: OlderLink) => `${link.from}-${link.share.id}`;

type OlderLink =
  | { readonly from: "drive"; readonly share: FilesDriveShare }
  | { readonly from: "computer"; readonly share: FilesShare };

function openedText(times: number): string {
  if (times === 0) return "not opened yet";
  return times === 1 ? "opened once" : `opened ${times} times`;
}

function describe(link: OlderLink): string {
  const { share } = link;
  const opensFor =
    link.from === "drive"
      ? linkOpensFor(link.share)
      : linkOpensFor({ hasPassword: link.share.hasPassword });
  return [
    opensFor,
    share.createdAt ? `made ${linkTime(share.createdAt)}` : null,
    share.expiresAt ? `until ${linkDay(share.expiresAt)}` : "no end date",
    openedText(link.from === "drive" ? link.share.downloads : link.share.accessCount),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function OlderLinks({
  environmentId,
  made,
  path,
  listedAbove = false,
}: {
  environmentId: EnvironmentId | null;
  made: NewLink;
  /** The file on the computer, to look for the computer's own links to it; null: not needed here. */
  path: string | null;
  /** In Files' Share window, which lists every link itself: only point there. */
  listedAbove?: boolean;
}) {
  const queryClient = useQueryClient();
  const drive = useQuery({
    ...driveSharesQueryOptions(environmentId, true),
    refetchOnMount: "always",
  });
  const computer = useQuery({
    ...filesSharesQueryOptions(environmentId, path),
    enabled: environmentId !== null && path !== null,
    refetchOnMount: "always",
  });
  const [off, setOff] = useState<ReadonlyArray<TurnedOff<OlderLink>>>([]);
  const turnOff = useMutation({
    mutationFn: async ({ link }: { link: OlderLink; at: number }) => {
      const api = filesApi(environmentId);
      if (link.from === "drive") return turnOffLink(api, link.share);
      await api.revokeShare({ id: link.share.id });
      return null;
    },
    onSuccess: (copy, row) => setOff((rows) => [...rows, { ...row, copy }]),
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: driveQueryKeys.shares(environmentId) }),
        queryClient.invalidateQueries({ queryKey: ["files", "shares"] }),
      ]),
  });

  const links: OlderLink[] = [
    ...(path === null ? [] : (computer.data?.shares ?? []))
      .filter((share) => share.id !== made.computerShareId)
      .map((share) => ({ from: "computer" as const, share })),
    ...olderLinksForOthers(drive.data?.shares ?? [], made).map((share) => ({
      from: "drive" as const,
      share,
    })),
  ];
  const unknown = drive.isError || (path !== null && computer.isError);
  const rows = rowsWithTurnedOff(links, off, idOf);
  const working = rows.filter((row) => row.off === null).length;
  if (rows.length === 0 && !unknown) return null;
  if (listedAbove) {
    return working === 0 ? null : (
      <p
        className="w-full rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground"
        data-testid="older-links"
      >
        Links made before still work for others. Turn them off in the list above.
      </p>
    );
  }

  return (
    <div
      className="flex w-full flex-col gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground"
      data-testid="older-links"
    >
      {rows.length > 0 ? (
        <>
          <p className="font-medium">
            {working === 0
              ? `Older links to “${made.name}” are off`
              : `${working === 1 ? "An older link" : `${working} older links`} to “${made.name}” still ${working === 1 ? "works" : "work"}`}
          </p>
          <ul className="flex flex-col gap-1.5">
            {rows.map((row, at) => (
              <li key={idOf(row.link)} className="flex items-center gap-2">
                {row.off ? (
                  <TurnedOffLink environmentId={environmentId} copy={row.off.copy} />
                ) : (
                  <>
                    <span className="min-w-0 flex-1 text-muted-foreground">
                      {describe(row.link)}
                    </span>
                    <Button
                      size="xs"
                      variant="outline"
                      disabled={turnOff.isPending}
                      onClick={() => turnOff.mutate({ link: row.link, at })}
                    >
                      {turnOff.isPending && idOf(turnOff.variables.link) === idOf(row.link) ? (
                        <Loader2Icon className="animate-spin" />
                      ) : null}
                      Turn off
                    </Button>
                  </>
                )}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {unknown ? (
        <p>
          Couldn't check for older links to this file. If you made any, they still work until you
          turn them off in Shared links.
        </p>
      ) : null}
      {turnOff.error ? (
        <p className="text-destructive">Couldn't turn the link off. Try again.</p>
      ) : null}
    </div>
  );
}
