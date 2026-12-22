import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { autoSetup, DEFAULT_ACCOUNT_AI_PREFS } from "../../../uno2/aiSetup.logic";
import { buildInitialReviewSelections } from "../../../uno2/onboarding/onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  onboardingPinSelectionKey,
  type OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import { StepAutoSetup } from "./StepAutoSetup";
import { formatUnoAiStatusLine } from "./StepConnectAi";
import { StepReviewLaunch } from "./StepReviewLaunch";

vi.mock("../../uno2/AddAISourceDialog", () => ({
  AddAISourceDialog: () => null,
}));

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;
// The app UI is English: no Russian text may leak into the wizard (16.12 wave).
const CYRILLIC_RE = /[\u0400-\u04FF]/;

const MANIFEST: OnboardingScanManifestV1 = {
  schema_version: 1,
  environment_id: "mac-1",
  environment_label: "Mikhail Mac",
  environment_kind: "mac",
  scanned_at: "2026-12-16T10:00:00Z",
  duration_ms: 900,
  provider_usage: [
    {
      provider: "codex",
      sessions_30d: 30,
      sessions_scanned: 30,
      last_active_at: "2026-12-16T09:00:00Z",
    },
  ],
  recent_sessions: [],
  projects: [
    {
      slug: "uno-project",
      name: "uno-project",
      path: "/Users/mikhail/uno-project",
      auto_sync_eligible: true,
      session_count_30d: 18,
      git_remote: "github.com/uno/uno-project",
      stack_hints: ["TypeScript"],
      recent_commits: [],
      readme_excerpt: null,
    },
  ],
  scan_audit: {
    roots_checked: ["~/projects", "~/.codex/sessions"],
    session_files_peeked: 30,
    project_dirs_inspected: 1,
    sensitive_files_skipped: 4,
    secrets_redacted_count: 1,
    payload_bytes: 2048,
  },
};

function renderWithQuery(node: ReactNode): string {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe("Canonical Onboarding v2 UI", () => {
  it("renders Step 4 explicit consent card with manual escape hatch and zero side stripes", () => {
    const html = renderWithQuery(
      <StepAutoSetup
        consent={{ read_cli_history: true, scan_projects: true }}
        onChangeConsent={() => undefined}
        scanTargetCount={1}
        status={{
          phase: "consent",
          stage: "idle",
          message: "",
          pct: 0,
          scanSkipped: false,
          source: null,
          error: null,
        }}
        manifests={[]}
        providerUsage={{ claude: 0, codex: 0, antigravity: 0 }}
        missingAiNudges={[]}
        onDismissNudge={() => undefined}
        onAiConnected={() => undefined}
        quiz={createDefaultQuizAnswers()}
        quizSubmitted={false}
        onUpdateQuiz={() => undefined}
        onSubmitQuiz={() => undefined}
        onStartAutoSetup={() => undefined}
        onOpenReview={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="onboarding-consent-card"');
    expect(html).toContain('data-testid="onboarding-start-autosetup"');
    expect(html).toContain('data-testid="onboarding-setup-manually"');
    expect(html).toContain("~/.claude/projects");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    expect(html).not.toMatch(CYRILLIC_RE);
  });

  it("renders Step 4 live progress rail, parallel 4-question quiz, and missing-subscription nudge", () => {
    const html = renderWithQuery(
      <StepAutoSetup
        consent={{ read_cli_history: true, scan_projects: true }}
        onChangeConsent={() => undefined}
        scanTargetCount={1}
        status={{
          phase: "running",
          stage: "synthesizing",
          message: "Designing your bots…",
          pct: 65,
          scanSkipped: false,
          source: null,
          error: null,
        }}
        manifests={[MANIFEST]}
        providerUsage={{ claude: 10, codex: 30, antigravity: 4 }}
        missingAiNudges={[
          {
            provider: "codex",
            sessions_30d: 30,
            reason: "Found 30 recent ChatGPT (Codex) sessions. Connect?",
          },
        ]}
        onDismissNudge={() => undefined}
        onAiConnected={() => undefined}
        quiz={createDefaultQuizAnswers()}
        quizSubmitted={false}
        onUpdateQuiz={() => undefined}
        onSubmitQuiz={() => undefined}
        onStartAutoSetup={() => undefined}
        onOpenReview={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="onboarding-status-rail"');
    expect(html).toContain('data-testid="onboarding-parallel-quiz"');
    expect(html).toContain('data-testid="onboarding-nudge-codex"');
    expect(html).toContain('data-testid="onboarding-open-audit"');
    expect(html).toContain("uno-project");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    expect(html).not.toMatch(CYRILLIC_RE);

    // Ready state fills progress bar to 100% cleanly without stalling mid-transition
    const readyHtml = renderWithQuery(
      <StepAutoSetup
        consent={{ read_cli_history: true, scan_projects: true }}
        onChangeConsent={() => undefined}
        scanTargetCount={1}
        status={{
          phase: "ready",
          stage: "ready",
          message: "Ready to review",
          pct: 100,
          scanSkipped: false,
          source: "live",
          error: null,
        }}
        manifests={[MANIFEST]}
        providerUsage={{ claude: 10, codex: 30, antigravity: 4 }}
        missingAiNudges={[]}
        onDismissNudge={() => undefined}
        onAiConnected={() => undefined}
        quiz={createDefaultQuizAnswers()}
        quizSubmitted
        onUpdateQuiz={() => undefined}
        onSubmitQuiz={() => undefined}
        onStartAutoSetup={() => undefined}
        onOpenReview={() => undefined}
      />,
    );
    expect(readyHtml).toContain('data-testid="onboarding-progress-bar"');
    expect(readyHtml).toContain("width:100%");
    expect(readyHtml).toContain("100%");
  });

  it("never displays 0 min on Step 1 when Uno AI has an active dollar balance or plan", () => {
    const withDollarBalance = formatUnoAiStatusLine({
      hours: {
        unlimited: false,
        leftMinutes: 0,
        monthlyHours: 0,
        usedTodayMinutes: 0,
        premiumUsd: 12.5,
        power: null,
      },
      balance: {
        email: "m@uno.place",
        username: "misha",
        name: "Misha",
        balanceUsd: 25,
        aiBalanceUsd: 12.5,
        oneWallet: false,
        aiHoursMinutes: 0,
        onboardingPath: null,
      },
      subscription: null,
    });
    expect(withDollarBalance).not.toContain("0 min");
    expect(withDollarBalance).toContain("$12.50");

    const withFastUnlimited = formatUnoAiStatusLine({
      hours: {
        unlimited: false,
        leftMinutes: 0,
        monthlyHours: 10,
        usedTodayMinutes: 0,
        premiumUsd: 0,
        power: null,
        fastUnlimited: true,
      },
      balance: null,
      subscription: null,
    });
    expect(withFastUnlimited).not.toContain("0 min");
    expect(withFastUnlimited).toContain("unlimited Fast");
  });

  it("renders Review & Launch screen with Model + Shortcut upfront and Auto-Unigit projects", () => {
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz,
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "Mikhail Mac", kind: "mac" }],
      connected_connectors: ["gmail", "github"],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);
    const setup = autoSetup([], DEFAULT_ACCOUNT_AI_PREFS);

    const desktopHtml = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={selections}
        manifests={[MANIFEST]}
        accountSetup={setup}
        aiPlans={[]}
        shortcutConflicts={{}}
        showDesktopShortcuts
        launching={false}
        applyProgress={null}
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );

    expect(desktopHtml).toContain('data-testid="onboarding-step-review"');
    expect(desktopHtml).toContain('data-testid="onboarding-launch-workspace"');
    expect(desktopHtml).toContain(`data-testid="review-bot-model-${proposal.bots[0]!.temp_id}"`);
    expect(desktopHtml).toContain(`data-testid="review-bot-shortcut-${proposal.bots[0]!.temp_id}"`);
    expect(desktopHtml).toContain('data-testid="review-projects-section"');
    expect(desktopHtml).toContain("Projects to sync");
    expect(desktopHtml).toContain("Secrets on request");
    expect(desktopHtml).not.toMatch(SIDE_STRIPE_RE);
    expect(desktopHtml).not.toMatch(CYRILLIC_RE);
    // What the wizard writes into bots, schedules, docs and Home is English too.
    expect(JSON.stringify(proposal)).not.toMatch(CYRILLIC_RE);

    // Web hides desktop global shortcuts cleanly
    const webHtml = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={selections}
        manifests={[MANIFEST]}
        accountSetup={setup}
        aiPlans={[]}
        shortcutConflicts={{}}
        showDesktopShortcuts={false}
        launching={false}
        applyProgress={null}
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );
    expect(webHtml).not.toContain(`data-testid="review-bot-shortcut-${proposal.bots[0]!.temp_id}"`);
  });

  it("while the person's plans load, models show a placeholder and Launch waits", () => {
    const proposal = buildFallbackOnboardingProposal({
      manifests: [],
      quiz: createDefaultQuizAnswers(),
      connected_ai_sources: [],
      connected_environments: [],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const html = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={buildInitialReviewSelections(proposal)}
        manifests={[]}
        accountSetup={autoSetup([], DEFAULT_ACCOUNT_AI_PREFS)}
        aiPlans={[]}
        modelsLoading
        shortcutConflicts={{}}
        showDesktopShortcuts={false}
        launching={false}
        applyProgress={null}
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );
    const mainId = proposal.bots[0]!.temp_id;
    expect(html).toContain(`data-testid="review-bot-model-loading-${mainId}"`);
    expect(html).not.toContain(`data-testid="review-bot-model-${mainId}"`);
    expect(html).not.toContain("Uno AI</");
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*data-testid="onboarding-launch-workspace"/);
  });

  it("shows one calm line of scanned computers on the review screen without warnings", () => {
    const secondManifest: OnboardingScanManifestV1 = {
      ...MANIFEST,
      environment_id: "cloud-1",
      environment_label: "uno-work",
      environment_kind: "cloud_vm",
    };
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST, secondManifest],
      quiz,
      connected_ai_sources: [],
      connected_environments: [
        { id: "mac-1", label: "Mikhail Mac", kind: "mac" },
        { id: "cloud-1", label: "uno-work", kind: "cloud_vm" },
      ],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);
    const setup = autoSetup([], DEFAULT_ACCOUNT_AI_PREFS);

    const scannedHtml = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={selections}
        manifests={[MANIFEST, secondManifest]}
        accountSetup={setup}
        aiPlans={[]}
        shortcutConflicts={{}}
        launching={false}
        applyProgress={null}
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );
    expect(scannedHtml).toContain('data-testid="review-scanned-computers"');
    expect(scannedHtml).toContain("Scanned from Mikhail Mac, uno-work");
    expect(scannedHtml).not.toMatch(SIDE_STRIPE_RE);
    expect(scannedHtml).not.toMatch(CYRILLIC_RE);

    const emptyHtml = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={selections}
        manifests={[]}
        accountSetup={setup}
        aiPlans={[]}
        shortcutConflicts={{}}
        launching={false}
        applyProgress={null}
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );
    expect(emptyHtml).toContain('data-testid="review-scanned-computers"');
    expect(emptyHtml).toContain("Built from your answers");
  });

  it("ignores manifests missing environment_label without crashing the review screen", async () => {
    const { formatScannedComputersLine } = await import("./StepReviewLaunch");
    const brokenManifest = {
      ...MANIFEST,
      environment_label: undefined as unknown as string,
    };
    expect(() => formatScannedComputersLine([brokenManifest, MANIFEST])).not.toThrow();
    expect(formatScannedComputersLine([brokenManifest, MANIFEST])).toBe("Scanned from Mikhail Mac");
    expect(formatScannedComputersLine([MANIFEST], [], ["Uno"])).toBe(
      "Scanned from Mikhail Mac · Kept existing Uno",
    );
  });

  it("shows one calm inline error line with a Retry button when apply or read fails", () => {
    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [MANIFEST],
      quiz,
      connected_ai_sources: [],
      connected_environments: [{ id: "mac-1", label: "Mikhail Mac", kind: "mac" }],
      connected_connectors: [],
      existing_bot_ids: [],
    });
    const selections = buildInitialReviewSelections(proposal);
    const setup = autoSetup([], DEFAULT_ACCOUNT_AI_PREFS);

    const html = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={selections}
        manifests={[MANIFEST]}
        accountSetup={setup}
        aiPlans={[]}
        shortcutConflicts={{}}
        launching={false}
        applyProgress={null}
        applyError="Couldn't load your bots. Try again."
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="review-apply-error"');
    expect(html).toContain('data-testid="review-apply-retry"');
    expect(html).toContain("Couldn&#x27;t load your bots. Try again.");
    expect(html).toContain("Retry");
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    expect(html).not.toMatch(CYRILLIC_RE);
  });

  it("shows computer names on duplicate project paths and keys pinned folders by (computer, path) independently (Finding 8)", () => {
    const macManifest: OnboardingScanManifestV1 = {
      ...MANIFEST,
      environment_id: "mac-1",
      environment_label: "Mikhail Mac",
      projects: [
        {
          ...MANIFEST.projects[0]!,
          slug: "app",
          name: "app",
          path: "/code/app",
        },
      ],
    };
    const cloudManifest: OnboardingScanManifestV1 = {
      ...MANIFEST,
      environment_id: "cloud-1",
      environment_label: "uno-work",
      environment_kind: "cloud_vm",
      projects: [
        {
          ...MANIFEST.projects[0]!,
          slug: "app",
          name: "app",
          path: "/code/app",
        },
      ],
    };

    const quiz = createDefaultQuizAnswers();
    const proposal = buildFallbackOnboardingProposal({
      manifests: [macManifest, cloudManifest],
      quiz,
      connected_ai_sources: [],
      connected_environments: [
        { id: "mac-1", label: "Mikhail Mac", kind: "mac", bot_hand_id: "computer:mac-1" },
        { id: "cloud-1", label: "uno-work", kind: "cloud_vm", box_id: 395 },
      ],
      connected_connectors: [],
      existing_bot_ids: [],
    });

    const folderPins = proposal.workspace_ui.pinned_items.filter((p) => p.kind === "folder");
    expect(folderPins).toHaveLength(2);
    const macPinKey = onboardingPinSelectionKey(folderPins[0]!, 0);
    const cloudPinKey = onboardingPinSelectionKey(folderPins[1]!, 1);
    expect(macPinKey).toBe("folder:mac-1::/code/app");
    expect(cloudPinKey).toBe("folder:cloud-1::/code/app");
    expect(macPinKey).not.toBe(cloudPinKey);

    const baseSelections = buildInitialReviewSelections(proposal);
    // Unchecking the Mac folder pin must NOT uncheck the cloud folder pin
    const selections = {
      ...baseSelections,
      includedPins: {
        ...baseSelections.includedPins,
        [macPinKey]: false,
      },
    };
    expect(selections.includedPins[macPinKey]).toBe(false);
    expect(selections.includedPins[cloudPinKey]).toBe(true);

    const setup = autoSetup([], DEFAULT_ACCOUNT_AI_PREFS);
    const html = renderWithQuery(
      <StepReviewLaunch
        proposal={proposal}
        selections={selections}
        manifests={[macManifest, cloudManifest]}
        accountSetup={setup}
        aiPlans={[]}
        shortcutConflicts={{}}
        launching={false}
        applyProgress={null}
        onUpdateBot={() => undefined}
        onPickBotModel={() => undefined}
        onToggleProject={() => undefined}
        onToggleWidget={() => undefined}
        onTogglePin={() => undefined}
        onLaunch={() => undefined}
      />,
    );

    expect(html).toContain('data-testid="review-project-computer-mac-1"');
    expect(html).toContain('data-testid="review-project-computer-cloud-1"');
    expect(html).toContain('data-project-key="mac-1::/code/app"');
    expect(html).toContain('data-project-key="cloud-1::/code/app"');
    expect(html).toContain('data-pin-key="folder:mac-1::/code/app"');
    expect(html).toContain('data-pin-key="folder:cloud-1::/code/app"');
    expect(html).not.toMatch(SIDE_STRIPE_RE);
    expect(html).not.toMatch(CYRILLIC_RE);
  });
});
