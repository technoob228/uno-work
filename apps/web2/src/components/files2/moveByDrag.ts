/** A file dragged with the mouse onto a folder of the same computer. */
import type { EnvironmentId } from "@t3tools/contracts";
import type { QueryClient } from "@tanstack/react-query";

import { dispatchFilePathChanged, filesApi, invalidateFileMutation } from "../files/filesApi";
import { toastManager } from "../ui/toast";
import type { FinderItem } from "./useFinderData";

export const FILE_DRAG_TYPE = "application/x-uno-files2";

export interface DraggedFile {
  readonly environmentId: string;
  readonly path: string;
}

/** The dragged file, or null when it can't go into `folder` (another computer, itself, its own parent). */
export function readFileDrag(data: DataTransfer, folder: FinderItem): DraggedFile | null {
  const target = folder.target;
  if (target.type !== "fs" || !folder.isFolder) return null;
  try {
    const moved = JSON.parse(data.getData(FILE_DRAG_TYPE)) as DraggedFile;
    if (moved.environmentId !== target.environmentId) return null;
    if (target.path === moved.path || target.path.startsWith(`${moved.path}/`)) return null;
    if (moved.path.slice(0, moved.path.lastIndexOf("/")) === target.path) return null;
    return moved;
  } catch {
    return null;
  }
}

/** Moves it and says so; where it is now, or null when it couldn't. */
export async function moveDraggedFile(
  queryClient: QueryClient,
  moved: DraggedFile,
  folder: FinderItem,
): Promise<{
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  readonly path: string;
} | null> {
  if (folder.target.type !== "fs") return null;
  const { environmentId, path: destination } = folder.target;
  const slash = moved.path.lastIndexOf("/");
  const name = moved.path.slice(slash + 1);
  try {
    const result = await filesApi(environmentId).move({
      paths: [moved.path],
      destinationPath: destination,
    });
    const newPath = result.entries[0]?.path ?? `${destination}/${name}`;
    dispatchFilePathChanged({ environmentId, oldPath: moved.path, newPath });
    await invalidateFileMutation(queryClient, {
      environmentId,
      paths: [moved.path, newPath],
      directories: [moved.path.slice(0, slash) || "/", destination],
      includeRecent: true,
      includeShares: true,
    });
    toastManager.add({ type: "success", title: `Moved “${name}” to “${folder.name}”` });
    return { environmentId, folder: destination, path: newPath };
  } catch (error) {
    toastManager.add({
      type: "error",
      title: `Couldn't move “${name}”`,
      description: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}
