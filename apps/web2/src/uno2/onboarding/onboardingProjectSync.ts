/**
 * Scoped project lookup, creation, and Auto-Unigit sync wiring for Canonical
 * Onboarding (`CanonicalOnboardingWizard` → `applyOnboardingProposal`).
 *
 * Strictly pins project lookup and creation to the scanned computer's
 * `environmentId`, uses the shared path normalizer (`onboardingPaths.ts`),
 * never guesses `home_dir` from other projects, and reports real sync outcomes
 * (`boolean`) so disconnected computers never inflate `syncedProjectCount`.
 *
 * @module uno2/onboarding/onboardingProjectSync
 */
import type { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts";

import type { OnboardingApplyDeps } from "./onboardingApply";
import type { OnboardingScanManifestV1 } from "./onboardingContract";
import {
  normalizeOnboardingProjectPath,
  onboardingProjectCanonicalKey,
  onboardingProjectComparisonPath,
} from "./onboardingPaths";

export {
  normalizeOnboardingProjectPath,
  onboardingProjectCanonicalKey,
  onboardingProjectComparisonPath,
};

/**
 * How long setup waits for one project's first copy. Turning sync on is saved
 * before the copy starts, so a big folder keeps going up behind the desk
 * instead of holding the person on the last screen. A refusal comes sooner.
 */
export const FIRST_COPY_WAIT_MS = 1_500;

export interface OnboardingLocalProjectRecord {
  readonly id: ProjectId;
  readonly environmentId: EnvironmentId;
  readonly cwd: string;
}

export interface OnboardingSyncComputerRef {
  readonly id: string;
  readonly environmentId?: string | null | undefined;
  readonly kind?: string | null | undefined;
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
    readonly keysChoose: (input: {
      readonly projectId: ProjectId;
      readonly send: readonly string[];
      readonly keep: readonly string[];
    }) => Promise<unknown>;
    readonly setEnabled: (input: {
      readonly projectId: ProjectId;
      readonly enabled: boolean;
    }) => Promise<unknown>;
  };
}

export interface CreateOnboardingProjectSyncDepsInput {
  readonly storeProjects: readonly OnboardingLocalProjectRecord[];
  readonly computers: readonly OnboardingSyncComputerRef[];
  readonly manifests?: readonly OnboardingScanManifestV1[];
  readonly readEnvApi: (environmentId: EnvironmentId) => OnboardingSyncEnvironmentApi | undefined;
  readonly createProjectId: () => ProjectId;
  readonly createCommandId: () => CommandId;
  /** Test seam: FIRST_COPY_WAIT_MS by default. */
  readonly firstCopyWaitMs?: number | undefined;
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

/**
 * Collects explicit `home_dir` values reported by each computer's scanner.
 * Never guesses a home directory from unrelated project paths.
 */
export function buildEnvironmentHomeDirMap(input: {
  readonly computerEnvById: ReadonlyMap<string, EnvironmentId>;
  readonly manifests?: readonly OnboardingScanManifestV1[];
}): Map<EnvironmentId, string> {
  const homeDirByEnvId = new Map<EnvironmentId, string>();
  for (const manifest of input.manifests ?? []) {
    const envId = input.computerEnvById.get(manifest.environment_id);
    if (!envId) continue;
    const explicit = typeof manifest.home_dir === "string" ? manifest.home_dir.trim() : "";
    if (!explicit) continue;
    const normalized = normalizeOnboardingProjectPath(explicit);
    if (normalized) {
      homeDirByEnvId.set(envId, normalized);
    }
  }
  return homeDirByEnvId;
}

export function buildEnvironmentKindMap(input: {
  readonly computerEnvById: ReadonlyMap<string, EnvironmentId>;
  readonly computers: readonly OnboardingSyncComputerRef[];
  readonly manifests?: readonly OnboardingScanManifestV1[];
}): Map<EnvironmentId, string> {
  const kindByEnvId = new Map<EnvironmentId, string>();
  for (const manifest of input.manifests ?? []) {
    const envId = input.computerEnvById.get(manifest.environment_id);
    if (envId && manifest.environment_kind) {
      kindByEnvId.set(envId, manifest.environment_kind);
    }
  }
  for (const comp of input.computers) {
    if (comp.environmentId && comp.kind && !kindByEnvId.has(comp.environmentId as EnvironmentId)) {
      kindByEnvId.set(comp.environmentId as EnvironmentId, comp.kind);
    }
  }
  return kindByEnvId;
}

export function createOnboardingProjectSyncDeps(
  input: CreateOnboardingProjectSyncDepsInput,
): Pick<
  OnboardingApplyDeps,
  "findLocalProjectIdByPath" | "createLocalProject" | "enableProjectSync" | "chooseProjectKeys"
> {
  const projectEnvById = new Map<ProjectId, EnvironmentId>(
    input.storeProjects.map((p) => [p.id, p.environmentId] as const),
  );
  const computerEnvById = buildComputerEnvironmentMap(input.computers);
  const homeDirByEnvId = buildEnvironmentHomeDirMap({
    computerEnvById,
    ...(input.manifests ? { manifests: input.manifests } : {}),
  });
  const kindByEnvId = buildEnvironmentKindMap({
    computerEnvById,
    computers: input.computers,
    ...(input.manifests ? { manifests: input.manifests } : {}),
  });

  const projectIdByKey = new Map<string, ProjectId>();
  for (const project of input.storeProjects) {
    const homeDir = homeDirByEnvId.get(project.environmentId);
    const environmentKind = kindByEnvId.get(project.environmentId);
    const key = onboardingProjectCanonicalKey(project.environmentId, project.cwd, {
      homeDir,
      environmentKind,
    });
    if (!key) continue;
    if (!projectIdByKey.has(key)) {
      projectIdByKey.set(key, project.id);
    }
  }

  const resolveTargetEnvId = (environmentId?: string): EnvironmentId | null => {
    const key = environmentId?.trim();
    if (!key) return null;
    return computerEnvById.get(key) ?? null;
  };

  return {
    findLocalProjectIdByPath: (projectPath, environmentId) => {
      const targetEnvId = resolveTargetEnvId(environmentId);
      if (!targetEnvId) return null;
      const homeDir = homeDirByEnvId.get(targetEnvId);
      const environmentKind = kindByEnvId.get(targetEnvId);
      const key = onboardingProjectCanonicalKey(targetEnvId, projectPath, {
        homeDir,
        environmentKind,
      });
      if (!key) return null;
      return projectIdByKey.get(key) ?? null;
    },
    createLocalProject: async ({ path: projectPath, title, environmentId }) => {
      const targetEnvId = resolveTargetEnvId(environmentId);
      if (!targetEnvId) return null;
      const homeDir = homeDirByEnvId.get(targetEnvId);
      const environmentKind = kindByEnvId.get(targetEnvId);
      const normalized = normalizeOnboardingProjectPath(projectPath, homeDir);
      if (!normalized) return null;
      const key = onboardingProjectCanonicalKey(targetEnvId, normalized, {
        homeDir,
        environmentKind,
      });
      if (!key) return null;
      const alreadyCreated = projectIdByKey.get(key);
      if (alreadyCreated) return alreadyCreated;

      const envApi = input.readEnvApi(targetEnvId);
      if (!envApi) return null;
      const projectId = input.createProjectId();
      await envApi.orchestration.dispatchCommand({
        type: "project.create",
        commandId: input.createCommandId(),
        projectId,
        title,
        workspaceRoot: normalized,
        createdAt: new Date().toISOString(),
      });
      projectEnvById.set(projectId, targetEnvId);
      projectIdByKey.set(key, projectId);
      return projectId;
    },
    chooseProjectKeys: async (projectId, answer) => {
      const envId = projectEnvById.get(projectId);
      const envApi = envId ? input.readEnvApi(envId) : undefined;
      if (!envApi) throw new Error("its computer is away");
      await envApi.projectSync.keysChoose({ projectId, ...answer });
    },
    enableProjectSync: async (projectId) => {
      const envId = projectEnvById.get(projectId);
      if (!envId) return false;
      const envApi = input.readEnvApi(envId);
      if (!envApi) return false;
      const turnedOn = envApi.projectSync.setEnabled({ projectId, enabled: true });
      // A copy that fails later shows on the project itself, with its own Try again.
      turnedOn.catch(() => undefined);
      let timer: ReturnType<typeof setTimeout> | undefined;
      const longEnough = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, input.firstCopyWaitMs ?? FIRST_COPY_WAIT_MS);
      });
      try {
        await Promise.race([turnedOn, longEnough]);
      } finally {
        clearTimeout(timer);
      }
      return true;
    },
  };
}
