import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { SetupScanError } from "../magic/setupScanClient";
import type { SetupScanV1 } from "../magic/setupScanTypes";
import type { ScanEnvironmentOutcome, ScanEnvironmentTarget } from "../onboardingClient";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "../onboardingContract";
import {
  type CanonSetupIo,
  type CanonSetupRequest,
  type CanonSetupSnapshot,
  createCanonSetupRun,
} from "./canonSetupRun";

const target = (id: string): ScanEnvironmentTarget => ({
  id,
  environmentId: `env-${id}` as EnvironmentId,
  label: id === "mac" ? "MacBook Pro" : "uno-work",
  kind: id === "mac" ? "mac" : "cloud_vm",
});

const SCAN: SetupScanV1 = {
  schema_version: 1,
  scanned_at: "2026-12-21T10:00:00Z",
  duration_ms: 300,
  agents: [{ id: "claude", installed: true, signed_in: true, sessions_30d: 40 }],
  rules: [
    {
      source: "claude",
      scope: "global",
      path: "~/.claude/CLAUDE.md",
      bytes: 10,
      excerpt: "- Never push to main",
    },
  ],
  skills: [],
  mcp_servers: [],
  memory: [],
  permissions: {},
  sample_messages: [],
  audit: { files_read: 1, sensitive_skipped: 0, secrets_redacted: 0, payload_bytes: 10 },
};

const manifestFor = (t: ScanEnvironmentTarget): OnboardingScanManifestV1 => ({
  schema_version: 1,
  environment_id: t.id,
  environment_label: t.label,
  environment_kind: t.kind,
  scanned_at: "2026-12-21T10:00:00Z",
  duration_ms: 500,
  provider_usage: [],
  recent_sessions: [],
  projects: [],
  scan_audit: {
    roots_checked: [],
    session_files_peeked: 0,
    project_dirs_inspected: 0,
    sensitive_files_skipped: 0,
    secrets_redacted_count: 0,
    payload_bytes: 0,
  },
});

const ok = (t: ScanEnvironmentTarget): ScanEnvironmentOutcome => ({
  target: t,
  status: "ok",
  manifest: manifestFor(t),
});

function makeIo(overrides: Partial<CanonSetupIo> = {}): CanonSetupIo {
  return {
    readSetup: vi.fn(async () => SCAN),
    readProjects: vi.fn(async (t: ScanEnvironmentTarget) => ok(t)),
    fetchProfile: vi.fn(async () => null),
    synthesize: vi.fn(async (req) => ({
      proposal: buildFallbackOnboardingProposal({
        manifests: req.manifests,
        quiz: req.quiz,
        connected_ai_sources: [],
        connected_environments: [],
        connected_connectors: [],
        existing_bot_ids: [],
      }),
      source: "fallback" as const,
    })),
    clearReadCache: vi.fn(),
    ...overrides,
  };
}

function request(targets: readonly ScanEnvironmentTarget[]): CanonSetupRequest {
  return {
    targets,
    connectedAiSources: [],
    connectedEnvironments: [],
    connectedConnectors: [],
    existingBotIds: [],
    quiz: createDefaultQuizAnswers,
  };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await new Promise((r) => setTimeout(r, 0));
}

function run(targets: readonly ScanEnvironmentTarget[], io: CanonSetupIo) {
  const snaps: CanonSetupSnapshot[] = [];
  const r = createCanonSetupRun(request(targets), io, (s) => snaps.push(s));
  return { r, snaps };
}

describe("canon setup run", () => {
  it("reads every computer, then designs the bots from what it found", async () => {
    const io = makeIo();
    const { r } = run([target("mac"), target("cloud")], io);
    r.start();
    expect(r.getSnapshot().reads.map((x) => x.setup)).toEqual(["reading", "reading"]);
    await settle();
    const s = r.getSnapshot();
    expect(s.reads.every((x) => x.setup === "ok" && x.projects === "ok")).toBe(true);
    expect(s.manifests).toHaveLength(2);
    expect(io.synthesize).toHaveBeenCalledTimes(1);
    expect(vi.mocked(io.synthesize).mock.calls[0]![0].manifests).toHaveLength(2);
    expect(s.proposal).not.toBeNull();
    expect(s.blocked).toBe(false);
  });

  it("a computer without the reader (404) is skipped quietly: setup starts fresh", async () => {
    const io = makeIo({
      readSetup: vi.fn(async () => null),
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) => ({
        target: t,
        status: "unsupported" as const,
      })),
    });
    const { r } = run([target("cloud")], io);
    r.start();
    await settle();
    const s = r.getSnapshot();
    expect(s.reads[0]).toMatchObject({ setup: "unsupported", projects: "unsupported" });
    expect(s.blocked).toBe(false);
    expect(s.continuedWithout).toBe(false);
    // An answer, not a failure: never asked twice.
    expect(io.readSetup).toHaveBeenCalledTimes(1);
    expect(io.readProjects).toHaveBeenCalledTimes(1);
    expect(io.synthesize).toHaveBeenCalledTimes(1);
    expect(vi.mocked(io.synthesize).mock.calls[0]![0].manifests).toEqual([]);
    expect(s.proposal).not.toBeNull();
  });

  it("skips the computer without the reader and reads the others", async () => {
    const io = makeIo({
      readSetup: vi.fn(async (env: EnvironmentId) =>
        env === ("env-cloud" as EnvironmentId) ? null : SCAN,
      ),
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) =>
        t.id === "cloud" ? { target: t, status: "unsupported" as const } : ok(t),
      ),
    });
    const { r } = run([target("mac"), target("cloud")], io);
    r.start();
    await settle();
    const s = r.getSnapshot();
    expect(s.blocked).toBe(false);
    expect(s.setupScans).toEqual([SCAN]);
    expect(s.manifests).toHaveLength(1);
    expect(s.reads[1]).toMatchObject({ setup: "unsupported", projects: "unsupported" });
    expect(s.proposal).not.toBeNull();
  });

  it("reads a failed computer once more quietly before showing anything", async () => {
    let setupCalls = 0;
    let projectCalls = 0;
    const io = makeIo({
      readSetup: vi.fn(async () => {
        setupCalls += 1;
        if (setupCalls === 1) throw new Error("socket hang up");
        return SCAN;
      }),
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) => {
        projectCalls += 1;
        return projectCalls === 1 ? { target: t, status: "timeout" as const } : ok(t);
      }),
    });
    const { r, snaps } = run([target("mac")], io);
    r.start();
    await settle();
    expect(io.readSetup).toHaveBeenCalledTimes(2);
    expect(io.readProjects).toHaveBeenCalledTimes(2);
    expect(r.getSnapshot().reads[0]).toMatchObject({ setup: "ok", projects: "ok" });
    // The first failure never reached the screen.
    const shown = snaps.flatMap((x) => x.reads.flatMap((read) => [read.setup, read.projects]));
    expect(shown).not.toContain("error");
    expect(shown).not.toContain("timeout");
    expect(snaps.some((x) => x.blocked)).toBe(false);
    expect(r.getSnapshot().proposal).not.toBeNull();
  });

  it("a computer that keeps failing next to a skipped one still waits for Try again", async () => {
    const io = makeIo({
      readSetup: vi.fn(async (env: EnvironmentId) => {
        if (env === ("env-cloud" as EnvironmentId)) return null;
        throw new Error("502");
      }),
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) => ({
        target: t,
        status: t.id === "cloud" ? ("unsupported" as const) : ("error" as const),
      })),
    });
    const { r } = run([target("mac"), target("cloud")], io);
    r.start();
    await settle();
    const s = r.getSnapshot();
    expect(s.blocked).toBe(true);
    expect(s.reads[0]).toMatchObject({ setup: "error", projects: "error" });
    expect(io.synthesize).not.toHaveBeenCalled();
  });

  it("Try again re-reads only what failed and then designs", async () => {
    let fail = true;
    const io = makeIo({
      readSetup: vi.fn(async () => {
        if (fail) throw new SetupScanError("timeout", "slow");
        return SCAN;
      }),
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) =>
        fail ? { target: t, status: "error" as const } : ok(t),
      ),
    });
    const { r } = run([target("mac")], io);
    r.start();
    await settle();
    expect(r.getSnapshot().reads[0]).toMatchObject({ setup: "timeout", projects: "error" });
    expect(r.getSnapshot().blocked).toBe(true);
    // The first pass already tried twice.
    expect(io.readSetup).toHaveBeenCalledTimes(2);
    fail = false;
    r.retry();
    await settle();
    expect(io.readSetup).toHaveBeenCalledTimes(3);
    expect(io.clearReadCache).toHaveBeenCalled();
    expect(r.getSnapshot().reads[0]).toMatchObject({ setup: "ok", projects: "ok" });
    expect(r.getSnapshot().proposal).not.toBeNull();
  });

  it("goes on by itself when one computer answered, and keeps the other's failure visible", async () => {
    const io = makeIo({
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) =>
        t.id === "cloud" ? { target: t, status: "timeout" as const } : ok(t),
      ),
      readSetup: vi.fn(async (env: EnvironmentId) =>
        env === ("env-cloud" as EnvironmentId) ? null : SCAN,
      ),
    });
    const { r } = run([target("mac"), target("cloud")], io);
    r.start();
    await settle();
    const s = r.getSnapshot();
    expect(s.blocked).toBe(false);
    expect(s.proposal).not.toBeNull();
    expect(s.reads[1]).toMatchObject({ setup: "unsupported", projects: "timeout" });
  });

  it("Continue without it designs from the answers alone", async () => {
    const io = makeIo({
      readSetup: vi.fn(async () => {
        throw new Error("boom");
      }),
      readProjects: vi.fn(async (t: ScanEnvironmentTarget) => ({
        target: t,
        status: "error" as const,
      })),
    });
    const { r } = run([target("mac")], io);
    r.start();
    await settle();
    expect(r.getSnapshot().blocked).toBe(true);
    r.continueWithout();
    await settle();
    expect(r.getSnapshot()).toMatchObject({ blocked: false, continuedWithout: true });
    expect(r.getSnapshot().proposal).not.toBeNull();
  });

  it("asks for the person's profile only when there are rules or memory to read", async () => {
    const io = makeIo({ fetchProfile: vi.fn(async () => null) });
    const { r } = run([target("mac")], io);
    r.start();
    await settle();
    expect(io.fetchProfile).toHaveBeenCalledTimes(1);
    expect(vi.mocked(io.fetchProfile).mock.calls[0]![0].rules).toHaveLength(1);
    await expect(r.profileSettled()).resolves.toBeNull();

    const quiet = makeIo({ readSetup: vi.fn(async () => ({ ...SCAN, rules: [] })) });
    const second = run([target("mac")], quiet);
    second.r.start();
    await settle();
    expect(quiet.fetchProfile).not.toHaveBeenCalled();
    expect(second.r.getSnapshot().profile).toBeNull();
  });

  it("with no computer online, designs right away from the answers", async () => {
    const io = makeIo();
    const { r } = run([], io);
    r.start();
    await settle();
    expect(io.readSetup).not.toHaveBeenCalled();
    expect(r.getSnapshot().proposal).not.toBeNull();
  });

  it("reads the quiz when the model starts, not when the run was created", async () => {
    let goal = "";
    const io = makeIo();
    const r = createCanonSetupRun(
      {
        ...request([target("mac")]),
        quiz: () => ({ ...createDefaultQuizAnswers(), weekly_goal: goal }),
      },
      io,
      () => undefined,
    );
    r.start();
    goal = "Ship the onboarding";
    await settle();
    expect(vi.mocked(io.synthesize).mock.calls[0]![0].quiz.weekly_goal).toBe("Ship the onboarding");
  });
});
