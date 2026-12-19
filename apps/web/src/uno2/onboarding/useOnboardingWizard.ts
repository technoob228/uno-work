/**
 * State machine & pure helpers for the Canonical 4-Step Onboarding & Auto-Setup
 * Wizard (Steps 1–4 + Review Screen).
 *
 * Keeps all pure logic (step gating, shortcut conflict detection, review
 * overrides, scan/synthesis parallel coordination) cleanly testable in Vitest.
 *
 * @module uno2/onboarding/useOnboardingWizard
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AiPick } from "../aiSetup.logic";
import {
  buildInitialReviewSelections,
  normalizeOnboardingShortcutForPlatform,
  type OnboardingBotReviewOverride,
  type OnboardingReviewSelections,
} from "./onboardingApply";
import {
  clearUnsupportedScanCache,
  scanAuthorizedEnvironments,
  type ScanEnvironmentOutcome,
  type ScanEnvironmentTarget,
  synthesizeOnboardingProposal,
} from "./onboardingClient";
import {
  aggregateProviderUsage,
  createDefaultQuizAnswers,
  detectMissingAiSuggestions,
  type OnboardingCliProvider,
  type OnboardingConnectedAiSourceRef,
  type OnboardingConnectedEnvRef,
  type OnboardingMissingAiSuggestion,
  type OnboardingProposalV1,
  type OnboardingQuizAnswers,
  type OnboardingScanConsent,
  type OnboardingScanManifestV1,
} from "./onboardingContract";

export type OnboardingWizardStepId = "ai" | "environments" | "connectors" | "autosetup" | "review";

export const ONBOARDING_WIZARD_STEPS: readonly {
  readonly id: OnboardingWizardStepId;
  readonly number: number;
  readonly shortLabel: string;
  readonly title: string;
}[] = [
  { id: "ai", number: 1, shortLabel: "AI", title: "Connect AI" },
  { id: "environments", number: 2, shortLabel: "Computers", title: "Where bots work" },
  { id: "connectors", number: 3, shortLabel: "Connectors", title: "Connectors" },
  { id: "autosetup", number: 4, shortLabel: "Setup", title: "Build your bots" },
  { id: "review", number: 5, shortLabel: "Launch", title: "Review and launch" },
];

export type AutoSetupStage =
  | "idle"
  | "scanning"
  | "selecting_projects"
  | "synthesizing"
  | "ready"
  | "error";

export interface AutoSetupStatus {
  readonly phase: "consent" | "running" | "ready" | "error";
  readonly stage: AutoSetupStage;
  readonly message: string;
  readonly pct: number;
  readonly scanSkipped: boolean;
  readonly scanOutcomes?: readonly ScanEnvironmentOutcome[];
  readonly source: "live" | "fallback" | null;
  readonly error: string | null;
}

const INITIAL_AUTO_SETUP_STATUS: AutoSetupStatus = {
  phase: "consent",
  stage: "idle",
  message: "",
  pct: 0,
  scanSkipped: false,
  scanOutcomes: [],
  source: null,
  error: null,
};

// ── Pure helpers (exported for unit tests) ───────────────────────────────────

/** Step 1 hard gate: at least 1 ready AI source (Uno AI, subscription plan, or API key). */
export function canContinueFromAiStep(input: {
  readonly unoAiReady: boolean;
  readonly readyPlansCount: number;
  readonly readyKeysCount: number;
}): boolean {
  return input.unoAiReady || input.readyPlansCount >= 1 || input.readyKeysCount >= 1;
}

/**
 * Detects duplicate shortcut assignments across included bots on the Review
 * Screen as well as conflicts with already-occupied desktop summon shortcuts.
 */
export function detectShortcutConflicts(
  bots: Readonly<Record<string, OnboardingBotReviewOverride>>,
  occupiedShortcuts?: ReadonlySet<string>,
  platform?: string,
): Readonly<Record<string, readonly string[]>> {
  const occupiedNormalized = new Set<string>();
  for (const raw of occupiedShortcuts ?? []) {
    const clean = normalizeOnboardingShortcutForPlatform(raw, platform);
    if (clean) occupiedNormalized.add(clean);
  }
  const byShortcut = new Map<string, string[]>();
  const conflicts: Record<string, string[]> = {};
  for (const [tempId, bot] of Object.entries(bots)) {
    if (!bot.included) continue;
    const key = normalizeOnboardingShortcutForPlatform(bot.shortcut, platform);
    if (!key) continue;
    if (occupiedNormalized.has(key)) {
      conflicts[tempId] = ["existing"];
    }
    const list = byShortcut.get(key) ?? [];
    list.push(tempId);
    byShortcut.set(key, list);
  }
  for (const ids of byShortcut.values()) {
    if (ids.length <= 1) continue;
    for (const id of ids) {
      const peerConflicts = ids.filter((other) => other !== id);
      conflicts[id] = [...(conflicts[id] ?? []), ...peerConflicts];
    }
  }
  return conflicts;
}

/** Formats a browser KeyboardEvent into an Electron-friendly shortcut string (e.g. "Alt+1"). */
export function shortcutFromKeyboardEvent(event: KeyboardEvent): string | null {
  const ignored = new Set(["Shift", "Control", "Alt", "Meta", "Tab", "CapsLock"]);
  if (ignored.has(event.key)) return null;
  const parts: string[] = [];
  if (event.metaKey) parts.push("Cmd");
  if (event.ctrlKey) parts.push("Ctrl");
  if (event.altKey) parts.push("Alt");
  if (event.shiftKey) parts.push("Shift");
  if (parts.length === 0) return null;
  const key = event.key.length === 1 ? event.key.toUpperCase() : event.key;
  parts.push(key);
  return parts.join("+");
}

// ── Hook ─────────────────────────────────────────────────────────────────────

export interface StartAutoSetupInput {
  readonly mode: "scan_and_quiz" | "quiz_only";
  readonly scanTargets: readonly ScanEnvironmentTarget[];
  readonly connectedAiSources: readonly OnboardingConnectedAiSourceRef[];
  readonly connectedEnvironments: readonly OnboardingConnectedEnvRef[];
  readonly connectedConnectors: readonly string[];
  readonly existingBotIds: readonly string[];
}

export function useOnboardingWizard(options: {
  readonly initialStep?: OnboardingWizardStepId;
  readonly connectedFamilies: ReadonlySet<"claude" | "chatgpt" | "gemini">;
  readonly occupiedShortcuts?: ReadonlySet<string>;
}) {
  const [step, setStep] = useState<OnboardingWizardStepId>(options.initialStep ?? "ai");
  const [selectedScanEnvIds, setSelectedScanEnvIds] = useState<readonly string[] | null>(null);
  const [consent, setConsent] = useState<OnboardingScanConsent>({
    read_cli_history: true,
    scan_projects: true,
  });
  const [quiz, setQuiz] = useState<OnboardingQuizAnswers>(() => createDefaultQuizAnswers());
  const [quizSubmitted, setQuizSubmitted] = useState(false);
  const [manifests, setManifests] = useState<readonly OnboardingScanManifestV1[]>([]);
  const [autoSetup, setAutoSetup] = useState<AutoSetupStatus>(INITIAL_AUTO_SETUP_STATUS);
  const [proposal, setProposal] = useState<OnboardingProposalV1 | null>(null);
  const [selections, setSelections] = useState<OnboardingReviewSelections | null>(null);
  const [dismissedNudges, setDismissedNudges] = useState<readonly OnboardingCliProvider[]>([]);

  const quizRef = useRef(quiz);
  quizRef.current = quiz;
  const occupiedShortcutsRef = useRef(options.occupiedShortcuts);
  occupiedShortcutsRef.current = options.occupiedShortcuts;
  const abortRef = useRef<AbortController | null>(null);
  const lastRunInputRef = useRef<StartAutoSetupInput | null>(null);

  // Reset the unsupported-scan cache whenever a fresh wizard session mounts so
  // recently upgraded daemons are retried on the new run.
  useEffect(() => {
    clearUnsupportedScanCache();
  }, []);

  const stepIndex = ONBOARDING_WIZARD_STEPS.findIndex((s) => s.id === step);

  const goToStep = useCallback((next: OnboardingWizardStepId) => {
    setStep(next);
  }, []);

  const goBack = useCallback(() => {
    setStep((current) => {
      const idx = ONBOARDING_WIZARD_STEPS.findIndex((s) => s.id === current);
      if (idx <= 0) return current;
      return ONBOARDING_WIZARD_STEPS[idx - 1]!.id;
    });
  }, []);

  const goNext = useCallback(() => {
    setStep((current) => {
      const idx = ONBOARDING_WIZARD_STEPS.findIndex((s) => s.id === current);
      if (idx < 0 || idx >= ONBOARDING_WIZARD_STEPS.length - 1) return current;
      return ONBOARDING_WIZARD_STEPS[idx + 1]!.id;
    });
  }, []);

  const updateQuiz = useCallback((patch: Partial<OnboardingQuizAnswers>) => {
    setQuiz((prev) => ({ ...prev, ...patch }));
  }, []);

  const runSynthesis = useCallback(
    async (
      runInput: StartAutoSetupInput,
      currentManifests: readonly OnboardingScanManifestV1[],
    ) => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;

      setAutoSetup((prev) => ({
        ...prev,
        phase: "running",
        stage: "synthesizing",
        message: "Designing your bots and workspace…",
        pct: Math.max(prev.pct, 55),
        error: null,
      }));

      try {
        const result = await synthesizeOnboardingProposal(
          {
            manifests: currentManifests,
            quiz: quizRef.current,
            connected_ai_sources: runInput.connectedAiSources,
            connected_environments: runInput.connectedEnvironments,
            connected_connectors: runInput.connectedConnectors,
            existing_bot_ids: runInput.existingBotIds,
          },
          {
            signal: controller.signal,
            onProgress: (ev) => {
              if (controller.signal.aborted) return;
              const isReady = Boolean(ev.done) || ev.stage === "ready";
              setAutoSetup((prev) => ({
                ...prev,
                stage:
                  ev.stage === "projects"
                    ? "selecting_projects"
                    : isReady
                      ? "ready"
                      : "synthesizing",
                message: ev.message ?? prev.message,
                pct: isReady
                  ? 100
                  : typeof ev.pct === "number"
                    ? Math.max(prev.pct, Math.min(100, Math.round(ev.pct)))
                    : prev.pct,
              }));
            },
          },
        );
        if (controller.signal.aborted) return;
        setProposal(result.proposal);
        setSelections(
          buildInitialReviewSelections(
            result.proposal,
            occupiedShortcutsRef.current
              ? { occupiedShortcuts: occupiedShortcutsRef.current }
              : undefined,
          ),
        );
        setAutoSetup((prev) => ({
          ...prev,
          phase: "ready",
          stage: "ready",
          message: "Ready. Review it and launch.",
          pct: 100,
          source: result.source,
          error: null,
        }));
      } catch (err) {
        if (controller.signal.aborted) return;
        setAutoSetup((prev) => ({
          ...prev,
          phase: "error",
          stage: "error",
          error: err instanceof Error ? err.message : String(err),
        }));
      }
    },
    [],
  );

  const startAutoSetup = useCallback(
    async (runInput: StartAutoSetupInput) => {
      lastRunInputRef.current = runInput;
      setProposal(null);
      setSelections(null);
      setManifests([]);
      setQuizSubmitted(false);

      const skipScan =
        runInput.mode === "quiz_only" ||
        runInput.scanTargets.length === 0 ||
        (!consent.read_cli_history && !consent.scan_projects);

      if (skipScan) {
        setAutoSetup({
          phase: "running",
          stage: "synthesizing",
          message: "Building a setup from your answers…",
          pct: 40,
          scanSkipped: true,
          source: null,
          error: null,
        });
        await runSynthesis(runInput, []);
        return;
      }

      setAutoSetup({
        phase: "running",
        stage: "scanning",
        message: "Reading session titles and projects…",
        pct: 15,
        scanSkipped: false,
        source: null,
        error: null,
      });

      const liveManifests: OnboardingScanManifestV1[] = [];
      const { manifests: scanned, outcomes } = await scanAuthorizedEnvironments(
        runInput.scanTargets,
        consent,
        {
          onManifest: (manifest) => {
            liveManifests.push(manifest);
            setManifests([...liveManifests]);
            setAutoSetup((prev) => ({
              ...prev,
              stage: "selecting_projects",
              message: `Found projects on ${manifest.environment_label}…`,
              pct: Math.min(50, prev.pct + 15),
            }));
          },
        },
      );
      setManifests(scanned);
      setAutoSetup((prev) => ({ ...prev, scanOutcomes: outcomes }));
      await runSynthesis(runInput, scanned);
    },
    [consent, runSynthesis],
  );

  const submitQuiz = useCallback(async () => {
    setQuizSubmitted(true);
    // If proposal already came back before the person finished the quiz, quickly
    // re-synthesize with the finalized quiz answers so every answer takes effect.
    if (autoSetup.phase === "ready" && lastRunInputRef.current) {
      await runSynthesis(lastRunInputRef.current, manifests);
    }
  }, [autoSetup.phase, manifests, runSynthesis]);

  const updateBotOverride = useCallback(
    (tempId: string, patch: Partial<OnboardingBotReviewOverride>) => {
      setSelections((prev) => {
        if (!prev) return prev;
        const current = prev.bots[tempId];
        if (!current) return prev;
        return {
          ...prev,
          bots: {
            ...prev.bots,
            [tempId]: { ...current, ...patch },
          },
        };
      });
    },
    [],
  );

  const setBotModelPick = useCallback(
    (tempId: string, modelPick: AiPick | null) => {
      updateBotOverride(tempId, { modelPick });
    },
    [updateBotOverride],
  );

  const toggleProjectAutoUnigit = useCallback((slug: string, enabled: boolean) => {
    setSelections((prev) =>
      prev ? { ...prev, projectAutoUnigit: { ...prev.projectAutoUnigit, [slug]: enabled } } : prev,
    );
  }, []);

  const toggleWidgetIncluded = useCallback((key: string, enabled: boolean) => {
    setSelections((prev) =>
      prev ? { ...prev, includedWidgets: { ...prev.includedWidgets, [key]: enabled } } : prev,
    );
  }, []);

  const togglePinIncluded = useCallback((key: string, enabled: boolean) => {
    setSelections((prev) =>
      prev ? { ...prev, includedPins: { ...prev.includedPins, [key]: enabled } } : prev,
    );
  }, []);

  const dismissNudge = useCallback((provider: OnboardingCliProvider) => {
    setDismissedNudges((prev) => (prev.includes(provider) ? prev : [...prev, provider]));
  }, []);

  const providerUsage = useMemo(() => aggregateProviderUsage(manifests), [manifests]);

  const missingAiNudges = useMemo<readonly OnboardingMissingAiSuggestion[]>(() => {
    const fromScan = detectMissingAiSuggestions(manifests, options.connectedFamilies);
    const fromProposal = proposal?.missing_ai_suggestions ?? [];
    const merged = new Map<OnboardingCliProvider, OnboardingMissingAiSuggestion>();
    for (const item of [...fromScan, ...fromProposal]) {
      if (dismissedNudges.includes(item.provider)) continue;
      if (!merged.has(item.provider)) merged.set(item.provider, item);
    }
    return Array.from(merged.values());
  }, [dismissedNudges, manifests, options.connectedFamilies, proposal]);

  const shortcutConflicts = useMemo(
    () => (selections ? detectShortcutConflicts(selections.bots, options.occupiedShortcuts) : {}),
    [options.occupiedShortcuts, selections],
  );

  return {
    step,
    stepIndex,
    goToStep,
    goBack,
    goNext,
    selectedScanEnvIds,
    setSelectedScanEnvIds,
    consent,
    setConsent,
    quiz,
    updateQuiz,
    quizSubmitted,
    submitQuiz,
    manifests,
    providerUsage,
    missingAiNudges,
    dismissNudge,
    autoSetup,
    startAutoSetup,
    proposal,
    selections,
    updateBotOverride,
    setBotModelPick,
    toggleProjectAutoUnigit,
    toggleWidgetIncluded,
    togglePinIncluded,
    shortcutConflicts,
  };
}
