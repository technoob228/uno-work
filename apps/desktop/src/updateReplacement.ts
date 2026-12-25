/**
 * Downloads a newer update while an older one is already downloaded and waits
 * for a restart, without losing the older one until the newer is whole.
 *
 * electron-updater 6.8.3 can't do that by itself: `AppUpdater.executeDownload`
 * asks `DownloadedUpdateHelper.validateDownloadedPath` first, and that empties
 * the `pending` folder as soon as the checksum differs — the ready update is
 * gone before the first byte of the new one. A failed download then calls
 * `DownloadedUpdateHelper.clear()`, so `BaseUpdater.install` (Windows, Linux)
 * has no file to run, and on a Mac the local server Squirrel reads from
 * (`MacUpdater.updateDownloaded`) serves a file that isn't there.
 *
 * So the newer version gets a folder and a helper of its own. The ready one
 * keeps its file, its helper and, on a Mac, its local server: `MacUpdater`
 * closes that one only after the new file is complete. Squirrel.Mac itself
 * isn't involved until the restart: with `autoInstallOnAppQuit = false`
 * `MacUpdater` only points it at the local server, and `quitAndInstall` is what
 * makes it fetch and prepare the app.
 *
 * @module updateReplacement
 */
import * as FS from "node:fs/promises";
import * as Path from "node:path";

import type { AppUpdater, UpdateCheckResult } from "electron-updater";
import { DownloadedUpdateHelper } from "electron-updater/out/DownloadedUpdateHelper.js";

type CancellationToken = NonNullable<UpdateCheckResult["cancellationToken"]>;

/** What this needs of `AppUpdater` and is not in its public types. */
interface UpdaterInternals {
  downloadedUpdateHelper: DownloadedUpdateHelper | null;
  getOrCreateDownloadHelper(): Promise<DownloadedUpdateHelper>;
  /** `MacUpdater`: Squirrel has prepared an app, so `quitAndInstall` installs that one. */
  squirrelDownloadedUpdate?: boolean;
}

const internalsOf = (updater: AppUpdater) => updater as unknown as UpdaterInternals;

const NEXT_FOLDER_PREFIX = "next-";

/** The updater's own cache folder: a newer version's folder lies inside it. */
function mainCacheDir(helper: DownloadedUpdateHelper): string {
  return Path.basename(helper.cacheDir).startsWith(NEXT_FOLDER_PREFIX)
    ? Path.dirname(helper.cacheDir)
    : helper.cacheDir;
}

async function removeNextFolders(cacheDir: string, keep: string | null): Promise<void> {
  const names = await FS.readdir(cacheDir).catch((): string[] => []);
  await Promise.all(
    names
      .filter((name) => name.startsWith(NEXT_FOLDER_PREFIX) && name !== keep)
      .map((name) =>
        FS.rm(Path.join(cacheDir, name), { recursive: true, force: true }).catch(() => undefined),
      ),
  );
}

/**
 * Puts the finished download where the updater looks after a start, so that a
 * person who quits instead of restarting doesn't download it again. Hard links:
 * no second copy on the disk. Best effort, the restart doesn't need it.
 */
async function rememberForNextStart(cacheDir: string, helper: DownloadedUpdateHelper) {
  const pending = Path.join(cacheDir, "pending");
  await FS.rm(pending, { recursive: true, force: true });
  await FS.mkdir(pending, { recursive: true });
  for (const name of await FS.readdir(helper.cacheDirForPendingUpdate)) {
    await FS.link(Path.join(helper.cacheDirForPendingUpdate, name), Path.join(pending, name));
  }
  // The Mac's base for differential downloads (`MacUpdater.doDownloadUpdate`).
  // A real copy: the updater later writes over this file in place.
  const base = Path.join(cacheDir, "update.zip");
  if (helper.file !== null && (await FS.stat(base).catch(() => null)) !== null) {
    await FS.rm(Path.join(cacheDir, "current.blockmap"), { force: true });
    await FS.copyFile(helper.file, base);
  }
}

/**
 * Downloads the version the last check found. Throws like
 * `AppUpdater.downloadUpdate`; the ready update can be installed throughout and
 * after a failure.
 */
export async function downloadBesideReadyUpdate(
  updater: AppUpdater,
  version: string,
  cancellationToken?: CancellationToken,
): Promise<void> {
  const internals = internalsOf(updater);
  const ready = await internals.getOrCreateDownloadHelper();
  const cacheDir = mainCacheDir(ready);
  const folder = `${NEXT_FOLDER_PREFIX}${version}`;
  const next = new DownloadedUpdateHelper(Path.join(cacheDir, folder));
  const differentialWasDisabled = updater.disableDifferentialDownload;

  internals.downloadedUpdateHelper = next;
  // A difference is counted against files of the main folder, and a Mac would
  // keep one more copy of the update for the next one.
  updater.disableDifferentialDownload = true;
  try {
    await updater.downloadUpdate(cancellationToken);
  } catch (error) {
    internals.downloadedUpdateHelper = ready;
    await FS.rm(next.cacheDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  } finally {
    updater.disableDifferentialDownload = differentialWasDisabled;
  }
  // After a restart that failed Squirrel may still hold the older app prepared:
  // the next one must fetch from the new local server.
  if (internals.squirrelDownloadedUpdate) internals.squirrelDownloadedUpdate = false;
  await rememberForNextStart(cacheDir, next).catch(() => undefined);
  await removeNextFolders(cacheDir, folder);
}

/** At start: folders of downloads that were installed, or cut off by a quit. */
export async function removeReplacementLeftovers(updater: AppUpdater): Promise<void> {
  const helper = await internalsOf(updater).getOrCreateDownloadHelper();
  await removeNextFolders(mainCacheDir(helper), null);
}
