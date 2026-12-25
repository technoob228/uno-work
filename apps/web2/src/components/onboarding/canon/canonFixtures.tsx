/**
 * Realistic mock screens of the canonical setup, built with the same pure
 * logic the app uses (rows, phases, nudges, bots). Shared by the view test
 * and the before/after screenshots, so both show exactly what ships.
 *
 * @module components/onboarding/canon/canonFixtures
 */
import { EMPTY_DRAFT } from "../../../projectKeys/keysDraft";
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
  buildCanonPhases,
  buildComputerRows,
  buildConnectorRows,
  type CanonAccountBoxInput,
  type CanonComputerInput,
  type CanonComputerRead,
  type CanonStepId,
  failedReads,
  focusCandidates,
  readFailureText,
  subscriptionNudges,
} from "../../../uno2/onboarding/canon/canonFlow";
import { keyBots } from "../../../uno2/onboarding/canon/canonKeys";
import { withDefaultModelPicks } from "../../../uno2/onboarding/canon/canonModelDefaults";
import {
  type CanonQuestionId,
  canonQuestions,
  setupFinds,
  type SetupScreen,
} from "../../../uno2/onboarding/canon/canonQuestions";
import type { SetupScanV1 } from "../../../uno2/onboarding/magic/setupScanTypes";
import { buildInitialReviewSelections } from "../../../uno2/onboarding/onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingProposalV1,
  type OnboardingScanManifestV1,
  type OnboardingScannedProject,
} from "../../../uno2/onboarding/onboardingContract";
import { type ExistingBotRef, newBotsIn } from "../../../uno2/onboarding/teamDesign";
import type { CanonOnboardingViewProps } from "./CanonOnboardingView";
import type { CanonFace } from "./CanonStartStep";
import type { CanonKeysLesson } from "./useCanonKeys";

export const CANON_FIXTURE_SCREENS = [
  "hello",
  "ai",
  "computers",
  "computers-add",
  "connectors",
  "setup-intro",
  "setup-focus",
  "setup-first",
  "setup-connect",
  "setup-morning",
  "setup-goal",
  "setup-waiting",
  "setup-ready",
  "setup-error",
  "review",
  "review-rerun",
  "start",
  "start-rerun",
  "starting",
  "keys-bots",
  "keys-summon",
  "keys-permission",
] as const;

export type CanonFixtureScreen = (typeof CANON_FIXTURE_SCREENS)[number];

const noop = () => undefined;

const STARTING = {
  stage: "bots",
  label: "Creating your bots…",
  completedSteps: 1,
  totalSteps: 6,
} as const;

const project = (
  slug: string,
  name: string,
  sessions: number,
  stack: readonly string[],
  titles: readonly string[],
): OnboardingScannedProject => ({
  slug,
  name,
  path: `~/projects/${slug}`,
  auto_sync_eligible: true,
  session_count_30d: sessions,
  session_count_14d: Math.ceil(sessions / 2),
  recent_titles: [...titles],
  git_remote: `github.com/acme/${slug}`,
  stack_hints: stack,
  recent_commits: [],
  readme_excerpt: null,
});

const MAC_MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "mac",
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
    project(
      "storefront",
      "storefront",
      41,
      ["TypeScript", "Next.js"],
      ["Finish the new checkout page", "Speed up product search", "Fix the header on phones"],
    ),
    project(
      "billing-api",
      "billing-api",
      23,
      ["Go", "Postgres"],
      ["Retry failed invoices", "Add yearly plans"],
    ),
    project("mobile-app", "mobile-app", 9, ["Swift"], ["Sign in with a passkey"]),
    project("old-notes", "old-notes", 0, [], []),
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
  environment_id: "cloud",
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
  projects: [
    project("growth-site", "growth-site", 17, ["Astro"], ["Rewrite the pricing page"]),
  ],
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
  { id: "bot-uno", name: "Uno", emoji: "🧭", projects: ["home"] },
  { id: "bot-shop", name: "Shop", emoji: "🛍️", projects: ["storefront"] },
  { id: "bot-growth", name: "Growth", emoji: "🌱", projects: ["growth-blog"] },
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

const WHEN_ASKED: Readonly<Partial<Record<CanonFixtureScreen, CanonQuestionId>>> = {
  "setup-focus": "focus",
  "setup-first": "first",
  "setup-connect": "connect:chatgpt",
  "setup-morning": "morning",
  "setup-goal": "goal",
};

function setupProps(
  screen: CanonFixtureScreen,
  full: readonly OnboardingScanManifestV1[],
  proposal: OnboardingProposalV1,
): CanonOnboardingViewProps["setup"] {
  const failed = screen === "setup-error";
  const early = screen === "setup-intro";
  const ready = screen === "setup-ready";
  const manifests =
    failed || screen === "setup-goal" ? [] : early ? [CLOUD_MANIFEST] : full;
  const reads = READ_FROM.map(
    (one, idx): CanonComputerRead => ({
      ...one,
      setup: failed ? "timeout" : "ok",
      projects: failed ? "error" : early && idx === 0 ? "reading" : "ok",
    }),
  );
  const usage = agentUsage(failed ? null : SCAN, manifests);
  const id = WHEN_ASKED[screen];
  const question = id
    ? canonQuestions({
        answers: {},
        asked: new Set(id === "first" ? ["focus"] : []),
        manifests,
        projects: focusCandidates(manifests, 3),
        readingDone: true,
        nudges: subscriptionNudges({
          usage,
          connected: new Set(["claude"]),
          dismissed: new Set(),
        }),
        hadBots: false,
      }).find((one) => one.id === id)
    : undefined;
  const shown: SetupScreen = failed
    ? { kind: "problem" }
    : question
      ? { kind: "question", question }
      : { kind: early ? "intro" : ready ? "ready" : "waiting" };
  return {
    screen: shown,
    finds: setupFinds({
      manifests,
      phases: buildCanonPhases({
        reads,
        scan: failed ? null : SCAN,
        manifests,
        designing: !failed && !early && !ready,
        proposal: ready ? proposal : null,
        designError: null,
        nothingToRead: false,
      }),
    }),
    hadBots: false,
    failures: failedReads(reads).flatMap((r) => readFailureText(r) ?? []),
    designError: null,
    goesOn: ready,
    onAnswer: noop,
    onRetry: noop,
    onContinueWithout: noop,
  };
}

function keysFor(
  screen: CanonFixtureScreen,
  faces: readonly CanonFace[],
  desktop: boolean,
): CanonKeysLesson | null {
  const button = { label: "Open Uno", onPress: noop };
  if (screen === "keys-bots") {
      return {
      step: {
        kind: "bots",
        bots: keyBots({
          bots: faces,
          ownKey: (id) =>
            desktop ? `⌥${faces.findIndex((face) => face.id === id) + 1}` : null,
          jumpKey: (index) => `⌃${index + 1}`,
          fresh: new Set(faces.map((face) => face.id)),
        }),
        litId: null,
        more: desktop,
        onPick: noop,
      },
      button: desktop ? { label: "Continue", onPress: noop } : button,
    };
  }
  if (screen !== "keys-summon" && screen !== "keys-permission") return null;
  return {
    step: {
      kind: "summon",
      keyLabel: "Right ⌥",
      pressed: false,
      needsPermission: screen === "keys-permission",
      onAllow: noop,
    },
    button,
  };
}

function stepOf(screen: CanonFixtureScreen): CanonStepId {
  if (screen.startsWith("setup-")) return "setup";
  if (screen.startsWith("keys-") || screen === "starting") return "start";
  return screen.split("-")[0] as CanonStepId;
}

/**
 * One screen of the setup on mocks. `advanced` is the collapsed SSH block
 * (the live component in the app; tests pass a stub).
 */
export function canonFixture(
  screen: CanonFixtureScreen,
  options: { readonly desktop: boolean; readonly advanced: ReactNode },
): CanonOnboardingViewProps {
  const full = [MAC_MANIFEST, CLOUD_MANIFEST];
  const rerun = screen === "review-rerun" || screen === "start-rerun";
  const step = stepOf(screen);
  const reviewing = step === "review" || step === "start";
  const proposal = proposalFor(full, rerun ? EXISTING_BOTS : []);
  const selections = withDefaultModelPicks(
    buildInitialReviewSelections(proposal),
    proposal,
    [CLAUDE_PLAN],
    new Set(),
  );
  const existing = rerun ? EXISTING_BOTS : [];
  const faces: readonly CanonFace[] = [
    ...newBotsIn(
      proposal.bots,
      existing.map((bot) => bot.name),
    ).map((bot) => ({ id: bot.temp_id, name: bot.name, emoji: bot.emoji })),
    ...existing,
  ];

  // In the desktop app this Mac is offered in one click; "computers-add" is the
  // browser before the person's own computer is in: one command for it.
  const adding = screen === "computers-add";
  const computers =
    options.desktop || adding ? COMPUTERS.filter((c) => c.kind !== "mac") : COMPUTERS;

  return {
    step,
    desktop: options.desktop,
    rerun,
    gate: { aiReady: true, proposalReady: screen === "setup-ready" || reviewing },
    onGo: noop,
    onLater: noop,
    name: "Alex",
    keys: keysFor(screen, faces, options.desktop),
    ai: {
      unoAi: { state: "ready", line: "Included in your plan · 40 h left this month" },
      onRecheck: noop,
      onSignIn: noop,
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
    setup: setupProps(screen, full, proposal),
    review:
      reviewing
        ? {
            proposal,
            selections,
            manifests: full,
            computerLabels: COMPUTER_LABELS,
            connectorAccounts: { gmail: ["alex@acme.com", "alex.home@example.com"] },
            existingBots: existing,
            accountSetup: autoSetup([CLAUDE_PLAN], DEFAULT_ACCOUNT_AI_PREFS),
            aiPlans: [CLAUDE_PLAN],
            shortcutConflicts: {},
            showDesktopShortcuts: options.desktop,
            onUpdateBot: noop,
            onPickBotModel: noop,
            onExtendBot: noop,
          }
        : null,
    start: reviewing
      ? {
          proposal,
          selections,
          manifests: full,
          faces,
          computerLabels: COMPUTER_LABELS,
          unavailableSyncProjects: [],
          hasComputer: true,
          launching: screen === "starting",
          applyProgress: screen === "starting" ? STARTING : null,
          applyError: null,
          onToggleProject: noop,
          keys: { projects: [], draft: EMPTY_DRAFT, onChange: noop },
          onLaunch: noop,
        }
      : null,
  };
}
