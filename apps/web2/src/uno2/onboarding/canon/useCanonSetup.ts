/**
 * React side of Step 4 and Review: owns one setup run (re-created when the
 * computers to read change), and the person's edits on the proposal. The run
 * outlives the screen: closing the setup and opening it again finds the same
 * bots, not a second reading from zero.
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
import { type CanonEdits, NO_EDITS, withCanonEdits } from "./canonDraft";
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

interface KeptRun {
  readonly key: string;
  readonly request: CanonSetupRequest;
  readonly run: CanonSetupRun;
  snapshot: CanonSetupSnapshot;
  listener: ((snapshot: CanonSetupSnapshot) => void) | null;
}

/** The setup going on in this window, shown or not. */
let kept: KeptRun | null = null;

/** The bots the person had when the setup going on was started; null = none is. */
export const canonSetupStartedWith = (): CanonSetupRequest["existingBots"] | null =>
  kept?.request.existingBots ?? null;

/** Its bots are ready to look at. */
export const canonSetupHasProposal = (): boolean => Boolean(kept?.snapshot.proposal);

/** Whose the setup going on is. */
let keptFor: string | null = null;

/**
 * The setup is opened on this account. Another one's, still in this window
 * after "Switch account", is dropped: its bots were made from their projects.
 */
export function openCanonSetupFor(account: string | null): void {
  if (account === null) return;
  if (keptFor !== null && keptFor !== account) forgetCanonSetup();
  keptFor = account;
}

/** Setup is finished: the next opening starts fresh. */
export function forgetCanonSetup(): void {
  kept?.run.dispose();
  kept = null;
}

export function useCanonSetup(options: {
  readonly occupiedShortcuts: ReadonlySet<string>;
  /** The person's plans: each bot starts on one of them (Uno AI only when none). */
  readonly aiPlans: readonly YourAiPlan[];
  readonly aiPrefs?: Pick<AccountAiPrefs, "mode" | "prefer"> | undefined;
  /** Edits from an earlier visit. */
  readonly edits?: CanonEdits | undefined;
  readonly io?: CanonSetupIo | undefined;
}) {
  const io = options.io ?? LIVE_CANON_SETUP_IO;
  const [snapshot, setSnapshot] = useState<CanonSetupSnapshot>(
    () => kept?.snapshot ?? EMPTY_CANON_SETUP,
  );
  const [edits, setEdits] = useState<CanonEdits>(() => options.edits ?? NO_EDITS);
  const editsRef = useRef(edits);
  editsRef.current = edits;
  const [selections, setSelections] = useState<OnboardingReviewSelections | null>(null);
  const occupiedRef = useRef(options.occupiedShortcuts);
  occupiedRef.current = options.occupiedShortcuts;
  /** Bots whose model the person picked by hand: their pick never moves. */
  const handPickedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (kept) {
      kept.listener = setSnapshot;
      setSnapshot(kept.snapshot);
    }
    return () => {
      if (kept) kept.listener = null;
    };
  }, []);

  /** Starts a run for these computers (true), or keeps the one already going for the same ones. */
  const ensureStarted = useCallback(
    (key: string, request: CanonSetupRequest): boolean => {
      if (kept?.key === key) return false;
      kept?.run.dispose();
      // A new 404 must be asked again, not remembered from a crashed service.
      io.clearReadCache?.();
      const run = createCanonSetupRun(request, io, (next) => {
        if (kept?.run !== run) return;
        kept.snapshot = next;
        kept.listener?.(next);
      });
      kept = { key, request, run, snapshot: EMPTY_CANON_SETUP, listener: setSnapshot };
      setSelections(null);
      run.start();
      return true;
    },
    [io],
  );

  // A new proposal: fresh selections with its recommended shortcuts.
  const proposal = snapshot.proposal;
  useEffect(() => {
    if (!proposal) return;
    const mine = editsRef.current;
    handPickedRef.current = new Set(
      Object.entries(mine.bots).flatMap(([id, edit]) => (edit.modelPick ? [id] : [])),
    );
    setSelections(
      withCanonEdits(
        buildInitialReviewSelections(proposal, { occupiedShortcuts: occupiedRef.current }),
        proposal,
        mine,
      ),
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

  const retry = useCallback(() => kept?.run.retry(), []);
  const continueWithout = useCallback(() => kept?.run.continueWithout(), []);
  const profileSettled = useCallback(
    (): Promise<OnboardingProfileV1 | null> =>
      kept?.run.profileSettled() ?? Promise.resolve(null),
    [],
  );

  const updateBot = useCallback((tempId: string, patch: Partial<OnboardingBotReviewOverride>) => {
    setEdits((prev) => ({
      ...prev,
      bots: { ...prev.bots, [tempId]: { ...prev.bots[tempId], ...patch } },
    }));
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
    setEdits((prev) => ({ ...prev, projects: { ...prev.projects, [key]: on } }));
    setSelections((prev) =>
      prev ? { ...prev, projectAutoUnigit: { ...prev.projectAutoUnigit, [key]: on } } : prev,
    );
  }, []);
  const setExtension = useCallback((botId: string, projects: readonly string[]) => {
    setEdits((prev) => ({ ...prev, extensions: { ...prev.extensions, [botId]: projects } }));
    setSelections((prev) =>
      prev ? { ...prev, extensions: { ...prev.extensions, [botId]: projects } } : prev,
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
    setExtension,
    edits,
    shortcutConflicts,
  };
}
