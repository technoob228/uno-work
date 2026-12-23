/**
 * Files dragged with the mouse: onto a folder of the same computer (they move),
 * or onto a chat or a bot (they are attached, see `chatDrop.ts`).
 */
import type { EnvironmentId } from "@t3tools/contracts";
import type { QueryClient } from "@tanstack/react-query";

import {
  dispatchFilePathChanged,
  filesApi,
  invalidateFileMutation,
  readFileBytes,
} from "../files/filesApi";
import { markCopied } from "../chat/chatBoxFiles";
import { toastManager } from "../ui/toast";
import type { FinderItem } from "./useFinderData";

export const FILE_DRAG_TYPE = "application/x-uno-files2";

export interface DraggedFiles {
  readonly environmentId: string;
  readonly paths: readonly string[];
  /** Those of them that are folders: a chat takes files only. */
  readonly folders: readonly string[];
}

const parentOfPath = (path: string) => path.slice(0, path.lastIndexOf("/")) || "/";
const nameOfPath = (path: string) => path.slice(path.lastIndexOf("/") + 1);

export function writeFileDrag(data: DataTransfer, dragged: DraggedFiles): void {
  data.setData(FILE_DRAG_TYPE, JSON.stringify(dragged));
  // A folder moves it, a chat takes a copy.
  data.effectAllowed = "copyMove";
}

export function readDraggedFiles(data: DataTransfer): DraggedFiles | null {
  try {
    const dragged = JSON.parse(data.getData(FILE_DRAG_TYPE)) as DraggedFiles;
    return typeof dragged.environmentId === "string" && dragged.paths.length > 0 ? dragged : null;
  } catch {
    return null;
  }
}

/** What of it can go into `folder`: not another computer's, not itself, not what is there already. */
export function readFileDrag(data: DataTransfer, folder: FinderItem): DraggedFiles | null {
  const target = folder.target;
  if (target.type !== "fs" || !folder.isFolder) return null;
  const moved = readDraggedFiles(data);
  if (!moved || moved.environmentId !== target.environmentId) return null;
  if (moved.paths.some((path) => target.path === path || target.path.startsWith(`${path}/`))) {
    return null;
  }
  const paths = moved.paths.filter((path) => parentOfPath(path) !== target.path);
  return paths.length > 0 ? { ...moved, paths } : null;
}

export interface MovedFiles {
  readonly environmentId: EnvironmentId;
  readonly folder: string;
  /** Where each one is now, by where it was. */
  readonly paths: ReadonlyMap<string, string>;
}

/** Moves them and says so; null when it couldn't. */
export async function moveDraggedFiles(
  queryClient: QueryClient,
  moved: DraggedFiles,
  folder: FinderItem,
): Promise<MovedFiles | null> {
  if (folder.target.type !== "fs") return null;
  const { environmentId, path: destination } = folder.target;
  const what =
    moved.paths.length === 1 ? `“${nameOfPath(moved.paths[0]!)}”` : `${moved.paths.length} items`;
  try {
    const paths = await moveFiles(queryClient, environmentId, moved.paths, destination);
    toastManager.add({ type: "success", title: `Moved ${what} to “${folder.name}”` });
    return { environmentId, folder: destination, paths };
  } catch (error) {
    toastManager.add({
      type: "error",
      title: `Couldn't move ${moved.paths.length > 1 ? `all ${what}` : what}`,
      description: error instanceof Error ? error.message : String(error),
    });
    return null;
  }
}

/** Moves files and tells every open view; where each one is now, by where it was. */
export async function moveFiles(
  queryClient: QueryClient,
  environmentId: EnvironmentId,
  paths: readonly string[],
  destination: string,
): Promise<ReadonlyMap<string, string>> {
  const refresh = (changed: readonly string[]) =>
    invalidateFileMutation(queryClient, {
      environmentId,
      paths: changed,
      directories: [...new Set(paths.map(parentOfPath)), destination],
      includeRecent: true,
      includeShares: true,
    });
  const result = await filesApi(environmentId)
    .move({ paths: [...paths], destinationPath: destination })
    .catch((error: unknown) => {
      // It may have stopped midway: some of them are in the new folder already.
      void refresh(paths);
      throw error;
    });
  const now = new Map(
    paths.map((path, index) => [
      path,
      result.entries[index]?.path ?? `${destination}/${nameOfPath(path)}`,
    ]),
  );
  for (const [oldPath, newPath] of now) dispatchFilePathChanged({ environmentId, oldPath, newPath });
  await refresh([...now.keys(), ...now.values()]);
  return now;
}

const PICTURE_TYPES: Readonly<Record<string, string>> = {
  gif: "image/gif",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

/** A chat takes them as if they came from the desktop; folders stay where they are. */
export async function filesForChat(dragged: DraggedFiles): Promise<File[]> {
  if (dragged.folders.length > 0) {
    toastManager.add({
      type: "info",
      title: "Folders can't be attached",
      description: "Drag the files inside instead.",
    });
  }
  const read = await Promise.all(
    dragged.paths
      .filter((path) => !dragged.folders.includes(path))
      .map(async (path) => {
        const name = nameOfPath(path);
        try {
          const bytes = await readFileBytes(dragged.environmentId as EnvironmentId, path);
          const type = PICTURE_TYPES[name.slice(name.lastIndexOf(".") + 1).toLowerCase()] ?? "";
          return [markCopied(new File([bytes], name, { type }))];
        } catch (error) {
          toastManager.add({
            type: "error",
            title: `Couldn't attach “${name}”`,
            description: error instanceof Error ? error.message : String(error),
          });
          return [];
        }
      }),
  );
  return read.flat();
}
