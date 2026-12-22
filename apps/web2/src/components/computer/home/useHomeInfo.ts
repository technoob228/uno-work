/**
 * What Home reads for its greeting and the "Uno AI spend" widget — all from
 * calls the app already makes (`/auth/me` through the account, the daemon's
 * account state, the home folder), plus the daemon's spend ledger — and for
 * "AI plan limits", the daemon's reading of the person's own plans.
 */
import type { EnvironmentId, PlanLimits, UnoAiSpend } from "@t3tools/contracts";
import { queryOptions, useQuery } from "@tanstack/react-query";

import { isElectron } from "../../../env";
import { ensureEnvironmentApi } from "../../../environmentApi";
import { useEnvironmentSupportsPlanLimits } from "../../../environments/planLimitsSupport";
import { unoCloudStateQueryOptions } from "../../../lib/workspaceReactQuery";
import { aiHoursSummary, type AiHoursSummary } from "../../../account/aiHours";
import { useAiStatus } from "../../../lib/aiStatusReactQuery";
import { accountReachable, balanceQuery, subscriptionQuery } from "../../myuno/myUnoQueries";
import { homeFolderUser, personFirstName } from "./homeInfo";

/**
 * The environment's home folder. Read on desktop only: there the environment
 * is the person's own machine, so its user can be their name; in the browser
 * it is the Work box's user (`uno`), never the person's.
 */
function homePathQueryOptions(environmentId: EnvironmentId | null) {
  return queryOptions({
    queryKey: ["home", "home-path", environmentId] as const,
    queryFn: async () =>
      (await ensureEnvironmentApi(environmentId!).filesystem.browse({ partialPath: "~" }))
        .parentPath ?? null,
    enabled: isElectron && environmentId !== null,
    staleTime: Infinity,
    retry: false,
  });
}

/**
 * "Mikhail", or null to greet without a name: Telegram's first name, the
 * email, the username, then (desktop only) the computer's user.
 */
export function usePersonFirstName(environmentId: EnvironmentId | null): string | null {
  const account = useQuery(balanceQuery()).data;
  const cloud = useQuery(unoCloudStateQueryOptions(environmentId)).data?.account ?? null;
  const homePath = useQuery(homePathQueryOptions(environmentId)).data ?? null;
  return personFirstName({
    accountName: account?.name ?? null,
    email: account?.email ?? cloud?.email ?? null,
    username: account?.username ?? cloud?.username ?? null,
    osUser: isElectron ? homeFolderUser(homePath) : null,
  });
}

export function aiSpendQueryOptions(environmentId: EnvironmentId | null) {
  return queryOptions({
    queryKey: ["home", "ai-spend", environmentId] as const,
    queryFn: (): Promise<UnoAiSpend> =>
      ensureEnvironmentApi(environmentId!).unoComputer.appAiSpend(),
    enabled: environmentId !== null,
    refetchInterval: 60_000,
  });
}

/**
 * "AI plan limits". `signInsOnly`: which Claude Code / Codex sign-ins the
 * computer has (local files only — for "is the widget there"); otherwise the
 * numbers, which the daemon reads from the providers at most every 5 minutes.
 */
export function planLimitsQueryOptions(
  environmentId: EnvironmentId | null,
  options: { readonly signInsOnly: boolean; readonly enabled?: boolean },
) {
  return queryOptions({
    queryKey: ["home", "plan-limits", options.signInsOnly ? "sign-ins" : "usage", environmentId],
    queryFn: (): Promise<PlanLimits> =>
      ensureEnvironmentApi(environmentId!).unoComputer.planLimits(
        options.signInsOnly ? { signInsOnly: true } : {},
      ),
    enabled: environmentId !== null && options.enabled !== false,
    refetchInterval: options.signInsOnly ? 5 * 60_000 : 60_000,
  });
}

/**
 * Whether Home offers "AI plan limits" for this computer: its daemon reads
 * them (0.0.157) and Claude Code, Codex or another harness is signed in there. False while
 * that's unknown — never an empty widget.
 */
export function usePlanLimitsAvailable(environmentId: EnvironmentId | null): {
  readonly available: boolean;
  /** The sign-ins aren't read yet: Home holds its widgets back (S6 rule, 29.10). */
  readonly pending: boolean;
} {
  const supported = useEnvironmentSupportsPlanLimits(environmentId);
  const signIns = useQuery(
    planLimitsQueryOptions(environmentId, { signInsOnly: true, enabled: supported }),
  );
  return {
    available:
      supported &&
      (signIns.data?.accounts.length ?? 0) + (signIns.data?.harnesses?.length ?? 0) > 0,
    pending: supported && signIns.isPending && !signIns.isError,
  };
}

/** The daemon's reading, and the account's credits as a second source. */
export function useAiSpend(environmentId: EnvironmentId | null) {
  const spend = useQuery(aiSpendQueryOptions(environmentId));
  const account = useQuery({ ...balanceQuery(), enabled: accountReachable() });
  const creditsUsd = spend.data?.creditsUsd ?? account.data?.aiBalanceUsd ?? null;
  // One wallet: AI past the hours is paid from the main balance.
  const oneWallet = spend.data?.oneWallet === true || account.data?.oneWallet === true;
  const balanceUsd = oneWallet
    ? (spend.data?.mainBalanceUsd ?? account.data?.balanceUsd ?? null)
    : null;
  return { spend, creditsUsd, oneWallet, balanceUsd };
}

/**
 * Uno AI hours for Home: the account's subscription and balance, with today's
 * use from the machine's `/v1/ai/status` when the subscription doesn't say.
 * Null when the account has no AI hours (the widget then shows credits).
 */
export function useAiHours(environmentId: EnvironmentId | null): AiHoursSummary | null {
  const reachable = accountReachable();
  const subscription = useQuery({ ...subscriptionQuery(), enabled: reachable }).data ?? null;
  const balance = useQuery({ ...balanceQuery(), enabled: reachable }).data ?? null;
  const status = useAiStatus(environmentId);
  const summary = aiHoursSummary({
    subscription,
    balance,
    usedTodayMinutes: status?.usedTodayMinutes ?? null,
    fastUnlimited: status?.fastUnlimited ?? null,
    fastStandardSpeed: status?.fastStandardSpeed ?? null,
    smartPaused: status?.smartPaused ?? null,
  });
  if (summary || !status) return summary;
  const fast = status.fastUnlimited
    ? {
        fastUnlimited: true,
        fastStandardSpeed: status.fastStandardSpeed === true || (status.hoursLeftMinutes ?? 1) <= 0,
        ...(status.smartPaused === true ? { smartPaused: true } : {}),
      }
    : {};
  // No account reachable (desktop without sign-in): the machine's own reading.
  if (status.unlimited) {
    return {
      unlimited: true,
      leftMinutes: null,
      monthlyHours: 0,
      usedTodayMinutes: status.usedTodayMinutes,
      premiumUsd: 0,
      power: status.power,
    };
  }
  return status.hoursLeftMinutes !== null
    ? {
        unlimited: false,
        leftMinutes: status.hoursLeftMinutes,
        monthlyHours: 0,
        usedTodayMinutes: status.usedTodayMinutes,
        premiumUsd: 0,
        power: status.power,
        ...fast,
      }
    : null;
}
