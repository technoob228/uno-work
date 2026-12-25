/**
 * A key a project lacks in the cloud, found on the computer where the person
 * kept it. The question goes from this window to their computers and back: the
 * cloud never hears which keys were kept.
 *
 * @module projectKeys/useKeptKey
 */
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useQueries } from "@tanstack/react-query";

import { useProjectSyncStatuses } from "../components/projectSync/useProjectSync";
import { ensureEnvironmentApi, readEnvironmentApi } from "../environmentApi";
import { useVisibleComputers } from "../uno2/baseHosts";
import { copiesOf, holdsBack, syncedName, type ProjectCopy } from "./keptKey";

export interface KeptKey extends ProjectCopy {
  readonly computer: string;
}

/** `project`: its name in the cloud, or its copy on the computer that asks. */
export function useKeptKey(input: {
  readonly project: string | ProjectCopy | null;
  readonly name: string;
}): KeptKey | null {
  const { project, name } = input;
  const computers = useVisibleComputers().filter(
    (one) => one.status === "online" && one.environmentId,
  );
  const { statuses } = useProjectSyncStatuses(
    project === null ? [] : computers.map((one) => one.environmentId as EnvironmentId),
  );
  const asker = typeof project === "object" ? project : null;
  const synced = typeof project === "string" ? project : asker && syncedName(statuses, asker);
  const copies = copiesOf(statuses, synced, asker?.environmentId ?? null);
  const lists = useQueries({
    queries: copies.map(({ environmentId, projectId }) => ({
      queryKey: ["projectSecrets", environmentId, projectId],
      queryFn: () => readEnvironmentApi(environmentId)!.projectSync.secretsList({ projectId }),
      retry: false,
      staleTime: 5_000,
    })),
  });
  const at = copies.findIndex((_copy, index) => holdsBack(lists[index]?.data, name));
  const copy = copies[at];
  if (!copy) return null;
  return {
    ...copy,
    computer:
      computers.find((one) => one.environmentId === copy.environmentId)?.name ?? "your computer",
  };
}

/** Send this one key; the others stay as the person left them. */
export async function sendKeptKey(
  kept: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId },
  name: string,
): Promise<void> {
  const list = await ensureEnvironmentApi(kept.environmentId).projectSync.keysChoose({
    projectId: kept.projectId,
    send: [name],
    keep: [],
  });
  if (!list.secrets.some((secret) => secret.name === name && secret.inVault)) {
    throw new Error(list.vaultError ?? `${name} didn't reach the cloud. Try again.`);
  }
}
