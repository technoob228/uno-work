/**
 * "Cloud storage" in Files — the Uno account's S3 buckets as a second disk.
 * Buckets at the top level (with how much space each uses), folders and files
 * inside. Small uploads go browser → this computer (hidden staging folder) →
 * cloud, big ones straight from the browser (see cloudDirectUpload.ts);
 * downloads open a presigned link.
 */
import type { EnvironmentId, FilesCloudObject } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  ChevronRightIcon,
  CloudIcon,
  DownloadIcon,
  EllipsisIcon,
  FolderDownIcon,
  FolderOpenIcon,
  LinkIcon,
  Loader2Icon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  Trash2Icon,
  UploadIcon,
} from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { isElectron } from "../../env";
import { cn } from "../../lib/utils";
import { isOfficeFile } from "../office/officeFormats";
import {
  pickFilesForProjectUpload,
  pickFolderForProjectUpload,
  readDroppedUploadFiles,
} from "../../projectUploadPickers";
import type { ProjectUploadFile } from "../../projectUpload";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Skeleton } from "../ui/skeleton";
import { toastManager } from "../ui/toast";
import { MoveDialog, NameDialog } from "./FilesDialogs";
import { CloudStorageNote, FilesLocationSwitch } from "./FilesLocationSwitch";
import { FilesSearchField } from "./FilesSearch";
import { splitCloudUpload, uploadFilesDirect } from "./cloudDirectUpload";
import type { useFilesUploads } from "./FilesUploads";
import {
  FILE_KIND_ICON,
  FILE_KIND_TINT,
  fileKindOf,
  formatFileSize,
  formatModified,
  joinPath,
} from "./fileTypes";
import {
  cloudListQueryOptions,
  cloudStateQueryOptions,
  filesApi,
  filesListQueryOptions,
  filesQueryKeys,
} from "./filesApi";
import { SidebarShowButton } from "../sidebar/SidebarShowButton";
import { useVirtualWindow } from "./useProgressiveRows";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : "Something went wrong.";
}

export function formatQuota(used: number, quota: number): string {
  const gb = (bytes: number) => {
    const value = bytes / 1024 ** 3;
    return value >= 10 ? Math.round(value).toString() : value.toFixed(value >= 1 ? 1 : 2);
  };
  return quota > 0 ? `${gb(used)} of ${gb(quota)} GB used` : `${formatFileSize(used)} used`;
}

/**
 * "3.6 GB of it is backups of your computers": they count toward the plan
 * but aren't files, so an empty list next to "3.6 GB used" needs the word
 * (Misha 11.10: "a backup or a bug? what isn't visible has to be shown").
 */
export function formatBackupsNote(backupsBytes: number | undefined): string | null {
  if (!backupsBytes || backupsBytes <= 0) return null;
  return `${formatFileSize(backupsBytes)} of it is backups of your computers`;
}

export function CloudUsageBar({ used, quota }: { used: number; quota: number }) {
  if (quota <= 0) return null;
  const percent = Math.min(100, Math.round((used / quota) * 100));
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
      <div
        className={cn("h-full rounded-full", percent >= 90 ? "bg-destructive" : "bg-sky-500")}
        style={{ width: `${Math.max(2, percent)}%` }}
      />
    </div>
  );
}

/**
 * Upload into a bucket folder: big files straight from the browser, the rest
 * through the computer (a hidden staging folder in its home, then copied).
 * Shared by Cloud storage here and Uno Drive in Files 2.0.
 */
export function useCloudUpload({
  environmentId,
  bucketId,
  bucketName,
  prefix,
  uploads,
}: {
  environmentId: EnvironmentId | null;
  bucketId: number | null;
  bucketName: string | null;
  prefix: string;
  uploads: ReturnType<typeof useFilesUploads>;
}): (files: ProjectUploadFile[]) => Promise<void> {
  const queryClient = useQueryClient();
  const home = useQuery(filesListQueryOptions(environmentId, null, false));
  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["files", "cloud"] });
  /**
   * Browser → hidden folder on this computer → the bucket, then clean up.
   * Null when it didn't work out (the person has been told).
   */
  const sendThroughComputer = async (
    rootPath: string,
    targetBucketId: number,
    files: ReadonlyArray<ProjectUploadFile>,
  ) => {
    const staging = joinPath(rootPath, `.uno-cloud-upload-${Date.now().toString(36)}`);
    const ok = await uploads.start({
      targetDir: staging,
      files: [...files],
      label: `Uploading to ${bucketName ?? "Cloud storage"}`,
    });
    if (!ok) return null;
    const topLevel = [...new Set(files.map((file) => file.relativePath.split("/")[0]!))];
    const toastId = toastManager.add({
      type: "loading",
      title: "Sending to Cloud storage…",
      timeout: 0,
    });
    try {
      const result = await filesApi(environmentId).cloudCopyToCloud({
        paths: topLevel.map((name) => joinPath(staging, name)),
        bucketId: targetBucketId,
        prefix,
        removeSource: true,
      });
      toastManager.close(toastId);
      return result;
    } catch (error) {
      toastManager.close(toastId);
      toastManager.add({
        type: "error",
        title: "Couldn't upload to Cloud storage",
        description: errorText(error),
      });
      return null;
    } finally {
      await filesApi(environmentId)
        .delete({ paths: [staging] })
        .catch(() => undefined);
    }
  };

  /** Big files straight from the browser, the rest through the computer. */
  return async (files: ProjectUploadFile[]) => {
    const rootPath = home.data?.rootPath;
    if (!rootPath || bucketId === null || files.length === 0 || !environmentId) return;
    const { direct, staged, leftOut } = splitCloudUpload(files);
    let sent = 0;
    let fallback: ReadonlyArray<ProjectUploadFile> = [];
    if (direct.length > 0) {
      const outcome = await uploads.enqueue({
        label: `Uploading to ${bucketName ?? "Cloud storage"}`,
        totalFiles: direct.length,
        totalBytes: direct.reduce((sum, file) => sum + file.size, 0),
        run: (signal, onProgress) =>
          uploadFilesDirect({
            step: (input) => filesApi(environmentId).cloudUploadStep(input),
            bucketId,
            prefix,
            files: direct,
            signal,
            onProgress,
          }),
      });
      if (outcome.status !== "done") {
        if (outcome.status === "failed") {
          toastManager.add({
            type: "error",
            title: "Couldn't upload to Cloud storage",
            description: outcome.error,
          });
        }
        refresh();
        return;
      }
      sent = outcome.value.uploaded;
      fallback = outcome.value.fallback;
    }
    const throughComputer = [...staged, ...fallback];
    const result =
      throughComputer.length > 0
        ? await sendThroughComputer(rootPath, bucketId, throughComputer)
        : null;
    refresh();
    if (throughComputer.length > 0 && result === null) return;
    const count = sent + (result?.files ?? 0);
    const skipped = [
      ...leftOut.map((file) => ({ name: file.relativePath, reason: "hidden file" })),
      ...(result?.skipped ?? []),
    ];
    toastManager.add({
      type: skipped.length > 0 ? "warning" : "success",
      title: `${count} ${count === 1 ? "file" : "files"} in ${bucketName ?? "Cloud storage"}`,
      ...(skipped.length > 0
        ? {
            description: `Left out: ${skipped.map((item) => `${item.name} (${item.reason})`).join(", ")}`,
          }
        : {}),
    });
  };
}

type CloudTarget = { key: string; name: string; isFolder: boolean };

export function CloudBrowser({
  environmentId,
  bucketId,
  prefix,
  uploads,
  onNavigate,
  onOpenComputer,
  onPickComputer,
  embedded,
  onShare,
  narrow = false,
  panelActive = true,
}: {
  environmentId: EnvironmentId | null;
  bucketId: number | null;
  prefix: string;
  uploads: ReturnType<typeof useFilesUploads>;
  onNavigate: (bucketId: number | null, prefix: string) => void;
  onOpenComputer: () => void;
  onPickComputer?: ((environmentId: EnvironmentId) => void) | undefined;
  panelActive?: boolean;
  /** Inside another app (Uno Drive): its own leading control, a name for the root. */
  embedded?: { readonly rootLabel: string; readonly leading?: React.ReactNode };
  /** A phone or the panel's column: names of buttons give way to the path. */
  narrow?: boolean | undefined;
  /** Makes "Share link" work for files (Uno Drive's links). */
  onShare?: (object: FilesCloudObject) => void;
}) {
  const queryClient = useQueryClient();
  const state = useQuery(cloudStateQueryOptions(environmentId));
  const listing = useQuery({
    ...cloudListQueryOptions(environmentId, bucketId ?? 0, prefix),
    enabled: environmentId !== null && bucketId !== null,
  });
  const home = useQuery(filesListQueryOptions(environmentId, null, false));
  const [newBucketOpen, setNewBucketOpen] = useState(false);
  const [copyTarget, setCopyTarget] = useState<CloudTarget | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<CloudTarget | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [filter, setFilter] = useState("");
  const [rowMenu, setRowMenu] = useState<{
    readonly row: CloudTarget;
    readonly object: FilesCloudObject | undefined;
    readonly anchor: HTMLElement;
  } | null>(null);
  const bodyScrollRef = useRef<HTMLDivElement | null>(null);
  const place = `${bucketId}:${prefix}`;
  const [filterPlace, setFilterPlace] = useState(place);
  if (place !== filterPlace) {
    setFilterPlace(place);
    setFilter("");
  }

  const { cloudRows, objectsByKey } = useMemo(() => {
    const folders = listing.data?.folders ?? [];
    const objects = listing.data?.objects ?? [];
    const needle = filter.trim().toLocaleLowerCase();
    const allRows: CloudTarget[] = [
      ...folders.map((folder) => ({
        key: folder.prefix,
        name: folder.name,
        isFolder: true,
      })),
      ...objects.map((object) => ({
        key: object.key,
        name: object.name,
        isFolder: false,
      })),
    ];
    return {
      cloudRows: needle
        ? allRows.filter((row) => row.name.toLocaleLowerCase().includes(needle))
        : allRows,
      objectsByKey: new Map(objects.map((object) => [object.key, object])),
    };
  }, [filter, listing.data?.folders, listing.data?.objects]);

  const virtualCloudRows = useVirtualWindow(bodyScrollRef, {
    count: bucketId !== null ? cloudRows.length : 0,
    rowHeight: 48,
    overscan: 8,
    headerOffset: 36,
  });

  const refresh = () => void queryClient.invalidateQueries({ queryKey: ["files", "cloud"] });
  const bucket =
    state.data?.buckets.find((candidate) => candidate.id === bucketId) ?? listing.data?.bucket;

  const uploadToCloud = useCloudUpload({
    environmentId,
    bucketId,
    bucketName: bucket?.name ?? null,
    prefix,
    uploads,
  });

  const navigate = useNavigate();
  // Word/Excel/PowerPoint open in Office and save back into the bucket. Office
  // runs on the computer serving the page, so not in the desktop app.
  // Older copies under `.versions/` only download.
  const opensInOffice = (key: string) =>
    !isElectron && isOfficeFile(key) && bucketId !== null && !key.split("/").includes(".versions");
  const openInOffice = (object: FilesCloudObject) => {
    if (bucketId === null) return;
    void navigate({ to: "/office", search: { bucket: bucketId, key: object.key } });
  };

  const download = async (object: FilesCloudObject) => {
    if (bucketId === null) return;
    try {
      const { url } = await filesApi(environmentId).cloudDownloadUrl({ bucketId, key: object.key });
      window.open(url, "_blank", "noopener");
    } catch (error) {
      toastManager.add({
        type: "error",
        title: "Couldn't download",
        description: errorText(error),
      });
    }
  };

  const header = (
    <header className="shrink-0 border-b border-border px-3 py-2 sm:px-5 sm:py-3">
      <div className="flex items-center gap-2">
        <SidebarShowButton />
        {embedded ? (
          embedded.leading
        ) : (
          <FilesLocationSwitch
            location="cloud"
            environmentId={environmentId}
            onPickComputer={onPickComputer}
            onComputer={onOpenComputer}
            onCloud={() => onNavigate(null, "")}
            narrow={narrow}
            active={panelActive}
          />
        )}
        <nav
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden text-sm"
          aria-label="Folder"
        >
          {bucketId !== null ? (
            <>
              {embedded && !embedded.leading ? null : (
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
              )}
              <button
                type="button"
                onClick={() => onNavigate(bucketId, "")}
                className={cn(
                  "truncate rounded-md px-1.5 py-0.5 hover:bg-accent",
                  prefix ? "text-muted-foreground" : "font-medium",
                )}
              >
                {embedded?.rootLabel ?? bucket?.name ?? "Bucket"}
              </button>
              {prefix
                .split("/")
                .filter(Boolean)
                .map((segment, index, all) => {
                  const target = `${all.slice(0, index + 1).join("/")}/`;
                  return (
                    <span key={target} className="flex min-w-0 items-center gap-0.5">
                      <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
                      <button
                        type="button"
                        onClick={() => onNavigate(bucketId, target)}
                        className={cn(
                          "truncate rounded-md px-1.5 py-0.5 hover:bg-accent",
                          index === all.length - 1 ? "font-medium" : "text-muted-foreground",
                        )}
                      >
                        {segment}
                      </button>
                    </span>
                  );
                })}
            </>
          ) : null}
        </nav>
        <Button size="icon-sm" variant="ghost" aria-label="Refresh" onClick={refresh}>
          <RefreshCwIcon />
        </Button>
        {bucketId === null ? (
          <Button
            size="sm"
            variant="outline"
            disabled={!state.data?.available}
            onClick={() => setNewBucketOpen(true)}
          >
            <PlusIcon />
            <span className={narrow ? "sr-only" : undefined}>New bucket</span>
          </Button>
        ) : (
          <Menu>
            <MenuTrigger render={<Button size="sm" disabled={busy || !home.data} />}>
              <UploadIcon />
              <span className="hidden sm:inline">Upload</span>
            </MenuTrigger>
            <MenuPopup align="end" className="w-48">
              <MenuItem
                onClick={() => pickFilesForProjectUpload((files) => void uploadToCloud(files))}
              >
                <UploadIcon />
                Files…
              </MenuItem>
              <MenuItem
                onClick={() => pickFolderForProjectUpload((files) => void uploadToCloud(files))}
              >
                <FolderOpenIcon />
                Folder…
              </MenuItem>
            </MenuPopup>
          </Menu>
        )}
      </div>
      {embedded ? null : <CloudStorageNote />}
      {bucketId !== null && listing.data?.listingSupported ? (
        // Cloud storage has no search of its own: this filters the folder on screen.
        <FilesSearchField value={filter} onChange={setFilter} className="mt-2" />
      ) : null}
    </header>
  );

  let body: React.ReactNode;
  if (state.isPending) {
    body = (
      <div className="flex flex-col gap-2 p-5">
        {Array.from({ length: 3 }, (_, index) => (
          <Skeleton key={index} className="h-14 w-full rounded-xl" />
        ))}
      </div>
    );
  } else if (!state.data?.available) {
    body = (
      <CloudEmpty
        title="Cloud storage isn't connected"
        detail={state.data?.message ?? errorText(state.error)}
      />
    );
  } else if (bucketId === null) {
    body = (
      <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 p-5">
        <div className="rounded-2xl border border-border bg-card p-4">
          <div className="flex items-center gap-3">
            <span className="flex size-10 items-center justify-center rounded-xl bg-sky-500/10">
              <CloudIcon className="size-5 text-sky-500" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium">Cloud storage</div>
              <div className="text-xs text-muted-foreground">
                {formatQuota(state.data.usedBytes, state.data.quotaBytes)} · part of your Uno plan,
                reachable from every computer on your account
              </div>
              {formatBackupsNote(state.data.backupsBytes) ? (
                <div className="text-xs text-muted-foreground" data-testid="cloud-backups-note">
                  {formatBackupsNote(state.data.backupsBytes)} — kept by Uno, not shown as files.
                </div>
              ) : null}
            </div>
          </div>
          <div className="mt-3">
            <CloudUsageBar used={state.data.usedBytes} quota={state.data.quotaBytes} />
          </div>
          {state.data.overQuota ? (
            <p className="mt-2 text-xs text-destructive">
              Storage is full: uploads are paused until you free up space.
            </p>
          ) : null}
        </div>
        {state.data.buckets.length === 0 ? (
          <CloudEmpty
            title="No buckets yet"
            detail="A bucket is a top-level folder in Cloud storage. Create one to start keeping files there."
            action={
              <Button size="sm" onClick={() => setNewBucketOpen(true)}>
                <PlusIcon />
                New bucket
              </Button>
            }
          />
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {state.data.buckets.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => onNavigate(item.id, "")}
                className="flex items-center gap-3 rounded-xl border border-border bg-card p-3 text-left transition-colors hover:bg-accent/50"
              >
                <span className="flex size-9 items-center justify-center rounded-lg bg-muted/60">
                  <CloudIcon className="size-4.5 text-sky-500" />
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{item.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {formatFileSize(item.usedBytes)}
                  </span>
                </span>
                <ChevronRightIcon className="size-4 text-muted-foreground" />
              </button>
            ))}
          </div>
        )}
      </div>
    );
  } else if (listing.isPending) {
    body = (
      <div className="flex items-center justify-center gap-2 p-10 text-sm text-muted-foreground">
        <Loader2Icon className="size-4 animate-spin" />
        Opening…
      </div>
    );
  } else if (listing.isError || !listing.data) {
    body = <CloudEmpty title="Couldn't open this bucket" detail={errorText(listing.error)} />;
  } else if (!listing.data.listingSupported) {
    body = (
      <CloudEmpty
        title="Browsing this bucket needs a console update"
        detail="Uploading here works now. Seeing and downloading what's inside arrives with the next Uno console update."
      />
    );
  } else if (listing.data.folders.length === 0 && listing.data.objects.length === 0) {
    body = (
      <CloudEmpty
        title="This folder is empty"
        detail="Drop files here, use Upload, or send files from the computer with “Copy to Cloud storage”."
      />
    );
  } else {
    body = (
      <table className="w-full table-fixed text-sm">
        <thead className="sticky top-0 z-10 bg-background/95 backdrop-blur">
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            <th className="py-2 pl-3 font-normal sm:pl-5">Name</th>
            <th className="hidden w-36 py-2 pr-3 font-normal @2xl:table-cell">Modified</th>
            <th className="hidden w-24 py-2 text-right font-normal @xl:table-cell">Size</th>
            <th className="w-12 pr-3 sm:pr-5 @md:w-24" />
          </tr>
        </thead>
        <tbody>
          {virtualCloudRows.topPadding > 0 ? (
            <tr aria-hidden>
              <td
                colSpan={4}
                className="border-0 p-0"
                style={{ height: virtualCloudRows.topPadding }}
              />
            </tr>
          ) : null}
          {cloudRows.slice(virtualCloudRows.start, virtualCloudRows.end).map((row) => {
            const object = objectsByKey.get(row.key);
            const kind = fileKindOf(row.name, row.isFolder);
            const Icon = row.isFolder ? FolderOpenIcon : FILE_KIND_ICON[kind];
            return (
              <tr key={row.key} className="group border-b border-border/60 hover:bg-accent/40">
                <td className="overflow-hidden py-1.5 pl-3 sm:pl-5">
                  <button
                    type="button"
                    onClick={() =>
                      row.isFolder
                        ? onNavigate(bucketId, row.key)
                        : object &&
                          (opensInOffice(row.key) ? openInOffice(object) : void download(object))
                    }
                    className="flex w-full min-w-0 items-center gap-3 text-left"
                  >
                    <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted/60">
                      <Icon className={cn("size-4.5", FILE_KIND_TINT[kind])} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span
                        className="block truncate font-medium group-hover:underline"
                        title={row.name}
                      >
                        {row.name}
                      </span>
                      {/* Narrow list: Modified (and Size) move under the name. */}
                      <span className="block truncate text-xs text-muted-foreground @2xl:hidden">
                        {object?.modifiedAt ? formatModified(object.modifiedAt) : ""}
                        {object ? (
                          <span className="@xl:hidden"> · {formatFileSize(object.size)}</span>
                        ) : null}
                      </span>
                    </span>
                  </button>
                </td>
                <td className="hidden py-1.5 pr-3 whitespace-nowrap text-muted-foreground @2xl:table-cell">
                  {object?.modifiedAt ? formatModified(object.modifiedAt) : ""}
                </td>
                <td className="hidden py-1.5 text-right whitespace-nowrap text-muted-foreground tabular-nums @xl:table-cell">
                  {object ? formatFileSize(object.size) : "—"}
                </td>
                <td className="py-1.5 pr-3 sm:pr-5">
                  <div className="flex items-center justify-end gap-0.5">
                    {object ? (
                      <span className="hidden @md:flex">
                        <Button
                          size="icon-xs"
                          variant="ghost"
                          aria-label={`Download ${row.name}`}
                          className="opacity-0 group-hover:opacity-100"
                          onClick={() => void download(object)}
                        >
                          <DownloadIcon />
                        </Button>
                      </span>
                    ) : null}
                    <Button
                      size="icon-xs"
                      variant="ghost"
                      aria-label={`More actions for ${row.name}`}
                      aria-haspopup="menu"
                      onClick={(event) => setRowMenu({ row, object, anchor: event.currentTarget })}
                    >
                      <EllipsisIcon />
                    </Button>
                  </div>
                </td>
              </tr>
            );
          })}
          {virtualCloudRows.bottomPadding > 0 ? (
            <tr aria-hidden>
              <td
                colSpan={4}
                className="border-0 p-0"
                style={{ height: virtualCloudRows.bottomPadding }}
              />
            </tr>
          ) : null}
        </tbody>
      </table>
    );
  }

  return (
    <div
      className="relative flex h-full min-h-0 flex-col"
      onDragOver={(event) => {
        if (bucketId !== null && event.dataTransfer.types.includes("Files")) {
          event.preventDefault();
          setDragging(true);
        }
      }}
      onDragLeave={(event) => {
        if (event.currentTarget === event.target) setDragging(false);
      }}
      onDrop={(event) => {
        if (bucketId === null) return;
        event.preventDefault();
        setDragging(false);
        void readDroppedUploadFiles(event.dataTransfer).then((files) => uploadToCloud(files));
      }}
    >
      {header}
      <div ref={bodyScrollRef} className="@container min-h-0 flex-1 overflow-y-auto">
        {body}
      </div>
      {/* One shared row menu instead of mounting a MenuPopup per table row. */}
      <Menu open={rowMenu !== null} onOpenChange={(open) => !open && setRowMenu(null)}>
        {rowMenu ? (
          <MenuPopup align="end" anchor={rowMenu.anchor} className="w-52">
            {rowMenu.object && opensInOffice(rowMenu.row.key) ? (
              <MenuItem
                onClick={() => {
                  const target = rowMenu.object!;
                  setRowMenu(null);
                  openInOffice(target);
                }}
              >
                <PencilIcon />
                Open in Office
              </MenuItem>
            ) : null}
            {rowMenu.object ? (
              <MenuItem
                onClick={() => {
                  const target = rowMenu.object!;
                  setRowMenu(null);
                  void download(target);
                }}
              >
                <DownloadIcon />
                Download
              </MenuItem>
            ) : null}
            {rowMenu.object && onShare ? (
              <MenuItem
                onClick={() => {
                  const target = rowMenu.object!;
                  setRowMenu(null);
                  onShare(target);
                }}
              >
                <LinkIcon />
                Share link…
              </MenuItem>
            ) : rowMenu.object && isOfficeFile(rowMenu.row.name) ? (
              <MenuItem disabled>
                <LinkIcon />
                Share link — in Uno Drive
              </MenuItem>
            ) : null}
            <MenuItem
              onClick={() => {
                const target = rowMenu.row;
                setRowMenu(null);
                setCopyTarget(target);
              }}
            >
              <FolderDownIcon />
              Copy to the computer
            </MenuItem>
            <MenuItem
              variant="destructive"
              onClick={() => {
                const target = rowMenu.row;
                setRowMenu(null);
                setDeleteTarget(target);
              }}
            >
              <Trash2Icon />
              Delete
            </MenuItem>
          </MenuPopup>
        ) : null}
      </Menu>
      {dragging ? (
        <div className="pointer-events-none absolute inset-2 z-20 flex items-center justify-center rounded-2xl border-2 border-dashed border-sky-500 bg-sky-500/5">
          <div className="rounded-xl bg-popover px-4 py-3 text-sm font-medium shadow-lg">
            <UploadIcon className="mr-2 inline size-4" />
            Drop to upload to {bucket?.name ?? "Cloud storage"}
          </div>
        </div>
      ) : null}

      <NameDialog
        open={newBucketOpen}
        title="New bucket"
        description="Lowercase letters, digits and dashes."
        initialName="my-files"
        confirmLabel="Create"
        onOpenChange={setNewBucketOpen}
        onSubmit={async (name) => {
          const created = await filesApi(environmentId).cloudCreateBucket({ name });
          await queryClient.invalidateQueries({
            queryKey: filesQueryKeys.cloudState(environmentId),
          });
          onNavigate(created.id, "");
        }}
      />
      {home.data ? (
        <MoveDialog
          open={copyTarget !== null}
          environmentId={environmentId}
          rootPath={home.data.rootPath}
          startPath={home.data.rootPath}
          entries={[]}
          title={`Copy “${copyTarget?.name ?? ""}” to the computer`}
          description="Pick the folder to put it in. Anything with the same name is kept."
          confirmLabel="Copy here"
          onOpenChange={(open) => !open && setCopyTarget(null)}
          onMove={async (destination) => {
            if (!copyTarget || bucketId === null) return;
            setBusy(true);
            try {
              const result = await filesApi(environmentId).cloudCopyToComputer({
                bucketId,
                keys: [copyTarget.key],
                destinationPath: destination,
              });
              toastManager.add({
                type: "success",
                title: `Copied ${result.files} ${result.files === 1 ? "file" : "files"} to the computer`,
                description: formatFileSize(result.bytes),
              });
              await queryClient.invalidateQueries({ queryKey: ["files", "list"] });
            } finally {
              setBusy(false);
            }
          }}
        />
      ) : null}
      <AlertDialog
        open={deleteTarget !== null}
        onOpenChange={(open) => !open && setDeleteTarget(null)}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete “{deleteTarget?.name}” from Cloud storage?</AlertDialogTitle>
            <AlertDialogDescription>
              {deleteTarget?.isFolder
                ? "Everything inside this folder is deleted. This can't be undone."
                : "This can't be undone."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={async () => {
                const target = deleteTarget;
                setDeleteTarget(null);
                if (!target || bucketId === null) return;
                try {
                  await filesApi(environmentId).cloudDelete({ bucketId, key: target.key });
                  toastManager.add({ type: "success", title: `Deleted “${target.name}”` });
                } catch (error) {
                  toastManager.add({
                    type: "error",
                    title: "Couldn't delete",
                    description: errorText(error),
                  });
                }
                refresh();
              }}
            >
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </div>
  );
}

function CloudEmpty({
  title,
  detail,
  action,
}: {
  title: string;
  detail: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-3 px-6 py-16 text-center">
      <div className="flex size-14 items-center justify-center rounded-2xl bg-sky-500/10">
        <CloudIcon className="size-7 text-sky-500" />
      </div>
      <div className="text-base font-medium">{title}</div>
      <p className="max-w-sm text-sm text-muted-foreground">{detail}</p>
      {action}
    </div>
  );
}
