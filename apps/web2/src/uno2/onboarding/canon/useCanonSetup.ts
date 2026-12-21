/**
 * React side of Step 4 and Review: owns one setup run (re-created when the
 * computers to read change), and the person's edits on the proposal.
 *
 * @module uno2/onboarding/canon/useCanonSetup
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { AiPick } from "../../aiSetup.logic";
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
  readonly io?: CanonSetupIo | undefined;
}) {
  const io = options.io ?? LIVE_CANON_SETUP_IO;
  const runRef = useRef<{ key: string; run: CanonSetupRun } | null>(null);
  const [snapshot, setSnapshot] = useState<CanonSetupSnapshot>(EMPTY_CANON_SETUP);
  const [selections, setSelections] = useState<OnboardingReviewSelections | null>(null);
  const occupiedRef = useRef(options.occupiedShortcuts);
  occupiedRef.current = options.occupiedShortcuts;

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

  // A new proposal: fresh selections with its recommended models and shortcuts.
  const proposal = snapshot.proposal;
  useEffect(() => {
    if (!proposal) return;
    setSelections(
      buildInitialReviewSelections(proposal, { occupiedShortcuts: occupiedRef.current }),
    );
  }, [proposal]);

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
    (tempId: string, modelPick: AiPick | null) => updateBot(tempId, { modelPick }),
    [updateBot],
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
