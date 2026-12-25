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

export type UpdateCancellationToken = NonNullable<UpdateCheckResult["cancellationToken"]>;

/** What this needs of `AppUpdater` and is not in its public types. */
interface UpdaterInternals {
  downloadedUpdateHelper: DownloadedUpdateHelper | null;
  getOrCreateDownloadHelper(): Promise<DownloadedUpdateHelper>;
  doDownloadUpdate(options: unknown): Promise<unknown>;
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
    await FS.copyFile(helper.file, base).catch(() => FS.rm(base, { force: true }));
  }
}

export interface UpdateReplacement {
  /** Like `AppUpdater.downloadUpdate`: rejects when the newer version didn't come. */
  readonly done: Promise<void>;
  /**
   * Gives the newer version up, for a restart that must not wait. Resolves with
   * the updater on an update that is whole: the ready one, or the newer if it
   * was just finished. A download that doesn't react within `limitMs` is
   * abandoned: whatever it comes to later, the updater doesn't hear of it.
   */
  readonly stop: (limitMs?: number) => Promise<void>;
}

export const STOP_LIMIT_MS = 5_000;

/** The newer version's own helper: lets no abandoned download become the update. */
class NextUpdateHelper extends DownloadedUpdateHelper {
  abandoned = false;

  // The first thing `executeDownload` does with a complete file, before a Mac
  // closes the local server of the ready update.
  override setDownloadedFile(
    ...args: Parameters<DownloadedUpdateHelper["setDownloadedFile"]>
  ): Promise<void> {
    if (this.abandoned) return Promise.reject(new Error("The download was abandoned."));
    return super.setDownloadedFile(...args);
  }
}

/** Downloads the version the last check found; the ready update can be installed throughout. */
export function replaceReadyUpdate(
  updater: AppUpdater,
  version: string,
  cancellationToken: UpdateCancellationToken,
): UpdateReplacement {
  const internals = internalsOf(updater);
  let ready: DownloadedUpdateHelper | null = null;
  let next: NextUpdateHelper | null = null;
  const backToReady = () => {
    if (next !== null && internals.downloadedUpdateHelper === next) {
      internals.downloadedUpdateHelper = ready;
    }
  };

  const run = async () => {
    ready = await internals.getOrCreateDownloadHelper();
    const cacheDir = mainCacheDir(ready);
    const folder = `${NEXT_FOLDER_PREFIX}${version}`;
    const helper = new NextUpdateHelper(Path.join(cacheDir, folder));
    next = helper;
    // Stopped before it began.
    if (cancellationToken.cancelled) return cancelled(cancellationToken);

    const differentialWasDisabled = updater.disableDifferentialDownload;
    const downloadOfUpdater = internals.doDownloadUpdate;
    internals.downloadedUpdateHelper = helper;
    // A difference is counted against files of the main folder, and a Mac would
    // keep one more copy of the update for the next one.
    updater.disableDifferentialDownload = true;
    // The updater says "error" about anything but a cancellation, and a restart
    // takes that for its own failure: an abandoned download ends as cancelled.
    internals.doDownloadUpdate = (options) =>
      downloadOfUpdater
        .call(updater, options)
        .catch((error: unknown) =>
          helper.abandoned ? cancelled(cancellationToken) : Promise.reject(error),
        );
    let download: Promise<unknown>;
    try {
      // Reads the two above before it returns.
      download = updater.downloadUpdate(cancellationToken);
    } finally {
      internals.doDownloadUpdate = downloadOfUpdater;
      updater.disableDifferentialDownload = differentialWasDisabled;
    }
    try {
      await download;
    } catch (error) {
      backToReady();
      await FS.rm(helper.cacheDir, { recursive: true, force: true }).catch(() => undefined);
      throw error;
    }
    // After a restart that failed Squirrel may still hold the older app prepared:
    // the next one must fetch from the new local server.
    if (internals.squirrelDownloadedUpdate) internals.squirrelDownloadedUpdate = false;
    await rememberForNextStart(cacheDir, helper).catch(() => undefined);
    await removeNextFolders(cacheDir, folder);
  };

  const done = run();
  const settled = done.then(
    () => undefined,
    () => undefined,
  );
  return {
    done,
    stop: async (limitMs = STOP_LIMIT_MS) => {
      cancellationToken.cancel();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => {
        timer = setTimeout(() => resolve("late"), limitMs);
      });
      const outcome = await Promise.race([settled, late]);
      clearTimeout(timer);
      // Late, but with the file whole: only housekeeping is left, it is the update now.
      if (outcome !== "late" || (next !== null && next.file !== null)) return;
      if (next !== null) next.abandoned = true;
      backToReady();
    },
  };
}

/** Rejects with the updater's own cancellation error. */
function cancelled(token: UpdateCancellationToken): Promise<never> {
  return token.createPromise<never>(() => undefined);
}

/** At start: folders of downloads that were installed, or cut off by a quit. */
export async function removeReplacementLeftovers(updater: AppUpdater): Promise<void> {
  const helper = await internalsOf(updater).getOrCreateDownloadHelper();
  await removeNextFolders(mainCacheDir(helper), null);
}
