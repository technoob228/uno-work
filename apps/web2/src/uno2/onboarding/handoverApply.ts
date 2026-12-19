/**
 * Safe, idempotent applier for Uno Work 2.0 Handover ("Приёмка дел").
 *
 * Invariants:
 * 1. Reads existing bots and the versioned account onboarding journal
 *    (`GET/PATCH /v1/workspace/onboarding-journal`) BEFORE any mutation.
 *    A read failure or HTTP 409 `version_conflict` stops immediately with no
 *    side effects.
 * 2. Existing bots (`is_existing: true` or matched by id/name) are NEVER
 *    overwritten (name, instructions, schedules, secrets stay intact).
 * 3. Brand-new bots are created atomically in a single `POST /v1/bots` with a
 *    deterministic `idempotency_key`, explicit `projects` (never `["*"]`),
 *    explicit `allowed_computers` (never `["*"]`), and `allowed_secrets: {}`.
 * 4. Deals with `agents_closed: true` are permanently locked to `"ignore"` —
 *    they NEVER get a task and NEVER receive `thread.handler.set`.
 * 5. `takeover` / `drain_and_close` deals create a `BotTask` with
 *    `attached_thread` via `POST /v1/bots/{botId}/tasks` and send the owner
 *    command `thread.handler.set` (`kind: "bot"`) to the thread's machine.
 * 6. `restart_fresh` deals create a clean `BotTask` with goal, last result and
 *    a read-only `source_ref` to the old chat / CLI session — the old chat is
 *    NEVER modified.
 * 7. `ignore` deals perform zero API/command calls.
 * 8. Main bot receives an additive `POST /v1/bots/{mainBotId}/handover-import`
 *    when Uno assistant memory or automations exist (old automations are only
 *    disabled when requested, never deleted).
 *
 * @module uno2/onboarding/handoverApply
 */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import { type BotThreadHandler, setThreadBotHandler as defaultSetThreadBotHandler } from "../../agentsAccess";
import {
  type FluidBotsClient,
  getSharedFluidBotsClient,
  isOnboardingJournalVersionConflictError,
} from "../fluidBotsClient";
import type {
  BotProfile,
  BotTask,
  CreateBotTaskInput,
  HandoverImportAutomationInput,
  HandoverImportInput,
  HandoverImportResponse,
  OnboardingApplyJournal,
} from "../types";
import type {
  HandoverBotProposal,
  HandoverDeal,
  HandoverDealMode,
  HandoverInventoryResponse,
  HandoverPlan,
} from "./handoverTypes";
import {
  createAccountOnboardingJournalStore,
  createEmptyOnboardingJournal,
  type OnboardingJournalStore,
  proposalKeyForBot,
  upsertBotJournalEntry,
  upsertHandoverDealJournalEntry,
} from "./onboardingJournal";

export interface HandoverBotEditState {
  /** Editable display name for NEW bots (ignored for `is_existing: true` bots). */
  readonly name: string;
}

export interface HandoverDealEditState {
  readonly included: boolean;
  readonly mode: HandoverDealMode;
  readonly botKey: string;
}

export interface HandoverSelections {
  readonly deals: Readonly<Record<string, HandoverDealEditState>>;
  readonly bots: Readonly<Record<string, HandoverBotEditState>>;
  readonly importAssistantMemory: boolean;
  readonly migrateAutomations: boolean;
}

export type HandoverApplyStage =
  | "checking"
  | "bots"
  | "deals"
  | "assistant_import"
  | "complete";

export interface HandoverApplyProgress {
  readonly stage: HandoverApplyStage;
  readonly label: string;
  readonly completed: number;
  readonly total: number;
}

export class HandoverApplyReadError extends Error {
  readonly target: "bots" | "journal";
  constructor(target: "bots" | "journal", message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "HandoverApplyReadError";
    this.target = target;
  }
}

export interface HandoverBotNameConflict {
  readonly botKey: string;
  readonly attemptedName: string;
  readonly reason: "existing_bot" | "duplicate_new_bot";
  readonly message: string;
}

export class HandoverBotNameConflictError extends Error {
  readonly conflicts: readonly HandoverBotNameConflict[];
  constructor(conflicts: readonly HandoverBotNameConflict[]) {
    super(
      conflicts[0]?.message ??
        "Имя нового бота совпадает с уже существующим. Выберите другое имя.",
    );
    this.name = "HandoverBotNameConflictError";
    this.conflicts = conflicts;
  }
}

export interface SetThreadBotHandlerFn {
  (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly handler: BotThreadHandler | null;
    readonly silent?: boolean | undefined;
  }): Promise<boolean>;
}

export interface HandoverApplyDeps {
  readonly botsClient?: FluidBotsClient | undefined;
  readonly journalStore?: OnboardingJournalStore | undefined;
  readonly setThreadBotHandler?: SetThreadBotHandlerFn | undefined;
  /** Optional mapping from `computer_id` / `box_id` to live `EnvironmentId`. */
  readonly resolveEnvironmentId?:
    | ((deal: HandoverDeal) => EnvironmentId | null)
    | undefined;
  /** Optional additive deactivation of migrated legacy 1.x automations (never deletes). */
  readonly disableLegacyAutomation?:
    | ((input: {
        readonly automationId: string;
        readonly environmentId?: EnvironmentId | undefined;
        readonly title?: string | undefined;
        readonly computerName?: string | undefined;
      }) => Promise<void>)
    | undefined;
  readonly completeOnboardingSettings?: (() => Promise<void>) | undefined;
}

export interface ApplyHandoverPlanInput {
  readonly plan: HandoverPlan;
  readonly selections: HandoverSelections;
  readonly inventories?: readonly HandoverInventoryResponse[] | undefined;
  readonly onProgress?: ((progress: HandoverApplyProgress) => void) | undefined;
  readonly deps?: HandoverApplyDeps | undefined;
}

export interface ApplyHandoverPlanResult {
  readonly completed: boolean;
  readonly mainBotId: string;
  readonly createdBotIds: readonly string[];
  readonly existingBotIds: readonly string[];
  readonly botIdByKey: Readonly<Record<string, string>>;
  readonly handedOverDealsCount: number;
  readonly restartedDealsCount: number;
  readonly ignoredDealsCount: number;
  readonly importedAssistantMemory: boolean;
  readonly migratedAutomationsCount: number;
  readonly warnings: readonly string[];
  readonly journal: OnboardingApplyJournal;
}

export function handoverBotIdempotencyKey(proposalKey: string): string {
  return `handover:v1:${proposalKey}`;
}

export function resolveEffectiveDealMode(
  deal: Pick<HandoverDeal, "agents_closed" | "recommended_mode">,
  override?: HandoverDealEditState | undefined,
): HandoverDealMode {
  if (deal.agents_closed) return "ignore";
  if (override && !override.included) return "ignore";
  return override?.mode ?? deal.recommended_mode;
}

export function buildInitialHandoverSelections(plan: HandoverPlan): HandoverSelections {
  const deals: Record<string, HandoverDealEditState> = {};
  for (const deal of plan.deals) {
    if (deal.agents_closed) {
      deals[deal.deal_id] = {
        included: false,
        mode: "ignore",
        botKey: deal.assigned_bot_key,
      };
    } else {
      deals[deal.deal_id] = {
        included: deal.recommended_mode !== "ignore",
        mode: deal.recommended_mode,
        botKey: deal.assigned_bot_key,
      };
    }
  }
  const bots: Record<string, HandoverBotEditState> = {};
  for (const bot of plan.bots) {
    bots[bot.bot_key] = { name: bot.name };
  }
  return {
    deals,
    bots,
    importAssistantMemory: true,
    migrateAutomations: true,
  };
}

function normalizeNameKey(raw: string): string {
  return raw.trim().replace(/\s+/g, " ").toLowerCase();
}

const MAX_SHORT_WISH_CHARS = 240;
const MAX_SUMMARY_CHARS = 400;

function clampText(raw: string, maxChars: number): string {
  const clean = raw.trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1)).trimEnd()}…`;
}

function clampShortWish(raw: string): string {
  return clampText(raw, MAX_SHORT_WISH_CHARS);
}

function clampSummary(raw: string): string {
  return clampText(raw, MAX_SUMMARY_CHARS);
}

function countAssignedDealsByBotKey(
  plan: HandoverPlan,
  selections: HandoverSelections,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const deal of plan.deals) {
    const override = selections.deals[deal.deal_id];
    const mode = resolveEffectiveDealMode(deal, override);
    if (mode === "ignore") continue;
    const targetKey = override?.botKey ?? deal.assigned_bot_key;
    counts.set(targetKey, (counts.get(targetKey) ?? 0) + 1);
  }
  return counts;
}

/**
 * Validates new bot names against existing account bots and against each other
 * BEFORE any `POST /v1/bots` call so renaming a new bot into an existing or
 * duplicate name never fails mid-apply with HTTP 409 `BOT_EXISTS`.
 */
export function findHandoverBotNameConflicts(input: {
  readonly plan: HandoverPlan;
  readonly selections: HandoverSelections;
  readonly existingBots: readonly Pick<BotProfile, "id" | "name">[];
  readonly journal?: OnboardingApplyJournal | null | undefined;
}): Readonly<Record<string, HandoverBotNameConflict>> {
  const { plan, selections, existingBots, journal } = input;
  const conflicts: Record<string, HandoverBotNameConflict> = {};
  const dealCountByBotKey = countAssignedDealsByBotKey(plan, selections);

  const existingBotById = new Map<string, Pick<BotProfile, "id" | "name">>(
    existingBots.map((b) => [b.id, b] as const),
  );
  const existingBotByName = new Map<string, Pick<BotProfile, "id" | "name">>();
  const reservedExistingNames = new Set<string>();
  for (const bot of existingBots) {
    const norm = normalizeNameKey(bot.name);
    if (!norm) continue;
    reservedExistingNames.add(norm);
    if (!existingBotByName.has(norm)) {
      existingBotByName.set(norm, bot);
    }
  }
  for (const bot of plan.bots) {
    if (!bot.is_existing) continue;
    const norm = normalizeNameKey(bot.name);
    if (norm) reservedExistingNames.add(norm);
  }

  const newBotNamesSeen = new Map<string, string>();

  for (const proposed of plan.bots) {
    if (proposed.is_existing) continue;
    if (proposed.existing_bot_id && existingBotById.has(proposed.existing_bot_id)) continue;

    const proposalKey = stableProposalKeyForHandoverBot(proposed);
    const journaledBotId = journal?.bots[proposalKey]?.bot_id;
    if (journaledBotId && existingBotById.has(journaledBotId)) continue;

    const assignedDealsCount = dealCountByBotKey.get(proposed.bot_key) ?? 0;
    if (!proposed.is_main && assignedDealsCount === 0) continue;

    const proposedName = proposed.name.trim();
    const editedRaw = selections.bots[proposed.bot_key]?.name?.trim() ?? "";
    const wasRenamed =
      editedRaw.length > 0 && normalizeNameKey(editedRaw) !== normalizeNameKey(proposedName);

    // Unrenamed proposal whose original name already belongs to a human-created
    // bot is safely reused in Step 1c without calling POST /v1/bots.
    if (!wasRenamed && existingBotByName.has(normalizeNameKey(proposedName))) {
      continue;
    }

    const finalName = editedRaw || proposedName || "Bot";
    const normFinal = normalizeNameKey(finalName);
    if (!normFinal) continue;

    if (reservedExistingNames.has(normFinal)) {
      conflicts[proposed.bot_key] = {
        botKey: proposed.bot_key,
        attemptedName: finalName,
        reason: "existing_bot",
        message: `Бот с именем «${finalName}» уже есть — выберите другое имя.`,
      };
      continue;
    }

    const firstKey = newBotNamesSeen.get(normFinal);
    if (firstKey !== undefined) {
      const msg = `Имя «${finalName}» уже выбрано для другого нового бота.`;
      conflicts[proposed.bot_key] = {
        botKey: proposed.bot_key,
        attemptedName: finalName,
        reason: "duplicate_new_bot",
        message: msg,
      };
      if (!conflicts[firstKey]) {
        conflicts[firstKey] = {
          botKey: firstKey,
          attemptedName: finalName,
          reason: "duplicate_new_bot",
          message: msg,
        };
      }
      continue;
    }

    newBotNamesSeen.set(normFinal, proposed.bot_key);
  }

  return conflicts;
}

function sanitizeProjects(projects: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const entry of projects ?? []) {
    const clean = entry.trim();
    if (!clean || clean === "*" || out.includes(clean)) continue;
    out.push(clean);
  }
  return out;
}

function sanitizeAllowedComputers(raw: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const entry of raw ?? []) {
    const clean = entry.trim();
    if (!clean || clean === "*" || out.includes(clean)) continue;
    out.push(clean);
  }
  return out.length > 0 ? out : ["ephemeral"];
}

function sanitizeDefaultHand(raw: string | undefined): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (!clean || clean === "*") return "ephemeral";
  return clean;
}

function stableProposalKeyForHandoverBot(bot: HandoverBotProposal): string {
  if (bot.is_main) return "main";
  const cleanKey = bot.bot_key.trim().toLowerCase();
  if (cleanKey && cleanKey !== "main") return cleanKey;
  return proposalKeyForBot({
    is_main: false,
    projects: bot.projects,
    name: bot.name,
    role: bot.role_summary,
  });
}

function isHttpUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /\bHTTP (404|405|501)\b/.test(error.message);
}

async function createBotTaskViaClient(
  client: FluidBotsClient,
  botId: string,
  input: CreateBotTaskInput,
): Promise<BotTask> {
  if (typeof client.createTask === "function") {
    return await client.createTask(botId, input);
  }
  if (typeof client.requestEndpoint === "function") {
    const raw = await client.requestEndpoint<BotTask | { readonly task: BotTask }>(
      `/v1/bots/${encodeURIComponent(botId)}/tasks`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return raw && typeof raw === "object" && "task" in raw ? raw.task : raw;
  }
  throw new Error("Bot client does not support creating tasks.");
}

async function importHandoverToBotViaClient(
  client: FluidBotsClient,
  botId: string,
  input: HandoverImportInput,
): Promise<HandoverImportResponse> {
  if (typeof client.handoverImport === "function") {
    return await client.handoverImport(botId, input);
  }
  if (typeof client.requestEndpoint === "function") {
    const raw = await client.requestEndpoint<HandoverImportResponse>(
      `/v1/bots/${encodeURIComponent(botId)}/handover-import`,
      { method: "POST", body: JSON.stringify(input) },
    );
    return raw ?? { ok: true };
  }
  return { ok: false };
}

export function buildRestartFreshGoal(deal: HandoverDeal): string {
  const parts: string[] = [];
  if (deal.goal.trim()) {
    parts.push(`Цель: ${deal.goal.trim()}`);
  }
  if (deal.last_result.trim()) {
    parts.push(`Последний итог: ${deal.last_result.trim()}`);
  }
  if (deal.waiting_for?.trim()) {
    parts.push(`Ожидает решения: ${deal.waiting_for.trim()}`);
  }
  if (deal.source_kind === "cli_session" && deal.cli_provider && deal.cli_session_id) {
    parts.push(
      `Источник (только для справки): локальная сессия ${deal.cli_provider} (${deal.cli_session_id}) на ${deal.computer_name}`,
    );
  } else if (deal.thread_id) {
    parts.push(
      `Источник (только для справки): прежний чат «${deal.title}» (${deal.thread_id}) на ${deal.computer_name}`,
    );
  }
  return parts.join("\n") || deal.title;
}

function findExistingRestartFreshTask(
  tasks: readonly BotTask[],
  deal: HandoverDeal,
  restartGoal: string,
): BotTask | undefined {
  const normalizedGoal = restartGoal.trim();
  const normalizedTitle = normalizeNameKey(deal.title);
  const sourceMarker =
    deal.source_kind === "cli_session" && deal.cli_session_id
      ? `(${deal.cli_session_id})`
      : deal.thread_id
        ? `(${deal.thread_id})`
        : null;

  for (const task of tasks) {
    if (task.status === "cancelled") continue;
    const taskGoal = task.goal?.trim() ?? "";
    if (taskGoal && taskGoal === normalizedGoal) {
      return task;
    }
    if (
      sourceMarker &&
      normalizeNameKey(task.title) === normalizedTitle &&
      (taskGoal.includes(sourceMarker) || (task.wish?.includes(sourceMarker) ?? false))
    ) {
      return task;
    }
  }
  return undefined;
}

function collectAssistantImportPayload(
  inventories: readonly HandoverInventoryResponse[] | undefined,
  mainBot: HandoverBotProposal,
  selections: HandoverSelections,
): {
  readonly payload: HandoverImportInput | null;
  readonly automationsToDisable: readonly {
    readonly automationId: string;
    readonly environmentId?: EnvironmentId | undefined;
  }[];
} {
  if (!inventories || inventories.length === 0) {
    return { payload: null, automationsToDisable: [] };
  }

  const notesParts: string[] = [];
  const instructionsParts: string[] = [];
  const facts: string[] = [];
  const linkedProjects: string[] = [];
  const automations: HandoverImportAutomationInput[] = [];
  const automationsToDisable: Array<{
    readonly automationId: string;
    readonly environmentId?: EnvironmentId | undefined;
    readonly title: string;
    readonly computerName: string;
  }> = [];

  const allowMemory =
    selections.importAssistantMemory && mainBot.inherit_assistant_memory !== false;
  const allowAutomations = selections.migrateAutomations;
  const allowedAutomationIds =
    mainBot.migrate_automation_ids && mainBot.migrate_automation_ids.length > 0
      ? new Set(mainBot.migrate_automation_ids)
      : null;

  let computerId: string | undefined;

  for (const inv of inventories) {
    if (!computerId && inv.computer.computer_id) {
      computerId = inv.computer.computer_id;
    }

    if (allowMemory && inv.assistant?.present) {
      if (inv.assistant.notes_excerpt?.trim()) {
        notesParts.push(inv.assistant.notes_excerpt.trim());
      }
      if (inv.assistant.instructions_excerpt?.trim()) {
        instructionsParts.push(inv.assistant.instructions_excerpt.trim());
      }
      for (const fact of inv.assistant.facts ?? []) {
        const clean = fact.trim();
        if (clean && !facts.includes(clean)) facts.push(clean);
      }
      for (const proj of inv.assistant.linked_projects ?? []) {
        const clean = proj.trim();
        if (clean && clean !== "*" && !linkedProjects.includes(clean)) {
          linkedProjects.push(clean);
        }
      }
    }

    if (allowAutomations) {
      for (const auto of inv.automations ?? []) {
        if (!auto.enabled) continue;
        if (allowedAutomationIds && !allowedAutomationIds.has(auto.id)) continue;
        if (automations.some((a) => a.id === auto.id)) continue;
        automations.push({
          id: auto.id,
          title: auto.title,
          ...(auto.schedule ? { schedule: auto.schedule } : {}),
          ...(auto.prompt_excerpt ? { prompt_excerpt: auto.prompt_excerpt } : {}),
          ...(auto.project_id ? { project: auto.project_id } : {}),
        });
        automationsToDisable.push({
          automationId: auto.id,
          title: auto.title,
          computerName: inv.computer.name,
          ...(inv.computer.environment_id
            ? { environmentId: inv.computer.environment_id as EnvironmentId }
            : {}),
        });
      }
    }
  }

  const hasContent =
    notesParts.length > 0 ||
    instructionsParts.length > 0 ||
    facts.length > 0 ||
    automations.length > 0;

  if (!hasContent) {
    return { payload: null, automationsToDisable: [] };
  }

  return {
    payload: {
      ...(notesParts.length > 0 ? { notes_excerpt: notesParts.join("\n\n").slice(0, 4096) } : {}),
      ...(instructionsParts.length > 0
        ? { instructions_excerpt: instructionsParts.join("\n\n").slice(0, 2048) }
        : {}),
      ...(facts.length > 0 ? { facts } : {}),
      ...(linkedProjects.length > 0 ? { linked_projects: linkedProjects } : {}),
      ...(automations.length > 0 ? { automations } : {}),
      ...(computerId ? { computer_id: computerId } : {}),
    },
    automationsToDisable,
  };
}

/**
 * Formats a calm Russian error message for display on the Handover screen.
 */
export function formatHandoverApplyError(error: unknown): string {
  if (isOnboardingJournalVersionConflictError(error)) {
    return "Приёмка дел уже идёт в другом окне. Дождитесь завершения или закройте второе окно и нажмите «Повторить».";
  }
  if (error instanceof HandoverBotNameConflictError) {
    return error.message;
  }
  if (error instanceof HandoverApplyReadError) {
    return error.message;
  }
  if (error instanceof Error && error.message.trim().length > 0) {
    return error.message.trim();
  }
  return "Не удалось завершить передачу дел. Нажмите «Повторить» — уже созданные боты не продублируются.";
}

export async function applyHandoverPlan(
  input: ApplyHandoverPlanInput,
): Promise<ApplyHandoverPlanResult> {
  const { plan, selections, inventories, onProgress } = input;
  const deps = input.deps ?? {};
  const client = deps.botsClient ?? getSharedFluidBotsClient();
  const journalStore = deps.journalStore ?? createAccountOnboardingJournalStore(client);
  const setBotHandler = deps.setThreadBotHandler ?? defaultSetThreadBotHandler;
  const warnings: string[] = [];

  const mainBotProposal = plan.bots.find((b) => b.is_main) ?? plan.bots[0];
  if (!mainBotProposal) {
    throw new Error("План приёмки не содержит Главного бота. Попробуйте обновить опись.");
  }

  const activeDealsCount = plan.deals.filter(
    (d) => resolveEffectiveDealMode(d, selections.deals[d.deal_id]) !== "ignore",
  ).length;
  const totalSteps = Math.max(1, plan.bots.length + activeDealsCount + 1);
  let completedSteps = 0;

  const report = (stage: HandoverApplyStage, label: string) => {
    onProgress?.({ stage, label, completed: completedSteps, total: totalSteps });
  };

  // ── Step 0: Read existing bots & versioned journal (fail-closed) ──────────
  report("checking", "Проверяем текущих ботов и журнал перехода…");

  let existingBots: readonly BotProfile[];
  try {
    existingBots = await client.listBots();
  } catch (error) {
    throw new HandoverApplyReadError(
      "bots",
      "Не удалось загрузить текущих ботов. Нажмите «Повторить».",
      error,
    );
  }

  let loadedJournal: OnboardingApplyJournal | null;
  let journalVersion: number;
  try {
    const record = await journalStore.load();
    loadedJournal = record.journal;
    journalVersion = record.version;
  } catch (error) {
    throw new HandoverApplyReadError(
      "journal",
      "Не удалось прочитать журнал перехода. Нажмите «Повторить».",
      error,
    );
  }

  const runId = `handover:${plan.generated_at}`;
  let journal: OnboardingApplyJournal = loadedJournal ?? createEmptyOnboardingJournal(runId);

  // Validate new bot names BEFORE claiming journal version or calling POST /v1/bots.
  const nameConflicts = findHandoverBotNameConflicts({
    plan,
    selections,
    existingBots,
    journal,
  });
  const conflictList = Object.values(nameConflicts);
  if (conflictList.length > 0) {
    throw new HandoverBotNameConflictError(conflictList);
  }

  const persistJournal = async () => {
    const saved = await journalStore.save(journal, journalVersion);
    journalVersion = saved.version;
    journal = saved.journal ?? journal;
  };

  // Claim current journal version before ANY mutation (409 stops immediately).
  journal = {
    ...journal,
    updated_at: new Date().toISOString(),
  };
  await persistJournal();

  const existingBotById = new Map<string, BotProfile>(existingBots.map((b) => [b.id, b] as const));
  const existingBotByName = new Map<string, BotProfile>();
  for (const bot of existingBots) {
    const key = normalizeNameKey(bot.name);
    if (!existingBotByName.has(key)) {
      existingBotByName.set(key, bot);
    }
  }

  // Count how many non-ignored deals each bot will receive.
  const dealCountByBotKey = countAssignedDealsByBotKey(plan, selections);

  // ── Step 1: Resolve existing bots / create new bots atomically ────────────
  report("bots", "Собираем команду ботов…");
  const botIdByKey: Record<string, string> = {};
  const botNameByKey: Record<string, string> = {};
  const createdBotIds: string[] = [];
  const existingBotIds: string[] = [];

  for (const proposed of plan.bots) {
    const proposalKey = stableProposalKeyForHandoverBot(proposed);
    const editedName = selections.bots[proposed.bot_key]?.name?.trim() ?? "";
    const wasRenamed =
      !proposed.is_existing &&
      editedName.length > 0 &&
      normalizeNameKey(editedName) !== normalizeNameKey(proposed.name);

    // 1a. Existing bot: match by existing_bot_id or normalized name; NEVER overwrite!
    const matchedExisting =
      (proposed.existing_bot_id ? existingBotById.get(proposed.existing_bot_id) : undefined) ??
      (proposed.is_existing ? existingBotByName.get(normalizeNameKey(proposed.name)) : undefined) ??
      (!wasRenamed ? existingBotByName.get(normalizeNameKey(proposed.name)) : undefined);

    if (proposed.is_existing && matchedExisting) {
      botIdByKey[proposed.bot_key] = matchedExisting.id;
      botNameByKey[proposed.bot_key] = matchedExisting.name;
      existingBotIds.push(matchedExisting.id);
      completedSteps += 1;
      report("bots", `Подключаем существующего бота «${matchedExisting.name}»…`);
      continue;
    }

    // 1b. Already recorded in journal from an earlier interrupted run?
    const prevJournalEntry = journal.bots[proposalKey];
    const journaledBot =
      prevJournalEntry?.bot_id ? existingBotById.get(prevJournalEntry.bot_id) : undefined;
    if (journaledBot) {
      botIdByKey[proposed.bot_key] = journaledBot.id;
      botNameByKey[proposed.bot_key] = journaledBot.name;
      existingBotIds.push(journaledBot.id);
      completedSteps += 1;
      continue;
    }

    // 1c. Human-created bot with the same name already exists — never overwrite or duplicate!
    if (matchedExisting) {
      botIdByKey[proposed.bot_key] = matchedExisting.id;
      botNameByKey[proposed.bot_key] = matchedExisting.name;
      existingBotIds.push(matchedExisting.id);
      completedSteps += 1;
      continue;
    }

    // 1d. Skip creating a brand-new specialist bot if user excluded all of its deals.
    const assignedDealsCount = dealCountByBotKey.get(proposed.bot_key) ?? 0;
    if (!proposed.is_main && assignedDealsCount === 0) {
      completedSteps += 1;
      continue;
    }

    // 1e. Atomic POST /v1/bots with deterministic idempotency_key (never ["*"]).
    const finalName = editedName || proposed.name.trim() || "Bot";
    const normFinalName = normalizeNameKey(finalName);
    if (existingBotByName.has(normFinalName)) {
      throw new HandoverBotNameConflictError([
        {
          botKey: proposed.bot_key,
          attemptedName: finalName,
          reason: "existing_bot",
          message: `Бот с именем «${finalName}» уже есть — выберите другое имя.`,
        },
      ]);
    }
    const projects = sanitizeProjects(proposed.projects);
    const allowedComputers = sanitizeAllowedComputers(proposed.allowed_computers);
    const defaultHand = sanitizeDefaultHand(proposed.default_hand);
    const workspacePaths =
      proposed.workspace_paths && Object.keys(proposed.workspace_paths).length > 0
        ? proposed.workspace_paths
        : undefined;

    report("bots", `Создаём бота «${finalName}»…`);
    const created = await client.createBot({
      idempotency_key: handoverBotIdempotencyKey(proposalKey),
      name: finalName,
      role: proposed.role_summary?.trim() || (proposed.is_main ? "Главный координатор" : finalName),
      projects,
      allowed_computers: allowedComputers,
      allowed_secrets: {},
      ...(workspacePaths ? { workspace_paths: workspacePaths } : {}),
      default_hand: defaultHand,
    });

    botIdByKey[proposed.bot_key] = created.id;
    botNameByKey[proposed.bot_key] = created.name;
    createdBotIds.push(created.id);
    existingBotById.set(created.id, created);
    existingBotByName.set(normalizeNameKey(created.name), created);

    journal = upsertBotJournalEntry(journal, {
      proposal_key: proposalKey,
      bot_id: created.id,
      bot_name: created.name,
      status: "applied",
      completed_steps: ["profile", "projects"],
      updated_at: new Date().toISOString(),
    });
    await persistJournal();
    completedSteps += 1;
  }

  const mainBotId =
    botIdByKey[mainBotProposal.bot_key] ??
    mainBotProposal.existing_bot_id ??
    createdBotIds[0] ??
    existingBotIds[0];

  if (!mainBotId) {
    throw new Error("Не удалось определить Главного бота. Попробуйте повторить.");
  }

  const mainBotName = botNameByKey[mainBotProposal.bot_key] ?? mainBotProposal.name;

  // ── Step 2: Hand over deals (takeover / drain_and_close / restart_fresh) ──
  let handedOverDealsCount = 0;
  let restartedDealsCount = 0;
  let ignoredDealsCount = 0;
  const cachedBotTasks = new Map<string, BotTask[]>();

  const getCachedBotTasks = async (botId: string): Promise<readonly BotTask[]> => {
    const cached = cachedBotTasks.get(botId);
    if (cached) return cached;
    if (typeof client.listTasks !== "function") {
      cachedBotTasks.set(botId, []);
      return [];
    }
    try {
      const list = await client.listTasks(botId);
      const copy = [...list];
      cachedBotTasks.set(botId, copy);
      return copy;
    } catch {
      return [];
    }
  };

  for (const deal of plan.deals) {
    const override = selections.deals[deal.deal_id];
    const mode = resolveEffectiveDealMode(deal, override);

    // Hard invariant: `ignore` and `agents_closed: true` perform zero calls.
    if (mode === "ignore") {
      ignoredDealsCount += 1;
      continue;
    }

    const targetBotKey = override?.botKey ?? deal.assigned_bot_key;
    const targetBotId = botIdByKey[targetBotKey] ?? mainBotId;
    const targetBotName = botNameByKey[targetBotKey] ?? mainBotName;

    report("deals", `Передаём дело «${deal.title}»…`);

    const canAttachThread =
      (mode === "takeover" || mode === "drain_and_close") &&
      deal.source_kind === "uno_thread" &&
      typeof deal.thread_id === "string" &&
      deal.thread_id.length > 0;

    if (canAttachThread && deal.thread_id) {
      const computerId =
        deal.computer_id ??
        (deal.box_id !== undefined ? `computer:${deal.box_id}` : deal.environment_id ?? "local");

      const createdTask = await createBotTaskViaClient(client, targetBotId, {
        title: deal.title,
        goal: deal.goal.trim() || deal.title,
        wish: clampShortWish(deal.goal || deal.title),
        summary: clampSummary(deal.last_result || deal.goal || deal.title),
        ...(deal.project_canonical_id ? { project: deal.project_canonical_id } : {}),
        attached_thread: {
          computer_id: computerId,
          ...(deal.box_id !== undefined ? { box_id: deal.box_id } : {}),
          thread_id: deal.thread_id,
          mode,
          title: deal.title,
          ...(deal.project_name ? { project_name: deal.project_name } : {}),
        },
      });

      const resolvedEnvId =
        deps.resolveEnvironmentId?.(deal) ??
        (deal.environment_id ? (deal.environment_id as EnvironmentId) : null);

      if (resolvedEnvId) {
        const ok = await setBotHandler({
          environmentId: resolvedEnvId,
          threadId: deal.thread_id as ThreadId,
          handler: {
            kind: "bot",
            botId: targetBotId,
            mode,
            attachedTaskId: createdTask.id,
            pausedByHuman: false,
            label: targetBotName,
          },
          silent: true,
        });
        if (!ok) {
          warnings.push(
            `Задача создана, но не удалось назначить бота руководителем чата «${deal.title}» (${deal.computer_name}).`,
          );
        }
      } else {
        warnings.push(
          `Машина «${deal.computer_name}» сейчас недоступна — задача создана, чат «${deal.title}» подхватится позже.`,
        );
      }

      journal = upsertHandoverDealJournalEntry(journal, {
        deal_id: deal.deal_id,
        bot_id: targetBotId,
        task_id: createdTask.id,
        mode,
        updated_at: new Date().toISOString(),
      });
      await persistJournal();

      handedOverDealsCount += 1;
      completedSteps += 1;
      continue;
    }

    // `restart_fresh` (or CLI session): deduplicate via journal + existing bot tasks,
    // then create a clean BotTask carrying full `goal` (without touching old chat/CLI).
    const recordedDeal = journal.handover_deals?.[deal.deal_id];
    if (recordedDeal && recordedDeal.mode === "restart_fresh" && recordedDeal.task_id) {
      restartedDealsCount += 1;
      completedSteps += 1;
      continue;
    }

    const restartGoal = buildRestartFreshGoal(deal);
    const existingTasks = await getCachedBotTasks(targetBotId);
    const existingDuplicate = findExistingRestartFreshTask(existingTasks, deal, restartGoal);
    if (existingDuplicate) {
      journal = upsertHandoverDealJournalEntry(journal, {
        deal_id: deal.deal_id,
        bot_id: targetBotId,
        task_id: existingDuplicate.id,
        mode: "restart_fresh",
        updated_at: new Date().toISOString(),
      });
      await persistJournal();
      restartedDealsCount += 1;
      completedSteps += 1;
      continue;
    }

    const createdRestartTask = await createBotTaskViaClient(client, targetBotId, {
      title: deal.title,
      goal: restartGoal,
      wish: clampShortWish(deal.goal || deal.title),
      summary: clampSummary(deal.last_result || deal.goal || deal.title),
      ...(deal.project_canonical_id ? { project: deal.project_canonical_id } : {}),
      source_ref: {
        kind: deal.source_kind,
        ...(deal.computer_id ? { computer_id: deal.computer_id } : {}),
        computer_name: deal.computer_name,
        ...(deal.thread_id ? { thread_id: deal.thread_id } : {}),
        ...(deal.cli_provider ? { cli_provider: deal.cli_provider } : {}),
        ...(deal.cli_session_id ? { cli_session_id: deal.cli_session_id } : {}),
        title: deal.title,
      },
    });
    const listForBot = cachedBotTasks.get(targetBotId);
    if (listForBot) {
      listForBot.push(createdRestartTask);
    }
    journal = upsertHandoverDealJournalEntry(journal, {
      deal_id: deal.deal_id,
      bot_id: targetBotId,
      task_id: createdRestartTask.id,
      mode: "restart_fresh",
      updated_at: new Date().toISOString(),
    });
    await persistJournal();
    restartedDealsCount += 1;
    completedSteps += 1;
  }

  // ── Step 3: Additive assistant memory & automations import to Main Bot ────
  let importedAssistantMemory = false;
  let migratedAutomationsCount = 0;

  const { payload: importPayload, automationsToDisable } = collectAssistantImportPayload(
    inventories,
    mainBotProposal,
    selections,
  );

  if (importPayload) {
    report("assistant_import", "Переносим память ассистента Uno и расписания…");
    try {
      const importRes = await importHandoverToBotViaClient(client, mainBotId, importPayload);
      importedAssistantMemory = importRes.ok !== false;
      migratedAutomationsCount = importPayload.automations?.length ?? 0;

      if (importedAssistantMemory && deps.disableLegacyAutomation && automationsToDisable.length > 0) {
        for (const auto of automationsToDisable) {
          try {
            await deps.disableLegacyAutomation(auto);
          } catch (error) {
            warnings.push(
              `Не удалось выключить прежнюю автоматизацию (${auto.automationId}): ${error instanceof Error ? error.message : String(error)}`,
            );
          }
        }
      }
    } catch (error) {
      if (isHttpUnsupportedError(error)) {
        warnings.push("Импорт памяти ассистента пока не поддерживается сервером ботов.");
      } else {
        warnings.push(
          `Не удалось перенести память ассистента: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
  }

  // ── Step 4: Finalize journal & settings ───────────────────────────────────
  const completedAt = new Date().toISOString();
  journal = {
    ...journal,
    projects_done: true,
    workspace_ui_done: true,
    completed_at: completedAt,
    updated_at: completedAt,
  };
  await persistJournal();
  await deps.completeOnboardingSettings?.();

  completedSteps = totalSteps;
  report("complete", "Готово — открываем чат с Главным ботом…");

  return {
    completed: true,
    mainBotId,
    createdBotIds,
    existingBotIds,
    botIdByKey,
    handedOverDealsCount,
    restartedDealsCount,
    ignoredDealsCount,
    importedAssistantMemory,
    migratedAutomationsCount,
    warnings,
    journal,
  };
}
