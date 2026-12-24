/**
 * The projects go to the person's cloud, or stay where they are, as the entry
 * said and they agreed. It runs behind the bot's chat: a big folder must not
 * keep anybody waiting.
 *
 * @module uno2/onboarding/pickup/pickupProjects
 */
import type { EnvironmentId, ProjectId, ProjectSyncSnapshot } from "@t3tools/contracts";

import type { OnboardingApplyDeps } from "../onboardingApply";
import type { PickupProject } from "./pickupPlan";
import { projectKey } from "./pickupProposal";

export interface SyncProjectsInput {
  readonly projects: readonly PickupProject[];
  /** `projectKey` of those the person keeps off the cloud. */
  readonly kept: ReadonlySet<string>;
  readonly deps: Required<
    Pick<OnboardingApplyDeps, "findLocalProjectIdByPath" | "createLocalProject" | "enableProjectSync">
  >;
  readonly environmentOf: (computerId: string) => EnvironmentId | null;
  readonly syncApi: (environmentId: EnvironmentId) =>
    | {
        readonly status: () => Promise<ProjectSyncSnapshot>;
        readonly setEnabled: (input: {
          readonly projectId: ProjectId;
          readonly enabled: boolean;
        }) => Promise<unknown>;
        readonly answerOld: (input: { readonly turnOn: boolean }) => Promise<unknown>;
      }
    | undefined;
}

/** Titles of the projects that didn't start: they stay on their computer for now. */
export async function syncPickupProjects(input: SyncProjectsInput): Promise<readonly string[]> {
  const { deps } = input;
  const stuck: string[] = [];
  const environments = new Set(
    input.projects.flatMap((project) => input.environmentOf(project.computerId) ?? []),
  );
  // "Keep your projects on all your computers?" has just been answered here. Not for the
  // projects that are too big to go unasked: that question stands.
  await Promise.all(
    [...environments].map(async (environmentId) => {
      const api = input.syncApi(environmentId);
      const status = await api?.status().catch(() => null);
      if (!api || !status?.askAbout?.length || status.askKind === "big") return;
      await api.answerOld({ turnOn: false }).catch(() => undefined);
    }),
  );
  await Promise.all(
    input.projects.map(async (project) => {
      const environmentId = input.environmentOf(project.computerId);
      const goes = !input.kept.has(projectKey(project));
      try {
        if (!environmentId) throw new Error("Its computer is away");
        const known = deps.findLocalProjectIdByPath(project.path, project.computerId);
        if (!goes) {
          // Projects sync by themselves: one that stays has to be told so.
          if (known) await input.syncApi(environmentId)?.setEnabled({ projectId: known, enabled: false });
          return;
        }
        const projectId =
          known ??
          (await deps.createLocalProject({
            path: project.path,
            title: project.title,
            environmentId: project.computerId,
          }));
        if (!projectId || (await deps.enableProjectSync(projectId)) === false) {
          throw new Error("Its computer didn't take it");
        }
      } catch {
        if (goes) stuck.push(project.title);
      }
    }),
  );
  return stuck;
}
