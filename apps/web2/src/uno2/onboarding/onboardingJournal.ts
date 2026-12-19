/**
 * Account-backed onboarding apply journal (`onboarding:apply:v1`).
 *
 * Stored as a dedicated KV key alongside `workspace:ui:v1` (via
 * `GET/PATCH /v1/workspace/onboarding-journal`) rather than inside
 * `workspace:ui:v1`, so layout Undo/Reset and bot `customize_workspace` edits
 * never erase which bots onboarding created, and onboarding checkpoints never
 * crowd the 10-step layout undo history.
 *
 * Maps each proposed bot's stable `proposal_key` → created `bot_id` and its
 * completed steps (`profile`, `projects`, `memory`, `schedules`, `docs`,
 * `welcome`, `shortcut`), enabling safe resume after mid-apply failures and
 * idempotent reruns without matching bots by name.
 *
 * @module uno2/onboarding/onboardingJournal
 */
import type { FluidBotsClient } from "../fluidBotsApi";
import type {
  OnboardingApplyJournal,
  OnboardingBotJournalEntry,
  OnboardingBotJournalStatus,
  OnboardingBotStepKey,
  OnboardingHandoverDealJournalEntry,
  OnboardingJournalRecord,
} from "../types";
import type { OnboardingProposedBot } from "./onboardingContract";

export type {
  OnboardingApplyJournal,
  OnboardingBotJournalEntry,
  OnboardingBotJournalStatus,
  OnboardingBotStepKey,
  OnboardingHandoverDealJournalEntry,
  OnboardingJournalRecord,
};

/** Server-side Fluid Bots KV key alongside `workspace:ui:v1`. */
export const ONBOARDING_JOURNAL_KV_KEY = "onboarding:apply:v1";

/** Fluid Bots HTTP route (GET + PATCH only; `/_bots` never proxies PUT). */
export const ONBOARDING_JOURNAL_ENDPOINT = "/v1/workspace/onboarding-journal";

export const ALL_ONBOARDING_BOT_STEPS: readonly OnboardingBotStepKey[] = [
  "profile",
  "projects",
  "memory",
  "schedules",
  "docs",
  "welcome",
  "shortcut",
];

const VALID_STEP_SET: ReadonlySet<string> = new Set(ALL_ONBOARDING_BOT_STEPS);
const VALID_STATUS_SET: ReadonlySet<string> = new Set<OnboardingBotJournalStatus>([
  "in_progress",
  "applied",
  "skipped_existing_name",
  "skipped_by_user",
]);
const VALID_HANDOVER_DEAL_MODE_SET: ReadonlySet<string> = new Set([
  "takeover",
  "drain_and_close",
  "restart_fresh",
]);

function normalizeDomainToken(raw: string | undefined): string {
  if (typeof raw !== "string") return "";
  return raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

/**
 * Deterministic canonical project list for computing a specialist's stable
 * `proposal_key` and `idempotency_key` (drops empty strings and `"*"`,
 * deduplicates, and sorts lexicographically).
 */
export function canonicalProjectsForProposalKey(projects: readonly string[] | undefined): string[] {
  const seen = new Set<string>();
  for (const raw of projects ?? []) {
    if (typeof raw !== "string") continue;
    const clean = raw.trim().toLowerCase();
    if (!clean || clean === "*") continue;
    seen.add(clean);
  }
  return [...seen].toSorted();
}

/**
 * Stable deterministic proposal key for a proposed bot across retries, reruns,
 * and fresh LLM proposals (never derived from random LLM `temp_id`):
 * - Main bot → `"main"`
 * - Specialist with projects → `"proj:" + sortedCanonicalProjects.join("+")`
 * - Specialist without projects → `"domain:" + normalized(name || role)`
 */
export function proposalKeyForBot(
  bot: Pick<OnboardingProposedBot, "is_main"> & {
    readonly projects?: readonly string[] | undefined;
    readonly name?: string | undefined;
    readonly role?: string | undefined;
  },
): string {
  if (bot.is_main) return "main";
  const canonicalProjects = canonicalProjectsForProposalKey(bot.projects);
  if (canonicalProjects.length > 0) {
    return `proj:${canonicalProjects.join("+")}`;
  }
  const domain =
    normalizeDomainToken(bot.name) || normalizeDomainToken(bot.role) || "specialist";
  return `domain:${domain}`;
}

/**
 * Assigns deterministic, collision-free proposal keys for every bot in a single
 * proposal. A single main bot always gets `"main"`, and a specialist with a
 * unique project set always gets `"proj:" + sortedCanonicalProjects.join("+")`.
 * Only if two specialists inside the same proposal share the exact same base
 * key does the second get a deterministic suffix (`#2`, `#3`, …).
 */
export function assignProposalKeysForProposal(
  bots: readonly (Pick<OnboardingProposedBot, "temp_id" | "is_main"> & {
    readonly projects?: readonly string[] | undefined;
    readonly name?: string | undefined;
    readonly role?: string | undefined;
  })[],
): Map<string, string> {
  const result = new Map<string, string>();
  const usedKeys = new Set<string>();
  for (const bot of bots) {
    const baseKey = proposalKeyForBot(bot);
    let candidate = baseKey;
    if (usedKeys.has(candidate)) {
      let suffix = 2;
      while (usedKeys.has(`${baseKey}#${suffix}`)) {
        suffix += 1;
      }
      candidate = `${baseKey}#${suffix}`;
    }
    usedKeys.add(candidate);
    result.set(bot.temp_id, candidate);
  }
  return result;
}

/** Deterministic `idempotency_key` for atomic `POST /v1/bots`. */
export function botIdempotencyKey(proposalKey: string): string {
  return `onboarding:v1:${proposalKey}`;
}

export function createEmptyOnboardingJournal(
  runId: string,
  now = new Date().toISOString(),
): OnboardingApplyJournal {
  return {
    schema_version: 1,
    run_id: runId,
    bots: {},
    projects_done: false,
    workspace_ui_done: false,
    completed_at: null,
    updated_at: now,
  };
}

/**
 * Parses and validates a raw journal payload from the account store.
 * Returns `null` when absent; throws on malformed payloads so a corrupt
 * journal is never silently treated as an empty account.
 */
export function parseOnboardingApplyJournal(raw: unknown): OnboardingApplyJournal | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Invalid onboarding journal payload");
  }
  const obj = raw as Record<string, unknown>;
  if (obj["schema_version"] !== 1) {
    throw new Error("Unsupported onboarding journal version");
  }
  const rawBots = obj["bots"];
  if (!rawBots || typeof rawBots !== "object" || Array.isArray(rawBots)) {
    throw new Error("Invalid onboarding journal bots map");
  }

  const bots: Record<string, OnboardingBotJournalEntry> = {};
  for (const [key, value] of Object.entries(rawBots as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error(`Invalid onboarding journal entry for ${key}`);
    }
    const rec = value as Record<string, unknown>;
    const status = rec["status"];
    if (typeof status !== "string" || !VALID_STATUS_SET.has(status)) {
      throw new Error(`Invalid onboarding journal status for ${key}`);
    }
    const botIdRaw = rec["bot_id"];
    if (botIdRaw !== null && typeof botIdRaw !== "string") {
      throw new Error(`Invalid onboarding journal bot_id for ${key}`);
    }
    const rawSteps = Array.isArray(rec["completed_steps"]) ? rec["completed_steps"] : [];
    const completedSteps: OnboardingBotStepKey[] = [];
    for (const step of rawSteps) {
      if (typeof step === "string" && VALID_STEP_SET.has(step)) {
        const typed = step as OnboardingBotStepKey;
        if (!completedSteps.includes(typed)) completedSteps.push(typed);
      }
    }
    const proposalKey =
      typeof rec["proposal_key"] === "string" && rec["proposal_key"].trim()
        ? rec["proposal_key"].trim().toLowerCase()
        : key.trim().toLowerCase();
    const botName = typeof rec["bot_name"] === "string" ? rec["bot_name"] : "";
    const starterDocId =
      typeof rec["starter_doc_id"] === "string"
        ? rec["starter_doc_id"]
        : rec["starter_doc_id"] === null
          ? null
          : undefined;
    const widgetDocId =
      typeof rec["widget_doc_id"] === "string"
        ? rec["widget_doc_id"]
        : rec["widget_doc_id"] === null
          ? null
          : undefined;
    bots[proposalKey] = {
      proposal_key: proposalKey,
      bot_id: botIdRaw && botIdRaw.trim() ? botIdRaw.trim() : null,
      bot_name: botName,
      status: status as OnboardingBotJournalStatus,
      completed_steps: completedSteps,
      ...(starterDocId !== undefined ? { starter_doc_id: starterDocId } : {}),
      ...(widgetDocId !== undefined ? { widget_doc_id: widgetDocId } : {}),
      updated_at: typeof rec["updated_at"] === "string" ? rec["updated_at"] : "",
    };
  }

  let handoverDeals: Record<string, OnboardingHandoverDealJournalEntry> | undefined;
  const rawHandoverDeals = obj["handover_deals"];
  if (rawHandoverDeals && typeof rawHandoverDeals === "object" && !Array.isArray(rawHandoverDeals)) {
    const parsedDeals: Record<string, OnboardingHandoverDealJournalEntry> = {};
    for (const [key, value] of Object.entries(rawHandoverDeals as Record<string, unknown>)) {
      if (!value || typeof value !== "object" || Array.isArray(value)) continue;
      const rec = value as Record<string, unknown>;
      const dealId =
        typeof rec["deal_id"] === "string" && rec["deal_id"].trim()
          ? rec["deal_id"].trim()
          : key.trim();
      const botId = typeof rec["bot_id"] === "string" ? rec["bot_id"].trim() : "";
      const taskId = typeof rec["task_id"] === "string" ? rec["task_id"].trim() : "";
      const mode = rec["mode"];
      if (
        !dealId ||
        !botId ||
        !taskId ||
        typeof mode !== "string" ||
        !VALID_HANDOVER_DEAL_MODE_SET.has(mode)
      ) {
        continue;
      }
      parsedDeals[dealId] = {
        deal_id: dealId,
        bot_id: botId,
        task_id: taskId,
        mode: mode as OnboardingHandoverDealJournalEntry["mode"],
        updated_at: typeof rec["updated_at"] === "string" ? rec["updated_at"] : "",
      };
    }
    if (Object.keys(parsedDeals).length > 0) {
      handoverDeals = parsedDeals;
    }
  }

  return {
    schema_version: 1,
    run_id: typeof obj["run_id"] === "string" ? obj["run_id"] : "",
    bots,
    ...(handoverDeals ? { handover_deals: handoverDeals } : {}),
    projects_done: obj["projects_done"] === true,
    workspace_ui_done: obj["workspace_ui_done"] === true,
    completed_at: typeof obj["completed_at"] === "string" ? obj["completed_at"] : null,
    updated_at: typeof obj["updated_at"] === "string" ? obj["updated_at"] : "",
  };
}

export function hasBotCompletedStep(
  entry: OnboardingBotJournalEntry | undefined,
  step: OnboardingBotStepKey,
): boolean {
  return Boolean(entry?.completed_steps.includes(step));
}

export function isBotJournalEntryComplete(entry: OnboardingBotJournalEntry | undefined): boolean {
  if (!entry) return false;
  if (entry.status === "skipped_existing_name" || entry.status === "skipped_by_user") {
    return true;
  }
  if (!entry.bot_id) return false;
  return ALL_ONBOARDING_BOT_STEPS.every((step) => entry.completed_steps.includes(step));
}

export function isOnboardingJournalComplete(
  journal: OnboardingApplyJournal,
  proposalKeys: readonly string[],
): boolean {
  if (!journal.projects_done || !journal.workspace_ui_done) return false;
  return proposalKeys.every((key) => isBotJournalEntryComplete(journal.bots[key]));
}

export function upsertBotJournalEntry(
  journal: OnboardingApplyJournal,
  entry: OnboardingBotJournalEntry,
  now = new Date().toISOString(),
): OnboardingApplyJournal {
  const normalizedSteps: OnboardingBotStepKey[] = [];
  for (const step of entry.completed_steps) {
    if (!normalizedSteps.includes(step)) normalizedSteps.push(step);
  }
  const allStepsDone =
    Boolean(entry.bot_id) && ALL_ONBOARDING_BOT_STEPS.every((s) => normalizedSteps.includes(s));
  const status: OnboardingBotJournalStatus =
    entry.status === "skipped_existing_name" || entry.status === "skipped_by_user"
      ? entry.status
      : allStepsDone
        ? "applied"
        : "in_progress";
  return {
    ...journal,
    bots: {
      ...journal.bots,
      [entry.proposal_key]: {
        ...entry,
        status,
        completed_steps: normalizedSteps,
        updated_at: now,
      },
    },
    updated_at: now,
  };
}

export function markBotStepCompleted(
  journal: OnboardingApplyJournal,
  proposalKey: string,
  step: OnboardingBotStepKey,
  extra?: {
    readonly starter_doc_id?: string | null;
    readonly widget_doc_id?: string | null;
  },
  now = new Date().toISOString(),
): OnboardingApplyJournal {
  const existing = journal.bots[proposalKey];
  if (!existing) return journal;
  const steps = existing.completed_steps.includes(step)
    ? existing.completed_steps
    : [...existing.completed_steps, step];
  return upsertBotJournalEntry(
    journal,
    {
      ...existing,
      completed_steps: steps,
      ...(extra?.starter_doc_id !== undefined ? { starter_doc_id: extra.starter_doc_id } : {}),
      ...(extra?.widget_doc_id !== undefined ? { widget_doc_id: extra.widget_doc_id } : {}),
    },
    now,
  );
}

export function upsertHandoverDealJournalEntry(
  journal: OnboardingApplyJournal,
  entry: OnboardingHandoverDealJournalEntry,
  now = new Date().toISOString(),
): OnboardingApplyJournal {
  return {
    ...journal,
    handover_deals: {
      ...journal.handover_deals,
      [entry.deal_id]: {
        ...entry,
        updated_at: now,
      },
    },
    updated_at: now,
  };
}

export interface OnboardingJournalStore {
  readonly load: () => Promise<OnboardingJournalRecord>;
  readonly save: (
    journal: OnboardingApplyJournal,
    expectedVersion: number,
  ) => Promise<OnboardingJournalRecord>;
}

/**
 * Wraps `FluidBotsClient` versioned journal endpoints (`GET/PATCH
 * /v1/workspace/onboarding-journal`). Never falls back to `localStorage`:
 * any 404, 409 (`version_conflict`), 5xx, network, or parse error propagates
 * immediately so apply never creates duplicate bots or silently loses state.
 */
export function createAccountOnboardingJournalStore(
  client: Pick<FluidBotsClient, "getOnboardingJournal" | "saveOnboardingJournal">,
): OnboardingJournalStore {
  return {
    async load() {
      if (typeof client.getOnboardingJournal !== "function") {
        throw new Error("Onboarding journal endpoint is not available on this client.");
      }
      const record = await client.getOnboardingJournal();
      if (
        !record ||
        typeof record !== "object" ||
        typeof record.version !== "number" ||
        !Number.isInteger(record.version) ||
        record.version < 0
      ) {
        throw new Error("Invalid onboarding journal version response");
      }
      return {
        version: record.version,
        journal: parseOnboardingApplyJournal(record.journal),
      };
    },
    async save(journal, expectedVersion) {
      if (typeof client.saveOnboardingJournal !== "function") {
        throw new Error("Onboarding journal endpoint is not available on this client.");
      }
      const saved = await client.saveOnboardingJournal(journal, expectedVersion);
      if (
        !saved ||
        typeof saved !== "object" ||
        typeof saved.version !== "number" ||
        !Number.isInteger(saved.version) ||
        saved.version < 0
      ) {
        throw new Error("Invalid onboarding journal version response");
      }
      return {
        version: saved.version,
        journal: parseOnboardingApplyJournal(saved.journal) ?? journal,
      };
    },
  };
}
