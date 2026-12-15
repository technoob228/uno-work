/**
 * Work 2.0's side of `aiSetup.logic.ts`: what the person has (saved plans,
 * plans signed in on their computers, Home's plan limits), the account's
 * juggle choice, and each bot's setup — read and saved in one place for every
 * 2.0 screen (Settings → AI, a bot's settings, the model line under a message
 * box).
 *
 * The account's choice ("how to juggle", a row set by hand) is kept in this
 * browser until the console can keep it (`ACCOUNT_AI_PREFS_KEY`); what bots
 * run on is saved on the bots themselves, so it holds everywhere.
 *
 * @module uno2/useAiSetup
 */
import type { ServerProvider } from "@t3tools/contracts";
import { useCallback, useMemo } from "react";
import { create } from "zustand";

import { usePrimaryEnvironmentId } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useMachineLabels } from "../hooks/useMachineRows";
import { planUntilText, poolPlans } from "../planRoom/planRoom.logic";
import { usePlanComputers } from "../planRoom/usePlanComputers";
import { useServerConfig } from "../rpc/serverState";
import {
  type AccountAiPrefs,
  type AiPick,
  type AiRole,
  type AiSetup,
  autoSetup,
  botAiFollow,
  botExtraRules,
  buildYourAi,
  botFollowsAccount,
  botRulesFromSetup,
  type ComputerSignIn,
  DEFAULT_ACCOUNT_AI_PREFS,
  familyOfDriver,
  type JuggleMode,
  type PlanNumbers,
  sameRoleRules,
  setupFromBotRules,
  withPick,
  type YourAi,
  type YourAiPlan,
} from "./aiSetup.logic";
import { useHiddenCloudSessionEnvironmentIds } from "./cloudSessionSignIns";
import type { BotProfile } from "./types";
import { useAISources, useBotMutations, useConnectedComputers } from "./useUno2Data";

// ── What the person has ──────────────────────────────────────────────────────

function signInsFrom(
  environmentId: string,
  computerName: string,
  providers: readonly ServerProvider[],
): ComputerSignIn[] {
  return providers.flatMap((provider): ComputerSignIn[] => {
    const driver = String(provider.driver);
    if (familyOfDriver(driver) === null && driver !== "uno") return [];
    return [
      {
        environmentId,
        computerName,
        instanceId: String(provider.instanceId),
        driver,
        signedIn:
          provider.enabled && provider.installed && provider.auth.status === "authenticated",
        email: provider.auth.email ?? null,
        accountLabel: provider.auth.label ?? null,
        models: provider.models.map((model) => ({
          slug: model.slug,
          name: model.name,
          isDefault: model.isDefault,
        })),
      },
    ];
  });
}

/**
 * Every AI sign-in on the computers this app is connected to (each
 * computer's provider snapshot). The short-lived connections a plan's sign-in
 * in the cloud session opens are not computers and are left out.
 */
export function useComputerSignIns(): readonly ComputerSignIn[] {
  const primaryId = usePrimaryEnvironmentId();
  const primaryConfig = useServerConfig();
  const runtimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const labels = useMachineLabels();
  const hidden = useHiddenCloudSessionEnvironmentIds();
  return useMemo(() => {
    const out: ComputerSignIn[] = [];
    const seen = new Set<string>();
    const add = (environmentId: string, providers: readonly ServerProvider[] | undefined) => {
      if (!providers || seen.has(environmentId) || hidden.includes(environmentId)) return;
      seen.add(environmentId);
      out.push(
        ...signInsFrom(environmentId, labels.get(environmentId) ?? "your computer", providers),
      );
    };
    if (primaryId) add(primaryId, primaryConfig?.providers);
    for (const [environmentId, runtime] of Object.entries(runtimeById)) {
      add(environmentId, runtime?.serverConfig?.providers);
    }
    return out;
  }, [hidden, labels, primaryConfig, primaryId, runtimeById]);
}

/** Home's "AI plan limits", one entry per account across the computers. */
export function usePlanNumbers(nowMs: number): readonly PlanNumbers[] {
  const { computers } = usePlanComputers();
  // Re-pooled when the numbers change or a minute passes, not on every tick.
  const minute = Math.floor(nowMs / 60_000);
  return useMemo(
    () =>
      poolPlans(computers, minute * 60_000).flatMap((pooled) =>
        pooled.accounts.map(
          (entry): PlanNumbers => ({
            id: entry.account.id,
            provider: entry.account.provider,
            plan: entry.account.plan ?? null,
            email: entry.account.email ?? null,
            environmentIds: entry.computers.map((computer) => computer.environmentId),
            computerNames: entry.computers.map((computer) => computer.name),
            roomPercent: entry.roomPercent,
            fullUntil: entry.hit ? (entry.hit.resetsAt ?? null) : undefined,
            windows: entry.account.windows.map((window) => ({
              label: window.label,
              usedPercent: Math.round(window.usedPercent),
              ...(window.resetsAt ? { resetsAt: window.resetsAt } : {}),
            })),
          }),
        ),
      ),
    [computers, minute],
  );
}

/** "Your AI": saved plans, plans found on computers, API keys. */
export function useYourAi(nowMs: number = Date.now()): YourAi & {
  readonly isLoading: boolean;
  readonly isError: boolean;
  readonly refetch: () => void;
  readonly isRefetching: boolean;
} {
  const { sources, isLoading, isError, refetch, isRefetching } = useAISources();
  const computers = useConnectedComputers();
  const signIns = useComputerSignIns();
  const numbers = usePlanNumbers(nowMs);
  const tick = Math.floor(nowMs / 15_000);
  const yourAi = useMemo(
    () => buildYourAi({ sources, computers, signIns, numbers, nowMs: tick * 15_000 }),
    [sources, computers, signIns, numbers, tick],
  );
  return {
    ...yourAi,
    isLoading,
    isError,
    refetch: () => void refetch(),
    isRefetching,
  };
}

// ── The account's choice ─────────────────────────────────────────────────────

/** Kept in this browser until the console keeps it (see the module note). */
export const ACCOUNT_AI_PREFS_KEY = "uno2.aiPrefs.v1";

function readPrefs(): AccountAiPrefs {
  try {
    const raw = globalThis.localStorage?.getItem(ACCOUNT_AI_PREFS_KEY);
    const parsed = raw ? (JSON.parse(raw) as Partial<AccountAiPrefs>) : null;
    if (!parsed) return DEFAULT_ACCOUNT_AI_PREFS;
    const mode: JuggleMode =
      parsed.mode === "spread" || parsed.mode === "prefer" ? parsed.mode : "best";
    return {
      mode,
      prefer: typeof parsed.prefer === "string" ? parsed.prefer : null,
      overrides:
        typeof parsed.overrides === "object" && parsed.overrides !== null ? parsed.overrides : {},
    };
  } catch {
    return DEFAULT_ACCOUNT_AI_PREFS;
  }
}

interface AccountAiPrefsState {
  readonly prefs: AccountAiPrefs;
  readonly set: (next: AccountAiPrefs) => void;
}

export const useAccountAiPrefsStore = create<AccountAiPrefsState>((set) => ({
  prefs: readPrefs(),
  set: (next) => {
    try {
      globalThis.localStorage?.setItem(ACCOUNT_AI_PREFS_KEY, JSON.stringify(next));
    } catch {
      // Private mode: kept for this tab only.
    }
    set({ prefs: next });
  },
}));

/**
 * The account's setup: what Uno picks from the person's plans, and how to
 * change it. `onChange` hears only a person's change (a juggle mode, a row
 * picked, "Let Uno pick"), with the setup it makes — never a plan that loads,
 * rests or comes back.
 */
export function useAccountAiSetup(
  options: {
    readonly nowMs?: number | undefined;
    readonly onChange?: ((setup: AiSetup, plans: readonly YourAiPlan[]) => void) | undefined;
  } = {},
) {
  const yourAi = useYourAi(options.nowMs);
  const prefs = useAccountAiPrefsStore((state) => state.prefs);
  const setPrefs = useAccountAiPrefsStore((state) => state.set);
  const setup = useMemo(() => autoSetup(yourAi.plans, prefs), [prefs, yourAi.plans]);
  const change = (next: AccountAiPrefs) => {
    setPrefs(next);
    options.onChange?.(autoSetup(yourAi.plans, next), yourAi.plans);
  };
  return {
    yourAi,
    plans: yourAi.plans,
    prefs,
    setup,
    setMode: (mode: JuggleMode, prefer: string | null = prefs.prefer) =>
      change({ ...prefs, mode, prefer: mode === "prefer" ? prefer : prefs.prefer }),
    pick: (role: AiRole, pick: AiPick) =>
      change({ ...prefs, overrides: { ...prefs.overrides, [role]: pick } }),
    resetPicks: () => change({ ...prefs, overrides: {} }),
  };
}

// ── A bot's setup ────────────────────────────────────────────────────────────

/**
 * A bot's three rows and where they come from (`botAiFollow`): the account's
 * while it follows the account and is up to date, else its own stored rows.
 * Reading never writes: a pick is saved on the bot at once, and "Same as
 * account" puts it on the account's — both by the person's hand.
 */
export function useBotAiSetup(bot: BotProfile | null) {
  const account = useAccountAiSetup();
  const { updateBot } = useBotMutations();
  const state = botAiFollow(bot?.routing_rules, account.setup, account.plans);
  const follows = state === "account";
  const setup: AiSetup = useMemo(
    () =>
      bot && !follows
        ? setupFromBotRules(bot.routing_rules, account.plans, account.setup)
        : account.setup,
    [account.plans, account.setup, bot, follows],
  );
  const save = async (next: AiSetup, followsAccount: boolean) => {
    if (!bot) return;
    await updateBot.mutateAsync({
      botId: bot.id,
      patch: {
        routing_rules: botRulesFromSetup(next, account.plans, {
          followsAccount,
          extras: botExtraRules(bot.routing_rules),
        }),
      },
    });
  };
  return {
    account,
    state,
    follows,
    setup,
    pending: updateBot.isPending,
    pick: (role: AiRole, pick: AiPick) => save(withPick(setup, role, pick, account.plans), false),
    followAccount: () => save(account.setup, true),
  };
}

/**
 * Bots the person put on the account's setup ("Same as account") take a
 * change the person makes to it: the returned function writes the new rows to
 * each of them. Called only from a person's change in Settings → AI — never
 * on opening a screen, so a bot's model never moves because someone looked.
 * Bots with their own rows are never touched.
 */
export function useFollowingBotsWriter(
  bots: readonly BotProfile[],
): (setup: AiSetup, plans: readonly YourAiPlan[]) => void {
  const { updateBot } = useBotMutations();
  const { mutateAsync } = updateBot;
  return useCallback(
    (setup, plans) => {
      for (const bot of bots) {
        if (!botFollowsAccount(bot.routing_rules)) continue;
        const next = botRulesFromSetup(setup, plans, {
          followsAccount: true,
          extras: botExtraRules(bot.routing_rules),
        });
        if (sameRoleRules(bot.routing_rules, next)) continue;
        void mutateAsync({ botId: bot.id, patch: { routing_rules: next } }).catch(() => undefined);
      }
    },
    [bots, mutateAsync],
  );
}

/** `Full until 9:40 PM` / `Resting · 14m` — the words for a plan that can't work now. */
export function restingWords(until: string | null, nowMs: number): string {
  const text = until ? planUntilText(until, nowMs) : null;
  return text ? `Resting until ${text}` : "Resting";
}
