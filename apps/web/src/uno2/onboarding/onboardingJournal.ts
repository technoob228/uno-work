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
import { isOnboardingJournalEndpointUnsupportedError } from "../fluidBotsClient";
import type {
  OnboardingApplyJournal,
  OnboardingBotJournalEntry,
  OnboardingBotJournalStatus,
  OnboardingBotStepKey,
} from "../types";
import type { OnboardingProposedBot } from "./onboardingContract";

export type {
  OnboardingApplyJournal,
  OnboardingBotJournalEntry,
  OnboardingBotJournalStatus,
  OnboardingBotStepKey,
};

/** Server-side Fluid Bots KV key alongside `workspace:ui:v1`. */
export const ONBOARDING_JOURNAL_KV_KEY = "onboarding:apply:v1";

/** Fluid Bots HTTP route (GET + PATCH only; `/_bots` never proxies PUT). */
export const ONBOARDING_JOURNAL_ENDPOINT = "/v1/workspace/onboarding-journal";

/** Device fallback key used only when an older Fluid Bots instance returns HTTP 404 for the route. */
export const ONBOARDING_JOURNAL_LOCAL_FALLBACK_KEY = "uno-work:onboarding-apply-journal:v1";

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

/**
 * Stable proposal key for a proposed bot across retries and reruns.
 * Main bot always maps to `"main"`; specialists map to their normalized `temp_id`.
 */
export function proposalKeyForBot(
  bot: Pick<OnboardingProposedBot, "temp_id" | "is_main">,
): string {
  if (bot.is_main) return "main";
  return bot.temp_id.trim().toLowerCase();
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

  return {
    schema_version: 1,
    run_id: typeof obj["run_id"] === "string" ? obj["run_id"] : "",
    bots,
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

// ── Local fallback storage (only for older Fluid Bots lacking the route) ─────

function readLocalFallbackStorage(): Storage | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readLocalFallbackJournal(): OnboardingApplyJournal | null {
  const store = readLocalFallbackStorage();
  if (!store) return null;
  const raw = store.getItem(ONBOARDING_JOURNAL_LOCAL_FALLBACK_KEY);
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  return parseOnboardingApplyJournal(parsed);
}

function writeLocalFallbackJournal(journal: OnboardingApplyJournal): OnboardingApplyJournal {
  const store = readLocalFallbackStorage();
  if (store) {
    store.setItem(ONBOARDING_JOURNAL_LOCAL_FALLBACK_KEY, JSON.stringify(journal));
  }
  return journal;
}

export interface OnboardingJournalStore {
  readonly load: () => Promise<OnboardingApplyJournal | null>;
  readonly save: (journal: OnboardingApplyJournal) => Promise<OnboardingApplyJournal>;
}

/**
 * Wraps `FluidBotsClient` journal endpoints. Any real network/server/parse
 * error propagates so apply stops calmly with Retry instead of assuming an
 * empty account. Only an explicit HTTP 404 ("route not yet deployed") on an
 * already-reachable Fluid Bots instance degrades to the local fallback cache.
 */
export function createAccountOnboardingJournalStore(
  client: Pick<FluidBotsClient, "getOnboardingJournal" | "saveOnboardingJournal">,
): OnboardingJournalStore {
  let useLocalFallback = false;

  return {
    async load() {
      if (useLocalFallback || typeof client.getOnboardingJournal !== "function") {
        return readLocalFallbackJournal();
      }
      try {
        const raw = await client.getOnboardingJournal();
        return parseOnboardingApplyJournal(raw);
      } catch (error) {
        if (isOnboardingJournalEndpointUnsupportedError(error)) {
          useLocalFallback = true;
          return readLocalFallbackJournal();
        }
        throw error;
      }
    },
    async save(journal) {
      if (useLocalFallback || typeof client.saveOnboardingJournal !== "function") {
        return writeLocalFallbackJournal(journal);
      }
      try {
        const saved = await client.saveOnboardingJournal(journal);
        return parseOnboardingApplyJournal(saved) ?? journal;
      } catch (error) {
        if (isOnboardingJournalEndpointUnsupportedError(error)) {
          useLocalFallback = true;
          return writeLocalFallbackJournal(journal);
        }
        throw error;
      }
    },
  };
}
