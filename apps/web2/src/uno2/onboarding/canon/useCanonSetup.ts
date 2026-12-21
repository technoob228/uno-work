/**
 * React side of Step 4 and Review: owns one setup run (re-created when the
 * computers to read change), and the person's edits on the proposal.
 *
 * @module uno2/onboarding/canon/useCanonSetup
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AccountAiPrefs, AiPick, YourAiPlan } from "../../aiSetup.logic";
import { fetchOnboardingProfile, fetchSetupScan } from "../magic/setupScanClient";
import type { OnboardingProfileV1 } from "../magic/setupScanTypes";
import {
  buildInitialReviewSelections,
  type OnboardingBotReviewOverride,
  type OnboardingReviewSelections,
} from "../onboardingApply";
import {
  clearUnsupportedScanCache,
  scanEnvironmentOutcomeForOnboarding,
  synthesizeOnboardingProposal,
} from "../onboardingClient";
import { detectShortcutConflicts } from "../useOnboardingWizard";
import {
  type CanonSetupIo,
  type CanonSetupRequest,
  type CanonSetupRun,
  type CanonSetupSnapshot,
  createCanonSetupRun,
  EMPTY_CANON_SETUP,
} from "./canonSetupRun";
import { defaultBotModelPick, withDefaultModelPicks } from "./canonModelDefaults";

export const LIVE_CANON_SETUP_IO: CanonSetupIo = {
  readSetup: (environmentId, signal) => fetchSetupScan({ environmentId, signal }),
  // Agent history + key project folders: always both, that is the point of Step 4.
  readProjects: (target) =>
    scanEnvironmentOutcomeForOnboarding(target, { read_cli_history: true, scan_projects: true }),
  fetchProfile: (req, signal) => fetchOnboardingProfile(req, signal),
  synthesize: (request, options) => synthesizeOnboardingProposal(request, options),
  clearReadCache: clearUnsupportedScanCache,
  // A restarting service or a network blip: give it a moment before the quiet second try.
  quietRetryDelayMs: 1_500,
};

export function useCanonSetup(options: {
  readonly occupiedShortcuts: ReadonlySet<string>;
  /** The person's plans: each bot starts on one of them (Uno AI only when none). */
  readonly aiPlans: readonly YourAiPlan[];
  readonly aiPrefs?: Pick<AccountAiPrefs, "mode" | "prefer"> | undefined;
  readonly io?: CanonSetupIo | undefined;
}) {
  const io = options.io ?? LIVE_CANON_SETUP_IO;
  const runRef = useRef<{ key: string; run: CanonSetupRun } | null>(null);
  const [snapshot, setSnapshot] = useState<CanonSetupSnapshot>(EMPTY_CANON_SETUP);
  const [selections, setSelections] = useState<OnboardingReviewSelections | null>(null);
  const occupiedRef = useRef(options.occupiedShortcuts);
  occupiedRef.current = options.occupiedShortcuts;
  /** Bots whose model the person picked by hand: their pick never moves. */
  const handPickedRef = useRef<Set<string>>(new Set());

  useEffect(() => () => runRef.current?.run.dispose(), []);

  /** Starts a run for these computers, or keeps the one already going for the same ones. */
  const ensureStarted = useCallback(
    (key: string, request: CanonSetupRequest) => {
      if (runRef.current?.key === key) return;
      runRef.current?.run.dispose();
      // A new 404 must be asked again, not remembered from a crashed service.
      io.clearReadCache?.();
      const run = createCanonSetupRun(request, io, setSnapshot);
      runRef.current = { key, run };
      setSelections(null);
      run.start();
    },
    [io],
  );

  // A new proposal: fresh selections with its recommended shortcuts.
  const proposal = snapshot.proposal;
  useEffect(() => {
    if (!proposal) return;
    handPickedRef.current = new Set();
    setSelections(
      buildInitialReviewSelections(proposal, { occupiedShortcuts: occupiedRef.current }),
    );
  }, [proposal]);

  // Every bot not picked by hand sits on its default model, resolved into its
  // pick (what the card shows is what Launch applies), and follows the plans
  // as they load or change. Runs after the effect above in the same commit,
  // so a new proposal never shows a model without a pick.
  const { aiPlans } = options;
  const prefsMode = options.aiPrefs?.mode;
  const prefsPrefer = options.aiPrefs?.prefer ?? null;
  useEffect(() => {
    if (!proposal) return;
    const prefs = prefsMode ? { mode: prefsMode, prefer: prefsPrefer } : undefined;
    setSelections((prev) =>
      prev ? withDefaultModelPicks(prev, proposal, aiPlans, handPickedRef.current, prefs) : prev,
    );
  }, [aiPlans, prefsMode, prefsPrefer, proposal]);

  const retry = useCallback(() => runRef.current?.run.retry(), []);
  const continueWithout = useCallback(() => runRef.current?.run.continueWithout(), []);
  const profileSettled = useCallback(
    (): Promise<OnboardingProfileV1 | null> =>
      runRef.current?.run.profileSettled() ?? Promise.resolve(null),
    [],
  );

  const updateBot = useCallback((tempId: string, patch: Partial<OnboardingBotReviewOverride>) => {
    setSelections((prev) => {
      const current = prev?.bots[tempId];
      if (!prev || !current) return prev;
      return { ...prev, bots: { ...prev.bots, [tempId]: { ...current, ...patch } } };
    });
  }, []);
  const pickBotModel = useCallback(
    (tempId: string, modelPick: AiPick | null) => {
      const rec = proposal?.bots.find((b) => b.temp_id === tempId)?.model_recommendation;
      if (modelPick) {
        handPickedRef.current.add(tempId);
        updateBot(tempId, { modelPick });
        return;
      }
      // Back to the default: resolved again, never a bare null the card can't show.
      handPickedRef.current.delete(tempId);
      updateBot(tempId, {
        modelPick: rec ? defaultBotModelPick(rec, aiPlans, options.aiPrefs) : null,
      });
    },
    [aiPlans, options.aiPrefs, proposal, updateBot],
  );
  const toggleProject = useCallback((key: string, on: boolean) => {
    setSelections((prev) =>
      prev ? { ...prev, projectAutoUnigit: { ...prev.projectAutoUnigit, [key]: on } } : prev,
    );
  }, []);
  const toggleWidget = useCallback((key: string, on: boolean) => {
    setSelections((prev) =>
      prev ? { ...prev, includedWidgets: { ...prev.includedWidgets, [key]: on } } : prev,
    );
  }, []);
  const togglePin = useCallback((key: string, on: boolean) => {
    setSelections((prev) =>
      prev ? { ...prev, includedPins: { ...prev.includedPins, [key]: on } } : prev,
    );
  }, []);

  const shortcutConflicts = useMemo(
    () => (selections ? detectShortcutConflicts(selections.bots, options.occupiedShortcuts) : {}),
    [options.occupiedShortcuts, selections],
  );

  return {
    snapshot,
    ensureStarted,
    retry,
    continueWithout,
    profileSettled,
    selections,
    updateBot,
    pickBotModel,
    toggleProject,
    toggleWidget,
    togglePin,
    shortcutConflicts,
  };
}
