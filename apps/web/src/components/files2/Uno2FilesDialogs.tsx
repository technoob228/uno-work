/**
 * Modal dialogs for Files 2.0: new folder, rename, project rename, delete,
 * move, share, Uno Drive share/delete, and project settings. Extracted from
 * `Uno2FilesView.tsx` to keep every file modular and under 2,000 lines.
 *
 * @module components/files2/Uno2FilesDialogs
 */
import type { EnvironmentId, FilesEntry } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { readEnvironmentApi } from "../../environmentApi";
import { newCommandId } from "../../lib/utils";
import { DriveShareDialog } from "../drive/DriveShareDialog";
import { DeleteDialog, MoveDialog, NameDialog } from "../files/FilesDialogs";
import { ShareDialog } from "../files/ShareDialog";
import {
  dispatchFilePathChanged,
  dispatchFlushDocumentBuffers,
  filesApi,
  filesListQueryOptions,
  invalidateFileMutation,
} from "../files/filesApi";
import {
  ProjectSettingsDialog,
  type ProjectSettingsTarget,
} from "../projectSync/ProjectSettingsDialog";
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
import { toastManager } from "../ui/toast";
import { parentOf, searchFromLocation, type FinderLocation } from "./finderModel";
import type { FinderProject } from "./useFinderData";
import type { FilesRouteSearch } from "../files/filesRouteSearch";

export type Files2Dialog =
  | { readonly type: "none" }
  | { readonly type: "newFolder"; readonly environmentId: EnvironmentId; readonly parent: string }
  | { readonly type: "rename"; readonly environmentId: EnvironmentId; readonly entry: FilesEntry }
  | { readonly type: "move"; readonly environmentId: EnvironmentId; readonly entry: FilesEntry }
  | { readonly type: "delete"; readonly environmentId: EnvironmentId; readonly entry: FilesEntry }
  | { readonly type: "share"; readonly environmentId: EnvironmentId; readonly entry: FilesEntry }
  | { readonly type: "driveShare"; readonly key: string; readonly name: string }
  | { readonly type: "driveDelete"; readonly key: string; readonly name: string }
  | { readonly type: "projectRename"; readonly project: FinderProject }
  | { readonly type: "projectSettings"; readonly target: ProjectSettingsTarget };

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Something went wrong.";

export function Uno2FilesDialogs(props: {
  readonly dialog: Files2Dialog;
  readonly onClose: () => void;
  readonly hand: EnvironmentId | null;
  readonly driveBucket: number | null;
  readonly location: FinderLocation;
  readonly openFilePath: string | undefined;
  readonly selectedId: string | null;
  readonly setPlace: (next: FilesRouteSearch) => void;
  readonly select: (id: string | null) => void;
  readonly locationOfFsPath: (environmentId: string, folder: string) => FinderLocation;
}) {
  const { dialog, onClose, hand, driveBucket, location, openFilePath, selectedId } = props;
  const queryClient = useQueryClient();

  return (
    <>
      <NameDialog
        open={dialog.type === "newFolder"}
        title="New folder"
        initialName="Untitled folder"
        confirmLabel="Create"
        onOpenChange={(open) => !open && onClose()}
        onSubmit={async (name) => {
          if (dialog.type !== "newFolder") return;
          await filesApi(dialog.environmentId).createFolder({ parentPath: dialog.parent, name });
          await invalidateFileMutation(queryClient, {
            environmentId: dialog.environmentId,
            directories: [dialog.parent],
          });
        }}
      />
      <NameDialog
        open={dialog.type === "rename"}
        title="Rename"
        initialName={dialog.type === "rename" ? dialog.entry.name : ""}
        selectBaseName={dialog.type === "rename" && dialog.entry.kind === "file"}
        confirmLabel="Rename"
        onOpenChange={(open) => !open && onClose()}
        onSubmit={async (name) => {
          if (dialog.type !== "rename" || name === dialog.entry.name) return;
          dispatchFlushDocumentBuffers(dialog.entry.path);
          const renamed = await filesApi(dialog.environmentId).rename({
            path: dialog.entry.path,
            newName: name,
          });
          dispatchFilePathChanged({
            environmentId: dialog.environmentId,
            oldPath: dialog.entry.path,
            newPath: renamed.path,
          });
          await invalidateFileMutation(queryClient, {
            environmentId: dialog.environmentId,
            paths: [dialog.entry.path, renamed.path],
            directories: [parentOf(dialog.entry.path), parentOf(renamed.path)],
            includeRecent: true,
            includeShares: true,
          });
          if (openFilePath === dialog.entry.path) {
            props.setPlace(searchFromLocation(location, renamed.path));
          } else if (selectedId === dialog.entry.path) {
            props.select(renamed.path);
          }
        }}
      />
      <NameDialog
        open={dialog.type === "projectRename"}
        title="Rename project"
        description="The folder keeps its name."
        initialName={dialog.type === "projectRename" ? dialog.project.name : ""}
        confirmLabel="Rename"
        onOpenChange={(open) => !open && onClose()}
        onSubmit={async (name) => {
          if (dialog.type !== "projectRename") return;
          const title = name.trim();
          if (!title || title === dialog.project.name) return;
          // Every computer the project is on gets the new name.
          const reachable = dialog.project.members.filter((entry) => entry.online);
          if (reachable.length === 0) throw new Error("The project's computers are offline.");
          await Promise.all(
            reachable.map((entry) =>
              readEnvironmentApi(entry.environmentId)?.orchestration.dispatchCommand({
                type: "project.meta.update",
                commandId: newCommandId(),
                projectId: entry.projectId as ProjectSettingsTarget["projectId"],
                title,
              }),
            ),
          );
        }}
      />
      <DeleteDialog
        open={dialog.type === "delete"}
        entries={dialog.type === "delete" ? [dialog.entry] : []}
        onOpenChange={(open) => !open && onClose()}
        onConfirm={async () => {
          if (dialog.type !== "delete") return;
          dispatchFlushDocumentBuffers(dialog.entry.path);
          const result = await filesApi(dialog.environmentId).delete({
            paths: [dialog.entry.path],
          });
          await invalidateFileMutation(queryClient, {
            environmentId: dialog.environmentId,
            paths: [dialog.entry.path],
            directories: [parentOf(dialog.entry.path)],
            includeRecent: true,
            includeShares: result.revokedShares > 0,
          });
          if (openFilePath === dialog.entry.path) props.setPlace(searchFromLocation(location));
          toastManager.add({ type: "success", title: `Deleted “${dialog.entry.name}”` });
        }}
      />
      {dialog.type === "move" ? (
        <MoveFor
          environmentId={dialog.environmentId}
          entry={dialog.entry}
          onClose={onClose}
          onMoved={(moved) => {
            void invalidateFileMutation(queryClient, {
              environmentId: dialog.environmentId,
              paths: [dialog.entry.path, moved],
              directories: [parentOf(dialog.entry.path), parentOf(moved)],
              includeRecent: true,
              includeShares: true,
            });
            if (openFilePath === dialog.entry.path) {
              const movedLocation = props.locationOfFsPath(dialog.environmentId, parentOf(moved));
              props.setPlace(searchFromLocation(movedLocation, moved));
            }
          }}
        />
      ) : null}
      <ShareDialog
        open={dialog.type === "share"}
        environmentId={dialog.type === "share" ? dialog.environmentId : null}
        entry={dialog.type === "share" ? dialog.entry : null}
        onOpenChange={(open) => !open && onClose()}
      />
      <DriveShareDialog
        environmentId={hand}
        target={dialog.type === "driveShare" ? { key: dialog.key, name: dialog.name } : null}
        onOpenChange={(open) => !open && onClose()}
      />
      <AlertDialog open={dialog.type === "driveDelete"} onOpenChange={(open) => !open && onClose()}>
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Delete “{dialog.type === "driveDelete" ? dialog.name : ""}”?
            </AlertDialogTitle>
            <AlertDialogDescription>It goes from Uno Drive for good.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button
              variant="destructive"
              onClick={() => {
                if (dialog.type !== "driveDelete" || driveBucket === null || !hand) return;
                const { key, name } = dialog;
                onClose();
                void filesApi(hand)
                  .cloudDelete({ bucketId: driveBucket, key })
                  .then(
                    () => {
                      toastManager.add({ type: "success", title: `Deleted “${name}”` });
                      void queryClient.invalidateQueries({ queryKey: ["files", "cloud"] });
                    },
                    (error: unknown) =>
                      toastManager.add({
                        type: "error",
                        title: "Couldn't delete",
                        description: errorText(error),
                      }),
                  );
              }}
            >
              Delete
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
      <ProjectSettingsDialog
        target={dialog.type === "projectSettings" ? dialog.target : null}
        onClose={onClose}
      />
    </>
  );
}

/** Move to…: the folder picker of Files, from the computer's home. */
function MoveFor(props: {
  readonly environmentId: EnvironmentId;
  readonly entry: FilesEntry;
  readonly onClose: () => void;
  readonly onMoved: (path: string) => void;
}) {
  const home = useQuery(filesListQueryOptions(props.environmentId, null, false));
  const root = home.data?.rootPath;
  if (!root) return null;
  return (
    <MoveDialog
      open
      environmentId={props.environmentId}
      rootPath={root}
      startPath={parentOf(props.entry.path)}
      entries={[props.entry]}
      onOpenChange={(open) => !open && props.onClose()}
      onMove={async (destination) => {
        dispatchFlushDocumentBuffers(props.entry.path);
        const result = await filesApi(props.environmentId).move({
          paths: [props.entry.path],
          destinationPath: destination,
        });
        const movedPath = result.entries[0]?.path ?? props.entry.path;
        dispatchFilePathChanged({
          environmentId: props.environmentId,
          oldPath: props.entry.path,
          newPath: movedPath,
        });
        props.onMoved(movedPath);
      }}
    />
  );
}
