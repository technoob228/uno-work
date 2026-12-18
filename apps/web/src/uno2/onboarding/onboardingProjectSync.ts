/**
 * Scoped project lookup, creation, and Auto-Unigit sync wiring for Canonical
 * Onboarding (`CanonicalOnboardingWizard` → `applyOnboardingProposal`).
 *
 * Strictly pins project lookup and creation to the scanned computer's
 * `environmentId` so two computers sharing the same path never cross-sync and
 * a missing computer is quietly skipped instead of falling back to another host.
 *
 * @module uno2/onboarding/onboardingProjectSync
 */
import type { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts";

import type { OnboardingApplyDeps } from "./onboardingApply";

export interface OnboardingLocalProjectRecord {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
}

export interface OnboardingSyncComputerRef {
  readonly id: string;
  readonly environmentId?: string | null | undefined;
}

export interface OnboardingSyncEnvironmentApi {
  readonly orchestration: {
    readonly dispatchCommand: (cmd: {
      readonly type: "project.create";
      readonly commandId: CommandId;
      readonly projectId: ProjectId;
      readonly title: string;
      readonly workspaceRoot: string;
      readonly createdAt: string;
    }) => Promise<unknown>;
  };
  readonly projectSync: {
    readonly setEnabled: (input: {
      readonly projectId: ProjectId;
      readonly enabled: boolean;
    }) => Promise<unknown>;
  };
}

export interface CreateOnboardingProjectSyncDepsInput {
  readonly storeProjects: readonly OnboardingLocalProjectRecord[];
  readonly computers: readonly OnboardingSyncComputerRef[];
  readonly readEnvApi: (environmentId: EnvironmentId) => OnboardingSyncEnvironmentApi | undefined;
  readonly createProjectId: () => ProjectId;
  readonly createCommandId: () => CommandId;
}

export function buildComputerEnvironmentMap(
  computers: readonly OnboardingSyncComputerRef[],
): Map<string, EnvironmentId> {
  const map = new Map<string, EnvironmentId>();
  for (const comp of computers) {
    if (!comp.environmentId) continue;
    const envId = comp.environmentId as EnvironmentId;
    map.set(comp.id, envId);
    map.set(envId, envId);
  }
  return map;
}

export function createOnboardingProjectSyncDeps(
  input: CreateOnboardingProjectSyncDepsInput,
): Pick<
  OnboardingApplyDeps,
  "findLocalProjectIdByPath" | "createLocalProject" | "enableProjectSync"
> {
  const projectEnvById = new Map<ProjectId, EnvironmentId>(
    input.storeProjects.map((p) => [p.id, p.environmentId] as const),
  );
  const computerEnvById = buildComputerEnvironmentMap(input.computers);

  const resolveTargetEnvId = (environmentId?: string): EnvironmentId | null => {
    const key = environmentId?.trim();
    if (!key) return null;
    return computerEnvById.get(key) ?? null;
  };

  return {
    findLocalProjectIdByPath: (projectPath, environmentId) => {
      const targetEnvId = resolveTargetEnvId(environmentId);
      if (!targetEnvId) return null;
      const normalized = projectPath.replace(/\/+$/, "");
      const match = input.storeProjects.find(
        (p) => p.environmentId === targetEnvId && p.cwd.replace(/\/+$/, "") === normalized,
      );
      return match ? match.id : null;
    },
    createLocalProject: async ({ path: projectPath, title, environmentId }) => {
      const targetEnvId = resolveTargetEnvId(environmentId);
      if (!targetEnvId) return null;
      const envApi = input.readEnvApi(targetEnvId);
      if (!envApi) return null;
      const projectId = input.createProjectId();
      await envApi.orchestration.dispatchCommand({
        type: "project.create",
        commandId: input.createCommandId(),
        projectId,
        title,
        workspaceRoot: projectPath,
        createdAt: new Date().toISOString(),
      });
      projectEnvById.set(projectId, targetEnvId);
      return projectId;
    },
    enableProjectSync: async (projectId) => {
      const envId = projectEnvById.get(projectId);
      if (!envId) return;
      const envApi = input.readEnvApi(envId);
      if (!envApi) return;
      await envApi.projectSync.setEnabled({ projectId, enabled: true });
    },
  };
}
