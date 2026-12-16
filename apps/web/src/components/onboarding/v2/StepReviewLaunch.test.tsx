import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { autoSetup, DEFAULT_ACCOUNT_AI_PREFS } from "../../../uno2/aiSetup.logic";
import { buildInitialReviewSelections } from "../../../uno2/onboarding/onboardingApply";
import {
  buildFallbackOnboardingProposal,
  createDefaultQuizAnswers,
  type OnboardingScanManifestV1,
} from "../../../uno2/onboarding/onboardingContract";
import { StepAutoSetup } from "./StepAutoSetup";
import { StepReviewLaunch } from "./StepReviewLaunch";

vi.mock("../../uno2/AddAISourceDialog", () => ({
  AddAISourceDialog: () => null,
}));

const SIDE_STRIPE_RE = /border-l-[2-9]|border-s-[2-9]|border-r-[2-9]|shadow-\[inset/;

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
          message: "Проектируем команду…",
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
            reason: "Найдено 30 недавних сессий ChatGPT (Codex). Подключить?",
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
    expect(desktopHtml).toContain("Auto-Unigit");
    expect(desktopHtml).toContain("Секреты по запросу");
    expect(desktopHtml).not.toMatch(SIDE_STRIPE_RE);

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
});
