import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import { EnvironmentHttpError } from "../../environments/http/target";
import {
  fetchComputePoolState,
  parseComputePoolResponse,
  parseSseEvents,
  resetUnsupportedScanEnvironmentsForTests,
  scanAuthorizedEnvironments,
  synthesizeOnboardingProposal,
} from "./onboardingClient";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  detectMissingAiSuggestions,
  mergeScanAudits,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import { newBotsIn } from "./teamDesign";

const SAMPLE_MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "mac-1",
  environment_label: "Mikhail MacBook",
  environment_kind: "mac",
  scanned_at: "2026-12-16T10:00:00Z",
  duration_ms: 1450,
  provider_usage: [
    {
      provider: "claude",
      sessions_30d: 18,
      sessions_scanned: 22,
      last_active_at: "2026-12-16T09:50:00Z",
    },
    {
      provider: "codex",
      sessions_30d: 42,
      sessions_scanned: 50,
      last_active_at: "2026-12-16T09:55:00Z",
    },
    {
      provider: "antigravity",
      sessions_30d: 3,
      sessions_scanned: 4,
      last_active_at: "2026-12-12T10:00:00Z",
    },
  ],
  recent_sessions: [
    {
      provider: "codex",
      title: "Fix billing webhook retries",
      cwd: "~/projects/uno-project",
      last_active_at: "2026-12-16T09:55:00Z",
    },
  ],
  projects: [
    {
      slug: "uno-project",
      name: "uno-project",
      path: "/Users/mikhail/projects/uno-project",
      auto_sync_eligible: true,
      session_count_30d: 25,
      git_remote: "github.com/uno/uno-project",
      stack_hints: ["TypeScript", "Go"],
      recent_commits: [{ date: "2026-12-16", subject: "Wave 2 onboarding" }],
      readme_excerpt: "UNO workspace",
    },
    {
      slug: "seersite",
      name: "seersite",
      path: "/Users/mikhail/projects/seersite",
      auto_sync_eligible: true,
      session_count_30d: 8,
      git_remote: "github.com/uno/seersite",
      stack_hints: ["Svelte"],
      recent_commits: [],
      readme_excerpt: null,
    },
  ],
  scan_audit: {
    roots_checked: ["~/projects", "~/.claude/projects", "~/.codex/sessions"],
    session_files_peeked: 76,
    project_dirs_inspected: 2,
    sensitive_files_skipped: 9,
    secrets_redacted_count: 2,
    payload_bytes: 4096,
  },
};

describe("Onboarding client & contract", () => {
  it("parses Compute Pool state and hides invisible Token VM reservations", () => {
    const parsed = parseComputePoolResponse({
      monthly_cu_hours: 200,
      always_on_reserved_cu_hours: 48,
      used_cu_hours: 12,
      ephemeral_concurrency_cap: 6,
      reservations: [
        { box_id: 395, name: "uno-work", cu_hours_per_month: 48, always_on: true },
        { box_id: 999, name: "token-vm-hidden", cu_hours_per_month: 0, is_token_vm: true },
        { box_id: 998, name: "harness-secret", cu_hours_per_month: 0, role: "harness" },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.free_cu_hours).toBe(140);
    expect(parsed?.ephemeral_concurrency_cap).toBe(6);
    expect(parsed?.reservations.map((r) => r.name)).toEqual(["uno-work"]);
  });

  it("parses the live /api/v1/compute/pool contract fields (monthly_pool_cu_hours, ephemeral_used_cu_hours, reserved_cu_hours)", () => {
    const parsed = parseComputePoolResponse({
      monthly_pool_cu_hours: 2000,
      always_on_reserved_cu_hours: 730,
      ephemeral_used_cu_hours: 142.3,
      free_cu_hours: 1127.7,
      ephemeral_running: 3,
      ephemeral_concurrency_cap: 15,
      reservations: [
        { box_id: 101, name: "harness-box", vcpu: 1, ram_mb: 1024, cu: 1, reserved_cu_hours: 730 },
        { box_id: 395, name: "uno-work", vcpu: 2, ram_mb: 4096, cu: 2, reserved_cu_hours: 730 },
      ],
    });
    expect(parsed).not.toBeNull();
    expect(parsed?.source).toBe("live");
    expect(parsed?.monthly_cu_hours).toBe(2000);
    expect(parsed?.always_on_reserved_cu_hours).toBe(730);
    expect(parsed?.used_cu_hours).toBe(142.3);
    expect(parsed?.free_cu_hours).toBe(1127.7);
    expect(parsed?.ephemeral_concurrency_cap).toBe(15);
    expect(parsed?.reservations).toEqual([
      { box_id: 395, name: "uno-work", cu_hours_per_month: 730, always_on: true },
    ]);
  });

  it("returns calm fallback Compute Pool state when account transport is unavailable", async () => {
    const pool = await fetchComputePoolState({
      alwaysOnNames: ["uno-work"],
      monthlyEstimateCuHours: 120,
    });
    expect(pool.source).toBe("fallback");
    expect(pool.monthly_cu_hours).toBe(120);
    expect(pool.always_on_reserved_cu_hours).toBe(24);
    expect(pool.free_cu_hours).toBe(96);
    expect(pool.reservations).toHaveLength(1);
  });

  it("enforces consent gate in scanAuthorizedEnvironments and handles offline daemons gracefully", async () => {
    const fetchEnvJsonMock = vi.fn(async () => SAMPLE_MANIFEST);
    const fetchEnvJson = fetchEnvJsonMock as unknown as NonNullable<
      Parameters<typeof scanAuthorizedEnvironments>[2]
    >["fetchEnvJson"];
    const target = {
      id: "mac-1",
      environmentId: "env-mac" as EnvironmentId,
      label: "Mikhail MacBook",
      kind: "mac" as const,
    };

    // Both consent toggles off → zero requests issued
    const skipped = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: false, scan_projects: false },
      fetchEnvJson ? { fetchEnvJson } : {},
    );
    expect(fetchEnvJsonMock).not.toHaveBeenCalled();
    expect(skipped.manifests).toHaveLength(0);

    // Consent granted → scans and returns manifest
    const onManifest = vi.fn();
    const res = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      fetchEnvJson ? { fetchEnvJson, onManifest } : { onManifest },
    );
    expect(fetchEnvJsonMock).toHaveBeenCalledTimes(1);
    expect(res.manifests).toHaveLength(1);
    expect(onManifest).toHaveBeenCalledWith(SAMPLE_MANIFEST);

    // Offline daemon → skips gracefully without throwing
    const failing = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      { fetchEnvJson: vi.fn(async () => Promise.reject(new Error("404"))) },
    );
    expect(failing.manifests).toHaveLength(0);
    expect(failing.skippedCount).toBe(1);

    // Unsupported daemon (HTTP 404) → skips cleanly and caches so subsequent scans do not spam 404s
    resetUnsupportedScanEnvironmentsForTests();
    const env404Target = {
      id: "cloud-404",
      environmentId: "env-cloud-404" as EnvironmentId,
      label: "Legacy Box",
      kind: "cloud_vm" as const,
    };
    const fetch404 = vi.fn(async () => {
      throw new EnvironmentHttpError(404, "Not Found", env404Target.environmentId);
    });
    const first404 = await scanAuthorizedEnvironments(
      [env404Target],
      { read_cli_history: true, scan_projects: true },
      { fetchEnvJson: fetch404 },
    );
    expect(first404.manifests).toHaveLength(0);
    expect(first404.skippedCount).toBe(1);
    expect(fetch404).toHaveBeenCalledTimes(1);

    const second404 = await scanAuthorizedEnvironments(
      [env404Target],
      { read_cli_history: true, scan_projects: true },
      { fetchEnvJson: fetch404 },
    );
    expect(second404.skippedCount).toBe(1);
    expect(fetch404).toHaveBeenCalledTimes(1);
    resetUnsupportedScanEnvironmentsForTests();
  });

  it("sends canonical include_cli_history and include_projects consent flags to the scanner", async () => {
    const capturedBodies: Array<Record<string, unknown>> = [];
    const fetchEnvJson = vi.fn(async (req: { readonly body?: unknown }) => {
      capturedBodies.push((req.body ?? {}) as Record<string, unknown>);
      return SAMPLE_MANIFEST;
    }) as unknown as NonNullable<Parameters<typeof scanAuthorizedEnvironments>[2]>["fetchEnvJson"];
    const target = {
      id: "mac-1",
      environmentId: "env-mac" as EnvironmentId,
      label: "Mikhail MacBook",
      kind: "mac" as const,
    };

    await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: false, scan_projects: true },
      fetchEnvJson ? { fetchEnvJson } : {},
    );

    expect(capturedBodies).toHaveLength(1);
    expect(capturedBodies[0]).toMatchObject({
      consent: true,
      include_cli_history: false,
      include_projects: true,
      environment_id: "mac-1",
      environment_label: "Mikhail MacBook",
      environment_kind: "mac",
    });
    expect(capturedBodies[0]).not.toHaveProperty("read_cli_history");
    expect(capturedBodies[0]).not.toHaveProperty("scan_projects");
  });

  it("times out slow computers independently, keeps fast manifests, and quietly skips 404 daemons", async () => {
    resetUnsupportedScanEnvironmentsForTests();
    const fastTarget = {
      id: "mac-fast",
      environmentId: "env-mac-fast" as EnvironmentId,
      label: "Mikhail Mac",
      kind: "mac" as const,
    };
    const slowTarget = {
      id: "box-slow",
      environmentId: "env-box-slow" as EnvironmentId,
      label: "Slow Box",
      kind: "cloud_vm" as const,
    };
    const legacyTarget = {
      id: "box-legacy",
      environmentId: "env-box-legacy" as EnvironmentId,
      label: "Legacy Box",
      kind: "cloud_vm" as const,
    };

    let slowSignalAborted = false;
    const fetchEnvJson = vi.fn(
      async (req: { readonly environmentId: EnvironmentId; readonly signal?: AbortSignal }) => {
        if (req.environmentId === fastTarget.environmentId) {
          return {
            ...SAMPLE_MANIFEST,
            environment_id: fastTarget.id,
            environment_label: fastTarget.label,
          };
        }
        if (req.environmentId === legacyTarget.environmentId) {
          throw new EnvironmentHttpError(404, "Not Found", legacyTarget.environmentId);
        }
        req.signal?.addEventListener("abort", () => {
          slowSignalAborted = true;
        });
        await new Promise((resolve) => setTimeout(resolve, 200));
        return {
          ...SAMPLE_MANIFEST,
          environment_id: slowTarget.id,
          environment_label: slowTarget.label,
        };
      },
    ) as unknown as NonNullable<Parameters<typeof scanAuthorizedEnvironments>[2]>["fetchEnvJson"];

    const res = await scanAuthorizedEnvironments(
      [fastTarget, slowTarget, legacyTarget],
      { read_cli_history: true, scan_projects: true },
      {
        ...(fetchEnvJson ? { fetchEnvJson } : {}),
        timeoutMs: 30,
      },
    );

    expect(res.manifests.map((m) => m.environment_label)).toEqual(["Mikhail Mac"]);
    expect(res.skippedCount).toBe(2);
    expect(slowSignalAborted).toBe(true);
    expect(res.outcomes.map((o) => [o.target.id, o.status])).toEqual([
      ["mac-fast", "ok"],
      ["box-slow", "timeout"],
      ["box-legacy", "unsupported"],
    ]);
    resetUnsupportedScanEnvironmentsForTests();
  });

  it("detects missing subscriptions only for providers with >= 5 sessions not connected", () => {
    const nudges = detectMissingAiSuggestions([SAMPLE_MANIFEST], new Set(["claude"]));
    // Claude is connected, Antigravity has only 3 sessions, Codex has 42 and isn't connected
    expect(nudges).toHaveLength(1);
    expect(nudges[0]?.provider).toBe("codex");
    expect(nudges[0]?.sessions_30d).toBe(42);
  });

  it("merges scan audits across multiple environments cleanly", () => {
    const merged = mergeScanAudits([SAMPLE_MANIFEST]);
    expect(merged.totalSessionFilesPeeked).toBe(76);
    expect(merged.totalProjectsInspected).toBe(2);
    expect(merged.totalSensitiveSkipped).toBe(9);
    expect(merged.totalSecretsRedacted).toBe(2);
    expect(merged.totalPayloadBytes).toBe(4096);
  });

  it("parses chunked SSE synthesis frames safely", () => {
    const part1 =
      'data: {"stage":"projects","message":"Selecting repos","pct":35}\n\ndata: {"stage":"bo';
    const r1 = parseSseEvents(part1);
    expect(r1.events).toHaveLength(1);
    expect(r1.events[0]?.stage).toBe("projects");

    const part2 = `${r1.rest}ts","pct":80}\n\ndata: [DONE]\n\ndata: not-json\n\n`;
    const r2 = parseSseEvents(part2);
    expect(r2.events).toHaveLength(1);
    expect(r2.events[0]?.stage).toBe("bots");
    expect(r2.rest).toBe("");
  });

  it("falls back to a complete, invariant-safe proposal when backend synthesis isn't live", async () => {
    const progress: number[] = [];
    const req = {
      manifests: [SAMPLE_MANIFEST],
      quiz: {
        ...createDefaultQuizAnswers(),
        weekly_goal: "Ship Uno Work 2.0 Wave 2",
      },
      connected_ai_sources: [
        {
          id: "src-claude",
          provider: "anthropic",
          label: "Claude Max",
          default_model: "claude-opus-4",
        },
      ],
      connected_environments: [{ id: "mac-1", label: "Mikhail MacBook", kind: "mac" as const }],
      connected_connectors: ["gmail", "github"],
      existing_bot_ids: [],
    };
    const res = await synthesizeOnboardingProposal(req, {
      onProgress: (ev) => {
        if (typeof ev.pct === "number") progress.push(ev.pct);
      },
    });
    expect(res.source).toBe("fallback");
    expect(progress.at(-1)).toBe(100);
    expect(res.proposal.bots.filter((b) => b.is_main)).toHaveLength(1);
    expect(res.proposal.bots.length).toBeGreaterThanOrEqual(2);
    expect(res.proposal.bots.length).toBeLessThanOrEqual(6);
    for (const bot of res.proposal.bots) {
      expect(bot.secrets_policy).toBe("ask_on_demand");
      expect(bot.model_recommendation.background_role).toBe("uno_ai_fast");
    }
    expect(res.proposal.first_dialog.starter_doc.content).toContain("Ship Uno Work 2.0 Wave 2");
    expect(res.proposal.first_dialog.welcome_message.html_block.html).toContain("window.uno");

    // Also verify by_project team split creates project-dedicated bots
    const byProj = buildFallbackOnboardingProposal({
      ...req,
      quiz: { ...req.quiz, team_split: "by_project" },
    });
    expect(byProj.bots.some((b) => b.name === "uno-project")).toBe(true);
  });

  it("drops incomplete scan manifests (missing environment_label) and projects without path on entry", async () => {
    const missingLabelTarget = {
      id: "box-nolabel",
      environmentId: "env-box-nolabel" as EnvironmentId,
      label: "No Label Box",
      kind: "cloud_vm" as const,
    };
    const partialProjectsTarget = {
      id: "mac-partial",
      environmentId: "env-mac-partial" as EnvironmentId,
      label: "Mac Partial",
      kind: "mac" as const,
    };

    const fetchEnvJson = vi.fn(async (req: { readonly environmentId: EnvironmentId }) => {
      if (req.environmentId === missingLabelTarget.environmentId) {
        const { environment_label: _omitted, ...withoutLabel } = SAMPLE_MANIFEST;
        return withoutLabel;
      }
      return {
        ...SAMPLE_MANIFEST,
        environment_id: "mac-partial",
        environment_label: "Mac Partial",
        projects: [
          { slug: "broken-no-path", name: "Broken", auto_sync_eligible: true },
          { slug: "empty-path", name: "Empty", path: "   ", auto_sync_eligible: true },
          SAMPLE_MANIFEST.projects[0],
        ],
      };
    }) as unknown as NonNullable<Parameters<typeof scanAuthorizedEnvironments>[2]>["fetchEnvJson"];

    const scanRes = await scanAuthorizedEnvironments(
      [missingLabelTarget, partialProjectsTarget],
      { read_cli_history: true, scan_projects: true },
      fetchEnvJson ? { fetchEnvJson } : {},
    );

    expect(scanRes.manifests).toHaveLength(1);
    expect(scanRes.manifests[0]?.environment_label).toBe("Mac Partial");
    expect(scanRes.manifests[0]?.projects.map((p) => p.slug)).toEqual(["uno-project"]);
    expect(scanRes.outcomes.map((o) => [o.target.id, o.status])).toEqual([
      ["box-nolabel", "error"],
      ["mac-partial", "ok"],
    ]);

    const baseProposal = buildFallbackOnboardingProposal({
      manifests: [SAMPLE_MANIFEST],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "Mac", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const malformedProposal = {
      ...baseProposal,
      projects: [
        { slug: "missing-path", name: "Missing", environment_id: "mac-1", auto_unigit: true },
        baseProposal.projects[0],
      ],
    };

    const { isValidScanManifest, sanitizeOnboardingProposal } = await import("./onboardingClient");
    const { environment_label: _dropped, ...manifestNoLabel } = SAMPLE_MANIFEST;
    expect(isValidScanManifest(manifestNoLabel)).toBe(false);

    const sanitized = sanitizeOnboardingProposal(malformedProposal);
    expect(sanitized).not.toBeNull();
    expect(sanitized?.projects.map((p) => p.slug)).toEqual(["uno-project"]);

    // Proposal with no valid bots is rejected
    expect(
      sanitizeOnboardingProposal({
        ...baseProposal,
        bots: [{ temp_id: "", name: "" }],
      }),
    ).toBeNull();
  });

  it("expires the unsupported-scan cache after TTL and resets it when cleared", async () => {
    const client = await import("./onboardingClient");
    client.resetUnsupportedScanEnvironmentsForTests();
    let clock = 1_000_000;
    let shouldFail = true;
    const target = {
      id: "box-upgraded",
      environmentId: "env-box-upgraded" as EnvironmentId,
      label: "Upgraded Box",
      kind: "cloud_vm" as const,
    };
    const fetchEnvJson = vi.fn(async () => {
      if (shouldFail) {
        throw new EnvironmentHttpError(404, "Not Found", target.environmentId);
      }
      return {
        ...SAMPLE_MANIFEST,
        environment_id: target.id,
        environment_label: target.label,
      };
    }) as unknown as NonNullable<Parameters<typeof scanAuthorizedEnvironments>[2]>["fetchEnvJson"];

    // 1. Initial 404 is cached
    const first = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      { ...(fetchEnvJson ? { fetchEnvJson } : {}), now: () => clock },
    );
    expect(first.skippedCount).toBe(1);
    expect(fetchEnvJson).toHaveBeenCalledTimes(1);

    // 2. Within TTL (9 minutes later) -> still skipped without HTTP call
    shouldFail = false;
    clock += 9 * 60 * 1000;
    const cached = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      { ...(fetchEnvJson ? { fetchEnvJson } : {}), now: () => clock },
    );
    expect(cached.skippedCount).toBe(1);
    expect(fetchEnvJson).toHaveBeenCalledTimes(1);

    // 3. Past TTL (10 minutes + 1 ms from initial 404) -> retries and succeeds
    clock += 60 * 1000 + 1;
    const afterExpiry = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      { ...(fetchEnvJson ? { fetchEnvJson } : {}), now: () => clock },
    );
    expect(afterExpiry.manifests).toHaveLength(1);
    expect(fetchEnvJson).toHaveBeenCalledTimes(2);

    // 4. Explicit clear (called on new wizard launch) resets cache immediately
    shouldFail = true;
    await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      { ...(fetchEnvJson ? { fetchEnvJson } : {}), now: () => clock },
    );
    expect(fetchEnvJson).toHaveBeenCalledTimes(3);
    shouldFail = false;
    client.clearUnsupportedScanCache();
    const afterClear = await scanAuthorizedEnvironments(
      [target],
      { read_cli_history: true, scan_projects: true },
      { ...(fetchEnvJson ? { fetchEnvJson } : {}), now: () => clock },
    );
    expect(afterClear.manifests).toHaveLength(1);
    expect(fetchEnvJson).toHaveBeenCalledTimes(4);
    client.resetUnsupportedScanEnvironmentsForTests();
  });

  it("uses bot hand ids (box number / helper id) in fallback proposals and excludes local computers without a helper", async () => {
    const { buildConnectedOnboardingEnvironments } = await import(
      "../../components/onboarding/v2/CanonicalOnboardingWizard"
    );
    const computers = [
      {
        id: "11111111-2222-4333-8444-555555555555",
        name: "uno-work",
        kind: "cloud_vm" as const,
        status: "online" as const,
        protocol: "uno-hand/v1",
        capabilities: ["exec", "files"],
        environmentId: "11111111-2222-4333-8444-555555555555",
        boxId: 395,
        source: "daemon" as const,
      },
      {
        id: "22222222-3333-4444-8555-666666666666",
        name: "Local Mac without helper",
        kind: "mac" as const,
        status: "online" as const,
        protocol: "uno-hand/v1",
        capabilities: ["exec", "files"],
        environmentId: "22222222-3333-4444-8555-666666666666",
        boxId: null,
        source: "daemon" as const,
      },
      {
        id: "33333333-4444-4555-8666-777777777777",
        name: "Mikhail Mac (helper)",
        kind: "mac" as const,
        status: "online" as const,
        protocol: "uno-hand/v1",
        capabilities: ["exec", "files"],
        environmentId: "33333333-4444-4555-8666-777777777777",
        boxId: null,
        source: "daemon" as const,
        connectedViaHelper: true,
        helperComputerId: "mac-mikhail",
      },
    ];

    const connectedEnvironments = buildConnectedOnboardingEnvironments(computers);
    const proposal = buildFallbackOnboardingProposal({
      manifests: [SAMPLE_MANIFEST],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: connectedEnvironments,
      connected_connectors: [],
      existing_bot_ids: [],
    });

    // The main bot gets every computer, a project bot only those its project lives on.
    expect(proposal.bots.find((bot) => bot.is_main)?.allowed_computers).toEqual([
      "ephemeral",
      "computer:395",
      "computer:mac-mikhail",
    ]);
    for (const bot of proposal.bots) {
      if (!bot.is_main) expect(bot.allowed_computers).toEqual(["ephemeral"]);
      expect(bot.allowed_computers).not.toContain("computer:11111111-2222-4333-8444-555555555555");
      expect(bot.allowed_computers).not.toContain("computer:22222222-3333-4444-8555-666666666666");
      expect(bot.allowed_computers).not.toContain("computer:33333333-4444-4555-8666-777777777777");
    }

    // Direct call without bot_hand_id also resolves box_id and drops local-only environments
    const directProposal = buildFallbackOnboardingProposal({
      manifests: [],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [
        { id: "env-box-42", label: "Cloud", kind: "cloud_vm", box_id: 42 },
        { id: "local-only-uuid", label: "Local", kind: "mac" },
      ],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    expect(directProposal.bots[0]?.allowed_computers).toEqual(["ephemeral", "computer:42"]);
  }, 30_000);

  it("returns scanned manifests in deterministic target order regardless of response timing", async () => {
    resetUnsupportedScanEnvironmentsForTests();
    const targetSlow = {
      id: "first-target",
      environmentId: "env-first" as EnvironmentId,
      label: "First",
      kind: "mac" as const,
    };
    const targetFast = {
      id: "second-target",
      environmentId: "env-second" as EnvironmentId,
      label: "Second",
      kind: "cloud_vm" as const,
    };
    const fetchEnvJson = vi.fn(async (req: { readonly environmentId: EnvironmentId }) => {
      if (req.environmentId === targetSlow.environmentId) {
        await new Promise((r) => setTimeout(r, 25));
        return {
          ...SAMPLE_MANIFEST,
          environment_id: targetSlow.id,
          environment_label: targetSlow.label,
        };
      }
      return {
        ...SAMPLE_MANIFEST,
        environment_id: targetFast.id,
        environment_label: targetFast.label,
      };
    }) as unknown as NonNullable<Parameters<typeof scanAuthorizedEnvironments>[2]>["fetchEnvJson"];

    const res = await scanAuthorizedEnvironments(
      [targetSlow, targetFast],
      { read_cli_history: true, scan_projects: true },
      fetchEnvJson ? { fetchEnvJson } : {},
    );
    expect(res.manifests.map((m) => m.environment_id)).toEqual(["first-target", "second-target"]);
  });

  it("drops server-proposed projects whose (computer, path) pair was not in the scans (Finding 1)", async () => {
    const { sanitizeOnboardingProposal } = await import("./onboardingClient");
    const manifestA: OnboardingScanManifestV1 = {
      ...SAMPLE_MANIFEST,
      environment_id: "comp-a",
      environment_label: "MacBook",
      environment_kind: "mac",
      home_dir: "/Users/mikhail",
      projects: [
        {
          ...SAMPLE_MANIFEST.projects[0]!,
          slug: "uno-project",
          name: "uno-project",
          path: "/Users/mikhail/projects/uno-project",
        },
      ],
    };
    const manifestB: OnboardingScanManifestV1 = {
      ...SAMPLE_MANIFEST,
      environment_id: "comp-b",
      environment_label: "uno-work",
      environment_kind: "cloud_vm",
      home_dir: "/home/unowork",
      projects: [],
    };
    const base = buildFallbackOnboardingProposal({
      manifests: [manifestA],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [
        { id: "comp-a", label: "MacBook", kind: "mac", bot_hand_id: "computer:mac-helper" },
        { id: "comp-b", label: "uno-work", kind: "cloud_vm", box_id: 395 },
      ],
      connected_connectors: [],
      existing_bot_ids: [],
    });

    const serverProposal = {
      ...base,
      projects: [
        // Valid: found on comp-a
        {
          slug: "uno-project",
          name: "uno-project",
          environment_id: "comp-a",
          path: "/Users/mikhail/projects/uno-project",
          auto_unigit: true,
          secrets_deferred: true,
          reason: "Scanned on A",
        },
        // Invalid: path came from comp-a, but server returned it under comp-b!
        {
          slug: "wrong-computer",
          name: "uno-project",
          environment_id: "comp-b",
          path: "/Users/mikhail/projects/uno-project",
          auto_unigit: true,
          secrets_deferred: true,
          reason: "Wrong computer",
        },
        // Invalid: hallucinated path not in any scan
        {
          slug: "hallucinated",
          name: "ghost",
          environment_id: "comp-a",
          path: "/Users/mikhail/projects/ghost",
          auto_unigit: true,
          secrets_deferred: true,
          reason: "Not scanned",
        },
      ],
    };

    const sanitized = sanitizeOnboardingProposal(serverProposal, {
      manifests: [manifestA, manifestB],
      connectedEnvironments: [
        { id: "comp-a", label: "MacBook", kind: "mac", bot_hand_id: "computer:mac-helper" },
        { id: "comp-b", label: "uno-work", kind: "cloud_vm", box_id: 395 },
      ],
    });

    expect(sanitized).not.toBeNull();
    expect(sanitized?.projects.map((p) => [p.environment_id, p.path])).toEqual([
      ["comp-a", "/Users/mikhail/projects/uno-project"],
    ]);
  });

  it("translates server environment ids in allowed_computers to bot hand ids and drops untranslatable/helperless ones (Finding 2)", async () => {
    const { sanitizeOnboardingProposal } = await import("./onboardingClient");
    const connectedEnvironments = [
      {
        id: "11111111-2222-4333-8444-555555555555",
        label: "uno-work",
        kind: "cloud_vm" as const,
        box_id: 395,
        bot_hand_id: "computer:395",
      },
      {
        id: "22222222-3333-4444-8555-666666666666",
        label: "Mikhail Mac",
        kind: "mac" as const,
        bot_hand_id: "computer:mac-mikhail",
      },
      {
        id: "33333333-4444-4555-8666-777777777777",
        label: "Helperless Mac",
        kind: "mac" as const,
        bot_hand_id: null,
      },
    ];
    const base = buildFallbackOnboardingProposal({
      manifests: [],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: connectedEnvironments,
      connected_connectors: [],
      existing_bot_ids: [],
    });

    // Backend returns raw environment IDs and unknown IDs
    const serverProposal = {
      ...base,
      bots: base.bots.map((bot) => ({
        ...bot,
        allowed_computers: [
          "ephemeral",
          "11111111-2222-4333-8444-555555555555",
          "22222222-3333-4444-8555-666666666666",
          "33333333-4444-4555-8666-777777777777", // helperless local Mac -> must be dropped
          "unknown-env-id", // not connected -> must be dropped
        ],
        default_hand: "33333333-4444-4555-8666-777777777777",
      })),
    };

    const sanitized = sanitizeOnboardingProposal(serverProposal, {
      manifests: [],
      connectedEnvironments,
    });

    expect(sanitized).not.toBeNull();
    for (const bot of sanitized!.bots) {
      expect(bot.allowed_computers).toEqual([
        "ephemeral",
        "computer:395",
        "computer:mac-mikhail",
      ]);
      expect(bot.default_hand).toBe("ephemeral");
    }
  });

  it("enforces strict boolean true for schedule enabled and project auto_unigit (Finding 5)", async () => {
    const { sanitizeOnboardingProposal } = await import("./onboardingClient");
    const base = buildFallbackOnboardingProposal({
      manifests: [SAMPLE_MANIFEST],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "Mac", kind: "mac", bot_hand_id: "computer:mac-1" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });

    const malformed = {
      ...base,
      projects: [
        { ...base.projects[0]!, auto_unigit: "false" },
        { ...base.projects[1]!, auto_unigit: undefined },
      ],
      bots: base.bots.map((bot, idx) =>
        idx === 0
          ? {
              ...bot,
              starter_schedules: [
                { name: "Missing enabled", cron: "0 9 * * *", timezone: "UTC", label: "9am", prompt: "hi" },
                { name: "String false", cron: "0 10 * * *", timezone: "UTC", label: "10am", prompt: "hi", enabled: "false" },
                { name: "True schedule", cron: "0 11 * * *", timezone: "UTC", label: "11am", prompt: "hi", enabled: true },
              ],
            }
          : bot,
      ),
    };

    const sanitized = sanitizeOnboardingProposal(malformed, {
      manifests: [SAMPLE_MANIFEST],
      connectedEnvironments: [{ id: "mac-1", label: "Mac", kind: "mac", bot_hand_id: "computer:mac-1" }],
    });

    expect(sanitized).not.toBeNull();
    expect(sanitized!.projects.every((p) => p.auto_unigit === false)).toBe(true);
    const schedules = sanitized!.bots[0]!.starter_schedules;
    expect(schedules.find((s) => s.name === "Missing enabled")?.enabled).toBe(false);
    expect(schedules.find((s) => s.name === "String false")?.enabled).toBe(false);
    expect(schedules.find((s) => s.name === "True schedule")?.enabled).toBe(true);
  });

  it("requires exactly one main bot and disambiguates duplicate bot temp_ids on entry (Finding 6)", async () => {
    const { sanitizeOnboardingProposal } = await import("./onboardingClient");
    const base = buildFallbackOnboardingProposal({
      manifests: [],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [],
      connected_connectors: ["gmail"],
      existing_bot_ids: [],
    });

    // 1. Zero main bots -> rejected
    expect(
      sanitizeOnboardingProposal({
        ...base,
        bots: base.bots.map((b) => ({ ...b, is_main: false })),
      }),
    ).toBeNull();

    // 2. Two main bots -> rejected
    expect(
      sanitizeOnboardingProposal({
        ...base,
        bots: base.bots.map((b, i) => ({ ...b, is_main: i < 2 })),
      }),
    ).toBeNull();

    // 3. String "false" for is_main is NOT treated as true
    expect(
      sanitizeOnboardingProposal({
        ...base,
        bots: base.bots.map((b) => ({ ...b, is_main: "false" })),
      }),
    ).toBeNull();

    // 4. Duplicate temp_ids are disambiguated uniquely and first_dialog points to the main bot
    const dupIds = sanitizeOnboardingProposal({
      ...base,
      bots: [
        { ...base.bots[0]!, temp_id: "dup-bot", is_main: true },
        { ...base.bots[1]!, temp_id: "dup-bot", is_main: false },
        { ...base.bots[1]!, temp_id: "DUP-BOT", is_main: false, name: "Analyst" },
      ],
      first_dialog: {
        ...base.first_dialog,
        main_bot_temp_id: "nonexistent-id",
      },
    });
    expect(dupIds).not.toBeNull();
    expect(dupIds!.bots.map((b) => b.temp_id)).toEqual(["dup-bot", "dup-bot-2", "DUP-BOT-3"]);
    expect(dupIds!.first_dialog.main_bot_temp_id).toBe("dup-bot");
  });
});

describe("who designed the team", () => {
  afterEach(() => vi.unstubAllGlobals());

  const request = {
    manifests: [SAMPLE_MANIFEST],
    quiz: createDefaultQuizAnswers(),
    connected_ai_sources: [],
    connected_environments: [{ id: "mac-1", label: "Mac", kind: "mac" as const }],
    connected_connectors: ["gmail"],
    existing_bot_ids: [],
    existing_bots: [],
  };
  const byModel = {
    ...buildFallbackOnboardingProposal(request),
    run_id: "onb_model",
    generated_by: { provider: "anthropic", model: "opus" },
  };
  const stream = (last: Record<string, unknown>) =>
    `data: ${JSON.stringify({ stage: "bots", message: "…", pct: 55 })}\n\n: ping\n\ndata: ${JSON.stringify({ done: true, ...last })}\n\n`;
  const desktopAnswers = (body: unknown) => {
    const send = vi.fn(async (_input: { readonly body?: unknown }) => ({ status: 200, body }));
    vi.stubGlobal("window", { desktopBridge: { unoAccount: { request: send } } });
    return send;
  };

  it("desktop: a streamed answer arrives as text and is still the model's team", async () => {
    const send = desktopAnswers(stream({ proposal: byModel }));
    const res = await synthesizeOnboardingProposal(request);
    expect(res.source).toBe("live");
    expect(res.proposal.run_id).toBe("onb_model");
    expect(send.mock.calls[0]![0].body).not.toHaveProperty("existing_bots");
  });

  it("with bots of their own the person gets only what is missing, never the model's team", async () => {
    // The model knows nothing of these bots: it would add a second main bot
    // and a second bot for a project that has one.
    const send = desktopAnswers(stream({ proposal: byModel }));
    const res = await synthesizeOnboardingProposal({
      ...request,
      existing_bot_ids: ["1", "2"],
      existing_bots: [
        { id: "1", name: "Boss", projects: ["*"] },
        { id: "2", name: "Cooper", projects: ["uno-project"] },
      ],
    });
    expect(send).not.toHaveBeenCalled();
    expect(res.source).toBe("fallback");
    expect(res.proposal.bots.map((b) => b.name)).toEqual(["Boss", "Inbox"]);
    expect(newBotsIn(res.proposal.bots, ["Boss", "Cooper"]).map((b) => b.name)).toEqual(["Inbox"]);
  });

  it("desktop: a plain JSON answer works too", async () => {
    desktopAnswers({ done: true, proposal: byModel });
    expect((await synthesizeOnboardingProposal(request)).source).toBe("live");
  });

  it("the service's stock team is not shown as designed: the team follows the projects", async () => {
    const stock = { ...byModel, generated_by: { provider: "uno_fallback", model: "stock" } };
    for (const last of [
      { proposal: stock },
      { proposal: byModel, fallback_used: true, fallback_proposal: byModel },
    ]) {
      desktopAnswers(stream(last));
      const res = await synthesizeOnboardingProposal(request);
      expect(res.source).toBe("fallback");
      expect(res.proposal.bots.map((b) => b.name)).toEqual([
        "Uno",
        "Uno Project",
        "Inbox",
      ]);
    }
  });
});
