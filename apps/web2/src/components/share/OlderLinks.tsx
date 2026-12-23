/**
 * A link only for some people (or with a password) closes nothing: links made
 * to the same file before keep opening it for whoever has them. So the screen
 * with the new link names the older ones and turns each off in one press;
 * when it can't tell, it says that instead of keeping quiet.
 */
import type { EnvironmentId, FilesDriveShare, FilesShare } from "@t3tools/contracts";
import { linkOpensFor, olderLinksForOthers } from "@t3tools/shared/sharedCopy";
import type { SharePeople } from "@t3tools/shared/sharePeople";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2Icon } from "lucide-react";

import { driveQueryKeys, driveSharesQueryOptions } from "../drive/driveApi";
import { filesApi, filesSharesQueryOptions } from "../files/filesApi";
import { Button } from "../ui/button";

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

type OlderLink =
  | { readonly from: "drive"; readonly share: FilesDriveShare }
  | { readonly from: "computer"; readonly share: FilesShare };

function day(iso: string): string {
  return new Date(iso).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function describe(link: OlderLink): string {
  const { share } = link;
  const opensFor =
    link.from === "drive"
      ? linkOpensFor(link.share)
      : linkOpensFor({ hasPassword: link.share.hasPassword });
  return [
    opensFor,
    share.createdAt ? `made ${day(share.createdAt)}` : null,
    share.expiresAt ? `until ${day(share.expiresAt)}` : "no end date",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function OlderLinks({
  environmentId,
  made,
  path,
}: {
  environmentId: EnvironmentId | null;
  made: NewLink;
  /** The file on the computer, to look for the computer's own links to it; null: not needed here. */
  path: string | null;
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
  const turnOff = useMutation({
    mutationFn: async (link: OlderLink) => {
      const api = filesApi(environmentId);
      if (link.from === "drive") await api.driveShareRevoke({ id: link.share.id });
      else await api.revokeShare({ id: link.share.id });
    },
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
  if (links.length === 0 && !unknown) return null;

  return (
    <div
      className="flex w-full flex-col gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground"
      data-testid="older-links"
    >
      {links.length > 0 ? (
        <>
          <p className="font-medium">
            {links.length === 1 ? "An older link" : `${links.length} older links`} to “{made.name}”
            still {links.length === 1 ? "works" : "work"}
          </p>
          <ul className="flex flex-col gap-1.5">
            {links.map((link) => (
              <li key={`${link.from}-${link.share.id}`} className="flex items-center gap-2">
                <span className="min-w-0 flex-1 text-muted-foreground">{describe(link)}</span>
                <Button
                  size="xs"
                  variant="outline"
                  disabled={turnOff.isPending}
                  onClick={() => turnOff.mutate(link)}
                >
                  {turnOff.isPending && turnOff.variables === link ? (
                    <Loader2Icon className="animate-spin" />
                  ) : null}
                  Turn off
                </Button>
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
