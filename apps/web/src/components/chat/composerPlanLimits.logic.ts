/** What the chat's plan chip shows: pure, so the rule is tested without React. */
import type { PlanLimitsAccount, PlanLimitsHarness, PlanLimitsWindow } from "@t3tools/contracts";
import {
  blocksWork,
  planAccountForInstance,
  planProviderForDriver,
  usedNow,
} from "@t3tools/shared/planLimitRules";

import { planRoomPercent, planRoomScope } from "../../planRoom/planRoom.logic";
import { harnessHasLimits, orderHarnessRows } from "../computer/home/planLimitsModel";

export interface ChatPlanLimits {
  /** What this chat runs on when it is Claude or ChatGPT; null for other harnesses. */
  readonly account: PlanLimitsAccount | null;
  /** What this chat runs on when it is another harness (Antigravity, Cursor, Grok…). */
  readonly harness: PlanLimitsHarness | null;
  /** Every Claude/ChatGPT sign-in on the chat's computer, this chat's first. */
  readonly accounts: ReadonlyArray<PlanLimitsAccount>;
  /** Every other signed-in harness on the chat's computer, this chat's first. */
  readonly harnesses: ReadonlyArray<PlanLimitsHarness>;
  /** Room for the chat's model: the plan's, and that model's own limit if it has one. */
  readonly roomPercent: number | null;
  /** The model whose own limit `roomPercent` is ("Fable"); null: the whole plan's. */
  readonly roomScope: string | null;
  readonly now: number;
}

const NO_ACCOUNTS: ReadonlyArray<PlanLimitsAccount> = [];
const NO_HARNESSES: ReadonlyArray<PlanLimitsHarness> = [];

function isAntigravityThirdPartyModel(model: string): boolean {
  return /\b(?:claude|gpt|o[134])\b/i.test(model) || /(?:^|[-_/])(?:claude|gpt)/i.test(model);
}

/**
 * Antigravity splits quota into two groups (`Gemini Models` vs `Claude and GPT
 * models`, ids `gemini-*` vs `3p-*`). Pick the group matching the chat's model,
 * falling back to all windows if the group names ever change.
 */
function antigravityWindowsForModel(
  windows: ReadonlyArray<PlanLimitsWindow>,
  model: string | null | undefined,
): ReadonlyArray<PlanLimitsWindow> {
  if (!model?.trim()) return windows;
  const thirdParty = isAntigravityThirdPartyModel(model);
  const matching = windows.filter((window) => {
    const is3p = window.id.startsWith("3p-") || /\b(?:claude|gpt)\b/i.test(window.label);
    const isGemini = window.id.startsWith("gemini-") || /\bgemini\b/i.test(window.label);
    return thirdParty ? is3p : isGemini;
  });
  return matching.length > 0 ? matching : windows;
}

function fullestHarnessWindow(
  harness: PlanLimitsHarness,
  now: number,
  model: string | null | undefined,
): PlanLimitsWindow | null {
  const candidates =
    harness.driver === "antigravity"
      ? antigravityWindowsForModel(harness.windows, model)
      : harness.windows;
  const applicable = candidates.filter((window) => blocksWork(window, model));
  const pool = applicable.length > 0 ? applicable : candidates;
  let fullest: PlanLimitsWindow | null = null;
  for (const window of pool) {
    const used = usedNow(window, now);
    const top = fullest === null ? -1 : usedNow(fullest, now);
    if (used > top || (used === top && fullest?.scope !== undefined && !window.scope)) {
      fullest = window;
    }
  }
  return fullest;
}

function harnessRoomPercent(
  harness: PlanLimitsHarness,
  now: number,
  model: string | null | undefined,
): number | null {
  const fullest = fullestHarnessWindow(harness, now, model);
  if (fullest === null) return null;
  return Math.max(0, Math.min(100, Math.round(100 - usedNow(fullest, now))));
}

function matchHarnessForChat(
  harnesses: ReadonlyArray<PlanLimitsHarness>,
  driver: string | null,
  instanceId: string | null,
): PlanLimitsHarness | null {
  if (!driver) return null;
  const byInstance = instanceId
    ? harnesses.find((entry) => entry.instanceId === instanceId)
    : undefined;
  const match = byInstance ?? harnesses.find((entry) => entry.driver === driver) ?? null;
  return match && harnessHasLimits(match) ? match : null;
}

export function chatPlanLimitsFrom(input: {
  readonly accounts: ReadonlyArray<PlanLimitsAccount> | null | undefined;
  readonly harnesses?: ReadonlyArray<PlanLimitsHarness> | null | undefined;
  readonly driver: string | null;
  readonly instanceId: string | null;
  readonly model: string | null;
  readonly now: number;
}): ChatPlanLimits {
  const provider = planProviderForDriver(input.driver);
  const allAccounts = input.accounts ?? NO_ACCOUNTS;
  const allHarnesses = orderHarnessRows(input.harnesses ?? NO_HARNESSES);

  if (provider) {
    const account = planAccountForInstance(allAccounts, provider, input.instanceId);
    if (!account) {
      return {
        account: null,
        harness: null,
        accounts: NO_ACCOUNTS,
        harnesses: NO_HARNESSES,
        roomPercent: null,
        roomScope: null,
        now: input.now,
      };
    }
    return {
      account,
      harness: null,
      accounts: [account, ...allAccounts.filter((other) => other.id !== account.id)],
      harnesses: allHarnesses,
      roomPercent: planRoomPercent(account, input.now, input.model),
      roomScope: planRoomScope(account, input.now, input.model),
      now: input.now,
    };
  }

  const harness = matchHarnessForChat(allHarnesses, input.driver, input.instanceId);
  if (!harness) {
    return {
      account: null,
      harness: null,
      accounts: NO_ACCOUNTS,
      harnesses: NO_HARNESSES,
      roomPercent: null,
      roomScope: null,
      now: input.now,
    };
  }
  const fullest = fullestHarnessWindow(harness, input.now, input.model);
  return {
    account: null,
    harness,
    accounts: allAccounts,
    harnesses: [
      harness,
      ...allHarnesses.filter((other) => other.instanceId !== harness.instanceId),
    ],
    roomPercent: harnessRoomPercent(harness, input.now, input.model),
    roomScope: harness.driver === "antigravity" ? null : (fullest?.scope ?? null),
    now: input.now,
  };
}
