/**
 * The key names of the projects a screen is about, asked of each project's own
 * computer. A computer with an older Uno Work doesn't answer: it is shown as
 * one that can't list its keys, never as one without keys.
 *
 * @module projectKeys/useProjectKeys
 */
import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import { useQueries } from "@tanstack/react-query";

import { readEnvironmentApi } from "../environmentApi";
import type { KeysLook, KeysProject } from "./keysDraft";

export interface KeysTarget {
  readonly key: string;
  readonly title: string;
  readonly environmentId: EnvironmentId | null;
  readonly projectId?: ProjectId | null | undefined;
  /** For a folder that isn't a project yet. */
  readonly folder?: string | undefined;
}

const LOOK_WAIT_MS = 10_000;

async function look(
  environmentId: EnvironmentId,
  targets: readonly KeysTarget[],
): Promise<readonly KeysLook[]> {
  const api = readEnvironmentApi(environmentId);
  if (!api) throw new Error("The computer isn't connected.");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const { projects } = await Promise.race([
      api.projectSync.keysLook({
        targets: targets.map(({ projectId, folder }) => ({
          ...(projectId ? { projectId } : {}),
          ...(folder ? { folder } : {}),
        })),
      }),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error("No answer.")), LOOK_WAIT_MS);
      }),
    ]);
    return projects;
  } finally {
    clearTimeout(timer);
  }
}

export function useProjectKeys(targets: readonly KeysTarget[]): readonly KeysProject[] {
  const computers = [
    ...new Set(targets.flatMap((target) => target.environmentId ?? [])),
  ].toSorted();
  const of = (environmentId: EnvironmentId) =>
    targets.filter((target) => target.environmentId === environmentId);
  const answers = useQueries({
    queries: computers.map((environmentId) => ({
      queryKey: [
        "projectKeysLook",
        environmentId,
        of(environmentId).map((target) => target.projectId ?? target.folder ?? target.key),
      ],
      queryFn: () => look(environmentId, of(environmentId)),
      retry: false,
      staleTime: 5_000,
    })),
  });
  return targets.map((target) => {
    const at = target.environmentId === null ? -1 : computers.indexOf(target.environmentId);
    const answer = answers[at];
    const index = target.environmentId === null ? -1 : of(target.environmentId).indexOf(target);
    return {
      key: target.key,
      title: target.title,
      look: !answer ? null : answer.data ? (answer.data[index] ?? null) : answer.isError ? null : undefined,
    };
  });
}
