import { describe, expect, it } from "vitest";

import { workingStyleSection } from "../magic/importPlan";
import type { SetupScanV1 } from "../magic/setupScanTypes";
import { createDefaultQuizAnswers, type OnboardingScanManifestV1 } from "../onboardingContract";
import {
  agentUsage,
  applyQuizAnswer,
  buildCanonPhases,
  buildComputerRows,
  buildConnectorRows,
  buildQuizQuestion,
  canLeaveStep,
  canReachStep,
  canonAiReady,
  canonWorkingStyle,
  type CanonComputerRead,
  computeHoursLine,
  failedReads,
  focusCandidates,
  mergeSetupScans,
  missingAiFamilies,
  nextQuizQuestion,
  quizPicked,
  quizSummary,
  quizToOnboardingAnswers,
  readAuditLine,
  readChipState,
  readFailureText,
  readsNeedAttention,
  subscriptionNudges,
} from "./canonFlow";

function scan(partial: Partial<SetupScanV1> = {}): SetupScanV1 {
  return {
    schema_version: 1,
    scanned_at: "2026-12-21T10:00:00Z",
    duration_ms: 400,
    agents: [],
    rules: [],
    skills: [],
    mcp_servers: [],
    memory: [],
    permissions: {},
    sample_messages: [],
    audit: { files_read: 3, sensitive_skipped: 0, secrets_redacted: 0, payload_bytes: 100 },
    ...partial,
  };
}

function manifest(partial: Partial<OnboardingScanManifestV1> = {}): OnboardingScanManifestV1 {
  return {
    schema_version: 1,
    environment_id: "mac-1",
    environment_label: "MacBook Pro",
    environment_kind: "mac",
    scanned_at: "2026-12-21T10:00:00Z",
    duration_ms: 900,
    provider_usage: [],
    recent_sessions: [],
    projects: [],
    scan_audit: {
      roots_checked: ["~/projects"],
      session_files_peeked: 10,
      project_dirs_inspected: 4,
      sensitive_files_skipped: 1,
      secrets_redacted_count: 0,
      payload_bytes: 2000,
    },
    ...partial,
  };
}

const project = (slug: string, sessions: number) => ({
  slug,
  name: slug.toUpperCase(),
  path: `~/projects/${slug}`,
  auto_sync_eligible: true,
  session_count_30d: sessions,
  git_remote: null,
  stack_hints: [],
  recent_commits: [],
  readme_excerpt: null,
});

describe("step gates", () => {
  it("AI is the only mandatory step; Review needs a proposal", () => {
    const closed = { aiReady: false, proposalReady: false };
    expect(canLeaveStep("ai", closed)).toBe(false);
    expect(canLeaveStep("computers", closed)).toBe(true);
    expect(canLeaveStep("connectors", closed)).toBe(true);
    expect(canLeaveStep("setup", closed)).toBe(false);
    expect(canReachStep("computers", closed)).toBe(false);
    expect(canReachStep("setup", { aiReady: true, proposalReady: false })).toBe(true);
    expect(canReachStep("review", { aiReady: true, proposalReady: false })).toBe(false);
    expect(canReachStep("review", { aiReady: true, proposalReady: true })).toBe(true);
  });

  it("any working source opens Step 1, a source that needs sign-in doesn't", () => {
    expect(canonAiReady({ unoAiReady: true, sources: [] })).toBe(true);
    expect(canonAiReady({ unoAiReady: false, sources: [{ state: "signin" }] })).toBe(false);
    expect(canonAiReady({ unoAiReady: false, sources: [{ state: "ready" }] })).toBe(true);
  });

  it("lists the subscription families still missing", () => {
    expect(
      missingAiFamilies([
        { family: "claude", state: "ready" },
        { family: "key", state: "ready" },
      ]),
    ).toEqual(["chatgpt", "gemini"]);
  });
});

describe("computers", () => {
  it("joins connected computers with account resources and adds asleep cloud computers", () => {
    const rows = buildComputerRows(
      [
        {
          id: "c-cloud",
          name: "uno-work",
          kind: "cloud_vm",
          status: "online",
          environmentId: "env-2",
          boxId: 395,
        },
        { id: "c-mac", name: "MacBook Pro", kind: "mac", status: "online", environmentId: "env-1" },
        { id: "c-phone", name: "Phone", kind: "device", status: "online" },
      ],
      [
        {
          id: 395,
          name: "uno-work",
          vcpu: 8,
          ramMb: 16384,
          diskGb: 160,
          alwaysOn: true,
          status: "running",
        },
        {
          id: 2507,
          name: "uno-product",
          vcpu: 4,
          ramMb: 8192,
          diskGb: 80,
          alwaysOn: false,
          status: "stopped",
        },
      ],
    );
    expect(rows.map((r) => r.name)).toEqual(["MacBook Pro", "uno-work", "uno-product"]);
    expect(rows[1]).toMatchObject({
      specs: "8 vCPU · 16 GB · 160 GB disk",
      alwaysOn: true,
      readable: true,
    });
    expect(rows[2]).toMatchObject({
      state: "asleep",
      readable: false,
      specs: "4 vCPU · 8 GB · 80 GB disk",
    });
    expect(rows[0]).toMatchObject({ kind: "mac", specs: "Mac", readable: true });
  });

  it("shows free compute hours, or what temporary computers do when the pool is unknown", () => {
    expect(
      computeHoursLine({
        freeHours: 61.6,
        monthlyHours: 100,
        reservedHours: 30,
        usedHours: 8,
        parallel: 3,
      }),
    ).toBe("62 free compute hours left this month · up to 3 at once");
    expect(computeHoursLine(null)).toMatch(/clean cloud computer/);
  });
});

describe("connectors", () => {
  it("shows every connected account and hides Microsoft unless offered", () => {
    const rows = buildConnectorRows([
      { provider: "github", connected: true, account: "mikhail" },
      { provider: "gmail", connected: true, account: "a@x.com" },
      { provider: "gmail", connected: true, account: "b@x.com" },
      { provider: "notion", connected: false, account: null },
    ]);
    expect(rows.map((r) => r.id)).toEqual(["gmail", "github", "google-drive", "notion"]);
    expect(rows[0]!.accounts).toEqual(["a@x.com", "b@x.com"]);
    expect(
      buildConnectorRows([{ provider: "microsoft", connected: false, account: null }]).some(
        (r) => r.id === "microsoft",
      ),
    ).toBe(true);
  });
});

describe("reading the setup honestly", () => {
  const read = (patch: Partial<CanonComputerRead>): CanonComputerRead => ({
    computerId: "mac",
    label: "MacBook Pro",
    setup: "ok",
    projects: "ok",
    ...patch,
  });

  it("a service without the reader is skipped quietly, never an error", () => {
    const skipped = read({ setup: "unsupported", projects: "unsupported" });
    expect(failedReads([skipped])).toHaveLength(0);
    expect(readFailureText(skipped)).toBeNull();
    expect(readsNeedAttention([skipped])).toBe(false);
    expect(readsNeedAttention([skipped, read({ setup: "unsupported", projects: "ok" })])).toBe(
      false,
    );
  });

  it("a real failure is a failure with a reason, not an empty setup", () => {
    expect(failedReads([read({ projects: "error" })])).toHaveLength(1);
    expect(readFailureText(read({ projects: "timeout" }))).toMatch(/too long/);
    expect(readFailureText(read({ setup: "error", projects: "unsupported" }))).toBe(
      "Couldn’t read MacBook Pro.",
    );
    expect(readFailureText(read({}))).toBeNull();
    // Waits for Try again only when nothing was read at all.
    const broken = read({ setup: "timeout", projects: "error" });
    expect(readsNeedAttention([broken])).toBe(true);
    expect(
      readsNeedAttention([broken, read({ setup: "unsupported", projects: "unsupported" })]),
    ).toBe(true);
    expect(readsNeedAttention([broken, read({ computerId: "box" })])).toBe(false);
  });

  it("only skipped computers: the rail is calm and setup starts from the answers", () => {
    const phases = buildCanonPhases({
      reads: [
        read({ setup: "unsupported", projects: "unsupported" }),
        read({
          computerId: "box",
          label: "work-box",
          setup: "unsupported",
          projects: "unsupported",
        }),
      ],
      scan: null,
      manifests: [],
      designing: true,
      proposal: null,
      designError: null,
      nothingToRead: false,
    });
    expect(phases[0]).toMatchObject({
      state: "done",
      detail: "Setup uses your answers and connected apps",
    });
    expect(phases[1]).toMatchObject({
      state: "done",
      detail: "Add projects later from any computer",
    });
    expect(phases.map((p) => p.detail).join(" ")).not.toMatch(/Couldn’t|didn’t answer/);
  });

  it("the rail never says 'nothing found' while every read failed", () => {
    const phases = buildCanonPhases({
      reads: [read({ setup: "timeout", projects: "error" })],
      scan: null,
      manifests: [],
      designing: false,
      proposal: null,
      designError: null,
      nothingToRead: false,
    });
    expect(phases[0]).toMatchObject({
      state: "attention",
      detail: "Couldn’t read the history yet",
    });
    expect(phases[1]).toMatchObject({
      state: "attention",
      detail: "Couldn’t read the project folders yet",
    });
  });

  it("reports real finds: sessions per agent and projects", () => {
    const phases = buildCanonPhases({
      reads: [read({})],
      scan: scan({
        agents: [{ id: "claude", installed: true, signed_in: true, sessions_30d: 140 }],
      }),
      manifests: [
        manifest({
          provider_usage: [
            { provider: "codex", sessions_30d: 38, sessions_scanned: 38, last_active_at: null },
          ],
          projects: [project("uno", 90), project("site", 4)],
        }),
      ],
      designing: true,
      proposal: null,
      designError: null,
      nothingToRead: false,
    });
    expect(phases[0]!.detail).toBe("Claude Code · 140, Codex · 38");
    expect(phases[1]!.detail).toBe("2 projects found");
    expect(phases[2]!.state).toBe("running");
  });

  it("merges agent setups from several computers", () => {
    const merged = mergeSetupScans([
      scan({ agents: [{ id: "claude", installed: true, signed_in: false, sessions_30d: 10 }] }),
      scan({
        agents: [{ id: "claude", installed: true, signed_in: true, sessions_30d: 5 }],
        sample_messages: ["hi"],
      }),
    ]);
    expect(merged?.agents).toEqual([
      { id: "claude", installed: true, signed_in: true, sessions_30d: 15 },
    ]);
    expect(merged?.sample_messages).toEqual(["hi"]);
    expect(mergeSetupScans([])).toBeNull();
  });
});

describe("subscription nudge", () => {
  it("suggests a subscription the person clearly uses but didn't connect", () => {
    const usage = agentUsage(
      scan({ agents: [{ id: "codex", installed: true, signed_in: true, sessions_30d: 38 }] }),
      [],
    );
    const nudges = subscriptionNudges({
      usage,
      connected: new Set(["claude"]),
      dismissed: new Set(),
    });
    expect(nudges).toHaveLength(1);
    expect(nudges[0]).toMatchObject({ family: "chatgpt", sessions30d: 38 });
    expect(nudges[0]!.text).toMatch(/Codex 38 times/);
    expect(
      subscriptionNudges({ usage, connected: new Set(["chatgpt"]), dismissed: new Set() }),
    ).toEqual([]);
    expect(
      subscriptionNudges({ usage, connected: new Set(), dismissed: new Set(["chatgpt"]) }),
    ).toEqual([]);
  });

  it("ignores light use", () => {
    const usage = agentUsage(null, [
      manifest({
        provider_usage: [
          { provider: "antigravity", sessions_30d: 2, sessions_scanned: 2, last_active_at: null },
        ],
      }),
    ]);
    expect(subscriptionNudges({ usage, connected: new Set(), dismissed: new Set() })).toEqual([]);
  });
});

describe("personal quiz", () => {
  const projects = focusCandidates([
    manifest({ projects: [project("site", 4), project("uno", 90)] }),
  ]);

  it("asks only personal questions, with found projects as focus options", () => {
    expect(projects.map((p) => p.slug)).toEqual(["uno", "site"]);
    const q = buildQuizQuestion("focus", projects);
    expect(q.options.map((o) => o.label)).toEqual(["UNO", "SITE"]);
    expect(q.allowText).toBe(true);
    const titles = (["focus", "replies", "day"] as const).map(
      (id) => buildQuizQuestion(id, projects).title,
    );
    expect(titles.join(" ")).not.toMatch(/own|permission|autonom|ask before/i);
  });

  it("walks the questions in order and maps answers into the setup", () => {
    let answers = {};
    expect(nextQuizQuestion(answers)).toBe("focus");
    answers = applyQuizAnswer(answers, "focus", "project:uno");
    answers = applyQuizAnswer(answers, "replies", "detailed");
    expect(nextQuizQuestion(answers)).toBe("day");
    answers = applyQuizAnswer(answers, "day", "off");
    expect(nextQuizQuestion(answers)).toBeNull();

    const quiz = quizToOnboardingAnswers(createDefaultQuizAnswers(), answers, projects, "ru");
    expect(quiz).toMatchObject({
      communication_style: "detailed",
      morning_brief_time: "off",
      enable_morning_brief: false,
      weekly_goal: "UNO",
      lang: "ru",
    });
  });

  it("bots always do the work and ask only at real forks", () => {
    const style = canonWorkingStyle(
      { replies: "brief", focus: { text: "Launch" } },
      projects,
      "English",
    );
    expect(style).toMatchObject({
      freedom: "forks",
      reach: "here",
      focusProject: "Launch",
      replies: "brief",
    });
    const text = workingStyleSection(style);
    expect(text).toMatch(/Ask me only at real forks/);
    expect(text).toMatch(/short and direct/);
  });
});

describe("setup step view models", () => {
  it("marks a computer chip failed only for a real failure, skipped when it can't read yet", () => {
    const base = { computerId: "a", label: "Mac" };
    expect(readChipState({ ...base, setup: "ok", projects: "reading" })).toBe("reading");
    expect(readChipState({ ...base, setup: "ok", projects: "ok" })).toBe("read");
    expect(readChipState({ ...base, setup: "unsupported", projects: "ok" })).toBe("read");
    expect(readChipState({ ...base, setup: "unsupported", projects: "unsupported" })).toBe(
      "skipped",
    );
    expect(readChipState({ ...base, setup: "ok", projects: "timeout" })).toBe("failed");
    expect(readChipState({ ...base, setup: "unsupported", projects: "error" })).toBe("failed");
  });

  it("keeps the picked option and summarises answers in words", () => {
    const answers = applyQuizAnswer(applyQuizAnswer({}, "focus", "project:site"), "day", "off");
    expect(quizPicked("focus", answers)).toBe("project:site");
    expect(quizPicked("replies", answers)).toBeNull();
    expect(quizSummary(answers, [{ slug: "site", name: "Site" }])).toEqual([
      { id: "focus", label: "This week", value: "Site" },
      { id: "replies", label: "Replies", value: "Short and direct" },
      { id: "day", label: "Day starts", value: "No morning brief" },
    ]);
  });

  it("says what was really read, and nothing before a read", () => {
    expect(readAuditLine([])).toBeNull();
    expect(readAuditLine([manifest(), manifest({ environment_id: "box-2" })])).toBe(
      "This time: 8 project folders and 20 sessions, 2 sensitive files skipped.",
    );
  });
});
