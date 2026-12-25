/**
 * Where a key a project lacks in the cloud is: on which of the person's
 * computers they kept it. Pure.
 *
 * @module projectKeys/keptKey
 */
import type {
  EnvironmentId,
  ProjectId,
  ProjectSecretsList,
  ProjectSyncSnapshot,
} from "@t3tools/contracts";

export interface ProjectCopy {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

type Statuses = ReadonlyArray<{
  readonly environmentId: EnvironmentId;
  readonly status: ProjectSyncSnapshot | undefined;
}>;

/** The name a project has in the person's cloud: the same on all their computers. */
export const syncedName = (statuses: Statuses, at: ProjectCopy): string | null => {
  const entry = statuses
    .find((one) => one.environmentId === at.environmentId)
    ?.status?.projects.find((one) => one.projectId === at.projectId);
  // Someone else's project: its owner gives the keys.
  return entry?.enabled && !entry.team ? entry.name : null;
};

/** The project's copies on the person's other computers. */
export const copiesOf = (
  statuses: Statuses,
  name: string | null,
  except: EnvironmentId | null,
): readonly ProjectCopy[] =>
  name === null
    ? []
    : statuses.flatMap(({ environmentId, status }) =>
        environmentId === except
          ? []
          : (status?.projects ?? [])
              .filter((entry) => entry.enabled && !entry.team && entry.name === name)
              .map((entry) => ({ environmentId, projectId: entry.projectId })),
      );

/** The key is in that copy's `.env` and hasn't left the computer. */
export const holdsBack = (list: ProjectSecretsList | undefined, key: string): boolean =>
  list?.secrets.some(
    (secret) =>
      secret.name === key &&
      secret.inFile &&
      !secret.inVault &&
      (secret.choice === "keep" || secret.choice === "new"),
  ) ?? false;
