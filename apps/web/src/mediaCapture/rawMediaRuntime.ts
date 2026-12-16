/**
 * Runtime adapters connecting the Unified Raw Media Writer to a connected Uno
 * Work environment (files RPC, projects.writeFile, filesystem.readFile, Drive).
 *
 * @module mediaCapture/rawMediaRuntime
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { filesApi } from "../components/files/filesApi";
import { ensureEnvironmentApi } from "../environmentApi";
import type { BotProfile } from "../uno2/types";
import type { RawMediaWriterDeps } from "./rawMediaWriter";

/** Builds `RawMediaWriterDeps` backed by the given environment's daemon RPCs. */
export function realRawMediaWriterDeps(environmentId: string): RawMediaWriterDeps {
  const id = environmentId as EnvironmentId;
  let home: Promise<string> | null = null;
  return {
    homePath: () => {
      home ??= filesApi(id)
        .list({ showHidden: false })
        .then((listing) => listing.rootPath);
      return home;
    },
    writeFile: (input) => ensureEnvironmentApi(id).projects.writeFile(input),
    readFile: (input) => ensureEnvironmentApi(id).filesystem.readFile(input),
    folderExists: (path) =>
      filesApi(id)
        .stat({ path })
        .then((entry) => entry.kind === "directory")
        .catch(() => false),
    driveState: async () => {
      const state = await filesApi(id).driveState();
      return {
        available: state.available,
        message: state.message,
        bucketId: state.bucketId,
        usedBytes: state.usedBytes,
        quotaBytes: state.quotaBytes,
      };
    },
    copyToCloud: (input) => filesApi(id).cloudCopyToCloud(input),
    shareCreate: async (input) => {
      const share = await filesApi(id).driveShareCreate({
        key: input.key,
        ...(input.expiresInHours !== undefined ? { expiresInHours: input.expiresInHours } : {}),
      });
      return { url: share.url, expiresAt: share.expiresAt };
    },
    removePaths: (paths) => filesApi(id).delete({ paths }),
  };
}

/**
 * Resolves a verified local project `cwd` on `environmentId` for a bot, if one
 * of the bot's projects is registered on that environment; otherwise returns
 * `null` so raw media falls back cleanly to `<filesRoot>/Recordings/YYYY-MM/`.
 */
export function resolveBotProjectCwd(
  bot: Pick<BotProfile, "projects" | "workspace_paths"> | null | undefined,
  environmentId: string | null | undefined,
  projects: ReadonlyArray<{
    readonly environmentId: string;
    readonly name: string;
    readonly cwd: string;
  }>,
): string | null {
  if (!bot || !environmentId || bot.projects.length === 0) return null;
  const envProjects = projects.filter((project) => project.environmentId === environmentId);
  for (const slug of bot.projects) {
    const normalized = slug.trim().toLowerCase();
    if (!normalized) continue;
    const matched = envProjects.find((project) => {
      const base =
        project.cwd
          .replace(/[\\/]+$/, "")
          .split(/[\\/]/)
          .at(-1)
          ?.toLowerCase() ?? "";
      return project.name.trim().toLowerCase() === normalized || base === normalized;
    });
    if (matched) return matched.cwd;
  }
  return null;
}
