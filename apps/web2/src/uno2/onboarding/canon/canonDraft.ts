/**
 * Where the person stopped in the setup, on this device: the step and what
 * they changed. "Close" must cost nothing, so opening the setup again puts
 * them back with their edits in place. No chats and no findings are kept here:
 * after a restart those are read again.
 *
 * It belongs to the account it was made on: somebody else signing in on the
 * same computer starts from the beginning, with their own bots and projects.
 *
 * @module uno2/onboarding/canon/canonDraft
 */
import type { OnboardingBotReviewOverride, OnboardingReviewSelections } from "../onboardingApply";
import type { OnboardingProposalV1 } from "../onboardingContract";
import { CANON_STEPS, type CanonAnswers, type CanonStepId } from "./canonFlow";
import { ownStorage } from "../../ownStorage";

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
  /** Whose it is (see `canonAccountKey`). */
  readonly account: string;
  readonly step: CanonStepId;
  readonly answers?: CanonAnswers | undefined;
  /** Questions already answered or skipped: coming back doesn't ask them again. */
  readonly asked?: readonly string[] | undefined;
  readonly edits: CanonEdits;
  /** Start was pressed and hasn't finished: some of it may be done already. */
  readonly startTried?: boolean | undefined;
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

function deviceStore(): Store | null {
  return ownStorage();
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Whose setup it is: the account's number, or one name for a build without an account. */
export const canonAccountKey = (userId: number | null | undefined, reachable: boolean) =>
  !reachable ? "no-account" : typeof userId === "number" ? String(userId) : null;

/** Somebody's draft is on this device; whose it is takes the account to tell. */
export function hasCanonDraft(
  store: Store | null = deviceStore(),
  now: number = Date.now(),
): boolean {
  return keptDraft(store, now) !== null;
}

/** This account's draft; null for anybody else's, and while the account isn't known. */
export function readCanonDraft(
  account: string | null,
  store: Store | null = deviceStore(),
  now: number = Date.now(),
): CanonDraft | null {
  const draft = keptDraft(store, now);
  return draft !== null && draft.account === account ? draft : null;
}

/** Only known answers of the right kind come back; `focus` alone is how older builds kept it. */
function keptAnswers(value: unknown, oldFocus: unknown): CanonAnswers {
  const raw = isRecord(value) ? value : { focus: oldFocus };
  const text = (key: string) =>
    typeof raw[key] === "string" && raw[key] ? { [key]: raw[key] as string } : {};
  const { morning, replies } = raw;
  return {
    ...text("focus"),
    ...text("first"),
    ...text("goal"),
    ...(morning === "08:00" || morning === "09:00" || morning === "10:00" || morning === "off"
      ? { morning }
      : {}),
    ...(replies === "brief" || replies === "detailed" ? { replies } : {}),
  };
}

function keptDraft(store: Store | null, now: number): CanonDraft | null {
  try {
    const raw: unknown = JSON.parse(store?.getItem(KEY) ?? "null");
    if (!isRecord(raw) || typeof raw["at"] !== "number" || now - raw["at"] > KEEP_MS) return null;
    if (typeof raw["account"] !== "string") return null;
    const step = CANON_STEPS.find((one) => one.id === raw["step"])?.id;
    const edits = raw["edits"];
    if (!step || !isRecord(edits)) return null;
    if (![edits["bots"], edits["projects"], edits["extensions"]].every(isRecord)) return null;
    return {
      at: raw["at"],
      account: raw["account"],
      step,
      answers: keptAnswers(raw["answers"], raw["focus"]),
      asked: Array.isArray(raw["asked"])
        ? raw["asked"].filter((id): id is string => typeof id === "string")
        : [],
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
