/**
 * Files 2.0 — the account's projects, folders and files read from the cloud
 * (react-query over `uno2/projectStoreClient`). Keys live under `["uno2", …]`
 * so signing out drops them with the rest of the account's answers.
 *
 * @module components/files2/useCloudProjects
 */
import { queryOptions, useQuery } from "@tanstack/react-query";

import {
  cloudQueryRetry,
  cloudQueryRetryDelay,
  isCloudPreparing,
  listCloudProjects,
  readCloudFile,
  readCloudTree,
  type CloudProject,
} from "../../uno2/projectStoreClient";
import { cloudApiPath } from "./cloudProjects";

export const cloudQueryKeys = {
  all: ["uno2", "cloudProjects"] as const,
  list: () => ["uno2", "cloudProjects", "list"] as const,
  project: (ref: string) => ["uno2", "cloudProjects", "project", ref] as const,
  tree: (ref: string, path: string, version: string | null) =>
    ["uno2", "cloudProjects", "project", ref, "tree", path, version ?? "head"] as const,
  file: (ref: string, path: string, version: string | null) =>
    ["uno2", "cloudProjects", "project", ref, "file", path, version ?? "head"] as const,
};

/** The list stays fresh on its own: a new version from anywhere shows within a minute. */
const LIST_REFRESH_MS = 60_000;

export const cloudProjectsQueryOptions = () =>
  queryOptions({
    queryKey: cloudQueryKeys.list(),
    queryFn: listCloudProjects,
    staleTime: 15_000,
    refetchInterval: LIST_REFRESH_MS,
    retry: 1,
  });

/**
 * The account's projects in the cloud. `projects` is null while the cloud is not
 * open here (flag off, older console, no sign-in) — and while the first answer
 * is on its way (`isPending`).
 */
export function useCloudProjects(): {
  readonly projects: ReadonlyArray<CloudProject> | null;
  readonly isPending: boolean;
} {
  const list = useQuery(cloudProjectsQueryOptions());
  return { projects: list.data ?? null, isPending: list.isPending };
}

/**
 * One folder. Keyed by the head version: a new version is a new folder list,
 * and the old one stays on screen until it comes (no flicker).
 */
export const cloudTreeQueryOptions = (ref: string, path: string, version: string | null) =>
  queryOptions({
    queryKey: cloudQueryKeys.tree(ref, path, version),
    queryFn: () => readCloudTree(ref, cloudApiPath(path), version ?? undefined),
    staleTime: version ? Number.POSITIVE_INFINITY : 10_000,
    retry: cloudQueryRetry,
    retryDelay: cloudQueryRetryDelay,
  });

export const cloudFileQueryOptions = (ref: string, path: string, version: string | null) =>
  queryOptions({
    queryKey: cloudQueryKeys.file(ref, path, version),
    queryFn: () => readCloudFile(ref, cloudApiPath(path), version ?? undefined),
    // Signed links live 15 minutes; text of a fixed version never changes.
    staleTime: version ? 10 * 60_000 : 10_000,
    retry: cloudQueryRetry,
    retryDelay: cloudQueryRetryDelay,
  });

/** The calm line while the cloud prepares a project (`409 MIRROR_NOT_READY`), else null. */
export function preparingLine(failureReason: unknown): string | null {
  return isCloudPreparing(failureReason) ? "Preparing the project…" : null;
}
