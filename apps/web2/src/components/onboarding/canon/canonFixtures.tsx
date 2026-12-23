/**
 * Realistic mock screens of the canonical setup, built with the same pure
 * logic the app uses (rows, phases, nudges, quiz). Shared by the view test
 * and the before/after screenshots, so both show exactly what ships.
 *
 * @module components/onboarding/canon/canonFixtures
 */
import type { ReactNode } from "react";

import {
  autoSetup,
  DEFAULT_ACCOUNT_AI_PREFS,
  FABLE,
  OPUS,
  type YourAiPlan,
} from "../../../uno2/aiSetup.logic";
import {
  agentUsage,
  applyQuizAnswer,
  buildCanonPhases,
  buildComputerRows,
  buildConnectorRows,
  buildQuizQuestion,
  type CanonAccountBoxInput,
  type CanonComputerInput,
  type CanonComputerRead,
  type CanonQuizAnswers,
  type CanonStepId,
  failedReads,
  focusCandidates,
  focusName,
  nextQuizQuestion,
  quizPicked,
  readChipState,
  readFailureText,
  subscriptionNudges,
} from "../../../uno2/onboarding/canon/canonFlow";
import { withDefaultModelPicks } from "../../../uno2/onboarding/canon/canonModelDefaults";
import type { SetupScanV1 } from "../../../uno2/onboarding/magic/setupScanTypes";
import { buildInitialReviewSelections } from "../../../uno2/onboarding/onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingProposalV1,
  type OnboardingScanManifestV1,
  type OnboardingScannedProject,
} from "../../../uno2/onboarding/onboardingContract";
import type { ExistingBotRef } from "../../../uno2/onboarding/teamDesign";
import type { CanonOnboardingViewProps } from "./CanonOnboardingView";

export type CanonFixtureScreen =
  | "ai"
  | "computers"
  | "computers-add"
  | "connectors"
  | "setup-running"
  | "setup-error"
  | "setup-skipped"
  | "setup-done"
  | "review"
  | "review-rerun";

export const CANON_FIXTURE_SCREENS: readonly CanonFixtureScreen[] = [
  "ai",
  "computers",
  "computers-add",
  "connectors",
  "setup-running",
  "setup-error",
  "setup-skipped",
  "setup-done",
  "review",
  "review-rerun",
];

const noop = () => undefined;

const project = (
  slug: string,
  name: string,
  sessions: number,
  stack: readonly string[],
): OnboardingScannedProject => ({
  slug,
  name,
  path: `~/projects/${slug}`,
  auto_sync_eligible: true,
  session_count_30d: sessions,
  git_remote: `github.com/acme/${slug}`,
  stack_hints: stack,
  recent_commits: [],
  readme_excerpt: null,
});

const MAC_MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "env-mac",
  environment_label: "MacBook Pro",
  environment_kind: "mac",
  home_dir: "/Users/alex",
  scanned_at: "2026-12-21T10:00:00Z",
  duration_ms: 2100,
  provider_usage: [
    {
      provider: "claude",
      sessions_30d: 112,
      sessions_scanned: 112,
      last_active_at: "2026-12-21T09:00:00Z",
    },
    {
      provider: "codex",
      sessions_30d: 38,
      sessions_scanned: 38,
      last_active_at: "2026-12-20T18:00:00Z",
    },
  ],
  recent_sessions: [],
  projects: [
    project("storefront", "storefront", 41, ["TypeScript", "Next.js"]),
    project("billing-api", "billing-api", 23, ["Go", "Postgres"]),
    project("mobile-app", "mobile-app", 9, ["Swift"]),
  ],
  scan_audit: {
    roots_checked: ["~/projects", "~/.claude/projects", "~/.codex/sessions"],
    session_files_peeked: 150,
    project_dirs_inspected: 9,
    sensitive_files_skipped: 4,
    secrets_redacted_count: 2,
    payload_bytes: 48_000,
  },
};

const CLOUD_MANIFEST: OnboardingScanManifestV1 = {
  ...MAC_MANIFEST,
  environment_id: "env-cloud",
  environment_label: "work-box",
  environment_kind: "cloud_vm",
  home_dir: "/home/uno",
  provider_usage: [
    {
      provider: "claude",
      sessions_30d: 64,
      sessions_scanned: 64,
      last_active_at: "2026-12-21T08:00:00Z",
    },
  ],
  projects: [project("growth-site", "growth-site", 17, ["Astro"])],
  scan_audit: {
    ...MAC_MANIFEST.scan_audit,
    session_files_peeked: 64,
    project_dirs_inspected: 3,
    sensitive_files_skipped: 1,
  },
};

const SCAN: SetupScanV1 = {
  schema_version: 1,
  scanned_at: "2026-12-21T10:00:00Z",
  duration_ms: 840,
  agents: [
    { id: "claude", installed: true, signed_in: true, sessions_30d: 176 },
    { id: "codex", installed: true, signed_in: true, sessions_30d: 38 },
  ],
  rules: [],
  skills: [],
  mcp_servers: [],
  memory: [],
  permissions: {},
  sample_messages: [],
  audit: { files_read: 40, sensitive_skipped: 4, secrets_redacted: 2, payload_bytes: 30_000 },
};

const COMPUTERS: readonly CanonComputerInput[] = [
  {
    id: "mac",
    name: "MacBook Pro",
    kind: "mac",
    status: "online",
    environmentId: "env-mac",
    detail: "Mac",
  },
  {
    id: "cloud",
    name: "work-box",
    kind: "cloud_vm",
    status: "online",
    environmentId: "env-cloud",
    boxId: 4120,
  },
];

/** The macOS command `myComputer.pair` answers (a made-up code). */
const ADD_COMMAND_MAC = "curl -fsSL https://app.uno4.work/c/7KQ2-M9XF | sh";

const BOXES: readonly CanonAccountBoxInput[] = [
  {
    id: 4120,
    name: "work-box",
    vcpu: 8,
    ramMb: 16_384,
    diskGb: 160,
    alwaysOn: true,
    status: "running",
  },
  {
    id: 4188,
    name: "staging",
    vcpu: 2,
    ramMb: 4096,
    diskGb: 40,
    alwaysOn: false,
    status: "stopped",
  },
];

const READ_FROM = [
  { computerId: "mac", label: "MacBook Pro" },
  { computerId: "cloud", label: "work-box" },
] as const;

const COMPUTER_LABELS: Readonly<Record<string, string>> = {
  mac: "MacBook Pro",
  "env-mac": "MacBook Pro",
  "computer:mac": "MacBook Pro",
  cloud: "work-box",
  "env-cloud": "work-box",
  "computer:4120": "work-box",
};

/** The Claude subscription connected in Step 1: every bot starts on it. */
const CLAUDE_PLAN: YourAiPlan = {
  key: "src:src-claude",
  family: "claude",
  title: "Claude Max 20x",
  account: "work",
  email: null,
  state: "ready",
  restingUntil: null,
  place: { kind: "cloud" },
  sourceId: "src-claude",
  priority: 0,
  roomPercent: 80,
  windows: [],
  models: [OPUS, FABLE],
};

/** Setup opened again by someone who already has bots. */
const EXISTING_BOTS: readonly ExistingBotRef[] = [
  { id: "bot-uno", name: "Uno", projects: ["*"] },
  { id: "bot-shop", name: "Shop", projects: ["storefront"] },
];

function proposalFor(
  manifests: readonly OnboardingScanManifestV1[],
  existing: readonly ExistingBotRef[],
): OnboardingProposalV1 {
  return buildFallbackOnboardingProposal({
    manifests,
    quiz: createDefaultQuizAnswers(),
    connected_ai_sources: [
      {
        id: "src-claude",
        provider: "anthropic",
        label: "Claude Max",
        default_model: "claude-opus",
      },
      { id: "uno-ai", provider: "uno", label: "Uno AI", default_model: "uno/smart" },
    ],
    connected_environments: [
      { id: "mac", label: "MacBook Pro", kind: "mac", bot_hand_id: "mac" },
      {
        id: "cloud",
        label: "work-box",
        kind: "cloud_vm",
        box_id: 4120,
        bot_hand_id: "computer:4120",
      },
    ],
    connected_connectors: ["gmail", "github"],
    existing_bot_ids: existing.map((bot) => bot.id),
    existing_bots: existing,
  });
}

function setupProps(input: {
  readonly reads: readonly CanonComputerRead[];
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly scans: readonly SetupScanV1[];
  readonly blocked: boolean;
  readonly designing: boolean;
  readonly proposal: OnboardingProposalV1 | null;
  readonly answers: CanonQuizAnswers;
}): CanonOnboardingViewProps["setup"] {
  const scan = input.scans[0] ?? null;
  const projects = focusCandidates(input.manifests, 3);
  const id = nextQuizQuestion(input.answers);
  return {
    phases: buildCanonPhases({
      reads: input.reads,
      scan,
      manifests: input.manifests,
      designing: input.designing,
      proposal: input.proposal,
      designError: null,
      nothingToRead: false,
    }),
    computers: input.reads.map((r) => ({
      id: r.computerId,
      label: r.label,
      state: readChipState(r),
    })),
    failures: failedReads(input.reads).flatMap((r) => readFailureText(r) ?? []),
    blocked: input.blocked,
    designError: null,
    designing: input.designing,
    nudges: subscriptionNudges({
      usage: agentUsage(scan, input.manifests),
      connected: new Set(["claude"]),
      dismissed: new Set(),
    }),
    quiz: {
      question: id ? buildQuizQuestion(id, projects) : null,
      answer: focusName(input.answers, projects) ?? null,
      picked: id ? quizPicked(id, input.answers) : null,
    },
    onAnswer: noop,
    onChangeAnswer: noop,
    onRetry: noop,
    onContinueWithout: noop,
    onConnectNudge: noop,
    onDismissNudge: noop,
  };
}

const STEP: Readonly<Record<CanonFixtureScreen, CanonStepId>> = {
  ai: "ai",
  computers: "computers",
  "computers-add": "computers",
  connectors: "connectors",
  "setup-running": "setup",
  "setup-error": "setup",
  "setup-skipped": "setup",
  "setup-done": "setup",
  review: "review",
  "review-rerun": "review",
};

/**
 * One screen of the setup on mocks. `advanced` is the collapsed SSH block
 * (the live component in the app; tests pass a stub).
 */
export function canonFixture(
  screen: CanonFixtureScreen,
  options: { readonly desktop: boolean; readonly advanced: ReactNode },
): CanonOnboardingViewProps {
  const full = [MAC_MANIFEST, CLOUD_MANIFEST];
  const rerun = screen === "review-rerun";
  const reviewing = rerun || screen === "review";
  const proposal = proposalFor(full, rerun ? EXISTING_BOTS : []);
  const selections = withDefaultModelPicks(
    buildInitialReviewSelections(proposal),
    proposal,
    [CLAUDE_PLAN],
    new Set(),
  );
  const ok = READ_FROM.map((r): CanonComputerRead => ({ ...r, setup: "ok", projects: "ok" }));
  const allAnswered = applyQuizAnswer({}, "focus", "project:storefront");

  const setup =
    screen === "setup-running"
      ? setupProps({
          reads: [
            { ...READ_FROM[0], setup: "ok", projects: "reading" },
            { ...READ_FROM[1], setup: "ok", projects: "ok" },
          ],
          manifests: [CLOUD_MANIFEST],
          scans: [SCAN],
          blocked: false,
          designing: false,
          proposal: null,
          answers: {},
        })
      : screen === "setup-error"
        ? setupProps({
            reads: READ_FROM.map((r) => ({ ...r, setup: "timeout", projects: "error" })),
            manifests: [],
            scans: [],
            blocked: true,
            designing: false,
            proposal: null,
            answers: applyQuizAnswer({}, "focus", null, "Launch the new pricing page"),
          })
        : screen === "setup-skipped"
          ? // Every computer's service can't read the setup yet: a calm fresh start.
            setupProps({
              reads: READ_FROM.map((r) => ({
                ...r,
                setup: "unsupported",
                projects: "unsupported",
              })),
              manifests: [],
              scans: [],
              blocked: false,
              designing: true,
              proposal: null,
              answers: {},
            })
          : setupProps({
              reads: ok,
              manifests: full,
              scans: [SCAN],
              blocked: false,
              designing: false,
              proposal,
              answers: allAnswered,
            });

  // In the desktop app this Mac is offered in one click; "computers-add" is the
  // browser before the person's own computer is in: one command for it.
  const adding = screen === "computers-add";
  const computers =
    options.desktop || adding ? COMPUTERS.filter((c) => c.kind !== "mac") : COMPUTERS;

  return {
    step: STEP[screen],
    desktop: options.desktop,
    rerun,
    gate: { aiReady: true, proposalReady: screen === "setup-done" || reviewing },
    onGo: noop,
    onLater: noop,
    ai: {
      unoAi: { state: "ready", line: "Included in your plan · 40 h left this month" },
      onRecheck: noop,
      sources: [
        {
          key: "src:claude",
          family: "claude",
          title: "Claude Max 20x",
          account: "work",
          state: "ready",
          line: "Ready · In your cloud session",
        },
      ],
      onConnect: noop,
    },
    computers: {
      computers: buildComputerRows(computers, BOXES),
      thisMac: options.desktop ? "ask" : "hidden",
      hours: { freeHours: 62, monthlyHours: 120, reservedHours: 48, usedHours: 10, parallel: 3 },
      onAuthorizeThisMac: noop,
      addComputer: {
        open: adding,
        state: adding
          ? { kind: "command", command: ADD_COMMAND_MAC, wait: "waiting" }
          : { kind: "preparing" },
        os: "mac",
        phone: false,
        onOs: noop,
        onHide: noop,
      },
      onAddComputer: noop,
      advanced: options.advanced,
    },
    connectors: {
      rows: buildConnectorRows([
        { provider: "gmail", connected: true, account: "alex@acme.com" },
        { provider: "gmail", connected: true, account: "alex.r@gmail.com" },
        { provider: "github", connected: true, account: "acme" },
        { provider: "notion", connected: false, account: null },
        { provider: "google-drive", connected: false, account: null },
      ]),
      busy: null,
      onConnect: noop,
    },
    setup,
    review:
      reviewing
        ? {
            proposal,
            selections,
            manifests: full,
            computerLabels: COMPUTER_LABELS,
            unavailableSyncProjects: [],
            existingBotNames: rerun ? EXISTING_BOTS.map((b) => b.name) : [],
            accountSetup: autoSetup([CLAUDE_PLAN], DEFAULT_ACCOUNT_AI_PREFS),
            aiPlans: [CLAUDE_PLAN],
            shortcutConflicts: {},
            showDesktopShortcuts: options.desktop,
            launching: false,
            applyProgress: null,
            applyError: null,
            onUpdateBot: noop,
            onPickBotModel: noop,
            onToggleProject: noop,
            onLaunch: noop,
          }
        : null,
  };
}
