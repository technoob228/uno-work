/**
 * Where the person stopped in the setup, on this device: the step and what
 * they changed. "Close" must cost nothing, so opening the setup again puts
 * them back with their edits in place. No chats and no findings are kept here:
 * after a restart those are read again.
 *
 * @module uno2/onboarding/canon/canonDraft
 */
import type { OnboardingBotReviewOverride, OnboardingReviewSelections } from "../onboardingApply";
import type { OnboardingProposalV1 } from "../onboardingContract";
import { CANON_STEPS, type CanonStepId } from "./canonFlow";

const KEY = "uno2.setup-draft.v1";
/** After a week the projects and bots have moved on: start fresh. */
const KEEP_MS = 7 * 86_400_000;

/** What the person changed on the proposal, apart from the proposal itself. */
export interface CanonEdits {
  readonly bots: Readonly<Record<string, Partial<OnboardingBotReviewOverride>>>;
  readonly projects: Readonly<Record<string, boolean>>;
  readonly extensions: Readonly<Record<string, readonly string[]>>;
}

export const NO_EDITS: CanonEdits = { bots: {}, projects: {}, extensions: {} };

export interface CanonDraft {
  readonly at: number;
  readonly step: CanonStepId;
  readonly focus?: string | undefined;
  readonly edits: CanonEdits;
  /** Start was pressed and hasn't finished: some of it may be done already. */
  readonly startTried?: boolean | undefined;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function deviceStore(): Store | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

export function readCanonDraft(
  store: Store | null = deviceStore(),
  now: number = Date.now(),
): CanonDraft | null {
  try {
    const raw: unknown = JSON.parse(store?.getItem(KEY) ?? "null");
    if (!isRecord(raw) || typeof raw["at"] !== "number" || now - raw["at"] > KEEP_MS) return null;
    const step = CANON_STEPS.find((one) => one.id === raw["step"])?.id;
    const edits = raw["edits"];
    if (!step || !isRecord(edits)) return null;
    if (![edits["bots"], edits["projects"], edits["extensions"]].every(isRecord)) return null;
    return {
      at: raw["at"],
      step,
      ...(typeof raw["focus"] === "string" ? { focus: raw["focus"] } : {}),
      edits: edits as unknown as CanonEdits,
      ...(raw["startTried"] === true ? { startTried: true } : {}),
    };
  } catch {
    return null;
  }
}

/** Best-effort: a full or closed storage never gets in the way of the setup. */
export function saveCanonDraft(
  draft: Omit<CanonDraft, "at">,
  store: Store | null = deviceStore(),
  now: number = Date.now(),
): void {
  try {
    store?.setItem(KEY, JSON.stringify({ ...draft, at: now }));
  } catch {
    // Nothing to do: the setup works without it.
  }
}

export function clearCanonDraft(store: Store | null = deviceStore()): void {
  try {
    store?.removeItem(KEY);
  } catch {
    // Same as above.
  }
}

const within = (kept: readonly string[] | undefined, offered: readonly string[]) =>
  kept ? offered.filter((one) => kept.includes(one)) : offered;

/**
 * The person's edits on a proposal made again. Only what is still offered
 * comes back: an old edit never gives a bot something this screen doesn't show.
 */
export function withCanonEdits(
  selections: OnboardingReviewSelections,
  proposal: OnboardingProposalV1,
  edits: CanonEdits,
): OnboardingReviewSelections {
  const bots = { ...selections.bots };
  for (const bot of proposal.bots) {
    const current = bots[bot.temp_id];
    const edit = edits.bots[bot.temp_id];
    if (!current || !edit) continue;
    bots[bot.temp_id] = {
      ...current,
      ...edit,
      projects: within(edit.projects, bot.projects),
      connectors: within(edit.connectors, bot.connectors),
      allowed_computers: within(edit.allowed_computers, bot.allowed_computers),
    };
  }
  const projectAutoUnigit = { ...selections.projectAutoUnigit };
  for (const key of Object.keys(projectAutoUnigit)) {
    if (key in edits.projects) projectAutoUnigit[key] = edits.projects[key] === true;
  }
  const extensions = Object.fromEntries(
    (proposal.bot_extensions ?? []).map(
      (one) => [one.bot_id, within(edits.extensions[one.bot_id], one.projects)] as const,
    ),
  );
  return { ...selections, bots, projectAutoUnigit, extensions };
}
