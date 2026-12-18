/**
 * Scoped project lookup, creation, and Auto-Unigit sync wiring for Canonical
 * Onboarding (`CanonicalOnboardingWizard` → `applyOnboardingProposal`).
 *
 * Strictly pins project lookup and creation to the scanned computer's
 * `environmentId`, normalizes paths (expanding `~` against that computer's home
 * directory and trimming trailing slashes), and deduplicates repeated folders
 * within a single proposal run.
 *
 * @module uno2/onboarding/onboardingProjectSync
 */
import type { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts";

import type { OnboardingApplyDeps } from "./onboardingApply";
import type { OnboardingScanManifestV1 } from "./onboardingContract";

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
  readonly manifests?: readonly OnboardingScanManifestV1[];
  readonly runtimeHomeDirs?: ReadonlyMap<EnvironmentId, string>;
  readonly readEnvApi: (environmentId: EnvironmentId) => OnboardingSyncEnvironmentApi | undefined;
  readonly createProjectId: () => ProjectId;
  readonly createCommandId: () => CommandId;
}

function stripTrailingSeparators(value: string): string {
  if (value === "/" || value === "\\") return value;
  if (/^[a-zA-Z]:[\\/]?$/.test(value)) {
    return `${value.slice(0, 2)}\\`;
  }
  const stripped = value.replace(/[\\/]+$/, "");
  if (!stripped) return value.startsWith("\\") ? "\\" : "/";
  return /^[a-zA-Z]:$/.test(stripped) ? `${stripped}\\` : stripped;
}

function collapseDuplicateSeparators(value: string): string {
  if (value.startsWith("\\\\")) {
    return `\\\\${value.slice(2).replace(/[\\/]+/g, "\\")}`;
  }
  if (/^[a-zA-Z]:[\\/]/.test(value)) {
    return `${value.slice(0, 2)}\\${value.slice(3).replace(/[\\/]+/g, "\\")}`;
  }
  return value.replace(/\/+/g, "/");
}

/**
 * Normalizes a project folder path for a specific computer: trims whitespace,
 * expands leading `~` / `~/` / `~\` against that computer's `homeDir`,
 * collapses duplicate slashes, and strips trailing slashes.
 */
export function normalizeOnboardingProjectPath(
  rawPath: string,
  homeDir?: string | null,
): string {
  const trimmed = rawPath.trim();
  if (!trimmed) return "";
  const cleanHome =
    typeof homeDir === "string" && homeDir.trim().length > 0
      ? stripTrailingSeparators(collapseDuplicateSeparators(homeDir.trim()))
      : null;

  let expanded = trimmed;
  if (cleanHome) {
    if (trimmed === "~") {
      expanded = cleanHome;
    } else if (trimmed.startsWith("~/") || trimmed.startsWith("~\\")) {
      const sep = cleanHome.includes("\\") ? "\\" : "/";
      const rest = trimmed.slice(2).replace(/^[\\/]+/, "");
      expanded = rest ? `${cleanHome}${sep}${rest}` : cleanHome;
    }
  }

  return stripTrailingSeparators(collapseDuplicateSeparators(expanded));
}

export function inferHomeDirFromPath(rawPath: string): string | null {
  const trimmed = rawPath.trim();
  if (!trimmed) return null;
  const unixMatch = /^(\/(?:Users|home)\/[^/]+)(?:\/|$)/.exec(trimmed);
  if (unixMatch?.[1]) return unixMatch[1];
  if (trimmed === "/root" || trimmed.startsWith("/root/")) return "/root";
  const winMatch = /^([a-zA-Z]:\\Users\\[^\\]+)(?:\\|$)/i.exec(trimmed.replaceAll("/", "\\"));
  if (winMatch?.[1]) return winMatch[1];
  return null;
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

export function buildEnvironmentHomeDirMap(input: {
  readonly computerEnvById: ReadonlyMap<string, EnvironmentId>;
  readonly manifests?: readonly OnboardingScanManifestV1[];
  readonly runtimeHomeDirs?: ReadonlyMap<EnvironmentId, string>;
  readonly storeProjects: readonly OnboardingLocalProjectRecord[];
}): Map<EnvironmentId, string> {
  const homeDirByEnvId = new Map<EnvironmentId, string>();

  // 1. Highest priority: explicit home_dir returned by that computer's scanner.
  for (const manifest of input.manifests ?? []) {
    const envId = input.computerEnvById.get(manifest.environment_id);
    if (!envId) continue;
    const explicit = typeof manifest.home_dir === "string" ? manifest.home_dir.trim() : "";
    if (explicit) {
      homeDirByEnvId.set(envId, stripTrailingSeparators(explicit));
    }
  }

  // 2. Runtime serverConfig.cwd for that environment (if it looks like or lies inside a home dir).
  for (const [envId, cwd] of input.runtimeHomeDirs ?? []) {
    if (homeDirByEnvId.has(envId)) continue;
    const inferred = inferHomeDirFromPath(cwd);
    if (inferred) {
      homeDirByEnvId.set(envId, inferred);
    }
  }

  // 3. Fallback inference from existing projects or scanned projects on that exact environment.
  for (const project of input.storeProjects) {
    if (homeDirByEnvId.has(project.environmentId)) continue;
    const inferred = inferHomeDirFromPath(project.cwd);
    if (inferred) {
      homeDirByEnvId.set(project.environmentId, inferred);
    }
  }
  for (const manifest of input.manifests ?? []) {
    const envId = input.computerEnvById.get(manifest.environment_id);
    if (!envId || homeDirByEnvId.has(envId)) continue;
    for (const proj of manifest.projects ?? []) {
      if (typeof proj?.path !== "string") continue;
      const inferred = inferHomeDirFromPath(proj.path);
      if (inferred) {
        homeDirByEnvId.set(envId, inferred);
        break;
      }
    }
  }

  return homeDirByEnvId;
}

function projectPathLookupKey(envId: EnvironmentId, normalizedPath: string): string {
  const comparable =
    /^[a-zA-Z]:\\/.test(normalizedPath) || normalizedPath.startsWith("\\\\")
      ? normalizedPath.toLowerCase()
      : normalizedPath;
  return `${envId}::${comparable}`;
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
  const homeDirByEnvId = buildEnvironmentHomeDirMap({
    computerEnvById,
    ...(input.manifests ? { manifests: input.manifests } : {}),
    ...(input.runtimeHomeDirs ? { runtimeHomeDirs: input.runtimeHomeDirs } : {}),
    storeProjects: input.storeProjects,
  });

  const projectIdByKey = new Map<string, ProjectId>();
  for (const project of input.storeProjects) {
    const homeDir = homeDirByEnvId.get(project.environmentId);
    const normalized = normalizeOnboardingProjectPath(project.cwd, homeDir);
    if (!normalized) continue;
    const key = projectPathLookupKey(project.environmentId, normalized);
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
      const normalized = normalizeOnboardingProjectPath(projectPath, homeDir);
      if (!normalized) return null;
      return projectIdByKey.get(projectPathLookupKey(targetEnvId, normalized)) ?? null;
    },
    createLocalProject: async ({ path: projectPath, title, environmentId }) => {
      const targetEnvId = resolveTargetEnvId(environmentId);
      if (!targetEnvId) return null;
      const homeDir = homeDirByEnvId.get(targetEnvId);
      const normalized = normalizeOnboardingProjectPath(projectPath, homeDir);
      if (!normalized) return null;
      const key = projectPathLookupKey(targetEnvId, normalized);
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
    enableProjectSync: async (projectId) => {
      const envId = projectEnvById.get(projectId);
      if (!envId) return;
      const envApi = input.readEnvApi(envId);
      if (!envApi) return;
      await envApi.projectSync.setEnabled({ projectId, enabled: true });
    },
  };
}
