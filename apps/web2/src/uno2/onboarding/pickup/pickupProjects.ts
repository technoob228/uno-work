/**
 * The projects go to the person's cloud, or stay where they are, as the entry
 * said and they agreed. It runs behind the bot's chat: a big folder must not
 * keep anybody waiting.
 *
 * @module uno2/onboarding/pickup/pickupProjects
 */
import type { EnvironmentId, ProjectId, ProjectSyncSnapshot } from "@t3tools/contracts";

import type { KeysAnswer } from "../../../projectKeys/keysDraft";
import type { OnboardingApplyDeps } from "../onboardingApply";
import type { PickupProject } from "./pickupPlan";
import { projectKey } from "./pickupProposal";
import { within } from "./pickupRun";

export interface SyncProjectsInput {
  readonly projects: readonly PickupProject[];
  /** `projectKey` of those the person keeps off the cloud. */
  readonly kept: ReadonlySet<string>;
  /** Which keys go, by `projectKey`: told to the computer before its project starts. */
  readonly keys: Readonly<Record<string, KeysAnswer>>;
  readonly deps: Required<
    Pick<OnboardingApplyDeps, "findLocalProjectIdByPath" | "createLocalProject" | "enableProjectSync">
  >;
  readonly environmentOf: (computerId: string) => EnvironmentId | null;
  /** All projects of that computer are known here: one that isn't among them is in nobody's sync. */
  readonly projectsKnown: (environmentId: EnvironmentId) => boolean;
  readonly syncApi: (environmentId: EnvironmentId) =>
    | {
        readonly status: () => Promise<ProjectSyncSnapshot>;
        readonly setEnabled: (input: {
          readonly projectId: ProjectId;
          readonly enabled: boolean;
        }) => Promise<unknown>;
        readonly answerOld: (input: { readonly turnOn: boolean }) => Promise<unknown>;
        readonly keysChoose: (input: {
          readonly projectId: ProjectId;
          readonly send: readonly string[];
          readonly keep: readonly string[];
        }) => Promise<unknown>;
      }
    | undefined;
}

/** A computer that takes the word this long is away. */
const TOLD_WAIT_MS = 10_000;

/**
 * Projects sync by themselves, with their keys: one that stays on its computer
 * has to be told so. Those whose computer didn't take it yet come back, to be
 * told again: until then the computer may send them.
 */
export async function keepOffCloud(
  input: Pick<SyncProjectsInput, "projects" | "kept" | "environmentOf" | "projectsKnown" | "syncApi"> & {
    readonly deps: Pick<SyncProjectsInput["deps"], "findLocalProjectIdByPath">;
  },
): Promise<readonly PickupProject[]> {
  const told = await Promise.all(
    input.projects
      .filter((project) => input.kept.has(projectKey(project)))
      .map(async (project) => {
        const environmentId = input.environmentOf(project.computerId);
        const api = environmentId ? input.syncApi(environmentId) : undefined;
        if (!environmentId || !api) return project;
        const projectId = input.deps.findLocalProjectIdByPath(project.path, project.computerId);
        // Not a project of Uno Work there: nothing sends it.
        if (!projectId) return input.projectsKnown(environmentId) ? null : project;
        return within(TOLD_WAIT_MS, api.setEnabled({ projectId, enabled: false })).then(
          () => null,
          () => project,
        );
      }),
  );
  return told.filter((project) => project !== null);
}

export interface SyncedProjects {
  /** Titles of those that didn't start: they stay on their computer for now. */
  readonly stuck: readonly string[];
  /**
   * To be tried again: kept off the cloud by the person while their computer doesn't
   * know it yet, and everything else of that computer, which waits for its answer.
   */
  readonly waiting: readonly PickupProject[];
}

export async function syncPickupProjects(input: SyncProjectsInput): Promise<SyncedProjects> {
  const { deps } = input;
  const knownId = (project: PickupProject) =>
    deps.findLocalProjectIdByPath(project.path, project.computerId);

  // Before anything goes; from a computer that hasn't taken the word nothing does.
  const untold = await keepOffCloud(input);
  const deaf = new Set(untold.map((project) => project.computerId));
  const agreed = input.projects.filter((project) => !input.kept.has(projectKey(project)));
  const going = agreed.filter((project) => !deaf.has(project.computerId));
  const waiting = [...untold, ...agreed.filter((project) => deaf.has(project.computerId))];

  // Before a project starts: its computer lets out only what it was told to.
  const choose = async (project: PickupProject, projectId: ProjectId): Promise<void> => {
    const answer = input.keys[projectKey(project)];
    if (!answer) return;
    const environmentId = input.environmentOf(project.computerId);
    const api = environmentId ? input.syncApi(environmentId) : undefined;
    if (!api) throw new Error("Its computer is away");
    await within(TOLD_WAIT_MS, api.keysChoose({ projectId, ...answer }));
  };
  const untoldKeys = new Set<PickupProject>();
  await Promise.all(
    going.map(async (project) => {
      const projectId = knownId(project);
      if (projectId) await choose(project, projectId).catch(() => untoldKeys.add(project));
    }),
  );

  // A computer asks about its older projects ("Keep your projects on all your computers?").
  // When the entry has covered them all, its own yes starts them one after another, with no
  // window needed. The question about the too big ones stands.
  const goingIds = new Set(going.filter((project) => !untoldKeys.has(project)).map(knownId));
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
        if (untoldKeys.has(project)) throw new Error("Its computer didn't take the keys' choice");
        const projectId =
          known ??
          (await deps.createLocalProject({
            path: project.path,
            title: project.title,
            environmentId: project.computerId,
          }));
        if (projectId && !known) await choose(project, projectId);
        if (!projectId || (await deps.enableProjectSync(projectId)) === false) {
          throw new Error("Its computer didn't take it");
        }
      } catch {
        stuck.push(project.title);
      }
    }),
  );
  return { stuck, waiting };
}
