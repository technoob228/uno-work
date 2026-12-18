import type { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../fluidBotsDemo";
import { applyOnboardingProposal, buildInitialReviewSelections } from "./onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import {
  createOnboardingProjectSyncDeps,
  type OnboardingLocalProjectRecord,
  type OnboardingSyncEnvironmentApi,
} from "./onboardingProjectSync";

function makeManifest(envId: string, label: string, projectPath: string): OnboardingScanManifestV1 {
  return {
    schema_version: 1,
    environment_id: envId,
    environment_label: label,
    environment_kind: "cloud_vm",
    scanned_at: "2026-12-18T10:00:00Z",
    duration_ms: 400,
    provider_usage: [],
    recent_sessions: [],
    projects: [
      {
        slug: "app",
        name: "app",
        path: projectPath,
        auto_sync_eligible: true,
        session_count_30d: 10,
        git_remote: "github.com/uno/app",
        stack_hints: ["TypeScript"],
        recent_commits: [],
        readme_excerpt: null,
      },
    ],
    scan_audit: {
      roots_checked: ["~/code"],
      session_files_peeked: 0,
      project_dirs_inspected: 1,
      sensitive_files_skipped: 0,
      secrets_redacted_count: 0,
      payload_bytes: 256,
    },
  };
}

describe("onboarding project sync computer targeting (Finding 1)", () => {
  it("never enables sync on computer A when the scanned folder came from computer B with the same path", async () => {
    const demo = createDemoFluidBotsStore();
    const envA = "env-a" as EnvironmentId;
    const envB = "env-b" as EnvironmentId;

    const apiA: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { setEnabled: vi.fn(async () => ({})) },
    };
    const apiB: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { setEnabled: vi.fn(async () => ({})) },
    };

    // Only computer A already has /code/app registered; scan came from computer B.
    const storeProjects: readonly OnboardingLocalProjectRecord[] = [
      { id: "proj-on-a" as ProjectId, environmentId: envA, cwd: "/code/app" },
    ];
    const computers = [
      { id: "comp-a", environmentId: envA },
      { id: "comp-b", environmentId: envB },
    ];

    let nextId = 1;
    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects,
      computers,
      readEnvApi: (envId) => (envId === envA ? apiA : envId === envB ? apiB : undefined),
      createProjectId: () => `proj-created-${nextId++}` as ProjectId,
      createCommandId: () => `cmd-${nextId}` as CommandId,
    });

    const manifestB = makeManifest("comp-b", "Box B", "/code/app");
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestB],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "comp-b", label: "Box B", kind: "cloud_vm", box_id: 2 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [manifestB],
      rerun: false,
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    // Computer A must NOT be touched at all
    expect(apiA.projectSync.setEnabled).not.toHaveBeenCalled();
    expect(apiA.orchestration.dispatchCommand).not.toHaveBeenCalled();

    // Computer B creates the project and enables sync on B
    expect(apiB.orchestration.dispatchCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        type: "project.create",
        workspaceRoot: "/code/app",
      }),
    );
    expect(apiB.projectSync.setEnabled).toHaveBeenCalledWith({
      projectId: "proj-created-1",
      enabled: true,
    });
    expect(res.syncedProjectCount).toBe(1);
    expect(res.skippedProjects).toEqual([]);
  });

  it("quietly skips a project and records it in summary when its scanned computer disappeared", async () => {
    const demo = createDemoFluidBotsStore();
    const envA = "env-a" as EnvironmentId;
    const apiA: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { setEnabled: vi.fn(async () => ({})) },
    };

    // Computer B disappeared; only computer A remains in computers and storeProjects.
    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [{ id: "proj-on-a" as ProjectId, environmentId: envA, cwd: "/code/app" }],
      computers: [{ id: "comp-a", environmentId: envA }],
      readEnvApi: (envId) => (envId === envA ? apiA : undefined),
      createProjectId: () => "proj-unexpected" as ProjectId,
      createCommandId: () => "cmd-unexpected" as CommandId,
    });

    const manifestB = makeManifest("comp-b", "Box B", "/code/app");
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestB],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "comp-a", label: "Box A", kind: "cloud_vm", box_id: 1 }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);

    const progressLabels: string[] = [];
    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [manifestB],
      rerun: false,
      onProgress: (p) => progressLabels.push(p.label),
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    // Must NOT fall back to computer A
    expect(apiA.orchestration.dispatchCommand).not.toHaveBeenCalled();
    expect(apiA.projectSync.setEnabled).not.toHaveBeenCalled();
    expect(res.syncedProjectCount).toBe(0);
    expect(res.skippedProjects).toEqual(["app"]);
    expect(res.warnings.some((w) => w.includes("app"))).toBe(true);
    expect(progressLabels.at(-1)).toContain("app");
  });
});
