import { describe, expect, it, vi } from "vitest";

import {
  type RawMediaWriterDeps,
  ensureGitMediaExcluded,
  isPathInsideRoot,
  mediaYearMonth,
  resolveRawMediaDestination,
  saveRawMedia,
  syncRawMediaToDrive,
  writeRawMediaLocal,
} from "./rawMediaWriter";

function makeFakeDeps(
  initialFiles: Record<string, string> = {},
  overrides: Partial<RawMediaWriterDeps> = {},
) {
  const files = new Map<string, string>(Object.entries(initialFiles));
  const writes: Array<{
    cwd: string;
    relativePath: string;
    encoding?: string;
    mode?: string;
    bytes: number;
    contents: string;
  }> = [];

  const deps: RawMediaWriterDeps = {
    homePath: vi.fn(async () => "/Users/misha"),
    readFile: vi.fn(async ({ path }) => {
      const found = files.get(path);
      if (found === undefined) throw new Error(`ENOENT: ${path}`);
      return { content: found, encoding: "utf8" as const };
    }),
    writeFile: vi.fn(async (input) => {
      const fullPath = `${input.cwd.replace(/\/+$/, "")}/${input.relativePath}`;
      const bytes =
        input.encoding === "base64"
          ? Buffer.from(input.contents, "base64").byteLength
          : Buffer.byteLength(input.contents, "utf8");
      writes.push({
        cwd: input.cwd,
        relativePath: input.relativePath,
        ...(input.encoding ? { encoding: input.encoding } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        bytes,
        contents: input.contents,
      });
      if (input.encoding === "utf8" || !input.encoding) {
        files.set(
          fullPath,
          input.mode === "append"
            ? `${files.get(fullPath) ?? ""}${input.contents}`
            : input.contents,
        );
      }
      return {};
    }),
    driveState: vi.fn(async () => ({
      available: true,
      message: null,
      bucketId: 42,
      usedBytes: 0,
      quotaBytes: 10 * 1024 ** 3,
    })),
    copyToCloud: vi.fn(async () => ({ files: 1, skipped: [] })),
    shareCreate: vi.fn(async ({ key }) => ({
      url: `https://api.getuno.xyz/d/${encodeURIComponent(key)}`,
      expiresAt: "2026-12-23T00:00:00Z",
    })),
    removePaths: vi.fn(async () => ({})),
    ...overrides,
  };

  return { deps, files, writes };
}

describe("resolveRawMediaDestination", () => {
  const dec16 = new Date(2026, 11, 16, 20, 15, 5);

  it("formats local YYYY-MM buckets", () => {
    expect(mediaYearMonth(dec16)).toBe("2026-12");
    expect(mediaYearMonth(new Date(2026, 0, 3))).toBe("2026-01");
  });

  it("targets <projectCwd>/.uno/media/YYYY-MM when active project cwd is known", () => {
    const dest = resolveRawMediaDestination({
      projectCwd: "/Users/misha/uno-project",
      homePath: "/Users/misha",
      date: dec16,
      fileName: "voice-2026-12-16-20-15-05.webm",
    });
    expect(dest).toEqual({
      targetRoot: "/Users/misha/uno-project",
      relativeDir: ".uno/media/2026-12",
      relativePath: ".uno/media/2026-12/voice-2026-12-16-20-15-05.webm",
      localPath: "/Users/misha/uno-project/.uno/media/2026-12/voice-2026-12-16-20-15-05.webm",
      inProject: true,
      yearMonth: "2026-12",
      drivePrefix: "Recordings/2026-12/",
      driveKey: "Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
    });
  });

  it("expands ~/ in projectCwd against homePath", () => {
    const dest = resolveRawMediaDestination({
      projectCwd: "~/uno-project/",
      homePath: "/Users/misha",
      date: dec16,
      fileName: "clip.webm",
    });
    expect(dest.localPath).toBe("/Users/misha/uno-project/.uno/media/2026-12/clip.webm");
    expect(dest.inProject).toBe(true);
  });

  it("falls back to <homePath>/Recordings/YYYY-MM when no active project is set", () => {
    const dest = resolveRawMediaDestination({
      projectCwd: null,
      homePath: "/Users/misha",
      date: dec16,
      fileName: "voice-2026-12-16-20-15-05.webm",
    });
    expect(dest).toEqual({
      targetRoot: "/Users/misha",
      relativeDir: "Recordings/2026-12",
      relativePath: "Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
      localPath: "/Users/misha/Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
      inProject: false,
      yearMonth: "2026-12",
      drivePrefix: "Recordings/2026-12/",
      driveKey: "Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
    });
  });

  it("checks root containment accurately", () => {
    expect(isPathInsideRoot("/Users/misha/uno-project/a.webm", "/Users/misha")).toBe(true);
    expect(isPathInsideRoot("/Users/misha2/a.webm", "/Users/misha")).toBe(false);
    expect(isPathInsideRoot("/Volumes/Disk/proj/a.webm", "/Users/misha")).toBe(false);
  });
});

describe("ensureGitMediaExcluded", () => {
  it("appends .uno/media/ to .git/info/exclude in a standard git repo and stays idempotent", async () => {
    const { deps, files, writes } = makeFakeDeps({
      "/Users/misha/app/.git/info/exclude": "# default exclude\n*.log",
    });
    const first = await ensureGitMediaExcluded("/Users/misha/app", deps);
    expect(first).toBe("git-exclude");
    expect(files.get("/Users/misha/app/.git/info/exclude")).toBe(
      "# default exclude\n*.log\n.uno/media/\n",
    );
    expect(files.has("/Users/misha/app/.gitignore")).toBe(false);

    const writeCountAfterFirst = writes.length;
    const second = await ensureGitMediaExcluded("/Users/misha/app", deps);
    expect(second).toBe("already-excluded");
    expect(writes).toHaveLength(writeCountAfterFirst);
  });

  it("creates .git/info/exclude when .git/HEAD exists without info/exclude", async () => {
    const { deps, files } = makeFakeDeps({
      "/Users/misha/app/.git/HEAD": "ref: refs/heads/main\n",
    });
    const outcome = await ensureGitMediaExcluded("/Users/misha/app", deps);
    expect(outcome).toBe("git-exclude");
    expect(files.get("/Users/misha/app/.git/info/exclude")).toBe(".uno/media/\n");
  });

  it("updates the shared common gitdir info/exclude for git worktrees", async () => {
    const { deps, files } = makeFakeDeps({
      "/Users/misha/wt/feature/.git": "gitdir: /Users/misha/repo/.git/worktrees/feature\n",
      "/Users/misha/repo/.git/worktrees/feature/commondir": "../..\n",
      "/Users/misha/repo/.git/info/exclude": "# shared\n",
    });
    const outcome = await ensureGitMediaExcluded("/Users/misha/wt/feature", deps);
    expect(outcome).toBe("git-exclude");
    expect(files.get("/Users/misha/repo/.git/info/exclude")).toBe("# shared\n.uno/media/\n");
  });

  it("falls back to .gitignore only when writing .git/info/exclude fails on a git repo", async () => {
    const { deps, files } = makeFakeDeps(
      {
        "/Users/misha/app/.git/info/exclude": "# read-only\n",
        "/Users/misha/app/.gitignore": "node_modules/\n",
      },
      {
        writeFile: vi.fn(async (input) => {
          if (input.relativePath === ".git/info/exclude") {
            throw new Error("EACCES");
          }
          files.set(`${input.cwd}/${input.relativePath}`, input.contents);
          return {};
        }),
      },
    );
    const outcome = await ensureGitMediaExcluded("/Users/misha/app", deps);
    expect(outcome).toBe("gitignore");
    expect(files.get("/Users/misha/app/.gitignore")).toBe("node_modules/\n.uno/media/\n");
  });

  it("does nothing in non-git folders (never creates .git or .gitignore)", async () => {
    const { deps, writes } = makeFakeDeps({});
    const outcome = await ensureGitMediaExcluded("/Users/misha/notes", deps);
    expect(outcome).toBe("not-git");
    expect(writes).toHaveLength(0);
  });
});

describe("saveRawMedia — local first, chunked, keep-local Drive sync", () => {
  const dec16 = new Date(2026, 11, 16, 20, 15, 5);

  it("writes large blobs in chunks to .uno/media/YYYY-MM, excludes in git, and syncs to Drive with removeSource: false", async () => {
    const { deps, files, writes } = makeFakeDeps({
      "/Users/misha/proj/.git/info/exclude": "# git exclude\n",
    });
    const blob = new Blob([new Uint8Array(5 * 1024 * 1024)], { type: "audio/webm" });
    const onLocalSaved = vi.fn();

    const result = await saveRawMedia(deps, {
      blob,
      fileName: "voice-2026-12-16-20-15-05.webm",
      projectCwd: "/Users/misha/proj",
      date: dec16,
      createShareLink: true,
      onLocalSaved,
    });

    expect(onLocalSaved).toHaveBeenCalledTimes(1);
    expect(onLocalSaved).toHaveBeenCalledWith(
      expect.objectContaining({
        localPath: "/Users/misha/proj/.uno/media/2026-12/voice-2026-12-16-20-15-05.webm",
        inProject: true,
        gitExclude: "git-exclude",
      }),
    );
    expect(files.get("/Users/misha/proj/.git/info/exclude")).toContain(".uno/media/");

    const mediaWrites = writes.filter((w) => w.relativePath.startsWith(".uno/media/"));
    expect(mediaWrites.map((w) => w.mode ?? "replace")).toEqual(["replace", "append"]);
    expect(mediaWrites.reduce((sum, w) => sum + w.bytes, 0)).toBe(5 * 1024 * 1024);

    expect(deps.copyToCloud).toHaveBeenCalledWith({
      paths: ["/Users/misha/proj/.uno/media/2026-12/voice-2026-12-16-20-15-05.webm"],
      bucketId: 42,
      prefix: "Recordings/2026-12/",
      removeSource: false,
    });
    expect(deps.removePaths).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      localPath: "/Users/misha/proj/.uno/media/2026-12/voice-2026-12-16-20-15-05.webm",
      driveKey: "Recordings/2026-12/voice-2026-12-16-20-15-05.webm",
      shareUrl: "https://api.getuno.xyz/d/Recordings%2F2026-12%2Fvoice-2026-12-16-20-15-05.webm",
      driveError: null,
    });
  });

  it("saves locally and returns immediately via onLocalSaved even when Uno Drive is offline/full", async () => {
    const { deps } = makeFakeDeps(
      {},
      {
        driveState: vi.fn(async () => ({
          available: false,
          message: "Offline",
          bucketId: null,
          usedBytes: 0,
          quotaBytes: 0,
        })),
      },
    );
    const onLocalSaved = vi.fn();
    const blob = new Blob([new Uint8Array(1024)], { type: "audio/webm" });

    const result = await saveRawMedia(deps, {
      blob,
      fileName: "voice-offline.webm",
      projectCwd: null,
      date: dec16,
      onLocalSaved,
    });

    expect(onLocalSaved).toHaveBeenCalledTimes(1);
    expect(result.localPath).toBe("/Users/misha/Recordings/2026-12/voice-offline.webm");
    expect(result.inProject).toBe(false);
    expect(result.driveKey).toBeNull();
    expect(result.driveError).toBe("Offline");
    expect(deps.copyToCloud).not.toHaveBeenCalled();
    expect(deps.removePaths).not.toHaveBeenCalled();
  });

  it("stages only a temporary copy for Drive when projectCwd lives outside homePath, never deleting localPath", async () => {
    const { deps } = makeFakeDeps({});
    const blob = new Blob([new Uint8Array(2048)], { type: "video/webm" });
    const local = await writeRawMediaLocal(deps, {
      blob,
      fileName: "camera-2026-12-16-20-15-05.webm",
      projectCwd: "/Volumes/External/studio",
      date: dec16,
    });
    expect(local.localPath).toBe(
      "/Volumes/External/studio/.uno/media/2026-12/camera-2026-12-16-20-15-05.webm",
    );

    const drive = await syncRawMediaToDrive(deps, {
      localPath: local.localPath,
      fileName: "camera-2026-12-16-20-15-05.webm",
      sizeBytes: blob.size,
      blob,
      homePath: local.homePath,
      drivePrefix: local.drivePrefix,
    });

    expect(drive.driveKey).toBe("Recordings/2026-12/camera-2026-12-16-20-15-05.webm");
    expect(deps.copyToCloud).toHaveBeenCalledWith(
      expect.objectContaining({
        paths: [expect.stringMatching(/^\/Users\/misha\/\.uno-recordings\/drive-sync\//)],
        removeSource: true,
      }),
    );
    // Only the temporary home staging dir was cleaned up — never the external project path.
    expect(deps.removePaths).toHaveBeenCalledWith([
      expect.stringMatching(/^\/Users\/misha\/\.uno-recordings\/drive-sync\//),
    ]);
  });
});
