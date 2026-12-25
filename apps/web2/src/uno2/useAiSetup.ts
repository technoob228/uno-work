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
import { useQueries } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { create } from "zustand";

import { usePrimaryEnvironmentId } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useMachineLabels } from "../hooks/useMachineRows";
import { planUntilText, poolPlans } from "../planRoom/planRoom.logic";
import { usePlanComputers } from "../planRoom/usePlanComputers";
import { useServerConfig } from "../rpc/serverState";
import {
  AI_ROW_COMPUTER_MS,
  AI_ROW_GREY_MS,
  type AiRowSources,
  aiRowsWaiting,
  type AiRowWaits,
  aiRowWaits,
  familiesBeingLookedUp,
  stillCheckingText,
} from "./aiRowWaits";
import {
  type AccountAiPrefs,
  AI_FAMILIES,
  type AiFamily,
  type AiPick,
  type AiRole,
  type AiSetup,
  antigravityPlanNumbers,
  autoSetup,
  botDefaultRoles,
  botRulesOnAccount,
  botRulesWithRow,
  buildYourAi,
  type ComputerSignIn,
  DEFAULT_ACCOUNT_AI_PREFS,
  familyOfDriver,
  type JuggleMode,
  type PlanNumbers,
  sameRoleRules,
  setupFromBotRules,
  slotLine,
  withPick,
  type YourAi,
  type YourAiPlan,
} from "./aiSetup.logic";
import { getSharedAISourcesClient } from "./aiSourcesClient";
import { useHiddenCloudSessionEnvironmentIds } from "./cloudSessionSignIns";
import type { AISourceModel, BotProfile } from "./types";
import { useAISources, useBotMutations, useConnectedComputers } from "./useUno2Data";
import { ownStorage } from "./ownStorage";

// ── What the person has ──────────────────────────────────────────────────────

function signInsFrom(
  environmentId: string,
  computerName: string,
  providers: readonly ServerProvider[],
): ComputerSignIn[] {
  return providers.flatMap((provider): ComputerSignIn[] => {
    const driver = String(provider.driver);
    if (familyOfDriver(driver) === null && driver !== "uno") return [];
    const signedOut =
      driver === "antigravity" &&
      provider.enabled &&
      provider.installed &&
      provider.auth.status === "unauthenticated";
    return [
      {
        environmentId,
        computerName,
        instanceId: String(provider.instanceId),
        driver,
        signedIn:
          provider.enabled && provider.installed && provider.auth.status === "authenticated",
        signedOut,
        // It names the sign-in it has, and calls it signed out: Google ended it.
        signInEnded: signedOut && provider.auth.type !== undefined,
        email: provider.auth.email ?? null,
        accountLabel: provider.auth.label ?? null,
        updatingForModel: provider.updatingForModel ?? null,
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
    () => [
      ...poolPlans(computers, minute * 60_000).flatMap((pooled) =>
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
      // Antigravity reports through the daemon's harness rows, not `accounts`.
      ...antigravityPlanNumbers(computers, minute * 60_000),
    ],
    [computers, minute],
  );
}

/** Rows that said their final word since the page opened (`aiRowWaits`). */
const settledRows = new Set<AiFamily>();
/** When the list began to wait, shared by every place that shows it. */
let waitingSince: number | null = null;

/** The computers that haven't said who is signed in there, and what the others still look up. */
function useSilentComputers(): Pick<AiRowSources, "silentComputers" | "lookingUp"> {
  const primaryId = usePrimaryEnvironmentId();
  const primaryConfig = useServerConfig();
  const runtimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const labels = useMachineLabels();
  const hidden = useHiddenCloudSessionEnvironmentIds();
  return useMemo(() => {
    const silent: string[] = [];
    const providers = [...(primaryConfig?.providers ?? [])];
    if (primaryId && !primaryConfig && !runtimeById[primaryId]?.serverConfig) {
      silent.push(labels.get(primaryId) ?? "your computer");
    }
    for (const [environmentId, runtime] of Object.entries(runtimeById)) {
      if (hidden.includes(environmentId)) continue;
      if (runtime.serverConfig) providers.push(...runtime.serverConfig.providers);
      else if (runtime.connectionState === "connecting") {
        silent.push(labels.get(environmentId) ?? "your computer");
      }
    }
    return { silentComputers: silent, lookingUp: familiesBeingLookedUp(providers) };
  }, [hidden, labels, primaryConfig, primaryId, runtimeById]);
}

/** How long the list has been waiting, in the steps the rows care about. */
function useWaitedMs(waiting: boolean): number {
  // A screen opened in the middle of a wait joins it, it isn't grey again.
  const [waitedMs, setWaitedMs] = useState(() =>
    waitingSince === null ? 0 : performance.now() - waitingSince,
  );
  useEffect(() => {
    if (!waiting) {
      waitingSince = null;
      setWaitedMs(0);
      return;
    }
    waitingSince ??= performance.now();
    const passed = performance.now() - waitingSince;
    const timers = [AI_ROW_GREY_MS, AI_ROW_COMPUTER_MS].map((step) =>
      window.setTimeout(() => setWaitedMs(step), Math.max(0, step - passed)),
    );
    return () => timers.forEach((timer) => window.clearTimeout(timer));
  }, [waiting]);
  return waitedMs;
}

/** A plan's own model list: asked again soon while empty, else now and then for new models. */
const MODELS_EMPTY_REFETCH_MS = 20_000;
const MODELS_REFETCH_MS = 5 * 60_000;

/**
 * "Your AI": saved plans, plans found on computers, API keys. Each family's
 * row settles by itself (`waits`); a family still grey has no plans here.
 */
export function useYourAi(nowMs: number = Date.now()): YourAi & {
  /** Too early to pick models from the list. */
  readonly isLoading: boolean;
  readonly waits: AiRowWaits;
  /** Who is still silent, in words (`Still checking Mac mini`). */
  readonly checkingText: string;
  readonly isError: boolean;
  readonly refetch: () => void;
  readonly isRefetching: boolean;
} {
  const account = useAISources();
  const { sources, isError, refetch, isRefetching } = account;
  // Only the first answer is waited for: offline or refused, the list on the
  // computers is what there is.
  const accountSilent =
    account.isPending && account.fetchStatus !== "paused" && account.errorUpdateCount === 0;
  const { silentComputers, lookingUp } = useSilentComputers();
  const waitedMs = useWaitedMs(aiRowsWaiting({ accountSilent, silentComputers, lookingUp }));
  const computers = useConnectedComputers();
  const signIns = useComputerSignIns();
  const numbers = usePlanNumbers(nowMs);
  const modelSourceIds = useMemo(
    () => sources.filter((source) => source.kind !== "api_key").map((source) => source.id),
    [sources],
  );
  const modelQueries = useQueries({
    queries: modelSourceIds.map((sourceId) => ({
      queryKey: ["uno2", "ai-source-models", sourceId] as const,
      queryFn: () => getSharedAISourcesClient().getSourceModels(sourceId),
      staleTime: MODELS_REFETCH_MS,
      refetchInterval: (query: {
        readonly state: { readonly data?: { readonly models: readonly unknown[] } | undefined };
      }) =>
        (query.state.data?.models.length ?? 0) > 0 ? MODELS_REFETCH_MS : MODELS_EMPTY_REFETCH_MS,
      retry: false,
    })),
  });
  const modelsKey = modelQueries
    .map((query) => `${query.dataUpdatedAt}:${query.data?.models.length ?? 0}`)
    .join("|");
  const modelsBySourceId = useMemo(() => {
    const map: Record<string, readonly AISourceModel[]> = {};
    modelSourceIds.forEach((sourceId, index) => {
      const models = modelQueries[index]?.data?.models;
      if (models && models.length > 0) {
        map[sourceId] = models;
      }
    });
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [modelSourceIds, modelsKey]);
  const tick = Math.floor(nowMs / 15_000);
  const yourAi = useMemo(
    () =>
      buildYourAi({
        sources,
        computers,
        signIns,
        numbers,
        modelsBySourceId,
        nowMs: tick * 15_000,
      }),
    [sources, computers, signIns, numbers, modelsBySourceId, tick],
  );
  const waits = useMemo(
    () =>
      aiRowWaits({
        plans: yourAi.plans,
        accountSilent,
        silentComputers,
        lookingUp,
        waitedMs,
        settled: settledRows,
      }),
    [accountSilent, lookingUp, silentComputers, waitedMs, yourAi.plans],
  );
  useEffect(() => {
    for (const family of AI_FAMILIES) if (!waits[family]) settledRows.add(family);
  }, [waits]);
  // A grey row has no plan yet: the one on the person's own computer alone
  // would show first and then turn into the account's.
  const plans = useMemo(
    () => yourAi.plans.filter((plan) => waits[plan.family] !== "loading"),
    [waits, yourAi.plans],
  );
  return {
    plans,
    keys: yourAi.keys,
    // With a plan bots can use at hand, a slow computer holds nothing.
    isLoading:
      accountSilent ||
      (Object.values(waits).includes("loading") && !plans.some((plan) => plan.state !== "local")),
    waits,
    checkingText: stillCheckingText({ accountSilent, silentComputers }),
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
    const raw = ownStorage()?.getItem(ACCOUNT_AI_PREFS_KEY);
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
      ownStorage()?.setItem(ACCOUNT_AI_PREFS_KEY, JSON.stringify(next));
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
 * A bot's three rows, each on Default (the account's, from Settings → AI) or
 * its own (`botDefaultRoles`). Reading never writes: a pick or "Default" in a
 * row's menu is saved on the bot at once — by the person's hand only.
 */
export function useBotAiSetup(bot: BotProfile | null) {
  const account = useAccountAiSetup();
  const { updateBot } = useBotMutations();
  const rules = bot?.routing_rules;
  const defaults = useMemo(() => botDefaultRoles(rules), [rules]);
  const setup: AiSetup = useMemo(() => {
    if (!bot) return account.setup;
    const own = setupFromBotRules(rules, account.plans, account.setup);
    const slot = (role: AiRole) => (defaults.includes(role) ? account.setup[role] : own[role]);
    return { chat: slot("chat"), quick: slot("quick"), work: slot("work"), hard: slot("hard") };
  }, [account.plans, account.setup, bot, defaults, rules]);
  const write = async (role: AiRole, pick: AiPick | null) => {
    if (!bot) return;
    const slot = pick ? withPick(setup, role, pick, account.plans)[role] : null;
    await updateBot.mutateAsync({
      botId: bot.id,
      patch: {
        routing_rules: botRulesWithRow(rules, role, slot, account.setup, account.plans),
      },
    });
  };
  return {
    account,
    setup,
    /**
     * What a row's "Default" runs on: the account's model and plan; for
     * talking, the plan (in chat) or Uno AI (quick bar) — the service picks the model.
     */
    defaultLine: (role: AiRole) =>
      role === "chat"
        ? account.setup.chat.sourceLabel
        : role === "quick"
          ? "Uno AI"
          : slotLine(account.setup[role]),
    /** The row follows the account (its menu's "Default" is ticked). */
    isDefault: (role: AiRole) => bot !== null && defaults.includes(role),
    pending: updateBot.isPending,
    pick: (role: AiRole, pick: AiPick) => write(role, pick),
    resetToDefault: (role: AiRole) => write(role, null),
  };
}

/**
 * Bots' Default rows take a change the person makes in Settings → AI: the
 * returned function writes the new rows to each bot that has any. Called only
 * from a person's change there — never on opening a screen, so a bot's model
 * never moves because someone looked. Rows a bot has of its own are never
 * touched.
 */
export function useFollowingBotsWriter(
  bots: readonly BotProfile[],
): (setup: AiSetup, plans: readonly YourAiPlan[]) => void {
  const { updateBot } = useBotMutations();
  const { mutateAsync } = updateBot;
  return useCallback(
    (setup, plans) => {
      for (const bot of bots) {
        const next = botRulesOnAccount(bot.routing_rules, setup, plans);
        if (!next || sameRoleRules(bot.routing_rules, next)) continue;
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
