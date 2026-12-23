/**
 * Orchestrates the Work 2.0 onboarding: three background reads start on the
 * first click (agent setup on this computer, Work chats on every computer,
 * the account), the interview runs on top of them, and one additive apply
 * runs while the person learns the keys.
 *
 * @module components/onboarding/magic/useMagicOnboarding
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import type { BotProfile, ConnectedComputer } from "../../../uno2/types";
import { getSharedFluidBotsClient } from "../../../uno2/fluidBotsClient";
import type { FluidBotsClient } from "../../../uno2/fluidBotsApi";
import {
  applyHandoverPlan,
  buildInitialHandoverSelections,
  formatHandoverApplyError,
  type HandoverApplyDeps,
  type HandoverSelections,
} from "../../../uno2/onboarding/handoverApply";
import {
  collectHandoverInventories,
  requestHandoverPlan,
} from "../../../uno2/onboarding/handoverInventoryClient";
import type {
  HandoverDeal,
  HandoverExistingBotRef,
  HandoverInventoryResponse,
  HandoverOfflineComputer,
  HandoverPlan,
} from "../../../uno2/onboarding/handoverTypes";
import {
  activeDealIds,
  applyMagicImport,
  buildImportRows,
  fallbackFacts,
  type ImportRowId,
  languageName,
  localUndoStorage,
  uniqueMcpServers,
  uniqueSkills,
  welcomeMessage,
  workingStyleFrom,
} from "../../../uno2/onboarding/magic/importPlan";
import {
  type AiFamily,
  foundProjectsFrom,
  type InterviewAnswers,
  type InterviewFindings,
  type InterviewQuestion,
  type InterviewQuestionId,
  interviewProgress,
  type NextQuestion,
  nextQuestion,
  projectKey,
  skipsPermissionPrompts,
  buildQuestion,
  INTERVIEW_ORDER,
} from "../../../uno2/onboarding/magic/interview";
import {
  fetchOnboardingProfile,
  fetchSetupScan,
} from "../../../uno2/onboarding/magic/setupScanClient";
import type { SetupComputers } from "../../../uno2/onboarding/newBotComputers";
import type {
  OnboardingProfileV1,
  SetupScanV1,
} from "../../../uno2/onboarding/magic/setupScanTypes";
import { buildHandoverTargetsFromComputers } from "../v2/useHandoverFlow";

/** How long a question may wait for what it's built from. */
export const MATERIAL_GRACE_MS = 2_500;

const PLAN_TIMEOUT_MS = 60_000;

export type MagicStep = "hello" | "interview" | "pick" | "summary" | "key_summon" | "key_bots";

export interface FeedItem {
  readonly id: string;
  readonly label: string;
}

export interface AppliedBots {
  readonly mainBotId: string;
  /** In ⌃1…⌃9 order. */
  readonly bots: readonly { readonly id: string; readonly name: string }[];
}

export interface UseMagicOnboardingOptions {
  readonly computers: readonly ConnectedComputer[];
  readonly existingBots: readonly BotProfile[];
  /** False when loading the bots failed: the list above may be missing some. */
  readonly existingBotsKnown?: boolean | undefined;
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly connectedFamilies: ReadonlySet<AiFamily>;
  readonly connectedAiSources: readonly string[];
  readonly connectedProviders: ReadonlySet<string>;
  readonly personName: string | null;
  readonly includeCliHistory: boolean;
  readonly showSummonLesson: boolean;
  /** What new bots may use, as the summary shows it now. */
  readonly newBotComputers?: SetupComputers | undefined;
  readonly applyDeps?: HandoverApplyDeps | undefined;
  readonly botsClient?: FluidBotsClient | undefined;
  /** Test seams: default to the real network calls. */
  readonly io?: Partial<MagicOnboardingIo> | undefined;
  readonly onFinished?: (() => void) | undefined;
}

export interface MagicOnboardingIo {
  readonly fetchSetupScan: typeof fetchSetupScan;
  readonly fetchOnboardingProfile: typeof fetchOnboardingProfile;
  readonly collectHandoverInventories: typeof collectHandoverInventories;
  readonly requestHandoverPlan: typeof requestHandoverPlan;
  readonly applyHandoverPlan: typeof applyHandoverPlan;
}

const DEFAULT_IO: MagicOnboardingIo = {
  fetchSetupScan,
  fetchOnboardingProfile,
  collectHandoverInventories,
  requestHandoverPlan,
  applyHandoverPlan,
};

/** A plan with only the main bot, when the plan service can't be reached. */
export function minimalHandoverPlan(existingBots: readonly BotProfile[]): HandoverPlan {
  const main = existingBots[0];
  return {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    fallback_used: true,
    summary: {
      total_deals: 0,
      to_handover: 0,
      to_ignore: 0,
      waiting_human: 0,
      active: 0,
      projects_count: 0,
      offline_computers: [],
      skipped_history_count: 0,
    },
    projects: [],
    deals: [],
    bots: [
      {
        bot_key: "main",
        ...(main ? { existing_bot_id: main.id } : {}),
        is_existing: Boolean(main),
        is_main: true,
        name: main?.name ?? "Uno",
        role_summary: "Your main bot",
        projects: [],
        workspace_paths: {},
        allowed_computers: [],
        default_hand: "ephemeral",
        deal_ids: [],
        active_count: 0,
        waiting_count: 0,
        recent_memory_count: 0,
        top_highlights: [],
        inherit_assistant_memory: true,
      },
    ],
  };
}

/** Selections from the interview: no free-form mode picking, the bot decides. */
export function selectionsFromAnswers(
  plan: HandoverPlan,
  answers: InterviewAnswers,
  excluded: ReadonlySet<string>,
  enabled: ReadonlySet<ImportRowId>,
): HandoverSelections {
  const base = buildInitialHandoverSelections(plan);
  const active = new Set(enabled.has("work") ? activeDealIds(plan, answers, excluded) : []);
  const deals: HandoverSelections["deals"] = Object.fromEntries(
    plan.deals.map((d) => {
      const cur = base.deals[d.deal_id]!;
      return [
        d.deal_id,
        active.has(d.deal_id) ? cur : { ...cur, included: false, mode: "ignore" as const },
      ];
    }),
  );
  return {
    ...base,
    deals,
    importAssistantMemory: enabled.has("memory"),
    migrateAutomations: enabled.has("routines"),
  };
}

function focusFromAnswers(
  answers: InterviewAnswers,
  projects: readonly { id: string; name: string }[] | null,
): string | undefined {
  const a = answers.focus;
  if (!a) return undefined;
  if (a.optionId === "other") return a.text?.trim() || undefined;
  const key = a.optionId.replace(/^project:/, "");
  return projects?.find((p) => p.id === key)?.name;
}

function focusBotKey(plan: HandoverPlan, focusName: string | undefined): string | undefined {
  if (!focusName) return undefined;
  const ids = new Set(
    plan.projects.filter((p) => projectKey(p.name) === projectKey(focusName)).map((p) => p.canonical_id),
  );
  if (ids.size === 0) return undefined;
  return plan.bots.find((b) => !b.is_main && b.projects.some((id) => ids.has(id)))?.bot_key;
}

function firstThingFor(plan: HandoverPlan, active: ReadonlySet<string>, focus?: string): HandoverDeal | undefined {
  const deals = plan.deals.filter((d) => active.has(d.deal_id));
  return (
    deals.find((d) => d.state === "waiting_human") ??
    (focus ? deals.find((d) => d.project_name && projectKey(d.project_name) === projectKey(focus)) : undefined) ??
    deals.find((d) => d.state === "active") ??
    deals[0]
  );
}

function shortTitle(deal: HandoverDeal): string {
  const t = (deal.title || deal.goal).trim().replace(/\s+/g, " ");
  return t.length > 60 ? `${t.slice(0, 57)}…` : t;
}

export function useMagicOnboarding(options: UseMagicOnboardingOptions) {
  const io = useMemo(() => ({ ...DEFAULT_IO, ...options.io }), [options.io]);
  const [step, setStep] = useState<MagicStep>("hello");
  const [started, setStarted] = useState(false);

  const [scan, setScan] = useState<SetupScanV1 | null | undefined>(undefined);
  const [profile, setProfile] = useState<OnboardingProfileV1 | null | undefined>(undefined);
  const [inventories, setInventories] = useState<readonly HandoverInventoryResponse[] | null>(null);
  const [offline, setOffline] = useState<readonly HandoverOfflineComputer[]>([]);
  const [plan, setPlan] = useState<HandoverPlan | null>(null);
  const [liveCounts, setLiveCounts] = useState<{ threads: number; projects: number } | null>(null);

  const [answers, setAnswers] = useState<InterviewAnswers>({});
  const [excludedDeals, setExcludedDeals] = useState<ReadonlySet<string>>(new Set());
  const [disabledRows, setDisabledRows] = useState<ReadonlySet<ImportRowId>>(new Set());

  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [applied, setApplied] = useState<AppliedBots | null>(null);

  const abortRef = useRef<AbortController | null>(null);
  // Questions wait for their material at most this long, then Uno decides without it.
  const [graceOver, setGraceOver] = useState(false);
  useEffect(() => {
    if (!started) return;
    const t = setTimeout(() => setGraceOver(true), MATERIAL_GRACE_MS);
    return () => clearTimeout(t);
  }, [started]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const existingBotRefs = useMemo<readonly HandoverExistingBotRef[]>(
    () =>
      options.existingBots.map((bot, index) => ({
        id: bot.id,
        name: bot.name,
        is_main: index === 0,
        projects: bot.projects,
        allowed_computers: bot.allowed_computers,
      })),
    [options.existingBots],
  );

  // ── Background reads ───────────────────────────────────────────────────────
  // Bots that existed before onboarding started — never treated as ours.
  // null: unknown (the bot service didn't answer), so only bots apply reports as new are ours.
  const initialBotIds = useRef<ReadonlySet<string> | null>(new Set());
  const start = useCallback(() => {
    if (started) return;
    const known = options.existingBotsKnown !== false;
    initialBotIds.current = known ? new Set(options.existingBots.map((b) => b.id)) : null;
    // Ask once more: the list the screen loaded can be stale or missing.
    void (options.botsClient ?? getSharedFluidBotsClient())
      .listBots()
      .then((bots) => {
        initialBotIds.current = new Set([...(initialBotIds.current ?? []), ...bots.map((b) => b.id)]);
      })
      .catch(() => undefined);
    setStarted(true);
    setStep("interview");
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const { signal } = controller;

    const scanPromise: Promise<SetupScanV1 | null> = io
      .fetchSetupScan({
        ...(options.primaryEnvironmentId ? { environmentId: options.primaryEnvironmentId } : {}),
        signal,
      })
      .catch(() => null);
    void scanPromise.then(async (s) => {
      if (signal.aborted) return;
      setScan(s);
      if (!s || (s.rules.length === 0 && s.memory.length === 0 && s.sample_messages.length === 0)) {
        setProfile(null);
        return;
      }
      const p = await io
        .fetchOnboardingProfile(
          {
            rules: s.rules.map((r) => ({ source: r.source, scope: r.scope, project: r.project, excerpt: r.excerpt })),
            // Global memory first: the service keeps only the first dozen stores.
            memory: s.memory
              .toSorted((a, b) => Number(a.scope !== "global") - Number(b.scope !== "global"))
              .map((m) => ({ source: m.source, scope: m.scope, project: m.project, excerpt: m.excerpt })),
            skills: uniqueSkills(s).map((k) => ({ name: k.name, description: k.description })),
            sample_messages: s.sample_messages,
            ...(s.language_hint ? { lang_hint: s.language_hint.code } : {}),
          },
          signal,
        )
        .catch(() => null);
      if (!signal.aborted) setProfile(p);
    });

    const targets = buildHandoverTargetsFromComputers(options.computers);
    void (async () => {
      try {
        const collected = await io.collectHandoverInventories({
          targets,
          includeUnoChats: true,
          includeCliHistory: options.includeCliHistory,
          signal,
          onProgress: (p) => {
            if (!signal.aborted) setLiveCounts({ threads: p.foundThreads, projects: p.foundProjects });
          },
        });
        if (signal.aborted) return;
        setInventories(collected.inventories);
        setOffline(collected.offline_computers);
        const s = await Promise.race([
          scanPromise,
          new Promise<null>((resolve) => setTimeout(() => resolve(null), 4_000)),
        ]);
        const lang = s?.language_hint && s.language_hint.confidence >= 0.5 ? s.language_hint.code : undefined;
        const generated = await io.requestHandoverPlan({
          inventories: collected.inventories,
          offline_computers: collected.offline_computers,
          existing_bots: existingBotRefs,
          connected_ai_sources: options.connectedAiSources,
          include_cli_sessions: options.includeCliHistory,
          ...(lang ? { lang } : {}),
          // Past this, a plan with just the main bot beats a stuck summary screen.
          timeoutMs: PLAN_TIMEOUT_MS,
          signal,
        });
        if (!signal.aborted) setPlan(generated);
      } catch {
        if (signal.aborted) return;
        setInventories((prev) => prev ?? []);
        setPlan(minimalHandoverPlan(options.existingBots));
      }
    })();
  }, [
    existingBotRefs,
    io,
    options.botsClient,
    options.computers,
    options.connectedAiSources,
    options.existingBots,
    options.existingBotsKnown,
    options.includeCliHistory,
    options.primaryEnvironmentId,
    started,
  ]);

  // ── Findings & interview ───────────────────────────────────────────────────
  const projects = useMemo(
    () => foundProjectsFrom({ plan, inventories }),
    [inventories, plan],
  );

  const findings = useMemo<InterviewFindings>(() => {
    const active = plan ? activeDealIds(plan, {}, new Set()) : null;
    const activeSet = new Set(active ?? []);
    return {
      projects,
      signedInAgents: scan === undefined ? null : (scan?.agents.filter((a) => a.signed_in).map((a) => a.id) ?? []),
      connectedFamilies: options.connectedFamilies,
      telegramLinked:
        inventories !== null
          ? inventories.some((i) => i.assistant.telegram_connected === true)
          : graceOver
            ? false
            : null,
      skipsPermissionPrompts: scan !== undefined || graceOver ? skipsPermissionPrompts(scan ?? null) : null,
      inProgress: plan
        ? {
            total: activeSet.size,
            waiting: plan.deals.filter((d) => activeSet.has(d.deal_id) && d.state === "waiting_human").length,
          }
        : null,
    };
  }, [graceOver, inventories, options.connectedFamilies, plan, projects, scan]);

  // A shown question stays put until answered: data landing in the background
  // never swaps or reorders it under the person's cursor.
  const computedNext = useMemo(() => nextQuestion(findings, answers), [answers, findings]);
  const [frozen, setFrozen] = useState<InterviewQuestion | null>(null);
  useEffect(() => {
    if (frozen && !answers[frozen.id]) return;
    setFrozen(computedNext.kind === "ask" ? computedNext.question : null);
  }, [answers, computedNext, frozen]);
  const next: NextQuestion =
    frozen && !answers[frozen.id] ? { kind: "ask", question: frozen } : computedNext;
  const progress = useMemo(() => interviewProgress(findings, answers), [answers, findings]);

  // Interview finished → summary (or the deal picker first).
  useEffect(() => {
    if (step === "interview" && next.kind === "done") setStep("summary");
  }, [next.kind, step]);

  const answer = useCallback((id: InterviewQuestionId, optionId: string, text?: string) => {
    setAnswers((prev) => ({ ...prev, [id]: { optionId, ...(text ? { text } : {}) } }));
    if (id === "handover" && optionId === "pick") setStep("pick");
  }, []);

  /** "Skip questions": the recommended answer for everything still open. */
  const skipQuestions = useCallback(() => {
    setAnswers((prev) => {
      const out: InterviewAnswers = { ...prev };
      for (const id of INTERVIEW_ORDER) {
        if (out[id]) continue;
        const q = buildQuestion(id, findings);
        if (!q || q === "pending") continue;
        const rec = q.options.find((o) => o.recommended) ?? q.options[0];
        if (rec && rec.kind !== "text") out[id] = { optionId: rec.id.startsWith("plan:") ? "uno" : rec.id };
      }
      return out;
    });
    setStep("summary");
  }, [findings]);

  const toggleDeal = useCallback((dealId: string, included: boolean) => {
    setExcludedDeals((prev) => {
      const nextSet = new Set(prev);
      if (included) nextSet.delete(dealId);
      else nextSet.add(dealId);
      return nextSet;
    });
  }, []);

  const finishPicking = useCallback(() => setStep("interview"), []);

  // ── Summary ────────────────────────────────────────────────────────────────
  const rows = useMemo(
    () =>
      buildImportRows({
        scan,
        inventories,
        plan,
        connectedProviders: options.connectedProviders,
        answers,
        excludedDealIds: excludedDeals,
      }),
    [answers, excludedDeals, inventories, options.connectedProviders, plan, scan],
  );

  const enabledRows = useMemo(() => {
    const set = new Set<ImportRowId>(["rules", "skills", "connections", "memory", "routines", "work"]);
    for (const id of disabledRows) set.delete(id);
    return set as ReadonlySet<ImportRowId>;
  }, [disabledRows]);

  const toggleRow = useCallback((id: ImportRowId, on: boolean) => {
    setDisabledRows((prev) => {
      const nextSet = new Set(prev);
      if (on) nextSet.delete(id);
      else nextSet.add(id);
      return nextSet;
    });
  }, []);

  const keepNothing = useCallback(() => {
    setDisabledRows(new Set(rows.map((r) => r.id)));
  }, [rows]);

  const facts = useMemo(() => {
    if (!enabledRows.has("rules")) return [];
    if (profile && profile.facts.length > 0) return profile.facts.slice(0, 3);
    if (profile === undefined && scan === undefined) return [];
    return fallbackFacts(scan ?? null);
  }, [enabledRows, profile, scan]);

  const language = profile?.language ?? scan?.language_hint?.code ?? "en";
  const summaryReady = plan !== null && scan !== undefined && profile !== undefined;

  // ── Apply ──────────────────────────────────────────────────────────────────
  const applyingRef = useRef(false);
  // What the summary showed when the person agreed; a retry later must not pick up more.
  const agreedComputers = useRef<SetupComputers | undefined>(undefined);
  const runApply = useCallback(async () => {
    if (!plan || applyingRef.current) return;
    applyingRef.current = true;
    setApplying(true);
    setApplyError(null);
    try {
      const selections = selectionsFromAnswers(plan, answers, excludedDeals, enabledRows);
      const envByComputerId = new Map<string, EnvironmentId>();
      const envByBoxId = new Map<number, EnvironmentId>();
      for (const c of options.computers) {
        if (!c.environmentId) continue;
        const envId = c.environmentId as EnvironmentId;
        envByComputerId.set(c.id, envId);
        if (typeof c.boxId === "number") {
          envByBoxId.set(c.boxId, envId);
          envByComputerId.set(`computer:${c.boxId}`, envId);
        }
      }
      const result = await io.applyHandoverPlan({
        plan,
        selections,
        ...(inventories ? { inventories } : {}),
        computers: agreedComputers.current,
        deps: {
          resolveEnvironmentId: (deal) => {
            if (deal.environment_id) return deal.environment_id as EnvironmentId;
            if (deal.box_id !== undefined && envByBoxId.has(deal.box_id)) return envByBoxId.get(deal.box_id) ?? null;
            if (deal.computer_id && envByComputerId.has(deal.computer_id)) {
              return envByComputerId.get(deal.computer_id) ?? null;
            }
            return null;
          },
          ...(options.botsClient ? { botsClient: options.botsClient } : {}),
          ...options.applyDeps,
        },
      });

      const focusName = focusFromAnswers(answers, projects);
      const fKey = focusBotKey(plan, focusName);
      const focusBotId = fKey ? result.botIdByKey[fKey] : undefined;
      const client = options.botsClient ?? getSharedFluidBotsClient();
      const style = workingStyleFrom(answers, focusName, languageName(language));
      const importResult = await applyMagicImport({
        client,
        undo: localUndoStorage(),
        mainBotId: result.mainBotId,
        // A retry finds its own bots from the first try as "existing": they are still ours.
        createdBotIds: [
          ...result.createdBotIds,
          ...(initialBotIds.current
            ? result.existingBotIds.filter((id) => !initialBotIds.current?.has(id))
            : []),
        ],
        ...(focusBotId ? { focusBotId } : {}),
        enabled: enabledRows,
        scan: scan ?? null,
        profile: profile ?? null,
        style,
      });

      // First message: what was taken, the week's focus, who waits, first thing.
      const active = new Set(selectionsActiveIds(selections));
      const first = firstThingFor(plan, active, focusName);
      const waiting = plan.deals
        .filter((d) => active.has(d.deal_id) && d.state === "waiting_human")
        .map(shortTitle);
      const welcome = welcomeMessage({
        language,
        personName: options.personName ?? undefined,
        handedOver: active.size,
        waiting,
        ...(focusName ? { focusProject: focusName } : {}),
        ...(first ? { firstThing: shortTitle(first) } : {}),
        knowsRules: importResult.rulesReachBots,
      });
      await postWelcome(client, result.mainBotId, welcome);

      // ⌃1…⌃9 order: main, the week's project, then the rest of the plan.
      const ordered: { id: string; name: string }[] = [];
      const push = (id: string | undefined, name: string) => {
        if (id && !ordered.some((b) => b.id === id)) ordered.push({ id, name });
      };
      const nameOf = (key: string) => plan.bots.find((b) => b.bot_key === key)?.name ?? "Bot";
      const mainKey = plan.bots.find((b) => b.is_main)?.bot_key ?? "main";
      push(result.mainBotId, nameOf(mainKey));
      if (fKey) push(result.botIdByKey[fKey], nameOf(fKey));
      for (const b of plan.bots) push(result.botIdByKey[b.bot_key], b.name);
      setApplied({ mainBotId: result.mainBotId, bots: ordered.slice(0, 9) });
    } catch (error) {
      setApplyError(formatHandoverApplyError(error));
    } finally {
      applyingRef.current = false;
      setApplying(false);
    }
  }, [
    answers,
    enabledRows,
    excludedDeals,
    inventories,
    io,
    language,
    options.applyDeps,
    options.botsClient,
    options.computers,
    options.personName,
    plan,
    profile,
    projects,
    scan,
  ]);

  const { newBotComputers } = options;
  const confirm = useCallback(() => {
    agreedComputers.current = newBotComputers;
    setStep(options.showSummonLesson ? "key_summon" : "key_bots");
    void runApply();
  }, [newBotComputers, options.showSummonLesson, runApply]);

  const summonLearned = useCallback(() => setStep("key_bots"), []);

  // Feed: what's been found so far, in the order it arrived.
  const feed = useMemo<readonly FeedItem[]>(() => {
    const items: FeedItem[] = [];
    const projectCount = projects?.length ?? liveCounts?.projects ?? 0;
    if (projectCount > 0) items.push({ id: "projects", label: projectCount === 1 ? "1 project" : `${projectCount} projects` });
    if (scan) {
      for (const a of scan.agents) {
        if (a.sessions_30d > 0) {
          const name = { claude: "Claude Code", codex: "Codex", gemini: "Gemini", antigravity: "Antigravity" }[a.id];
          items.push({ id: `agent:${a.id}`, label: `${name} · ${a.sessions_30d} sessions` });
        }
      }
      const ruleNames = [...new Set(scan.rules.filter((r) => r.scope === "global").map((r) => r.path.split("/").pop() ?? ""))];
      for (const n of ruleNames.slice(0, 2)) if (n) items.push({ id: `rule:${n}`, label: n });
      const skills = uniqueSkills(scan).length;
      if (skills > 0) items.push({ id: "skills", label: skills === 1 ? "1 skill" : `${skills} skills` });
      const servers = uniqueMcpServers(scan).length;
      if (servers > 0) items.push({ id: "mcp", label: servers === 1 ? "1 connection" : `${servers} connections` });
    }
    const chats = liveCounts?.threads ?? 0;
    if (!plan && chats > 0) items.push({ id: "chats", label: chats === 1 ? "1 chat" : `${chats} chats` });
    if (inventories?.some((i) => i.assistant.present)) items.push({ id: "assistant", label: "Assistant memory" });
    const routines = inventories?.reduce((n, i) => n + i.automations.length, 0) ?? 0;
    if (routines > 0) items.push({ id: "routines", label: routines === 1 ? "1 routine" : `${routines} routines` });
    if (plan) {
      const n = activeDealIds(plan, {}, new Set()).length;
      if (n > 0) items.push({ id: "progress", label: `${n} in progress` });
      items.push({ id: "bots", label: plan.bots.length === 1 ? "1 bot" : `${plan.bots.length} bots` });
    }
    return items;
  }, [inventories, liveCounts, plan, projects, scan]);

  const pickList = useMemo(() => {
    if (!plan) return [];
    return plan.deals
      .filter((d) => !d.agents_closed && d.recommended_mode !== "ignore")
      .map((d) => ({
        id: d.deal_id,
        title: shortTitle(d),
        detail: d.waiting_for?.trim() || d.project_name || "",
        included: !excludedDeals.has(d.deal_id),
      }));
  }, [excludedDeals, plan]);

  return {
    step,
    setStep,
    start,
    answeredCount: Object.keys(answers).length,
    feed,
    progress,
    next,
    answers,
    answer,
    skipQuestions,
    pickList,
    toggleDeal,
    finishPicking,
    rows,
    enabledRows,
    toggleRow,
    keepNothing,
    facts,
    summaryReady,
    confirm,
    summonLearned,
    applying,
    applyError,
    retryApply: runApply,
    applied,
    plan,
    offline,
    language,
    onFinished: options.onFinished,
  };
}

function selectionsActiveIds(selections: HandoverSelections): readonly string[] {
  return Object.entries(selections.deals)
    .filter(([, s]) => s.included && s.mode !== "ignore")
    .map(([id]) => id);
}

async function postWelcome(
  client: FluidBotsClient,
  botId: string,
  welcome: ReturnType<typeof welcomeMessage>,
): Promise<void> {
  const id = `onb_magic_${Date.now().toString(36)}`;
  try {
    if (typeof client.requestEndpoint === "function") {
      await client.requestEndpoint(`/v1/bots/${encodeURIComponent(botId)}/messages/record`, {
        method: "POST",
        body: JSON.stringify({
          id,
          sender: "bot",
          surface: "onboarding",
          text: welcome.text,
          cards: [
            {
              kind: "choice",
              id: `${id}_first`,
              question: welcome.question,
              options: [{ label: welcome.start, recommended: true }, { label: welcome.other }],
            },
          ],
        }),
      });
      return;
    }
    await client.recordMessages(botId, [{ sender: "bot", text: `${welcome.text}\n\n${welcome.question}` }]);
  } catch {
    // The bot greets on its own when the person writes; never block the finish.
  }
}
