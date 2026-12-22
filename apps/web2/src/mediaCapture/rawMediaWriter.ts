/**
 * Unified raw media writer (voice, screen, standalone camera):
 *
 * 1. Saves the full-quality raw file locally first via chunked `projects.writeFile`
 *    so large clips never silently drop and the local path is guaranteed even if
 *    Uno Drive is slow or offline:
 *    - Active project cwd known → `<projectCwd>/.uno/media/YYYY-MM/<file>`
 *    - No active project        → `<filesRoot>/Recordings/YYYY-MM/<file>`
 * 2. When saving inside a git project, quietly adds `.uno/media/` to
 *    `.git/info/exclude` (preferred — keeps `git status` clean without touching
 *    tracked files; falls back to `.gitignore` only if writing `info/exclude`
 *    fails; never touches non-git folders and never blocks saving).
 * 3. Copies the saved file into Uno Drive (`Recordings/YYYY-MM/<file>`) with
 *    `removeSource: false`, so the local Mac / project copy stays on disk while
 *    cloud bots also receive a `drive_key` and optional share link.
 *
 * @module mediaCapture/rawMediaWriter
 */
import { type ProjectUploadWriteInput, uploadFilesIntoDirectory } from "../projectUpload";
import { driveSpaceProblem } from "../screenRecording/recordingLogic";

export const PROJECT_MEDIA_DIR = ".uno/media";
export const FALLBACK_MEDIA_DIR = "Recordings";
export const MEDIA_GIT_EXCLUDE_LINE = ".uno/media/";
const DRIVE_SYNC_STAGING_DIR = ".uno-recordings/drive-sync";

export interface RawMediaDriveInfo {
  readonly available: boolean;
  readonly message: string | null;
  readonly bucketId: number | null;
  readonly usedBytes: number;
  readonly quotaBytes: number;
}

export interface RawMediaWriterDeps {
  /** Home / files root on the target environment, absolute (e.g. `/Users/me`). */
  readonly homePath: () => Promise<string>;
  readonly writeFile: (input: ProjectUploadWriteInput) => Promise<unknown>;
  /** Optional text/file reader for checking git metadata without side effects. */
  readonly readFile?: (input: {
    path: string;
    maxBytes?: number;
  }) => Promise<{ content: string; encoding: "utf8" | "base64" }>;
  /** Optional folder existence probe (fallback when `readFile` is absent). */
  readonly folderExists?: (path: string) => Promise<boolean>;
  readonly driveState?: () => Promise<RawMediaDriveInfo>;
  readonly copyToCloud?: (input: {
    paths: string[];
    bucketId: number;
    prefix: string;
    removeSource: boolean;
  }) => Promise<{ files: number; skipped: ReadonlyArray<{ name: string; reason: string }> }>;
  readonly shareCreate?: (input: {
    key: string;
    expiresInHours?: number;
  }) => Promise<{ url: string | null; expiresAt?: string | null }>;
  readonly removePaths?: (paths: string[]) => Promise<unknown>;
}

export type GitExcludeOutcome =
  | "already-excluded"
  | "git-exclude"
  | "gitignore"
  | "not-git"
  | "skipped"
  | "failed";

export interface RawMediaDestination {
  readonly targetRoot: string;
  readonly relativeDir: string;
  readonly relativePath: string;
  readonly localPath: string;
  readonly inProject: boolean;
  readonly yearMonth: string;
  readonly drivePrefix: string;
  readonly driveKey: string;
}

export interface RawMediaLocalResult extends RawMediaDestination {
  readonly homePath: string;
  readonly gitExclude: GitExcludeOutcome;
}

export interface RawMediaDriveResult {
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
  readonly shareExpiresAt: string | null;
  readonly error: string | null;
}

export interface RawMediaSaveResult extends Omit<RawMediaLocalResult, "driveKey"> {
  readonly driveKey: string | null;
  readonly shareUrl: string | null;
  readonly shareExpiresAt: string | null;
  readonly driveError: string | null;
}

const pad2 = (value: number) => String(value).padStart(2, "0");

/** Local `YYYY-MM` bucket folder name (matches macOS/recording local timestamps). */
export function mediaYearMonth(date: Date): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}`;
}

function stripTrailingSlashes(path: string): string {
  if (path === "/") return "/";
  return path.replace(/\/+$/, "");
}

function normalizePosixPath(raw: string): string {
  const posix = raw.replaceAll("\\", "/");
  const absolute = posix.startsWith("/");
  const segments: string[] = [];
  for (const part of posix.split("/")) {
    if (!part || part === ".") continue;
    if (part === "..") {
      if (segments.length > 0 && segments.at(-1) !== "..") {
        segments.pop();
      } else if (!absolute) {
        segments.push("..");
      }
      continue;
    }
    segments.push(part);
  }
  const joined = segments.join("/");
  return absolute ? `/${joined}` : joined || ".";
}

function joinPosix(base: string, rel: string): string {
  const cleanBase = stripTrailingSlashes(base.replaceAll("\\", "/"));
  const cleanRel = rel.replaceAll("\\", "/").replace(/^\/+/, "");
  if (!cleanRel) return cleanBase;
  return cleanBase === "/" ? `/${cleanRel}` : `${cleanBase}/${cleanRel}`;
}

function resolvePosix(base: string, target: string): string {
  const posix = target.replaceAll("\\", "/");
  if (posix.startsWith("/")) return normalizePosixPath(posix);
  return normalizePosixPath(joinPosix(base, posix));
}

function expandHome(path: string, homePath: string): string {
  const trimmed = path.trim();
  if (trimmed === "~") return normalizePosixPath(homePath);
  if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
    return normalizePosixPath(joinPosix(homePath, trimmed.slice(2)));
  }
  return normalizePosixPath(trimmed);
}

/** True when `candidate` is inside `root` (lexical POSIX check after normalization). */
export function isPathInsideRoot(candidate: string, root: string): boolean {
  const normCandidate = normalizePosixPath(candidate);
  const normRoot = normalizePosixPath(root);
  if (normCandidate === normRoot) return true;
  const prefix = normRoot === "/" ? "/" : `${normRoot}/`;
  return normCandidate.startsWith(prefix);
}

/**
 * Resolves where a raw media file lands locally and in Uno Drive:
 * - Active project cwd → `<projectCwd>/.uno/media/YYYY-MM/<fileName>`
 * - Fallback           → `<homePath>/Recordings/YYYY-MM/<fileName>`
 * - Drive              → `Recordings/YYYY-MM/<fileName>`
 */
export function resolveRawMediaDestination(input: {
  readonly projectCwd?: string | null | undefined;
  readonly homePath: string;
  readonly date: Date;
  readonly fileName: string;
  readonly drivePrefixOverride?: string | null | undefined;
}): RawMediaDestination {
  const yearMonth = mediaYearMonth(input.date);
  const normalizedHome = normalizePosixPath(input.homePath);
  const rawProject = input.projectCwd?.trim() ?? "";
  const inProject = rawProject.length > 0;
  const targetRoot = inProject ? expandHome(rawProject, normalizedHome) : normalizedHome;
  const relativeDir = inProject
    ? `${PROJECT_MEDIA_DIR}/${yearMonth}`
    : `${FALLBACK_MEDIA_DIR}/${yearMonth}`;
  const relativePath = `${relativeDir}/${input.fileName}`;
  const localPath = joinPosix(targetRoot, relativePath);
  const rawPrefix = input.drivePrefixOverride?.trim();
  const drivePrefix = rawPrefix
    ? rawPrefix.endsWith("/")
      ? rawPrefix
      : `${rawPrefix}/`
    : `${FALLBACK_MEDIA_DIR}/${yearMonth}/`;
  return {
    targetRoot,
    relativeDir,
    relativePath,
    localPath,
    inProject,
    yearMonth,
    drivePrefix,
    driveKey: `${drivePrefix}${input.fileName}`,
  };
}

function hasMediaExcludeEntry(content: string): boolean {
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (
      trimmed === ".uno/media/" ||
      trimmed === ".uno/media" ||
      trimmed === "/.uno/media/" ||
      trimmed === "/.uno/media" ||
      trimmed === ".uno/" ||
      trimmed === ".uno" ||
      trimmed === "/.uno/" ||
      trimmed === "/.uno"
    ) {
      return true;
    }
  }
  return false;
}

function appendExcludeEntry(existing: string): string {
  if (existing.length === 0) return `${MEDIA_GIT_EXCLUDE_LINE}\n`;
  const needsNewline = !existing.endsWith("\n");
  return `${existing}${needsNewline ? "\n" : ""}${MEDIA_GIT_EXCLUDE_LINE}\n`;
}

async function readTextIfExists(
  deps: Pick<RawMediaWriterDeps, "readFile">,
  path: string,
): Promise<string | null> {
  if (!deps.readFile) return null;
  try {
    const res = await deps.readFile({ path, maxBytes: 256 * 1024 });
    if (res.encoding === "utf8") return res.content;
    return null;
  } catch {
    return null;
  }
}

async function writeGitignoreFallback(
  projectCwd: string,
  deps: Pick<RawMediaWriterDeps, "readFile" | "writeFile">,
): Promise<GitExcludeOutcome> {
  try {
    const existing = (await readTextIfExists(deps, joinPosix(projectCwd, ".gitignore"))) ?? "";
    if (hasMediaExcludeEntry(existing)) return "already-excluded";
    await deps.writeFile({
      cwd: projectCwd,
      relativePath: ".gitignore",
      contents: appendExcludeEntry(existing),
      encoding: "utf8",
    });
    return "gitignore";
  } catch {
    return "failed";
  }
}

/**
 * Best-effort git ignore for `<projectCwd>/.uno/media/`:
 * - Prefers `.git/info/exclude` (or the common gitdir's `info/exclude` in a
 *   git worktree) so `git status` stays completely clean.
 * - Falls back to `.gitignore` only if `projectCwd` is confirmed to be a git
 *   repo and writing `info/exclude` failed.
 * - Leaves non-git directories completely untouched and never throws.
 */
export async function ensureGitMediaExcluded(
  projectCwd: string,
  deps: Pick<RawMediaWriterDeps, "readFile" | "writeFile" | "folderExists">,
): Promise<GitExcludeOutcome> {
  if (!deps.readFile && !deps.folderExists) return "skipped";
  const root = stripTrailingSlashes(normalizePosixPath(projectCwd));
  try {
    // 1. Standard git repository with an existing `.git/info/exclude`.
    const existingExclude = await readTextIfExists(deps, joinPosix(root, ".git/info/exclude"));
    if (existingExclude !== null) {
      if (hasMediaExcludeEntry(existingExclude)) return "already-excluded";
      try {
        await deps.writeFile({
          cwd: root,
          relativePath: ".git/info/exclude",
          contents: appendExcludeEntry(existingExclude),
          encoding: "utf8",
        });
        return "git-exclude";
      } catch {
        return await writeGitignoreFallback(root, deps);
      }
    }

    // 2. Standard git repository without `.git/info/exclude` yet (confirmed via `.git/HEAD`).
    const gitHead = await readTextIfExists(deps, joinPosix(root, ".git/HEAD"));
    if (gitHead !== null) {
      try {
        await deps.writeFile({
          cwd: root,
          relativePath: ".git/info/exclude",
          contents: appendExcludeEntry(""),
          encoding: "utf8",
        });
        return "git-exclude";
      } catch {
        return await writeGitignoreFallback(root, deps);
      }
    }

    // 3. Git worktree or submodule (`.git` is a file containing `gitdir: <path>`).
    const gitFile = await readTextIfExists(deps, joinPosix(root, ".git"));
    if (gitFile !== null) {
      const match = /^gitdir:\s*(.+)$/im.exec(gitFile);
      if (match?.[1]) {
        const gitDir = resolvePosix(root, match[1].trim());
        const commondirText = await readTextIfExists(deps, joinPosix(gitDir, "commondir"));
        const excludeDir = commondirText?.trim()
          ? resolvePosix(gitDir, commondirText.trim())
          : gitDir;
        const worktreeExclude =
          (await readTextIfExists(deps, joinPosix(excludeDir, "info/exclude"))) ?? "";
        if (hasMediaExcludeEntry(worktreeExclude)) return "already-excluded";
        try {
          await deps.writeFile({
            cwd: excludeDir,
            relativePath: "info/exclude",
            contents: appendExcludeEntry(worktreeExclude),
            encoding: "utf8",
          });
          return "git-exclude";
        } catch {
          return await writeGitignoreFallback(root, deps);
        }
      }
    }

    // 4. Fallback directory probe when `readFile` wasn't provided.
    if (!deps.readFile && deps.folderExists) {
      const hasGitDir = await deps.folderExists(joinPosix(root, ".git")).catch(() => false);
      if (hasGitDir) {
        try {
          await deps.writeFile({
            cwd: root,
            relativePath: ".git/info/exclude",
            contents: appendExcludeEntry(""),
            encoding: "utf8",
          });
          return "git-exclude";
        } catch {
          return await writeGitignoreFallback(root, deps);
        }
      }
    }

    return "not-git";
  } catch {
    return "failed";
  }
}

function errorMessage(error: unknown, fallback: string): string {
  if (error instanceof DOMException && error.name === "AbortError") return "Stopped.";
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  if (typeof error === "object" && error && "message" in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === "string" && message.trim()) return message.trim();
  }
  return fallback;
}

/**
 * Where a raw media file will be written locally (the git exclude is set up
 * now), without writing it: a recording that is written while it goes on
 * (`GrowingFile`) needs its path before the first byte.
 */
export async function prepareRawMediaLocal(
  deps: Pick<RawMediaWriterDeps, "homePath" | "readFile" | "writeFile" | "folderExists">,
  input: {
    readonly fileName: string;
    readonly projectCwd?: string | null | undefined;
    readonly date?: Date;
    readonly drivePrefixOverride?: string | null | undefined;
  },
): Promise<RawMediaLocalResult> {
  const home = normalizePosixPath(await deps.homePath());
  const dest = resolveRawMediaDestination({
    projectCwd: input.projectCwd,
    homePath: home,
    date: input.date ?? new Date(),
    fileName: input.fileName,
    drivePrefixOverride: input.drivePrefixOverride,
  });
  const gitExclude: GitExcludeOutcome = dest.inProject
    ? await ensureGitMediaExcluded(dest.targetRoot, deps)
    : "skipped";
  return { ...dest, homePath: home, gitExclude };
}

/**
 * Step 1: Write raw media file locally via chunked `projects.writeFile`.
 * Guarantees the local copy exists on disk before any cloud sync runs.
 */
export async function writeRawMediaLocal(
  deps: RawMediaWriterDeps,
  input: {
    readonly blob: Blob;
    readonly fileName: string;
    readonly projectCwd?: string | null | undefined;
    readonly date?: Date;
    readonly drivePrefixOverride?: string | null | undefined;
    readonly onProgress?: (fraction: number) => void;
    readonly signal?: AbortSignal;
  },
): Promise<RawMediaLocalResult> {
  const { homePath: home, gitExclude, ...dest } = await prepareRawMediaLocal(deps, input);

  const result = await uploadFilesIntoDirectory(
    { writeFile: deps.writeFile },
    {
      targetDir: dest.targetRoot,
      files: [{ relativePath: dest.relativePath, size: input.blob.size, blob: input.blob }],
      filterIgnored: false,
      ...(input.onProgress
        ? {
            onProgress: (progress) =>
              input.onProgress?.(
                progress.totalBytes > 0 ? progress.sentBytes / progress.totalBytes : 1,
              ),
          }
        : {}),
      ...(input.signal ? { signal: input.signal } : {}),
    },
  );
  if (result.uploadedFiles !== 1) {
    throw new Error("Couldn't save the recording locally.");
  }

  return {
    ...dest,
    homePath: home,
    gitExclude,
  };
}

/**
 * Step 2: Copy a locally saved raw media file into Uno Drive with
 * `removeSource: false` so the local copy stays on disk.
 *
 * If the local project lives outside `homePath` (where `files.cloud.copyToCloud`
 * enforces home-root containment), stages a short-lived temp copy under
 * `homePath` and removes only that temp copy — `localPath` is never touched.
 */
export async function syncRawMediaToDrive(
  deps: RawMediaWriterDeps,
  input: {
    readonly localPath: string;
    readonly fileName: string;
    readonly sizeBytes: number;
    readonly blob?: Blob;
    readonly homePath: string;
    readonly drivePrefix: string;
    readonly createShareLink?: boolean;
    readonly signal?: AbortSignal;
  },
): Promise<RawMediaDriveResult> {
  if (!deps.driveState || !deps.copyToCloud) {
    return {
      driveKey: null,
      shareUrl: null,
      shareExpiresAt: null,
      error: "Uno Drive isn't available.",
    };
  }
  let tempStagedPath: string | null = null;
  let tempStagedDir: string | null = null;
  try {
    if (input.signal?.aborted) throw new DOMException("Stopped.", "AbortError");
    const drive = await deps.driveState();
    const problem = driveSpaceProblem(drive, input.sizeBytes);
    if (problem) {
      return { driveKey: null, shareUrl: null, shareExpiresAt: null, error: problem };
    }
    if (drive.bucketId === null) {
      return {
        driveKey: null,
        shareUrl: null,
        shareExpiresAt: null,
        error: "Uno Drive isn't ready yet. Try again in a minute.",
      };
    }

    const insideHome = isPathInsideRoot(input.localPath, input.homePath);
    let uploadPath = input.localPath;
    let removeSource = false;

    if (!insideHome && input.blob) {
      const token = Math.random().toString(36).slice(2, 10);
      const relDir = `${DRIVE_SYNC_STAGING_DIR}/${token}`;
      const relPath = `${relDir}/${input.fileName}`;
      const staged = await uploadFilesIntoDirectory(
        { writeFile: deps.writeFile },
        {
          targetDir: input.homePath,
          files: [{ relativePath: relPath, size: input.blob.size, blob: input.blob }],
          filterIgnored: false,
          ...(input.signal ? { signal: input.signal } : {}),
        },
      );
      if (staged.uploadedFiles !== 1) {
        throw new Error("Couldn't prepare the recording for Uno Drive.");
      }
      tempStagedDir = joinPosix(input.homePath, relDir);
      tempStagedPath = joinPosix(input.homePath, relPath);
      uploadPath = tempStagedPath;
      removeSource = true;
    }

    const copied = await deps.copyToCloud({
      paths: [uploadPath],
      bucketId: drive.bucketId,
      prefix: input.drivePrefix,
      removeSource,
    });
    if (copied.files < 1) {
      const why = copied.skipped[0]?.reason;
      throw new Error(
        why ? `Uno Drive didn't take it: ${why}.` : "Uno Drive didn't take the recording.",
      );
    }
    if (tempStagedDir) {
      await deps.removePaths?.([tempStagedDir]).catch(() => undefined);
      tempStagedPath = null;
      tempStagedDir = null;
    }

    const prefix = input.drivePrefix.endsWith("/") ? input.drivePrefix : `${input.drivePrefix}/`;
    const driveKey = `${prefix}${input.fileName}`;
    let shareUrl: string | null = null;
    let shareExpiresAt: string | null = null;
    if (input.createShareLink && deps.shareCreate) {
      try {
        const share = await deps.shareCreate({ key: driveKey });
        shareUrl = share.url || null;
        shareExpiresAt = share.expiresAt ?? null;
      } catch {
        shareUrl = null;
      }
    }
    return { driveKey, shareUrl, shareExpiresAt, error: null };
  } catch (error) {
    if (tempStagedDir) {
      await deps.removePaths?.([tempStagedDir]).catch(() => undefined);
    } else if (tempStagedPath) {
      await deps.removePaths?.([tempStagedPath]).catch(() => undefined);
    }
    return {
      driveKey: null,
      shareUrl: null,
      shareExpiresAt: null,
      error: errorMessage(error, "Couldn't sync the recording to Uno Drive."),
    };
  }
}

/**
 * Full convenience helper: saves locally first (notifying via `onLocalSaved`
 * immediately so callers never have to wait on Drive), then syncs cleanly to
 * Uno Drive keeping the local copy intact (`removeSource: false`).
 */
export async function saveRawMedia(
  deps: RawMediaWriterDeps,
  input: {
    readonly blob: Blob;
    readonly fileName: string;
    readonly projectCwd?: string | null | undefined;
    readonly date?: Date;
    readonly drivePrefixOverride?: string | null | undefined;
    readonly createShareLink?: boolean;
    readonly onLocalProgress?: (fraction: number) => void;
    readonly onLocalSaved?: (local: RawMediaLocalResult) => void;
    readonly signal?: AbortSignal;
  },
): Promise<RawMediaSaveResult> {
  const local = await writeRawMediaLocal(deps, {
    blob: input.blob,
    fileName: input.fileName,
    projectCwd: input.projectCwd,
    ...(input.date ? { date: input.date } : {}),
    drivePrefixOverride: input.drivePrefixOverride,
    ...(input.onLocalProgress ? { onProgress: input.onLocalProgress } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  input.onLocalSaved?.(local);

  const drive = await syncRawMediaToDrive(deps, {
    localPath: local.localPath,
    fileName: input.fileName,
    sizeBytes: input.blob.size,
    blob: input.blob,
    homePath: local.homePath,
    drivePrefix: local.drivePrefix,
    ...(input.createShareLink !== undefined ? { createShareLink: input.createShareLink } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });

  return {
    ...local,
    driveKey: drive.driveKey,
    shareUrl: drive.shareUrl,
    shareExpiresAt: drive.shareExpiresAt,
    driveError: drive.error,
  };
}
