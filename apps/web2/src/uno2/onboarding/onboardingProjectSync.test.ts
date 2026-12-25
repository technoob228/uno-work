import type { CommandId, EnvironmentId, ProjectId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../fluidBotsDemo";
import { applyOnboardingProposal, buildInitialReviewSelections } from "./onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  onboardingProjectSelectionKey,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import {
  createOnboardingProjectSyncDeps,
  normalizeOnboardingProjectPath,
  onboardingProjectCanonicalKey,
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
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };
    const apiB: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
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
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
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

describe("the first copy of a project to the cloud", () => {
  const envId = "env-mac" as EnvironmentId;
  const projectId = "proj-1" as ProjectId;
  const syncWith = (setEnabled: OnboardingSyncEnvironmentApi["projectSync"]["setEnabled"]) =>
    createOnboardingProjectSyncDeps({
      storeProjects: [{ id: projectId, environmentId: envId, cwd: "/Users/x/big" }],
      computers: [{ id: "mac", environmentId: envId }],
      readEnvApi: () => ({
        orchestration: { dispatchCommand: vi.fn(async () => ({})) },
        projectSync: { keysChoose: async () => ({}), setEnabled },
      }),
      createProjectId: () => projectId,
      createCommandId: () => "cmd" as CommandId,
      firstCopyWaitMs: 5,
    }).enableProjectSync!(projectId);

  it("a big one goes on behind the desk instead of holding setup", async () => {
    await expect(syncWith(() => new Promise(() => undefined))).resolves.toBe(true);
  });

  it("a refusal is still told", async () => {
    await expect(syncWith(() => Promise.reject(new Error("no room")))).rejects.toThrow("no room");
  });
});

describe("onboarding project path normalization and deduplication (Finding 6)", () => {
  it("matches ~/code/app against existing /Users/x/code/app on that computer without creating a duplicate project", async () => {
    const demo = createDemoFluidBotsStore();
    const envMac = "env-mac" as EnvironmentId;
    const apiMac: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };

    const manifestMac: OnboardingScanManifestV1 = {
      ...makeManifest("comp-mac", "MacBook", "~/code/app/"),
      environment_kind: "mac",
      home_dir: "/Users/x",
    };

    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [
        { id: "proj-existing-mac" as ProjectId, environmentId: envMac, cwd: "/Users/x/code/app" },
      ],
      computers: [{ id: "comp-mac", environmentId: envMac }],
      manifests: [manifestMac],
      readEnvApi: (envId) => (envId === envMac ? apiMac : undefined),
      createProjectId: () => "proj-dup-should-not-happen" as ProjectId,
      createCommandId: () => "cmd-dup" as CommandId,
    });

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestMac],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [
        { id: "comp-mac", label: "MacBook", kind: "mac", bot_hand_id: "computer:mac-helper" },
      ],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    // Also inject a duplicate entry for the same folder using expanded path + trailing slash
    const proposalWithDup = {
      ...proposal,
      projects: [
        ...proposal.projects,
        {
          ...proposal.projects[0]!,
          slug: "app-dup",
          path: "/Users/x/code/app/",
        },
      ],
    };
    const selections = buildInitialReviewSelections(proposalWithDup);

    const res = await applyOnboardingProposal({
      proposal: proposalWithDup,
      selections,
      quiz,
      manifests: [manifestMac],
      rerun: false,
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    // Must reuse existing project and NEVER call project.create
    expect(apiMac.orchestration.dispatchCommand).not.toHaveBeenCalled();
    // Sync must be enabled exactly once for the existing project
    expect(apiMac.projectSync.setEnabled).toHaveBeenCalledTimes(1);
    expect(apiMac.projectSync.setEnabled).toHaveBeenCalledWith({
      projectId: "proj-existing-mac",
      enabled: true,
    });
    expect(res.syncedProjectCount).toBe(1);
  });

  it("deduplicates repeated folders in a single proposal when creating new projects", async () => {
    const demo = createDemoFluidBotsStore();
    const envMac = "env-mac" as EnvironmentId;
    const apiMac: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };

    const manifestMac: OnboardingScanManifestV1 = {
      ...makeManifest("comp-mac", "MacBook", "~/code/new-app"),
      environment_kind: "mac",
      home_dir: "/Users/x",
    };

    let createdSeq = 1;
    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [],
      computers: [{ id: "comp-mac", environmentId: envMac }],
      manifests: [manifestMac],
      readEnvApi: (envId) => (envId === envMac ? apiMac : undefined),
      createProjectId: () => `proj-new-${createdSeq++}` as ProjectId,
      createCommandId: () => `cmd-${createdSeq}` as CommandId,
    });

    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [manifestMac],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [
        { id: "comp-mac", label: "MacBook", kind: "mac", bot_hand_id: "computer:mac-helper" },
      ],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const proposalWithDup = {
      ...baseProposal,
      projects: [
        { ...baseProposal.projects[0]!, slug: "new-app-a", path: "~/code/new-app/" },
        { ...baseProposal.projects[0]!, slug: "new-app-b", path: "/Users/x/code/new-app" },
      ],
    };
    const selections = buildInitialReviewSelections(proposalWithDup);

    const res = await applyOnboardingProposal({
      proposal: proposalWithDup,
      selections,
      quiz,
      manifests: [manifestMac],
      rerun: false,
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    // Created only ONCE and synced only ONCE
    expect(apiMac.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
    expect(apiMac.projectSync.setEnabled).toHaveBeenCalledTimes(1);
    expect(res.syncedProjectCount).toBe(1);
  });
});

describe("same-name projects across different computers (Finding 7)", () => {
  it("distinguishes same-slug projects by (computer, path), keeps both in proposal, and omits ambiguous workspace_paths", async () => {
    const demo = createDemoFluidBotsStore();
    const envA = "env-mac-a" as EnvironmentId;
    const envB = "env-box-b" as EnvironmentId;
    const apiA: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };
    const apiB: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };

    const manifestA: OnboardingScanManifestV1 = {
      ...makeManifest("comp-a", "MacBook", "/Users/x/app"),
      environment_kind: "mac",
      home_dir: "/Users/x",
    };
    const manifestB: OnboardingScanManifestV1 = {
      ...makeManifest("comp-b", "uno-work", "/home/unowork/app"),
      environment_kind: "cloud_vm",
      home_dir: "/home/unowork",
      projects: [
        ...makeManifest("comp-b", "uno-work", "/home/unowork/app").projects,
        {
          slug: "unique-cloud",
          name: "unique-cloud",
          path: "/home/unowork/unique-cloud",
          auto_sync_eligible: true,
          session_count_30d: 5,
          git_remote: "github.com/uno/unique-cloud",
          stack_hints: ["Go"],
          recent_commits: [],
          readme_excerpt: null,
        },
      ],
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestA, manifestB],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [
        { id: "comp-a", label: "MacBook", kind: "mac", bot_hand_id: "computer:mac-a" },
        { id: "comp-b", label: "uno-work", kind: "cloud_vm", box_id: 395 },
      ],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });

    // Both "app" projects (on comp-a and comp-b) must survive in the proposal
    const appProjects = proposal.projects.filter((p) => p.slug === "app");
    expect(appProjects).toHaveLength(2);
    expect(appProjects.map((p) => [p.environment_id, p.path])).toEqual([
      ["comp-a", "/Users/x/app"],
      ["comp-b", "/home/unowork/app"],
    ]);

    const selections = buildInitialReviewSelections(proposal);
    let seq = 1;
    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [],
      computers: [
        { id: "comp-a", environmentId: envA },
        { id: "comp-b", environmentId: envB },
      ],
      manifests: [manifestA, manifestB],
      readEnvApi: (envId) => (envId === envA ? apiA : envId === envB ? apiB : undefined),
      createProjectId: () => `proj-${seq++}` as ProjectId,
      createCommandId: () => `cmd-${seq}` as CommandId,
    });

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [manifestA, manifestB],
      rerun: false,
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    // Both comp-a (/Users/x/app) and comp-b (/home/unowork/app + /home/unowork/unique-cloud) synced independently
    expect(apiA.orchestration.dispatchCommand).toHaveBeenCalledTimes(1);
    expect(apiB.orchestration.dispatchCommand).toHaveBeenCalledTimes(2);
    expect(res.syncedProjectCount).toBe(3);

    // On newly created specialist bot: unambiguous "unique-cloud" is in workspace_paths,
    // while ambiguous "app" (present on both comp-a and comp-b) MUST NOT be written
    const engineerProposed = proposal.bots.find((b) => !b.is_main);
    expect(engineerProposed).toBeDefined();
    const engineer = (await demo.listBots()).find(
      (b) => b.id === res.botIdByTempId[engineerProposed!.temp_id],
    );
    expect(engineer?.workspace_paths).toEqual({
      "unique-cloud": "/home/unowork/unique-cloud",
    });
    expect(engineer?.workspace_paths).not.toHaveProperty("app");
  });
});

describe("path normalization edge cases & sync counter accuracy (Findings 7 & 9)", () => {
  it("preserves network UNC paths (//server/share/x) and bare drive paths (C:) and rejects unexpandable ~ without home_dir", () => {
    expect(normalizeOnboardingProjectPath("//server/share/x/")).toBe("//server/share/x");
    expect(normalizeOnboardingProjectPath("//server/share//sub/")).toBe("//server/share/sub");
    expect(normalizeOnboardingProjectPath("\\\\server\\share\\x\\")).toBe("\\\\server\\share\\x");
    expect(normalizeOnboardingProjectPath("C:")).toBe("C:");
    expect(normalizeOnboardingProjectPath("C:work")).toBe("C:work");
    expect(normalizeOnboardingProjectPath("C:\\")).toBe("C:\\");

    // Without explicit homeDir, ~ paths return "" (never left unexpanded, never guessed)
    expect(normalizeOnboardingProjectPath("~/projects/app")).toBe("");
    expect(normalizeOnboardingProjectPath("~")).toBe("");
    expect(normalizeOnboardingProjectPath("~/projects/app", "/Users/me")).toBe(
      "/Users/me/projects/app",
    );

    // Case-insensitive on macOS and Windows; case-sensitive on Linux (cloud_vm)
    expect(
      onboardingProjectCanonicalKey("mac-1", "/Users/me/Code", { environmentKind: "mac" }),
    ).toBe(onboardingProjectCanonicalKey("mac-1", "/Users/me/code", { environmentKind: "mac" }));
    expect(onboardingProjectCanonicalKey("win-1", "C:\\Work\\App")).toBe(
      onboardingProjectCanonicalKey("win-1", "c:\\work\\app"),
    );
    expect(
      onboardingProjectCanonicalKey("box-1", "/home/me/Code", { environmentKind: "cloud_vm" }),
    ).not.toBe(
      onboardingProjectCanonicalKey("box-1", "/home/me/code", { environmentKind: "cloud_vm" }),
    );
  });

  it("matches /Users/me/Code and /Users/me/code on macOS without creating a duplicate or dropping workspace_paths", async () => {
    const demo = createDemoFluidBotsStore();
    const envMac = "env-mac" as EnvironmentId;
    const apiMac: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };

    const manifestMac: OnboardingScanManifestV1 = {
      ...makeManifest("comp-mac", "MacBook", "/Users/me/code"),
      environment_kind: "mac",
      home_dir: "/Users/me",
    };

    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [
        { id: "proj-existing-mac" as ProjectId, environmentId: envMac, cwd: "/Users/me/Code" },
      ],
      computers: [{ id: "comp-mac", environmentId: envMac, kind: "mac" }],
      manifests: [manifestMac],
      readEnvApi: (envId) => (envId === envMac ? apiMac : undefined),
      createProjectId: () => "proj-dup-should-not-happen" as ProjectId,
      createCommandId: () => "cmd-dup" as CommandId,
    });

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestMac],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [
        { id: "comp-mac", label: "MacBook", kind: "mac", bot_hand_id: "computer:mac-helper" },
      ],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });
    // Also inject a case-variant entry to verify workspace_paths deduplicates on macOS too
    const proposalWithCaseVariant = {
      ...proposal,
      projects: [
        ...proposal.projects,
        { ...proposal.projects[0]!, path: "/Users/me/Code" },
      ],
    };
    const selections = buildInitialReviewSelections(proposalWithCaseVariant);

    const res = await applyOnboardingProposal({
      proposal: proposalWithCaseVariant,
      selections,
      quiz,
      manifests: [manifestMac],
      rerun: false,
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    expect(apiMac.orchestration.dispatchCommand).not.toHaveBeenCalled();
    expect(apiMac.projectSync.setEnabled).toHaveBeenCalledTimes(1);
    expect(apiMac.projectSync.setEnabled).toHaveBeenCalledWith({
      projectId: "proj-existing-mac",
      enabled: true,
    });
    expect(res.syncedProjectCount).toBe(1);

    const engineerProposed = proposal.bots.find((b) => !b.is_main)!;
    const engineer = (await demo.listBots()).find(
      (b) => b.id === res.botIdByTempId[engineerProposed.temp_id],
    );
    expect(engineer?.workspace_paths).toEqual({ app: "/Users/me/code" });
  });

  it("never guesses home_dir from another project on an older scanner; skips ~ projects in both sync and workspace_paths", async () => {
    const demo = createDemoFluidBotsStore();
    const envMac = "env-mac" as EnvironmentId;
    const apiMac: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };

    // Older scanner: NO home_dir in manifest, even though store has another user's project path!
    const oldScannerManifest: OnboardingScanManifestV1 = {
      ...makeManifest("comp-mac", "MacBook", "~/secret-app"),
      environment_kind: "mac",
    };

    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [
        {
          id: "proj-other-user" as ProjectId,
          environmentId: envMac,
          cwd: "/Users/other-person/something",
        },
      ],
      computers: [{ id: "comp-mac", environmentId: envMac, kind: "mac" }],
      manifests: [oldScannerManifest],
      readEnvApi: (envId) => (envId === envMac ? apiMac : undefined),
      createProjectId: () => "proj-bad" as ProjectId,
      createCommandId: () => "cmd-bad" as CommandId,
    });

    expect(syncDeps.findLocalProjectIdByPath?.("~/secret-app", "comp-mac")).toBeNull();
    await expect(
      syncDeps.createLocalProject?.({
        path: "~/secret-app",
        title: "secret-app",
        environmentId: "comp-mac",
      }),
    ).resolves.toBeNull();

    // Direct proposal with unexpandable ~ path is skipped during apply and omitted from workspace_paths
    const quiz = createDefaultQuizAnswers();
    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "comp-mac", label: "MacBook", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });
    const proposalWithTilde = {
      ...baseProposal,
      projects: [
        {
          slug: "secret-app",
          name: "secret-app",
          environment_id: "comp-mac",
          path: "~/secret-app",
          auto_unigit: true,
          secrets_deferred: true as const,
          reason: "Old scanner",
        },
      ],
      bots: baseProposal.bots.map((b) => ({ ...b, projects: ["secret-app"] })),
    };
    const selections = buildInitialReviewSelections(proposalWithTilde);

    const res = await applyOnboardingProposal({
      proposal: proposalWithTilde,
      selections,
      quiz,
      manifests: [oldScannerManifest],
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    expect(apiMac.orchestration.dispatchCommand).not.toHaveBeenCalled();
    expect(apiMac.projectSync.setEnabled).not.toHaveBeenCalled();
    expect(res.syncedProjectCount).toBe(0);
    expect(res.skippedProjects).toEqual(["secret-app"]);
    const engineerProposed = proposalWithTilde.bots.find((b) => !b.is_main)!;
    const engineer = (await demo.listBots()).find(
      (b) => b.id === res.botIdByTempId[engineerProposed.temp_id],
    );
    expect(engineer?.workspace_paths ?? {}).not.toHaveProperty("secret-app");
  });

  it("does not count a project as synced when its computer disconnects before enableProjectSync runs", async () => {
    const demo = createDemoFluidBotsStore();
    const envA = "env-a" as EnvironmentId;
    let connected = true;
    const apiA: OnboardingSyncEnvironmentApi = {
      orchestration: { dispatchCommand: vi.fn(async () => ({})) },
      projectSync: { keysChoose: vi.fn(async () => ({})), setEnabled: vi.fn(async () => ({})) },
    };

    const syncDeps = createOnboardingProjectSyncDeps({
      storeProjects: [{ id: "proj-on-a" as ProjectId, environmentId: envA, cwd: "/code/app" }],
      computers: [{ id: "comp-a", environmentId: envA, kind: "cloud_vm" }],
      readEnvApi: (envId) => (connected && envId === envA ? apiA : undefined),
      createProjectId: () => "proj-unused" as ProjectId,
      createCommandId: () => "cmd-unused" as CommandId,
    });

    // Computer disconnects right before apply enables sync
    connected = false;

    const manifestA = makeManifest("comp-a", "Box A", "/code/app");
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifestA],
      quiz: { ...quiz, team_split: "lean" },
      connected_ai_sources: [],
      connected_environments: [{ id: "comp-a", label: "Box A", kind: "cloud_vm", box_id: 1 }],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });
    const selections = buildInitialReviewSelections(proposal);

    const res = await applyOnboardingProposal({
      proposal,
      selections,
      quiz,
      manifests: [manifestA],
      deps: {
        botsClient: demo,
        ...syncDeps,
        refreshUi: async () => undefined,
      },
    });

    expect(apiA.projectSync.setEnabled).not.toHaveBeenCalled();
    expect(res.syncedProjectCount).toBe(0);
    expect(res.skippedProjects).toEqual(["app"]);
  });
});

describe("the keys the person ticked, told before a project starts going", () => {
  const environmentId = "env-a" as EnvironmentId;
  const projectId = "proj-1" as ProjectId;
  const start = async (keysChoose: OnboardingSyncEnvironmentApi["projectSync"]["keysChoose"]) => {
    const calls: string[] = [];
    const deps = createOnboardingProjectSyncDeps({
      storeProjects: [{ id: projectId, environmentId, cwd: "/code/app" }],
      computers: [{ id: "comp-a", environmentId, kind: "cloud_vm" }],
      readEnvApi: () => ({
        orchestration: { dispatchCommand: async () => ({}) },
        projectSync: {
          keysChoose: async (input) => {
            calls.push(`keys ${input.send.join()} | ${input.keep.join()}`);
            return keysChoose(input);
          },
          setEnabled: async () => void calls.push("on"),
        },
      }),
      createProjectId: () => projectId,
      createCommandId: () => "cmd" as CommandId,
    });
    const manifest = makeManifest("comp-a", "Box A", "/code/app");
    const quiz = { ...createDefaultQuizAnswers(), team_split: "lean" as const };
    const proposal = buildFallbackOnboardingProposal({
      manifests: [manifest],
      quiz,
      connected_ai_sources: [],
      connected_environments: [{ id: "comp-a", label: "Box A", kind: "cloud_vm", box_id: 1 }],
      connected_connectors: [],
      existing_bot_ids: ["uno"],
    });
    const result = await applyOnboardingProposal({
      proposal,
      selections: buildInitialReviewSelections(proposal),
      quiz,
      manifests: [manifest],
      projectKeys: {
        [onboardingProjectSelectionKey(proposal.projects[0]!)]: {
          send: ["STRIPE_KEY"],
          keep: ["BANK_TOKEN"],
        },
      },
      deps: { botsClient: createDemoFluidBotsStore(), ...deps, refreshUi: async () => undefined },
    });
    return { calls, result };
  };

  it("the answer first, then the switch", async () => {
    const { calls, result } = await start(async () => ({}));
    expect(calls).toEqual(["keys STRIPE_KEY | BANK_TOKEN", "on"]);
    expect(result.syncedProjectCount).toBe(1);
  });

  it("an answer the computer didn't take: the project doesn't start", async () => {
    const { calls, result } = await start(() => Promise.reject(new Error("away")));
    expect(calls).toEqual(["keys STRIPE_KEY | BANK_TOKEN"]);
    expect(result.syncedProjectCount).toBe(0);
  });
});
