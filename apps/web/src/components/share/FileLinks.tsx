/**
 * Every live link to one file, for the Share window: the computer's own links
 * (also to a folder around the file) and links to its copies in Uno Drive. The
 * person turns links off here and takes the file for closed, so a list that
 * may miss a link says so and shows no number, and a link to a file that only
 * has the same name stands apart, in words, never left out.
 */
import type { EnvironmentId, FilesDriveShare, FilesShare } from "@t3tools/contracts";
import {
  driveLinksToFile,
  fileNameOf,
  folderOf,
  linkOpensFor,
  linkTime,
  LISTED_LINKS_MAX,
  turnOffLink,
  withoutCopyFolder,
} from "@t3tools/shared/sharedCopy";
import { DRIVE_NOT_CONNECTED } from "@t3tools/shared/unoDrive";
import { onlineManager, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CloudIcon, Loader2Icon, TriangleAlertIcon } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { driveQueryKeys, driveSharesQueryOptions } from "../drive/driveApi";
import { filesApi, filesListQueryOptions, filesSharesQueryOptions } from "../files/filesApi";
import { Button } from "../ui/button";
import { toastManager } from "../ui/toast";
import { rowsWithTurnedOff, TurnedOffLink, type TurnedOff } from "./TurnedOffLink";

export interface FileLinks {
  /** The computer's own links to this file or folder. */
  readonly computer: ReadonlyArray<FilesShare>;
  /** Links to a folder this file is in: they open it too. */
  readonly around: ReadonlyArray<FilesShare>;
  /** Links to copies of this very file in Uno Drive. */
  readonly copies: ReadonlyArray<FilesDriveShare>;
  /** Links to files in Uno Drive that only have its name. */
  readonly maybe: ReadonlyArray<FilesDriveShare>;
  /** Links to copies of a file its folder doesn't have anymore: maybe this one, renamed. */
  readonly renamed: ReadonlyArray<FilesDriveShare>;
  readonly checking: boolean;
  /** The computer has no Uno account, so nobody can list its links in Uno Drive. */
  readonly notConnected: boolean;
  /** Why links may be missing from the lists; null when all are there. */
  readonly missing: string | null;
  readonly refresh: () => void;
}

/**
 * Opens are counted while the person is elsewhere, in the browser beside the
 * app: React Query notices only a hidden tab, so the window's focus is watched too.
 */
export function useOnReturn(active: boolean, run: () => void): void {
  const latest = useRef(run);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => {
    if (!active) return;
    const back = () => {
      if (document.visibilityState !== "hidden") latest.current();
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [active]);
}

const isNotConnected = (error: unknown) =>
  error instanceof Error && error.message.includes(DRIVE_NOT_CONNECTED);

function whatIsMissing(
  computerFailed: boolean,
  driveFailed: boolean,
  driveCut: boolean,
  folderFailed: boolean,
) {
  if (computerFailed && driveFailed) return "Couldn't load the links, so some may be missing here.";
  if (computerFailed) {
    return "Couldn't load links made on the computer, so some may be missing here.";
  }
  if (driveFailed) {
    return "Couldn't load links from Uno Drive. Copies of this file there may still be open by a link.";
  }
  if (folderFailed) {
    return "Couldn't look into this file's folder. If the file was renamed, a link under its old name may be missing here.";
  }
  return driveCut
    ? `Uno Drive lists only ${LISTED_LINKS_MAX} links, so some to this file may be missing here.`
    : null;
}

export function useFileLinks({
  environmentId,
  path,
  isFolder,
  open,
}: {
  environmentId: EnvironmentId | null;
  path: string | null;
  isFolder: boolean;
  open: boolean;
}): FileLinks {
  const active = open && path !== null && environmentId !== null;
  // Only files are copied to Uno Drive.
  const inDrive = active && !isFolder;
  // Asked anew each time the window opens: a link may be made elsewhere.
  // The browser may be offline and the computer still in reach (the desktop app).
  const fresh = {
    staleTime: 0,
    retry: (failures: number, error: Error) => failures < 1 && !isNotConnected(error),
    networkMode: "always",
    refetchOnReconnect: true,
  } as const;
  const offline = !useSyncExternalStore(onlineManager.subscribe, () => onlineManager.isOnline());
  // It failed, or waits for the network with no end in sight.
  const noAnswer = (query: {
    readonly isError: boolean;
    readonly isPaused: boolean;
    readonly isFetching: boolean;
  }) => query.isError || query.isPaused || (offline && query.isFetching);
  const computer = useQuery({
    ...filesSharesQueryOptions(environmentId, null),
    ...fresh,
    enabled: active,
  });
  const drive = useQuery({ ...driveSharesQueryOptions(environmentId, inDrive), ...fresh });
  const refresh = () => {
    if (active) void computer.refetch({ cancelRefetch: false });
    if (inDrive) void drive.refetch({ cancelRefetch: false });
    if (folderFailed) void folder.refetch({ cancelRefetch: false });
  };
  useOnReturn(active, refresh);

  const own = active ? (computer.data?.shares ?? []) : [];
  const listed = inDrive ? (drive.data?.shares ?? []) : [];
  const { sure, maybe, beside } = inDrive
    ? driveLinksToFile(listed, { path, computer: environmentId })
    : { sure: [], maybe: [], beside: [] };
  const folder = useQuery({
    ...filesListQueryOptions(
      environmentId,
      path === null ? null : folderOf(path).replace(/(.)[\\/]$/, "$1"),
      // A file with a dot in front is there too.
      true,
    ),
    enabled: beside.length > 0,
    networkMode: "always",
  });
  const stillThere = new Set(folder.data?.entries.map((entry) => entry.name.normalize("NFC")));
  // Without the list nobody can say that a file isn't there anymore.
  const folderFailed = beside.length > 0 && noAnswer(folder);
  const checkingFolder = beside.length > 0 && folder.isPending && !folderFailed;
  const computerFailed = active && noAnswer(computer);
  const driveFailed = inDrive && noAnswer(drive);
  const notConnected = inDrive && drive.isError && isNotConnected(drive.error);
  return {
    computer: own.filter((share) => share.path === path),
    around: own.filter(
      (share) =>
        share.kind === "folder" &&
        path !== null &&
        path.startsWith(share.path) &&
        /^[\\/]/.test(path.slice(share.path.length)),
    ),
    copies: sure,
    maybe,
    renamed:
      checkingFolder || folderFailed
        ? []
        : beside.filter((share) => !stillThere.has(fileNameOf(share.key).normalize("NFC"))),
    checking:
      checkingFolder ||
      (active && computer.isPending && !computerFailed) ||
      (inDrive && drive.isPending && !driveFailed),
    notConnected,
    missing: whatIsMissing(
      computerFailed,
      driveFailed && !notConnected,
      listed.length >= LISTED_LINKS_MAX,
      folderFailed,
    ),
    refresh,
  };
}

/** What a person needs to know of a link, the same words for every kind. */
export function linkFacts(link: {
  readonly opensFor: string;
  readonly can?: string | null;
  readonly createdAt: string | null;
  readonly expiresAt: string | null;
  readonly opened: number;
}): string {
  return [
    link.opensFor,
    link.can,
    link.createdAt ? `Made ${linkTime(link.createdAt)}` : null,
    link.expiresAt ? `Expires ${linkTime(link.expiresAt)}` : "No expiry",
    link.opened > 0
      ? `Opened ${link.opened} ${link.opened === 1 ? "time" : "times"}`
      : "Not opened yet",
  ]
    .filter(Boolean)
    .join(" · ");
}

const idOf = (share: FilesDriveShare) => share.id;

/** Links to files in Uno Drive. One turned off stays in its place, with its copy. */
function DriveLinkRows({
  environmentId,
  links,
  nameOf,
}: {
  environmentId: EnvironmentId | null;
  links: ReadonlyArray<FilesDriveShare>;
  nameOf: (share: FilesDriveShare) => string;
}) {
  const queryClient = useQueryClient();
  const [off, setOff] = useState<ReadonlyArray<TurnedOff<FilesDriveShare>>>([]);
  const turnOff = useMutation({
    mutationFn: ({ link }: { link: FilesDriveShare; at: number }) =>
      turnOffLink(filesApi(environmentId), link),
    onSuccess: (copy, row) => {
      setOff((rows) => [...rows, { ...row, copy }]);
      const { queryKey } = driveSharesQueryOptions(environmentId, true);
      queryClient.setQueryData(
        queryKey,
        (list) => list && { shares: list.shares.filter((share) => share.id !== row.link.id) },
      );
      void queryClient.invalidateQueries({ queryKey });
      void queryClient.invalidateQueries({
        queryKey: driveQueryKeys.copiesWithoutLink(environmentId),
      });
    },
    onError: (error) =>
      toastManager.add({
        type: "error",
        title: "Couldn't turn off the link",
        description: error instanceof Error ? error.message : "Try again.",
      }),
  });
  return rowsWithTurnedOff(links, off, idOf).map((row, at) => (
    <div
      key={row.link.id}
      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
      data-testid="drive-link"
    >
      <div className="flex min-w-0 items-center gap-2 text-sm font-medium">
        <CloudIcon className="size-4 shrink-0 text-sky-500" />
        <span className="truncate">{nameOf(row.link)}</span>
      </div>
      <div className="flex items-center gap-2">
        {row.off ? (
          <TurnedOffLink environmentId={environmentId} copy={row.off.copy} />
        ) : (
          <>
            <span className="min-w-0 flex-1 text-xs text-muted-foreground">
              {linkFacts({
                opensFor: linkOpensFor(row.link),
                createdAt: row.link.createdAt,
                expiresAt: row.link.expiresAt,
                opened: row.link.downloads,
              })}
            </span>
            <Button
              size="xs"
              variant="destructive-outline"
              disabled={turnOff.isPending}
              onClick={() => turnOff.mutate({ link: row.link, at })}
            >
              {turnOff.isPending && turnOff.variables.link.id === row.link.id ? (
                <Loader2Icon className="animate-spin" />
              ) : null}
              Stop sharing
            </Button>
          </>
        )}
      </div>
    </div>
  ));
}

/** The list itself. `computerRows`: the computer's own links, drawn by the window. */
export function FileLinksList({
  environmentId,
  path,
  links,
  computerRows,
}: {
  environmentId: EnvironmentId | null;
  path: string;
  links: FileLinks;
  computerRows: ReactNode;
}) {
  const count = links.computer.length + links.around.length + links.copies.length;
  const all = !links.checking && links.missing === null && !links.notConnected;
  const namesakes = links.maybe.length;
  return (
    <section className="flex flex-col gap-2 empty:hidden" data-testid="file-links">
      {count > 0 ? (
        <div className="text-xs font-medium text-muted-foreground">
          {!all
            ? "Links that work now"
            : count === 1
              ? "Link that works now"
              : `${count} links that work now`}
        </div>
      ) : null}
      {computerRows}
      <DriveLinkRows
        environmentId={environmentId}
        links={links.copies}
        nameOf={() => "Copy in Uno Drive"}
      />
      {namesakes > 0 ? (
        <p className="pt-1 text-xs text-muted-foreground" data-testid="maybe-links">
          {namesakes === 1 && all
            ? `Uno Drive also has a link to a file named “${fileNameOf(path)}”. It may be a copy of this file or another file with the same name.`
            : `Uno Drive also has ${all ? `${namesakes} ` : ""}links to files named “${fileNameOf(path)}”. They may be copies of this file or other files with the same name.`}
        </p>
      ) : null}
      <DriveLinkRows
        environmentId={environmentId}
        links={links.maybe}
        nameOf={(share) => `Uno Drive → ${withoutCopyFolder(share.key)}`}
      />
      {links.renamed.length > 0 ? (
        <p className="pt-1 text-xs text-muted-foreground" data-testid="renamed-links">
          {links.renamed.length === 1
            ? "Uno Drive also has a link to a file that isn't in this folder anymore. It may be this file under its old name."
            : "Uno Drive also has links to files that aren't in this folder anymore. One of them may be this file under its old name."}
        </p>
      ) : null}
      <DriveLinkRows
        environmentId={environmentId}
        links={links.renamed}
        nameOf={(share) => `Uno Drive → ${withoutCopyFolder(share.key)}`}
      />
      {links.notConnected ? (
        <p className="text-xs text-muted-foreground" data-testid="drive-not-connected">
          The computer isn't connected to Uno, so links from Uno Drive aren't listed here.
        </p>
      ) : null}
      {links.checking ? (
        <p className="flex items-center gap-2 text-xs text-muted-foreground">
          <Loader2Icon className="size-3.5 animate-spin" />
          Checking for more links…
        </p>
      ) : links.missing !== null ? (
        <div
          className="flex items-center gap-2 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-foreground"
          data-testid="links-missing"
        >
          <TriangleAlertIcon className="size-3.5 shrink-0 text-warning" />
          <span className="min-w-0 flex-1">{links.missing}</span>
          <Button size="xs" variant="outline" onClick={links.refresh}>
            Try again
          </Button>
        </div>
      ) : null}
    </section>
  );
}
