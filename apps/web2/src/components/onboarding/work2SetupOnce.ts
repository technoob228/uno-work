/**
 * When the app sends the person to the Work 2.0 setup on its own.
 *
 * Fresh install: the setup is the first-run screen (`onboardingCompleted`
 * false). Update (Misha 21.12): someone who finished the old onboarding never
 * saw the new setup - they get it exactly once, in its re-run form
 * (`/onboarding?rerun=1`: adds to what they have, removes nothing). It counts
 * as seen the moment it opens (first run or re-run), so finishing, skipping
 * or quitting halfway never brings it back; Settings → App → "Re-run AI
 * workspace setup" stays.
 *
 * The "seen" marker rides in the open `featureFlags` map, like the one-time
 * markers in `featureFlags.ts`: the desktop shell decodes client settings
 * with its own copy of the schema, and a UI delivered over the air runs on an
 * older shell that would drop a new top-level key - the setup would then open
 * on every launch.
 *
 * @module components/onboarding/work2SetupOnce
 */

/** Rename (bump the suffix) to offer a new version of the setup once more to everyone. */
export const WORK2_SETUP_SEEN_MARKER = "_work2SetupSeen1";

type FeatureFlags = Readonly<Record<string, boolean>>;

export type FirstRunSetupDecision =
  /** Nothing to show. */
  | "none"
  /** Never onboarded on this device: the normal first-run setup. */
  | "first-run"
  /** Onboarded before the Work 2.0 setup existed: show it once, as a re-run. */
  | "work2-once";

/** Screens and arrivals that must never be interrupted by the setup. */
const SETUP_FREE_PATHS: ReadonlySet<string> = new Set(["/onboarding", "/pair", "/summon"]);

export interface FirstRunSetupInput {
  readonly authenticated: boolean;
  /** Stage desktop: its own sign-in gate replaces onboarding. */
  readonly skipDesktopStageOnboarding: boolean;
  /** A Uno AI chat moving here / a console intent: Home acts on it first. */
  readonly arrivingWithIntent: boolean;
  readonly pathname: string;
  readonly onboardingCompleted: boolean;
  readonly featureFlags: FeatureFlags | undefined;
  /** Work 2.0 on for this person (classic mode never gets the new setup). */
  readonly unoWorkV2: boolean;
}

export function decideFirstRunSetup(input: FirstRunSetupInput): FirstRunSetupDecision {
  if (!input.authenticated || input.skipDesktopStageOnboarding || input.arrivingWithIntent) {
    return "none";
  }
  if (SETUP_FREE_PATHS.has(input.pathname)) return "none";
  if (!input.onboardingCompleted) return "first-run";
  if (input.unoWorkV2 && !hasSeenWork2Setup(input.featureFlags)) return "work2-once";
  return "none";
}

export function hasSeenWork2Setup(featureFlags: FeatureFlags | undefined): boolean {
  return featureFlags?.[WORK2_SETUP_SEEN_MARKER] === true;
}

/** The settings patch that records the setup as seen, keeping every other flag. */
export function work2SetupSeenPatch(featureFlags: FeatureFlags | undefined): {
  readonly featureFlags: Record<string, boolean>;
} {
  return { featureFlags: { ...featureFlags, [WORK2_SETUP_SEEN_MARKER]: true } };
}
