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
  const knownId = (project: PickupProject) =>
    deps.findLocalProjectIdByPath(project.path, project.computerId);
  const kept = input.projects.filter((project) => input.kept.has(projectKey(project)));
  const going = input.projects.filter((project) => !input.kept.has(projectKey(project)));

  // Projects sync by themselves: one that stays has to be told so, before anything goes.
  await Promise.all(
    kept.map(async (project) => {
      const environmentId = input.environmentOf(project.computerId);
      const projectId = knownId(project);
      if (!environmentId || !projectId) return;
      await input
        .syncApi(environmentId)
        ?.setEnabled({ projectId, enabled: false })
        .catch(() => undefined);
    }),
  );

  // A computer asks about its older projects ("Keep your projects on all your computers?").
  // When the entry has covered them all, its own yes starts them one after another, with no
  // window needed. The question about the too big ones stands.
  const goingIds = new Set(going.map(knownId));
  const answered = new Set<string>();
  const environments = new Set(going.flatMap((one) => input.environmentOf(one.computerId) ?? []));
  await Promise.all(
    [...environments].map(async (environmentId) => {
      const api = input.syncApi(environmentId);
      const status = await api?.status().catch(() => null);
      const asked = status?.askKind === "big" ? [] : (status?.askAbout ?? []);
      if (!api || asked.length === 0 || !asked.every((one) => goingIds.has(one.projectId))) return;
      const said = await api.answerOld({ turnOn: true }).then(
        () => true,
        () => false,
      );
      if (said) for (const one of asked) answered.add(one.projectId);
    }),
  );

  const stuck: string[] = [];
  await Promise.all(
    going.map(async (project) => {
      const known = knownId(project);
      if (known && answered.has(known)) return;
      try {
        if (!input.environmentOf(project.computerId)) throw new Error("Its computer is away");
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
        stuck.push(project.title);
      }
    }),
  );
  return stuck;
}
