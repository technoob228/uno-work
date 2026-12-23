/**
 * What each AI row may say before every source has answered (setup's AI step,
 * Settings → AI). A row is settled as soon as the sources its own answer
 * depends on have answered, one slow source doesn't hold the others:
 *
 * - a plan saved on the account: the account's answer is enough (one saved from
 *   the person's own computer waits like a sign-in found there);
 * - a sign-in bots reach (a cloud computer): the account and that computer;
 * - "Connect", or a sign-in only on the person's own computer: the account and
 *   every computer still connecting, since any of them may turn the row into
 *   "Ready".
 *
 * An unsettled row is grey for {@link AI_ROW_GREY_MS}, then it says what is
 * known and that it is still being checked. It never offers "Connect" for a
 * plan that may be there. Plan limits are never waited for.
 *
 * Pure: no React, no I/O.
 *
 * @module uno2/aiRowWaits
 */
import type { ServerProvider } from "@t3tools/contracts";

import { AI_FAMILIES, type AiFamily, familyOfDriver, type YourAiPlan } from "./aiSetup.logic";

/** Silent longer than this: the row says what is known instead of staying grey. */
export const AI_ROW_GREY_MS = 3_000;
/** A computer that is still connecting after this is not waited for any more. */
export const AI_ROW_COMPUTER_MS = 12_000;

export type AiRowWait = "loading" | "checking";
/** Families whose row isn't settled yet; the rest say their final word. */
export type AiRowWaits = Readonly<Partial<Record<AiFamily, AiRowWait>>>;

export interface AiRowSources {
  /** The account hasn't said which plans are saved on it. */
  readonly accountSilent: boolean;
  /** Names of the computers that haven't said who is signed in there. */
  readonly silentComputers: readonly string[];
  /** Families a connected computer is still looking up (its first check of the CLI). */
  readonly lookingUp: readonly AiFamily[];
  /** How long the list has been waiting. */
  readonly waitedMs: number;
}

export function aiRowWaits(
  input: AiRowSources & {
    readonly plans: readonly Pick<YourAiPlan, "family" | "sourceId" | "state">[];
    /** Rows already settled on this page: a computer that joins later doesn't take them back. */
    readonly settled: ReadonlySet<AiFamily>;
  },
): AiRowWaits {
  const wait: AiRowWait = input.waitedMs < AI_ROW_GREY_MS ? "loading" : "checking";
  const computersCount = input.waitedMs < AI_ROW_COMPUTER_MS;
  const waits: Partial<Record<AiFamily, AiRowWait>> = {};
  for (const family of AI_FAMILIES) {
    const mine = input.plans.filter((plan) => plan.family === family);
    if (mine.some((plan) => plan.sourceId !== null && plan.state !== "local")) continue;
    if (input.accountSilent) {
      waits[family] = wait;
      continue;
    }
    if (mine.some((plan) => plan.state !== "local") || input.settled.has(family)) continue;
    if (
      computersCount &&
      (input.silentComputers.length > 0 || input.lookingUp.includes(family))
    ) {
      waits[family] = wait;
    }
  }
  return waits;
}

/** True while some source could still change a row: the clock for `waitedMs` runs. */
export function aiRowsWaiting(
  input: Pick<AiRowSources, "accountSilent" | "silentComputers" | "lookingUp">,
): boolean {
  return input.accountSilent || input.silentComputers.length > 0 || input.lookingUp.length > 0;
}

/** `Still checking your account` / `Still checking Mac mini` / `Still checking 2 computers`. */
export function stillCheckingText(
  input: Pick<AiRowSources, "accountSilent" | "silentComputers">,
): string {
  if (input.accountSilent) return "Still checking your account";
  const [first, ...rest] = input.silentComputers;
  if (rest.length > 0) return `Still checking ${rest.length + 1} computers`;
  return first ? `Still checking ${first}` : "Still checking";
}

/**
 * Families a computer hasn't looked up yet: right after its first start the
 * snapshot says neither "signed in" nor "not installed", only a warning.
 */
export function familiesBeingLookedUp(
  providers: readonly Pick<ServerProvider, "driver" | "enabled" | "installed" | "status" | "auth">[],
): readonly AiFamily[] {
  const families = providers.flatMap((provider) => {
    const family = familyOfDriver(String(provider.driver));
    const notLooked =
      provider.enabled &&
      !provider.installed &&
      provider.status === "warning" &&
      provider.auth.status === "unknown";
    return family && notLooked ? [family] : [];
  });
  return [...new Set(families)];
}
