/**
 * Deterministic, idempotent primitive applier for Canonical Onboarding &
 * Auto-Setup (`applyOnboardingProposal`).
 *
 * Architectural invariant: zero hidden onboarding state. Every output is
 * written strictly into standard, user-editable Uno Work primitives:
 *   1. Auto-Unigit project sync (`projectSync.setEnabled`)
 *   2. Fluid Bots (`createBot` / `updateBot` with `allowed_secrets: {}`)
 *   3. Memory facts & quiet starter schedules (`addMemoryFact`, `createSchedule`)
 *   4. Starter co-editable doc + optional AI mini-widget doc (`createDoc`)
 *   5. First live interactive HTML dialog (`POST /v1/bots/{id}/messages/record`)
 *   6. Workspace UI (`patchWorkspaceUI`: preset, bot_order, pinned_items, home)
 *   7. Desktop global summon shortcuts (Electron only)
 *   8. Settings completion (`onboardingCompleted: true, machineOnboarded: true`)
 *
 * Safe to retry on partial failure and additive on `?rerun=1` (never deletes
 * existing bots, pins, or home widgets).
 *
 * @module uno2/onboarding/onboardingApply
 */
import type {
  DesktopSummonBridge,
  DesktopSummonRegistrationEntry,
  DesktopSummonShortcutsConfig,
  ProjectId,
} from "@t3tools/contracts";

import { isMacPlatform } from "../../lib/utils";
import {
  type AiPick,
  type AiSetup,
  botRulesWithRow,
  withPick,
  type YourAiPlan,
} from "../aiSetup.logic";
import {
  type FluidBotsClient,
  getSharedFluidBotsClient,
  isOnboardingJournalVersionConflictError,
} from "../fluidBotsClient";
import type { KeysAnswer } from "../../projectKeys/keysDraft";
import { samplesOnly } from "../sampleData";
import type {
  BotArtifactBlock,
  BotHtmlBlock,
  BotPanelAction,
  BotProfile,
  BotRoutingRule,
  OnboardingApplyJournal,
  PinnedItem,
  WorkspaceBlock,
  WorkspaceUIPatch,
} from "../types";
import { enqueueSummonShortcutsWrite } from "../useSummonShortcuts";
import { refreshWorkspaceUI } from "../workspaceUiStore";
import { newBotComputers, type SetupComputers } from "./newBotComputers";
import {
  onboardingPinSelectionKey,
  onboardingProjectSelectionKey,
  type OnboardingProposalV1,
  type OnboardingProposedBot,
  type OnboardingQuizAnswers,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import {
  ALL_ONBOARDING_BOT_STEPS,
  assignProposalKeysForProposal,
  botIdempotencyKey,
  createAccountOnboardingJournalStore,
  createEmptyOnboardingJournal,
  hasBotCompletedStep,
  isOnboardingJournalComplete,
  markBotStepCompleted,
  type OnboardingJournalStore,
  proposalKeyForBot,
  upsertBotJournalEntry,
} from "./onboardingJournal";
import {
  normalizeOnboardingProjectPath,
  onboardingProjectCanonicalKey,
} from "./onboardingPaths";
import { botNameKey } from "./teamDesign";

export interface OnboardingBotReviewOverride {
  readonly included: boolean;
  readonly name: string;
  readonly role: string;
  readonly projects: readonly string[];
  readonly allowed_computers: readonly string[];
  readonly connectors: readonly string[];
  readonly modelPick: AiPick | null;
  readonly shortcut: string | null;
  /** Names of the bot's starter schedules the person took out. */
  readonly skipped_schedules?: readonly string[] | undefined;
}

export interface OnboardingReviewSelections {
  readonly bots: Readonly<Record<string, OnboardingBotReviewOverride>>;
  readonly projectAutoUnigit: Readonly<Record<string, boolean>>;
  /** Bot the person has → the projects it gets from this setup (all offered unless taken out). */
  readonly extensions?: Readonly<Record<string, readonly string[]>> | undefined;
  readonly includedWidgets: Readonly<Record<string, boolean>>;
  readonly includedPins: Readonly<Record<string, boolean>>;
}

export type OnboardingApplyStage =
  | "projects"
  | "bots"
  | "memory_schedules"
  | "starter_docs"
  | "welcome_dialog"
  | "workspace_ui"
  | "shortcuts"
  | "complete";

export interface OnboardingApplyProgress {
  readonly stage: OnboardingApplyStage;
  readonly label: string;
  readonly completedSteps: number;
  readonly totalSteps: number;
}

export interface OnboardingApplyDeps {
  readonly botsClient?: FluidBotsClient;
  readonly journalStore?: OnboardingJournalStore;
  readonly enableProjectSync?: (projectId: ProjectId) => Promise<boolean | void>;
  /** Which keys leave the project's computer: told to it before the sync is on. */
  readonly chooseProjectKeys?: (projectId: ProjectId, answer: KeysAnswer) => Promise<void>;
  readonly findLocalProjectIdByPath?: (
    path: string,
    environmentId?: string,
  ) => ProjectId | null;
  readonly createLocalProject?: (input: {
    readonly path: string;
    readonly title: string;
    readonly environmentId: string;
  }) => Promise<ProjectId | null>;
  readonly registerDesktopShortcut?: (botId: string, shortcut: string) => Promise<void>;
  readonly syncProactivePreferences?: (input: {
    readonly primaryBotId: string;
    readonly quiz: OnboardingQuizAnswers;
  }) => Promise<void>;
  readonly completeOnboardingSettings?: () => Promise<void>;
  readonly refreshUi?: () => Promise<void>;
  readonly accountAiSetup?: AiSetup | null;
  readonly aiPlans?: readonly YourAiPlan[];
  /** Writes two accounts of one app out by address; without it apps go as they are. */
  readonly connectorGrants?: (ids: readonly string[]) => readonly string[];
}

export class OnboardingApplyReadError extends Error {
  readonly target: "bots" | "journal";
  constructor(target: "bots" | "journal", message: string, cause?: unknown) {
    super(message, { cause });
    this.name = "OnboardingApplyReadError";
    this.target = target;
  }
}

export interface ApplyOnboardingProposalInput {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly quiz: OnboardingQuizAnswers;
  readonly manifests?: readonly OnboardingScanManifestV1[];
  readonly rerun?: boolean;
  /**
   * The bots the person had when this setup started: nothing is written to
   * them, except to finish the ones a first setup was interrupted on, and to
   * add the projects they were shown and left on (`selections.extensions`).
   * Without the list a second setup still never adds projects, computers or
   * folders.
   */
  readonly keepBotIds?: ReadonlySet<string> | undefined;
  /** What new bots may use, as shown to the person. Without it they get temporary cloud computers only. */
  readonly computers?: SetupComputers | undefined;
  /** The person's ticks, by `onboardingProjectSelectionKey`. A project without them waits with its keys. */
  readonly projectKeys?: Readonly<Record<string, KeysAnswer>> | undefined;
  /** The bots say their first words themselves: no starter doc and no welcome card. */
  readonly withoutGreeting?: boolean | undefined;
  /** As soon as every bot is there; memory, schedules and the layout go on after it. */
  readonly onBots?:
    | ((
        bots: Pick<ApplyOnboardingProposalResult, "mainBotId" | "botIdByTempId">,
      ) => void)
    | undefined;
  readonly onProgress?: (progress: OnboardingApplyProgress) => void;
  readonly deps?: OnboardingApplyDeps;
}

export interface ApplyOnboardingProposalResult {
  readonly completed: boolean;
  readonly mainBotId: string;
  readonly starterDocId: string | null;
  readonly widgetDocId: string | null;
  readonly createdBotIds: readonly string[];
  /** Bots that were there before; only the projects the person agreed to were added. */
  readonly keptBotIds: readonly string[];
  /** The bots of those that got projects now (or had them already on a retry). */
  readonly extendedBotIds: readonly string[];
  /** Projects a bot of those was to get and didn't: the setup isn't done until it has them. */
  readonly missedProjects: readonly {
    readonly botName: string;
    readonly projects: readonly string[];
  }[];
  readonly botIdByTempId: Readonly<Record<string, string>>;
  readonly syncedProjectCount: number;
  readonly skippedProjects: readonly string[];
  readonly skippedBots: readonly string[];
  readonly warnings: readonly string[];
  readonly journal: OnboardingApplyJournal;
}

const TOTAL_APPLY_STEPS = 8;

function resolveBotRoutingRules(
  bot: OnboardingProposedBot,
  modelPick: AiPick | null,
  accountSetup: AiSetup | null | undefined,
  plans: readonly YourAiPlan[] | undefined,
): readonly BotRoutingRule[] | undefined {
  if (modelPick && accountSetup && plans) {
    const workSlot = withPick(accountSetup, "work", modelPick, plans).work;
    const withWork = botRulesWithRow([], "work", workSlot, accountSetup, plans);
    // A plan the bot service can't reach yet (signed in only on a computer) can't talk:
    // the row stays on Default, as for any new bot. Never pinned to Uno AI behind the
    // back of the card, so talking moves to the plan as soon as it is saved.
    const talk = withPick(accountSetup, "chat", modelPick, plans).chat;
    const chatSlot = talk.source === modelPick.source ? talk : null;
    return botRulesWithRow(withWork, "chat", chatSlot, accountSetup, plans);
  }
  const rec = bot.model_recommendation;
  if (!rec.work_model && !rec.chat_model) return undefined;
  const rules: BotRoutingRule[] = [];
  if (rec.chat_model) {
    rules.push({
      task_type: "chat",
      tier: "voice",
      model: rec.chat_model,
      ...(rec.chat_source_id ? { source_id: rec.chat_source_id } : {}),
    });
  }
  if (rec.work_model) {
    rules.push({
      task_type: "work",
      tier: "coder",
      model: rec.work_model,
      ...(rec.work_source_id ? { source_id: rec.work_source_id } : {}),
      ...(rec.work_effort ? { effort: rec.work_effort } : {}),
    });
  }
  return rules.length > 0 ? rules : undefined;
}

const SHORTCUT_MODIFIER_ALIASES: Readonly<Record<string, string>> = {
  mod: "mod",
  cmdorctrl: "mod",
  commandorcontrol: "mod",
  ctrl: "ctrl",
  control: "ctrl",
  ctl: "ctrl",
  alt: "alt",
  option: "alt",
  opt: "alt",
  shift: "shift",
  meta: "meta",
  cmd: "meta",
  command: "meta",
  super: "meta",
  win: "meta",
};
const SHORTCUT_MODIFIER_RANK: Readonly<Record<string, number>> = {
  mod: 0,
  ctrl: 1,
  alt: 2,
  shift: 3,
  meta: 4,
};
const SHORTCUT_KEY_ALIASES: Readonly<Record<string, string>> = {
  return: "enter",
  esc: "escape",
  arrowup: "up",
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
};
const SHORTCUT_BARE_ALIASES: Readonly<Record<string, string>> = {
  "right-command": "right-cmd",
  "left-command": "left-cmd",
  "right-meta": "right-cmd",
  "left-meta": "left-cmd",
  "right-alt": "right-option",
  "left-alt": "left-option",
  "right-control": "right-ctrl",
  "left-control": "left-ctrl",
};
const NATIVE_MODIFIER_KEYS = new Set([
  "right-option",
  "left-option",
  "right-cmd",
  "left-cmd",
  "right-ctrl",
  "left-ctrl",
  "right-shift",
  "left-shift",
  "fn",
]);

/** Canonical spelling matching `apps/desktop/src/summonShortcuts.ts:normalizeSummonShortcut`. */
export function normalizeOnboardingShortcut(raw: unknown): string {
  if (typeof raw !== "string") return "";
  const lower = raw.trim().toLowerCase();
  if (!lower) return "";
  if (lower === " ") return "space";
  const bare = SHORTCUT_BARE_ALIASES[lower] ?? lower;
  if (NATIVE_MODIFIER_KEYS.has(bare)) return bare;
  const parts = lower
    .split("+")
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  const modifiers = new Set<string>();
  const keys: string[] = [];
  for (const part of parts) {
    const modifier = SHORTCUT_MODIFIER_ALIASES[part];
    if (modifier) {
      modifiers.add(modifier);
    } else {
      keys.push(SHORTCUT_KEY_ALIASES[part] ?? part);
    }
  }
  const orderedModifiers = [...modifiers].toSorted(
    (a, b) => (SHORTCUT_MODIFIER_RANK[a] ?? 9) - (SHORTCUT_MODIFIER_RANK[b] ?? 9),
  );
  return [...orderedModifiers, ...keys].join("+");
}

/**
 * Resolves platform-dependent modifiers (`mod` → `meta` on macOS, `ctrl` on
 * Windows/Linux) so physically identical shortcuts (`Mod+K` vs `Cmd+K` on Mac,
 * `Mod+K` vs `Ctrl+K` on Windows) compare equal everywhere.
 */
export function normalizeOnboardingShortcutForPlatform(
  raw: unknown,
  platform: string = typeof navigator !== "undefined" ? navigator.platform : "MacIntel",
): string {
  const canonical = normalizeOnboardingShortcut(raw);
  if (!canonical || NATIVE_MODIFIER_KEYS.has(canonical)) return canonical;
  const modResolved = isMacPlatform(platform) ? "meta" : "ctrl";
  const parts = canonical.split("+");
  const modifiers = new Set<string>();
  const keys: string[] = [];
  for (const part of parts) {
    if (part === "mod") {
      modifiers.add(modResolved);
    } else if (part in SHORTCUT_MODIFIER_RANK) {
      modifiers.add(part);
    } else {
      keys.push(part);
    }
  }
  const orderedModifiers = [...modifiers].toSorted(
    (a, b) => (SHORTCUT_MODIFIER_RANK[a] ?? 9) - (SHORTCUT_MODIFIER_RANK[b] ?? 9),
  );
  return [...orderedModifiers, ...keys].join("+");
}

/** Collects every occupied platform-canonical shortcut from desktop summon settings (global + all bots). */
export function collectOccupiedSummonShortcuts(
  config: DesktopSummonShortcutsConfig | null | undefined,
  platform?: string,
): ReadonlySet<string> {
  const occupied = new Set<string>();
  if (!config) return occupied;
  const add = (raw: unknown) => {
    const clean = normalizeOnboardingShortcutForPlatform(raw, platform);
    if (clean) occupied.add(clean);
  };
  add(config.toggleShortcut);
  add(config.voiceShortcut);
  add(config.screenShortcut);
  for (const binding of Object.values(config.botShortcuts ?? {})) {
    if (typeof binding === "string") {
      add(binding);
    } else if (Array.isArray(binding)) {
      for (const item of binding) add(item);
    }
  }
  return occupied;
}

function buildInitialReviewSelections(
  proposal: OnboardingProposalV1,
  options?: { readonly occupiedShortcuts?: ReadonlySet<string>; readonly platform?: string },
): OnboardingReviewSelections {
  const takenShortcuts = new Set<string>();
  for (const raw of options?.occupiedShortcuts ?? []) {
    const clean = normalizeOnboardingShortcutForPlatform(raw, options?.platform);
    if (clean) takenShortcuts.add(clean);
  }
  const bots: Record<string, OnboardingBotReviewOverride> = {};
  for (const bot of proposal.bots) {
    let shortcut = bot.recommended_shortcut;
    if (shortcut) {
      const normalized = normalizeOnboardingShortcutForPlatform(shortcut, options?.platform);
      if (!normalized || takenShortcuts.has(normalized)) {
        shortcut = null;
      } else {
        takenShortcuts.add(normalized);
      }
    }
    bots[bot.temp_id] = {
      included: true,
      name: bot.name,
      role: bot.role,
      projects: bot.projects,
      allowed_computers: bot.allowed_computers,
      connectors: bot.connectors,
      modelPick: null,
      shortcut,
    };
  }
  const projectAutoUnigit: Record<string, boolean> = {};
  for (const proj of proposal.projects) {
    const key = onboardingProjectSelectionKey(proj);
    projectAutoUnigit[key] = proj.auto_unigit === true;
  }
  const includedWidgets: Record<string, boolean> = {};
  proposal.workspace_ui.starter_widgets.forEach((widget, idx) => {
    includedWidgets[widget.html_doc?.key ?? `${widget.block_type}:${idx}`] = true;
  });
  const includedPins: Record<string, boolean> = {};
  proposal.workspace_ui.pinned_items.forEach((pin, idx) => {
    includedPins[onboardingPinSelectionKey(pin, idx)] = true;
  });
  const extensions = Object.fromEntries(
    (proposal.bot_extensions ?? []).map((one) => [one.bot_id, one.projects] as const),
  );
  return { bots, projectAutoUnigit, extensions, includedWidgets, includedPins };
}

export { buildInitialReviewSelections };

function pickUniqueBotName(baseName: string, takenNameKeys: Set<string>): string {
  const cleanBase = baseName.trim().replace(/\s+/g, " ") || "Bot";
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${cleanBase} ${suffix}`;
    const key = botNameKey(candidate);
    if (!takenNameKeys.has(key)) {
      takenNameKeys.add(key);
      return candidate;
    }
  }
  const fallback = `${cleanBase} ${Date.now().toString(36)}`;
  takenNameKeys.add(botNameKey(fallback));
  return fallback;
}

function buildProjectPathBySlug(
  proposal: OnboardingProposalV1,
  manifests: readonly OnboardingScanManifestV1[] | undefined,
): Map<string, string> {
  const homeDirByEnv = new Map<string, string>();
  const envKindByEnv = new Map<string, string>();
  for (const manifest of manifests ?? []) {
    if (!manifest) continue;
    const envId = typeof manifest.environment_id === "string" ? manifest.environment_id.trim() : "";
    const homeDir = typeof manifest.home_dir === "string" ? manifest.home_dir.trim() : "";
    if (envId && homeDir) homeDirByEnv.set(envId, homeDir);
    if (envId && manifest.environment_kind) envKindByEnv.set(envId, manifest.environment_kind);
  }

  // Track every distinct (computer, comparablePath) seen per slug using the exact
  // same canonical path helper as project sync. Because BotProfile.workspace_paths
  // is a flat `Record<slug, path>` without a per-computer dimension, any slug
  // present on multiple computers or multiple distinct folders is ambiguous and
  // must NOT be written into workspace_paths.
  const entriesBySlug = new Map<string, Map<string, string>>();
  const record = (slug: string, environmentId: string, rawPath: string) => {
    const cleanSlug = slug.trim();
    const cleanEnv = environmentId.trim();
    const homeDir = homeDirByEnv.get(cleanEnv);
    const environmentKind = envKindByEnv.get(cleanEnv);
    const cleanPath = normalizeOnboardingProjectPath(rawPath, homeDir);
    const pairKey = onboardingProjectCanonicalKey(cleanEnv, rawPath, {
      homeDir,
      environmentKind,
    });
    if (!cleanSlug || !cleanPath || !pairKey) return;
    let map = entriesBySlug.get(cleanSlug);
    if (!map) {
      map = new Map<string, string>();
      entriesBySlug.set(cleanSlug, map);
    }
    if (!map.has(pairKey)) {
      map.set(pairKey, cleanPath);
    }
  };

  for (const manifest of manifests ?? []) {
    if (!manifest || !Array.isArray(manifest.projects)) continue;
    const envId = typeof manifest.environment_id === "string" ? manifest.environment_id : "";
    for (const proj of manifest.projects) {
      if (typeof proj?.slug !== "string" || typeof proj?.path !== "string") continue;
      record(proj.slug, envId, proj.path);
    }
  }
  for (const proj of proposal.projects ?? []) {
    if (typeof proj?.slug !== "string" || typeof proj?.path !== "string") continue;
    const envId = typeof proj.environment_id === "string" ? proj.environment_id : "";
    record(proj.slug, envId, proj.path);
  }

  const bySlug = new Map<string, string>();
  for (const [slug, pairs] of entriesBySlug.entries()) {
    if (pairs.size === 1) {
      const onlyPath = pairs.values().next().value;
      if (onlyPath) bySlug.set(slug, onlyPath);
    }
  }
  return bySlug;
}

function buildBotWorkspacePaths(
  projectSlugs: readonly string[],
  pathBySlug: ReadonlyMap<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const slug of projectSlugs) {
    const dir = pathBySlug.get(slug);
    if (dir) {
      out[slug] = dir;
    }
  }
  return out;
}

function isRefusedBotRegistration(
  entry: DesktopSummonRegistrationEntry | undefined,
  shortcutsEnabled: boolean,
): boolean {
  if (!entry) return false;
  if (
    entry.issue === "invalid" ||
    entry.issue === "duplicate" ||
    entry.issue === "os-conflict" ||
    entry.issue === "system-conflict" ||
    entry.issue === "single-key"
  ) {
    return true;
  }
  if (shortcutsEnabled && !entry.registered && entry.issue !== "needs-permission") {
    return true;
  }
  return false;
}

function registrationIdentityKey(
  entry: DesktopSummonRegistrationEntry,
  platform?: string,
): string {
  const physical = normalizeOnboardingShortcutForPlatform(entry.shortcut, platform);
  if (entry.target.kind === "bot") {
    return `bot:${entry.target.botId}:${physical}`;
  }
  return `${entry.target.kind}:${physical}`;
}

export async function registerDesktopBotShortcutsViaBridge(
  entries: ReadonlyArray<{ readonly botId: string; readonly shortcut: string }>,
  summonOverride?: Pick<DesktopSummonBridge, "getState" | "setShortcuts"> | null,
  options?: { readonly platform?: string; readonly timeoutMs?: number },
): Promise<void> {
  if (entries.length === 0 || samplesOnly()) return;
  const summon =
    summonOverride ?? (typeof window !== "undefined" ? window.desktopBridge?.summon : undefined);
  if (
    !summon ||
    typeof summon.getState !== "function" ||
    typeof summon.setShortcuts !== "function"
  ) {
    return;
  }

  await enqueueSummonShortcutsWrite(
    async () => {
      // Always read fresh config right before writing, mutating only our new bots' keys.
      const currentState = await summon.getState();
      if (!currentState?.shortcuts) return;

      const occupied = new Set(
        collectOccupiedSummonShortcuts(currentState.shortcuts, options?.platform),
      );
      const nextBotShortcuts: Record<string, string | readonly string[]> = {
        ...currentState.shortcuts.botShortcuts,
      };
      const attemptedByBotId = new Map<
        string,
        { readonly canonical: string; readonly physical: string }
      >();

      for (const { botId, shortcut } of entries) {
        const canonical = normalizeOnboardingShortcut(shortcut);
        const physical = normalizeOnboardingShortcutForPlatform(shortcut, options?.platform);
        if (!botId || !canonical || !physical) continue;
        const existing = nextBotShortcuts[botId];
        const existingList =
          typeof existing === "string"
            ? [normalizeOnboardingShortcut(existing)].filter(Boolean)
            : Array.isArray(existing)
              ? existing.map((s) => normalizeOnboardingShortcut(s)).filter(Boolean)
              : [];
        // Never overwrite a bot's existing shortcut binding, and never steal a physically occupied key.
        if (existingList.length > 0) continue;
        if (occupied.has(physical)) continue;
        nextBotShortcuts[botId] = [canonical];
        occupied.add(physical);
        attemptedByBotId.set(botId, { canonical, physical });
      }
      if (attemptedByBotId.size === 0) return;

      // Record every existing target that was registered BEFORE our write so we can
      // detect and roll back if any existing bot/global shortcut loses its key.
      const priorRegisteredExisting = new Map<string, string>();
      const priorRegistrations = Array.isArray(currentState.registrations)
        ? currentState.registrations
        : [];
      for (const reg of priorRegistrations) {
        if (!reg.registered) continue;
        if (reg.target.kind === "bot" && attemptedByBotId.has(reg.target.botId)) continue;
        priorRegisteredExisting.set(
          registrationIdentityKey(reg, options?.platform),
          normalizeOnboardingShortcutForPlatform(reg.shortcut, options?.platform),
        );
      }

      const savedState = await summon.setShortcuts({
        ...currentState.shortcuts,
        botShortcuts: nextBotShortcuts,
      });

      // Verify registration results: roll back any new bot shortcut that was refused OR
      // caused any previously registered existing bot/global shortcut to lose its key.
      const registrations = Array.isArray(savedState?.registrations)
        ? savedState.registrations
        : [];
      if (registrations.length === 0) return;
      const shortcutsEnabled = savedState.shortcuts?.enabled !== false;
      const botIdsToRollback = new Set<string>();

      for (const botId of attemptedByBotId.keys()) {
        const reg = registrations.find(
          (r) => r.target.kind === "bot" && r.target.botId === botId,
        );
        if (isRefusedBotRegistration(reg, shortcutsEnabled)) {
          botIdsToRollback.add(botId);
        }
      }

      if (priorRegisteredExisting.size > 0) {
        const stillRegistered = new Set<string>();
        for (const reg of registrations) {
          if (reg.registered) {
            stillRegistered.add(registrationIdentityKey(reg, options?.platform));
          }
        }
        for (const [identityKey, lostPhysical] of priorRegisteredExisting.entries()) {
          if (stillRegistered.has(identityKey)) continue;
          // An existing shortcut lost its registration! Roll back the colliding new bot(s).
          let matchedAny = false;
          for (const [botId, attempted] of attemptedByBotId.entries()) {
            if (attempted.physical === lostPhysical) {
              botIdsToRollback.add(botId);
              matchedAny = true;
            }
          }
          if (!matchedAny) {
            for (const botId of attemptedByBotId.keys()) {
              botIdsToRollback.add(botId);
            }
          }
        }
      }

      if (botIdsToRollback.size === 0) return;

      const latestState = await summon.getState();
      if (!latestState?.shortcuts) return;
      const rolledBackBotShortcuts: Record<string, string | readonly string[]> = {
        ...latestState.shortcuts.botShortcuts,
      };
      let rollbackChanged = false;
      for (const botId of botIdsToRollback) {
        const attempted = attemptedByBotId.get(botId);
        const currentBinding = rolledBackBotShortcuts[botId];
        const currentList =
          typeof currentBinding === "string"
            ? [normalizeOnboardingShortcut(currentBinding)].filter(Boolean)
            : Array.isArray(currentBinding)
              ? currentBinding.map((s) => normalizeOnboardingShortcut(s)).filter(Boolean)
              : [];
        if (attempted && currentList.length === 1 && currentList[0] === attempted.canonical) {
          delete rolledBackBotShortcuts[botId];
          rollbackChanged = true;
        }
      }
      if (!rollbackChanged) return;

      await summon.setShortcuts({
        ...latestState.shortcuts,
        botShortcuts: rolledBackBotShortcuts,
      });
    },
    options?.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined,
  );
}

function isHttpUnsupportedError(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return /\bHTTP (404|405|501)\b/.test(error.message);
}

function sanitizeOnboardingProjects(raw: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const entry of raw ?? []) {
    const clean = entry.trim();
    if (!clean || clean === "*") continue;
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

function sanitizeOnboardingDefaultHand(raw: string | undefined): string {
  const clean = typeof raw === "string" ? raw.trim() : "";
  if (!clean || clean === "*") return "ephemeral";
  return clean;
}

export async function applyOnboardingProposal(
  input: ApplyOnboardingProposalInput,
): Promise<ApplyOnboardingProposalResult> {
  const { proposal, selections, quiz, manifests, onProgress } = input;
  const deps = input.deps ?? {};
  const client = deps.botsClient ?? getSharedFluidBotsClient();
  const journalStore = deps.journalStore ?? createAccountOnboardingJournalStore(client);
  const warnings: string[] = [];
  const projectPathBySlug = buildProjectPathBySlug(proposal, manifests);

  const mainProposedBot = (proposal.bots ?? []).find((b) => b.is_main === true);
  if (!mainProposedBot) {
    throw new Error("Setup proposal is missing a main bot. Try generating it again.");
  }

  const report = (stage: OnboardingApplyStage, label: string, completedSteps: number) => {
    onProgress?.({ stage, label, completedSteps, totalSteps: TOTAL_APPLY_STEPS });
  };

  // ── Step 0: Read existing bots & account apply journal (never assume empty on error) ─
  report("projects", "Checking your workspace…", 0);
  let existingBots: readonly BotProfile[];
  try {
    existingBots = await client.listBots();
  } catch (err) {
    throw new OnboardingApplyReadError("bots", "Couldn't load your bots. Try again.", err);
  }

  let loadedJournal: OnboardingApplyJournal | null;
  let journalVersion: number;
  try {
    const record = await journalStore.load();
    loadedJournal = record.journal;
    journalVersion = record.version;
  } catch (err) {
    throw new OnboardingApplyReadError(
      "journal",
      "Couldn't load your setup progress. Try again.",
      err,
    );
  }

  let journal: OnboardingApplyJournal =
    loadedJournal ?? createEmptyOnboardingJournal(proposal.run_id);
  const persistJournal = async () => {
    const saved = await journalStore.save(journal, journalVersion);
    journalVersion = saved.version;
    journal = saved.journal ?? journal;
  };

  // Claim the current journal version via optimistic concurrency BEFORE any
  // mutations (projects, bots, docs, UI). If a second window started with the
  // same version, its claim immediately fails with 409 version_conflict before
  // creating a single bot.
  journal = {
    ...journal,
    updated_at: new Date().toISOString(),
  };
  await persistJournal();

  const journaledBotIds = new Set<string>(
    Object.values(loadedJournal?.bots ?? {})
      .map((entry) => entry.bot_id)
      .filter((id): id is string => Boolean(id)),
  );
  // A second setup is known by the account, not only by how the screen was
  // opened: on a new computer the same person starts at the first-run screen.
  const finishedBefore = Boolean(loadedJournal?.completed_at);
  const rerun = input.rerun === true || finishedBefore;
  // A setup that broke off is finished, not kept half-made: people who come from
  // the classic version open their first one as `rerun` too.
  const keptBotIds = new Set(
    [...(input.keepBotIds ?? [])].filter((id) => finishedBefore || !journaledBotIds.has(id)),
  );
  const preExistingHumanBots = existingBots.filter((b) => !journaledBotIds.has(b.id));
  const hadPreExistingHumanBots = preExistingHumanBots.length > 0;

  const existingBotById = new Map<string, BotProfile>(existingBots.map((b) => [b.id, b] as const));
  const existingMatchesByName = new Map<string, BotProfile[]>();
  const takenNameKeys = new Set<string>();
  for (const bot of existingBots) {
    const key = botNameKey(bot.name);
    takenNameKeys.add(key);
    const list = existingMatchesByName.get(key) ?? [];
    list.push(bot);
    existingMatchesByName.set(key, list);
  }

  // ── Step 1: Projects → Auto-Unigit ────────────────────────────────────────
  report("projects", "Turning on project sync…", 0);
  let syncedProjectCount = 0;
  let projectsHadError = false;
  const skippedProjects: string[] = [];
  const syncedProjectIds = new Set<ProjectId>();
  if (deps.enableProjectSync && (deps.findLocalProjectIdByPath || deps.createLocalProject)) {
    for (const project of proposal.projects ?? []) {
      const projectPath = typeof project?.path === "string" ? project.path.trim() : "";
      const projectSlug = typeof project?.slug === "string" ? project.slug.trim() : "";
      if (!projectPath || !projectSlug) continue;
      const projectKey = onboardingProjectSelectionKey(project);
      const selected =
        projectKey in selections.projectAutoUnigit
          ? selections.projectAutoUnigit[projectKey] === true
          : selections.projectAutoUnigit[projectSlug] === true;
      if (!selected) continue;
      try {
        let localProjectId =
          deps.findLocalProjectIdByPath?.(projectPath, project.environment_id) ?? null;
        if (!localProjectId && deps.createLocalProject) {
          localProjectId = await deps.createLocalProject({
            path: projectPath,
            title: project.name,
            environmentId: project.environment_id,
          });
        }
        if (!localProjectId) {
          skippedProjects.push(project.name);
          warnings.push(
            `Project sync skipped for ${project.name}: target computer is not available`,
          );
          continue;
        }
        if (syncedProjectIds.has(localProjectId)) continue;
        const answer = input.projectKeys?.[projectKey];
        if (answer) await deps.chooseProjectKeys?.(localProjectId, answer);
        const enabled = await deps.enableProjectSync(localProjectId);
        if (enabled === false) {
          skippedProjects.push(project.name);
          warnings.push(
            `Project sync skipped for ${project.name}: target computer disconnected`,
          );
          continue;
        }
        syncedProjectIds.add(localProjectId);
        syncedProjectCount += 1;
      } catch (err) {
        projectsHadError = true;
        skippedProjects.push(project.name);
        warnings.push(
          `Project sync skipped for ${project.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }
  if (!projectsHadError && !journal.projects_done) {
    journal = { ...journal, projects_done: true, updated_at: new Date().toISOString() };
    await persistJournal();
  }

  // ── Step 2: Create / Resume Onboarding Bots via Journal ──────────────────
  report("bots", "Creating bots…", 1);
  const botIdByTempId: Record<string, string> = {};
  const proposalKeyByTempId = assignProposalKeysForProposal(
    proposal.bots.map((b) => {
      const ov = selections.bots[b.temp_id];
      return {
        temp_id: b.temp_id,
        is_main: b.is_main,
        name: ov?.name?.trim() || b.name,
        role: ov?.role?.trim() || b.role,
        projects: sanitizeOnboardingProjects(ov?.projects ?? b.projects),
      };
    }),
  );
  const createdBotIds: string[] = [];
  const onboardingOwnedBotIds = new Set<string>();
  const newlyCreatedBotIds = new Set<string>();
  const claimedBotIdsInRun = new Set<string>();
  const skippedBots: string[] = [];
  const claimedKeysInRun = new Set<string>();
  let skippedMainFallbackBotId: string | null = null;

  for (const proposed of proposal.bots) {
    const proposalKey = proposalKeyByTempId.get(proposed.temp_id) ?? proposalKeyForBot(proposed);
    const override = selections.bots[proposed.temp_id];

    if (!proposed.is_main && override?.included === false) {
      const prevEntry = journal.bots[proposalKey];
      journal = upsertBotJournalEntry(journal, {
        proposal_key: proposalKey,
        bot_id: prevEntry?.bot_id ?? null,
        bot_name: override.name?.trim() || proposed.name,
        status: "skipped_by_user",
        completed_steps: prevEntry?.completed_steps ?? [],
        ...(prevEntry?.starter_doc_id !== undefined
          ? { starter_doc_id: prevEntry.starter_doc_id }
          : {}),
        ...(prevEntry?.widget_doc_id !== undefined
          ? { widget_doc_id: prevEntry.widget_doc_id }
          : {}),
        updated_at: new Date().toISOString(),
      });
      await persistJournal();
      continue;
    }

    const requestedName = (override?.name?.trim() || proposed.name).trim();
    const requestedKey = botNameKey(requestedName);
    const role = override?.role?.trim() || proposed.role;
    const projects = sanitizeOnboardingProjects(override?.projects ?? proposed.projects);
    const { allowed_computers: allowedComputers, personal_mac_ids: ownComputers } =
      newBotComputers(proposed.allowed_computers, input.computers, override?.allowed_computers);
    // A computer the person took away can't stay the one the bot works on.
    const proposedHand = sanitizeOnboardingDefaultHand(proposed.default_hand);
    const defaultHand = allowedComputers.includes(proposedHand) ? proposedHand : "ephemeral";
    const chosenConnectors = override?.connectors ?? proposed.connectors;
    const connectors = deps.connectorGrants?.(chosenConnectors) ?? chosenConnectors;
    const routingRules = resolveBotRoutingRules(
      proposed,
      override?.modelPick ?? null,
      deps.accountAiSetup,
      deps.aiPlans,
    );
    const workspacePaths = buildBotWorkspacePaths(projects, projectPathBySlug);
    const hasWorkspacePaths = Object.keys(workspacePaths).length > 0;

    let journalEntry = journal.bots[proposalKey];
    let journaledBot =
      journalEntry?.bot_id ? existingBotById.get(journalEntry.bot_id) : undefined;

    // On explicit rerun, if a journal-owned specialist gained newly discovered
    // projects (so its canonical `"proj:..."` key grew), match that exact
    // onboarding-owned bot ONLY when it is already in the journal, has the same
    // name, is unclaimed in this run, and shares at least one project (or both
    // are project-less). Human bots (absent from the journal) and specialists
    // with disjoint projects are NEVER matched.
    if ((!journaledBot || !journalEntry) && rerun && !proposed.is_main) {
      const matchedPrevEntry = Object.values(journal.bots).find((candidate) => {
        if (!candidate.bot_id || claimedBotIdsInRun.has(candidate.bot_id)) return false;
        const candidateBot = existingBotById.get(candidate.bot_id);
        if (!candidateBot) return false;
        if (botNameKey(candidate.bot_name) !== requestedKey) return false;
        const existingProjs = sanitizeOnboardingProjects(candidateBot.projects);
        if (existingProjs.length === 0 && projects.length === 0) return true;
        return existingProjs.some((slug) => projects.includes(slug));
      });
      if (matchedPrevEntry?.bot_id) {
        const matchedBot = existingBotById.get(matchedPrevEntry.bot_id);
        if (matchedBot) {
          journal = upsertBotJournalEntry(journal, {
            ...matchedPrevEntry,
            proposal_key: proposalKey,
            updated_at: new Date().toISOString(),
          });
          await persistJournal();
          journalEntry = journal.bots[proposalKey];
          journaledBot = matchedBot;
        }
      }
    }

    if (journaledBot && journalEntry) {
      // Bot was created by onboarding (matched via journal, never by name).
      let targetBot = journaledBot;
      onboardingOwnedBotIds.add(targetBot.id);
      claimedBotIdsInRun.add(targetBot.id);
      claimedKeysInRun.add(botNameKey(targetBot.name));

      if (rerun && (finishedBefore || hasBotCompletedStep(journalEntry, "profile"))) {
        // The person's bot stays as they left it: a computer or project they
        // took away must not come back with a second setup. Everything setup
        // could still write is settled here for good.
        const settled = keptBotIds.has(targetBot.id)
          ? ALL_ONBOARDING_BOT_STEPS
          : (["profile", "projects"] as const);
        const before = journalEntry;
        for (const step of settled) {
          journal = markBotStepCompleted(journal, proposalKey, step);
        }
        if (settled.some((step) => !hasBotCompletedStep(before, step))) await persistJournal();
      } else if (!hasBotCompletedStep(journalEntry, "profile")) {
        // Legacy/interrupted journal entry before profile completed: finish it now.
        const updated = await client.updateBot(targetBot.id, {
          role,
          instruction: proposed.instruction,
          projects,
          ...(hasWorkspacePaths ? { workspace_paths: workspacePaths } : {}),
          allowed_computers: allowedComputers,
          personal_mac_ids: ownComputers,
          default_hand: defaultHand,
          connectors,
          allowed_secrets: {},
          character: proposed.character,
          duties: proposed.duties,
          ...(routingRules ? { routing_rules: routingRules } : {}),
        });
        targetBot = updated ?? targetBot;
        existingBotById.set(targetBot.id, targetBot);
        journal = markBotStepCompleted(journal, proposalKey, "profile");
        journal = markBotStepCompleted(journal, proposalKey, "projects");
        await persistJournal();
      } else if (!hasBotCompletedStep(journalEntry, "projects")) {
        // First setup, interrupted: additive projects/computers/workspace_paths from fresh bot data; never touch secrets/role/instruction.
        const freshList = await client.listBots().catch(() => null);
        const freshMatch = freshList?.find((b) => b.id === targetBot.id) ?? targetBot;
        targetBot = freshMatch;

        const existingProjects = freshMatch.projects ?? [];
        const hasAllProjectsWildcard = existingProjects.includes("*");
        const mergedProjects = hasAllProjectsWildcard
          ? existingProjects
          : Array.from(new Set([...existingProjects, ...projects]));
        const addedProjects =
          !hasAllProjectsWildcard && mergedProjects.length > existingProjects.length;

        const existingComputers = freshMatch.allowed_computers ?? [];
        const mergedComputers = Array.from(new Set([...existingComputers, ...allowedComputers]));
        const addedComputers = mergedComputers.length > existingComputers.length;

        const existingWorkspacePaths = freshMatch.workspace_paths ?? {};
        const addedWorkspacePaths: Record<string, string> = {};
        for (const [slug, dirPath] of Object.entries(workspacePaths)) {
          if (!existingWorkspacePaths[slug]) {
            addedWorkspacePaths[slug] = dirPath;
          }
        }
        const hasAddedWorkspacePaths = Object.keys(addedWorkspacePaths).length > 0;

        if (addedProjects || addedComputers || hasAddedWorkspacePaths) {
          const updated = await client.updateBot(freshMatch.id, {
            ...(addedProjects ? { projects: mergedProjects } : {}),
            ...(addedComputers
              ? {
                  allowed_computers: mergedComputers,
                  personal_mac_ids: [
                    ...new Set([...(freshMatch.personal_mac_ids ?? []), ...ownComputers]),
                  ],
                }
              : {}),
            ...(hasAddedWorkspacePaths
              ? { workspace_paths: { ...existingWorkspacePaths, ...addedWorkspacePaths } }
              : {}),
          });
          targetBot = updated ?? targetBot;
          existingBotById.set(targetBot.id, targetBot);
        }
        journal = markBotStepCompleted(journal, proposalKey, "projects");
        await persistJournal();
      }

      botIdByTempId[proposed.temp_id] = targetBot.id;
      createdBotIds.push(targetBot.id);
      continue;
    }

    // Not owned by this journal entry: check whether an existing (human or pre-journal) bot
    // already holds this name. If so, NEVER modify it and NEVER create a numbered duplicate.
    const existingMatches = existingMatchesByName.get(requestedKey) ?? [];
    if (existingMatches.length > 0) {
      skippedBots.push(requestedName);
      warnings.push(`Skipped ${requestedName}: a bot with that name already exists`);
      if (proposed.is_main && existingMatches[0]) {
        skippedMainFallbackBotId = existingMatches[0].id;
      }
      journal = upsertBotJournalEntry(journal, {
        proposal_key: proposalKey,
        bot_id: null,
        bot_name: requestedName,
        status: "skipped_existing_name",
        completed_steps: [],
        updated_at: new Date().toISOString(),
      });
      await persistJournal();
      continue;
    }

    // Create a brand-new bot atomically in ONE request (Contract G §3):
    // final projects, allowed_computers (never ["*"]), allowed_secrets: {},
    // workspace_paths, default_hand, connectors, instruction, and deterministic
    // idempotency_key — never creating with ["*"] followed by a second PATCH.
    const createName = claimedKeysInRun.has(requestedKey)
      ? pickUniqueBotName(requestedName, takenNameKeys)
      : requestedName;
    const createKey = botNameKey(createName);
    takenNameKeys.add(createKey);
    claimedKeysInRun.add(createKey);

    const targetBot = await client.createBot({
      idempotency_key: botIdempotencyKey(proposalKey),
      name: createName,
      emoji: proposed.emoji,
      role,
      instruction: proposed.instruction,
      projects,
      allowed_computers: allowedComputers,
      personal_mac_ids: ownComputers,
      allowed_secrets: {},
      ...(hasWorkspacePaths ? { workspace_paths: workspacePaths } : {}),
      default_hand: defaultHand,
      connectors,
      character: proposed.character,
      duties: proposed.duties,
      ...(routingRules ? { routing_rules: routingRules } : {}),
      start_onboarding: false,
      lang: quiz.lang,
    });

    existingBotById.set(targetBot.id, targetBot);
    onboardingOwnedBotIds.add(targetBot.id);
    newlyCreatedBotIds.add(targetBot.id);
    claimedBotIdsInRun.add(targetBot.id);
    journal = upsertBotJournalEntry(journal, {
      proposal_key: proposalKey,
      bot_id: targetBot.id,
      bot_name: targetBot.name,
      status: "in_progress",
      completed_steps: ["profile", "projects"],
      updated_at: new Date().toISOString(),
    });
    await persistJournal();

    botIdByTempId[proposed.temp_id] = targetBot.id;
    createdBotIds.push(targetBot.id);
  }

  const mainProposalKey = proposalKeyForBot(mainProposedBot);
  const mainJournalEntry = journal.bots[mainProposalKey];
  const mainBotOwned = Boolean(
    mainJournalEntry?.bot_id && onboardingOwnedBotIds.has(mainJournalEntry.bot_id),
  );
  const mainBotId =
    (mainBotOwned ? mainJournalEntry?.bot_id : null) ??
    botIdByTempId[proposal.first_dialog.main_bot_temp_id] ??
    skippedMainFallbackBotId ??
    createdBotIds[0] ??
    existingBots[0]?.id ??
    "";
  if (!mainBotId) {
    throw new Error("Couldn't set up the main bot. Try again.");
  }
  const preserveExistingWorkspace = rerun || hadPreExistingHumanBots;

  const includedProposedBots = proposal.bots.filter((bot) => {
    if (bot.is_main) return true;
    return selections.bots[bot.temp_id]?.included !== false;
  });

  // ── Step 2b: Projects for bots the person already has ────────────────────
  // Added to a fresh read of the bot, so a project given to it meanwhile stays,
  // and a retry changes nothing. Computers, apps and models are never touched.
  const extendedBotIds: string[] = [];
  const missedProjects: { botName: string; projects: readonly string[] }[] = [];
  for (const extension of proposal.bot_extensions ?? []) {
    const bot = existingBotById.get(extension.bot_id);
    const wanted = (selections.extensions?.[extension.bot_id] ?? extension.projects).filter(
      (slug) => extension.projects.includes(slug),
    );
    if (!bot || wanted.length === 0) continue;
    const added = bot.projects.includes("*")
      ? []
      : wanted.filter((slug) => !bot.projects.includes(slug));
    if (added.length > 0) {
      try {
        const updated = await client.updateBot(bot.id, {
          projects: [...bot.projects, ...added],
          workspace_paths: {
            ...buildBotWorkspacePaths(added, projectPathBySlug),
            ...bot.workspace_paths,
          },
        });
        existingBotById.set(bot.id, updated);
      } catch (err) {
        warnings.push(
          `${bot.name} didn’t get ${added.join(", ")}: ${err instanceof Error ? err.message : String(err)}`,
        );
        missedProjects.push({ botName: bot.name, projects: added });
        continue;
      }
    }
    extendedBotIds.push(bot.id);
  }
  input.onBots?.({ mainBotId, botIdByTempId: { ...botIdByTempId } });

  // ── Step 3: Seed Memory & Quiet Starter Schedules (journal-tracked) ──────
  report("memory_schedules", "Saving memory and schedules…", 2);
  for (const proposed of includedProposedBots) {
    const proposalKey = proposalKeyByTempId.get(proposed.temp_id) ?? proposalKeyForBot(proposed);
    const botId = botIdByTempId[proposed.temp_id];
    const entry = journal.bots[proposalKey];
    if (!botId || !entry || entry.bot_id !== botId || !onboardingOwnedBotIds.has(botId)) continue;

    if (!hasBotCompletedStep(entry, "memory")) {
      let existingFactTexts = new Set<string>();
      try {
        const mem = await client.getMemory(botId);
        existingFactTexts = new Set(
          Object.values(mem.scopes).flatMap((s) => s.facts.map((f) => f.text.trim())),
        );
      } catch {
        // Proceed even if memory isn't readable yet.
      }

      let memoryFailed = false;
      for (const fact of proposed.initial_memory_facts) {
        if (existingFactTexts.has(fact.text.trim())) continue;
        try {
          await client.addMemoryFact(botId, {
            scope: fact.scope,
            kind: fact.kind,
            text: fact.text,
          });
        } catch (err) {
          memoryFailed = true;
          warnings.push(
            `Memory fact skipped for ${proposed.name}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (!memoryFailed) {
        journal = markBotStepCompleted(journal, proposalKey, "memory");
        await persistJournal();
      }
    }

    if (!hasBotCompletedStep(journal.bots[proposalKey], "schedules")) {
      let existingScheduleNames = new Set<string>();
      try {
        const schedules = await client.listSchedules(botId);
        existingScheduleNames = new Set(schedules.map((s) => s.name.trim().toLowerCase()));
      } catch {
        // Proceed
      }

      let schedulesFailed = false;
      for (const schedule of proposed.starter_schedules) {
        if (schedule.enabled !== true) continue;
        if (selections.bots[proposed.temp_id]?.skipped_schedules?.includes(schedule.name)) continue;
        if (existingScheduleNames.has(schedule.name.trim().toLowerCase())) continue;
        try {
          await client.createSchedule(botId, {
            name: schedule.name,
            cron: schedule.cron,
            timezone: schedule.timezone,
            label: schedule.label,
            prompt: schedule.prompt,
            enabled: true,
          });
        } catch (err) {
          schedulesFailed = true;
          warnings.push(
            `Schedule skipped for ${proposed.name}: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
      if (!schedulesFailed) {
        journal = markBotStepCompleted(journal, proposalKey, "schedules");
        await persistJournal();
      }
    }
  }

  if (input.withoutGreeting === true && mainBotOwned) {
    for (const step of ["docs", "welcome"] as const) {
      journal = markBotStepCompleted(journal, mainProposalKey, step);
    }
  }

  // ── Step 4: Create Starter Doc & Optional AI Mini-Widget Doc ─────────────
  report("starter_docs", "Creating the starter doc and widgets…", 3);
  for (const proposed of includedProposedBots) {
    if (proposed.is_main) continue;
    const proposalKey = proposalKeyByTempId.get(proposed.temp_id) ?? proposalKeyForBot(proposed);
    const entry = journal.bots[proposalKey];
    if (entry?.bot_id && onboardingOwnedBotIds.has(entry.bot_id) && !hasBotCompletedStep(entry, "docs")) {
      journal = markBotStepCompleted(journal, proposalKey, "docs");
    }
  }

  let starterDocId: string | null = journal.bots[mainProposalKey]?.starter_doc_id ?? null;
  let widgetDocId: string | null = journal.bots[mainProposalKey]?.widget_doc_id ?? null;
  const starterSpec = proposal.first_dialog.starter_doc;
  const aiMiniWidget = proposal.workspace_ui.starter_widgets.find((w, idx) => {
    const key = w.html_doc?.key ?? `${w.block_type}:${idx}`;
    return w.kind === "ai_mini_widget" && w.html_doc && selections.includedWidgets[key] !== false;
  });

  if (mainBotOwned && !hasBotCompletedStep(journal.bots[mainProposalKey], "docs")) {
    let existingDocs: readonly { readonly id: string; readonly title: string }[] = [];
    try {
      existingDocs = await client.listDocs(mainBotId);
    } catch {
      existingDocs = [];
    }

    let docsFailed = false;
    const existingStarterDoc = existingDocs.find(
      (d) => d.title.trim().toLowerCase() === starterSpec.title.trim().toLowerCase(),
    );
    if (existingStarterDoc) {
      starterDocId = existingStarterDoc.id;
    } else {
      try {
        const created = await client.createDoc(mainBotId, {
          title: starterSpec.title,
          kind: starterSpec.kind,
          content: starterSpec.content,
          updated_by: "bot",
        });
        starterDocId = created.id;
      } catch (err) {
        docsFailed = true;
        warnings.push(`Starter doc skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }

    if (aiMiniWidget?.html_doc) {
      const existingWidgetDoc = existingDocs.find(
        (d) => d.title.trim().toLowerCase() === aiMiniWidget.html_doc!.title.trim().toLowerCase(),
      );
      if (existingWidgetDoc) {
        widgetDocId = existingWidgetDoc.id;
      } else {
        try {
          const created = await client.createDoc(mainBotId, {
            title: aiMiniWidget.html_doc.title,
            kind: "html",
            content: aiMiniWidget.html_doc.html,
            updated_by: "bot",
          });
          widgetDocId = created.id;
        } catch (err) {
          docsFailed = true;
          warnings.push(
            `Mini-widget doc skipped: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    }

    if (!docsFailed) {
      journal = markBotStepCompleted(journal, mainProposalKey, "docs", {
        starter_doc_id: starterDocId,
        widget_doc_id: widgetDocId,
      });
      await persistJournal();
    }
  } else {
    await persistJournal();
  }

  // ── Step 5: Seed First Live Interactive HTML Dialog ──────────────────────
  report("welcome_dialog", "Preparing the first chat…", 4);
  for (const proposed of includedProposedBots) {
    if (proposed.is_main) continue;
    const proposalKey = proposalKeyByTempId.get(proposed.temp_id) ?? proposalKeyForBot(proposed);
    const entry = journal.bots[proposalKey];
    if (entry?.bot_id && onboardingOwnedBotIds.has(entry.bot_id) && !hasBotCompletedStep(entry, "welcome")) {
      journal = markBotStepCompleted(journal, proposalKey, "welcome");
    }
  }

  if (mainBotOwned && !hasBotCompletedStep(journal.bots[mainProposalKey], "welcome")) {
    if (typeof client.requestEndpoint === "function") {
      const htmlBlock: BotHtmlBlock = {
        kind: "html",
        id: proposal.first_dialog.welcome_message.html_block.id,
        title: proposal.first_dialog.welcome_message.html_block.title,
        html: proposal.first_dialog.welcome_message.html_block.html,
        height: proposal.first_dialog.welcome_message.html_block.height,
        ...(starterDocId ? { open_in_panel_doc_id: starterDocId } : {}),
      };
      const blocks: (BotHtmlBlock | BotArtifactBlock)[] = [htmlBlock];
      if (starterDocId) {
        blocks.push({
          kind: "artifact",
          id: `onb-art-${proposal.run_id}`,
          doc_id: starterDocId,
          title: starterSpec.title,
          doc_kind: starterSpec.kind,
          action: "created",
        });
      }
      const panelAction: BotPanelAction | undefined = starterDocId
        ? {
            action: "open",
            doc_id: starterDocId,
            title: starterSpec.title,
            kind: starterSpec.kind,
          }
        : undefined;

      try {
        await client.requestEndpoint(`/v1/bots/${encodeURIComponent(mainBotId)}/messages/record`, {
          method: "POST",
          body: JSON.stringify({
            id: `onb_welcome_${proposal.run_id}`,
            sender: "bot",
            surface: "onboarding",
            text: proposal.first_dialog.welcome_message.text,
            blocks,
            ...(panelAction ? { panel_action: panelAction } : {}),
          }),
        });
        journal = markBotStepCompleted(journal, mainProposalKey, "welcome");
        await persistJournal();
      } catch (err) {
        if (isHttpUnsupportedError(err)) {
          // Older uno-fluid-bot without extended /messages/record: do not block completion.
          journal = markBotStepCompleted(journal, mainProposalKey, "welcome");
          await persistJournal();
        } else {
          warnings.push(
            `Welcome dialog skipped: ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }
    } else {
      journal = markBotStepCompleted(journal, mainProposalKey, "welcome");
      await persistJournal();
    }
  }

  // ── Step 6: Configure Workspace UI ───────────────────────────────────────
  report("workspace_ui", "Setting up Home and pins…", 5);
  let workspaceUiFailed = false;
  if (!journal.workspace_ui_done || rerun || newlyCreatedBotIds.size > 0) {
    try {
      // Never assume an empty layout when reading `workspace:ui:v1` fails:
      // abort the workspace_ui step so existing folder pins are never wiped.
      const currentUi = await client.getWorkspaceUI();
      if (!currentUi || typeof currentUi !== "object") {
        throw new Error("Couldn't read current workspace layout");
      }
      const nowIso = new Date().toISOString();

      const newPins: PinnedItem[] = [];
      // A folder the person unpinned must not come back with a second setup.
      const proposedPins = finishedBefore ? [] : proposal.workspace_ui.pinned_items;
      proposedPins.forEach((pin, idx) => {
        const key = onboardingPinSelectionKey(pin, idx);
        if (selections.includedPins[key] === false) return;
        if (pin.kind === "doc") {
          const resolvedBotId = (pin.bot_temp_id && botIdByTempId[pin.bot_temp_id]) || mainBotId;
          const resolvedDocId =
            pin.doc_key === starterSpec.key
              ? starterDocId
              : pin.doc_key === aiMiniWidget?.html_doc?.key
                ? widgetDocId
                : null;
          if (!resolvedDocId) return;
          newPins.push({
            id: `onb-pin-doc-${resolvedDocId}`,
            kind: "doc",
            label: pin.label,
            ...(pin.subtitle ? { subtitle: pin.subtitle } : {}),
            bot_id: resolvedBotId,
            doc_id: resolvedDocId,
            pinned_by: "bot",
            created_at: nowIso,
          });
        } else if (pin.kind === "folder" && pin.path) {
          const envSlug = (pin.env_id ?? "env").toLowerCase().replace(/[^a-z0-9]+/g, "-");
          newPins.push({
            id: `onb-pin-folder-${idx}-${envSlug}-${pin.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
            kind: "folder",
            label: pin.label,
            ...(pin.subtitle ? { subtitle: pin.subtitle } : {}),
            path: pin.path,
            ...(pin.env_id ? { env_id: pin.env_id } : {}),
            pinned_by: "bot",
            created_at: nowIso,
          });
        }
      });

      const pinIdentity = (
        p: Pick<PinnedItem, "kind" | "doc_id" | "path" | "env_id" | "url" | "id">,
      ) =>
        p.kind === "folder" || p.kind === "file"
          ? `${p.kind}:${p.env_id ?? ""}::${p.path ?? p.id}`
          : `${p.kind}:${p.doc_id ?? p.path ?? p.url ?? p.id}`;
      const existingPins = currentUi.pinned_items ?? [];
      const existingPinKeys = new Set(existingPins.map(pinIdentity));
      const mergedPins = [
        ...existingPins,
        ...newPins.filter((p) => !existingPinKeys.has(pinIdentity(p))),
      ];

      const existingHome = currentUi.home ?? [];
      const addedHomeBlocks: WorkspaceBlock[] = [];
      if (
        !preserveExistingWorkspace &&
        mainBotOwned &&
        widgetDocId &&
        aiMiniWidget &&
        !existingHome.some((b) => b.type === "bot-doc" && b.doc_id === widgetDocId)
      ) {
        addedHomeBlocks.push({
          id: `onb-widget-${widgetDocId}`,
          type: "bot-doc",
          label: aiMiniWidget.label,
          size: aiMiniWidget.size,
          bot_id: mainBotId,
          doc_id: widgetDocId,
        });
      }

      const existingOrder = currentUi.bot_order ?? existingBots.map((b) => b.id);
      const newlyCreatedIdsList = createdBotIds.filter((id) => newlyCreatedBotIds.has(id));
      const orderedBots = preserveExistingWorkspace
        ? Array.from(new Set([...existingOrder, ...newlyCreatedIdsList]))
        : Array.from(new Set([mainBotId, ...createdBotIds, ...existingOrder]));
      const orderChanged =
        !preserveExistingWorkspace ||
        orderedBots.length !== existingOrder.length ||
        orderedBots.some((id, idx) => id !== existingOrder[idx]);
      const pinsAdded = mergedPins.length > existingPins.length;

      if (!preserveExistingWorkspace || orderChanged || pinsAdded || addedHomeBlocks.length > 0) {
        const patch: WorkspaceUIPatch = {
          ...(preserveExistingWorkspace || !proposal.workspace_ui.preset
            ? {}
            : { preset: proposal.workspace_ui.preset }),
          ...(orderChanged ? { bot_order: orderedBots } : {}),
          ...(pinsAdded || !preserveExistingWorkspace ? { pinned_items: mergedPins } : {}),
          ...(addedHomeBlocks.length > 0 ? { home: [...existingHome, ...addedHomeBlocks] } : {}),
          // Setup's own layout: a "Preset: founder · Undo" row would name a
          // choice the person was never asked about.
          changed_by: { kind: "user", label: "Setup" },
          summary: "Workspace set up by Uno Auto-Setup",
        };

        await client.patchWorkspaceUI(patch);
        await (deps.refreshUi ? deps.refreshUi() : refreshWorkspaceUI());
      }
      journal = { ...journal, workspace_ui_done: true, updated_at: new Date().toISOString() };
      await persistJournal();
    } catch (err) {
      if (isOnboardingJournalVersionConflictError(err)) {
        throw err;
      }
      workspaceUiFailed = true;
      warnings.push(
        `Workspace UI patch failed: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // Best-effort sync of proactive settings (Morning Brief + Quiet Hours + Primary Bot)
  if (
    deps.syncProactivePreferences &&
    !keptBotIds.has(mainBotId) &&
    (mainBotOwned || !hadPreExistingHumanBots)
  ) {
    await deps.syncProactivePreferences({ primaryBotId: mainBotId, quiz }).catch(() => undefined);
  }

  // ── Step 7: Register Desktop Summon Shortcuts (Electron only) ────────────
  report("shortcuts", "Saving shortcuts…", 6);
  const hasDesktopBridge = Boolean(
    typeof window !== "undefined" &&
      window.desktopBridge?.summon &&
      typeof window.desktopBridge.summon.getState === "function" &&
      typeof window.desktopBridge.summon.setShortcuts === "function",
  );
  const shortcutEntries: Array<{
    readonly proposalKey: string;
    readonly botId: string;
    readonly shortcut: string;
  }> = [];

  for (const proposed of includedProposedBots) {
    const proposalKey = proposalKeyByTempId.get(proposed.temp_id) ?? proposalKeyForBot(proposed);
    const botId = botIdByTempId[proposed.temp_id];
    const entry = journal.bots[proposalKey];
    if (!botId || !entry || entry.bot_id !== botId || !onboardingOwnedBotIds.has(botId)) continue;
    if (hasBotCompletedStep(entry, "shortcut")) continue;

    const shortcut = selections.bots[proposed.temp_id]?.shortcut?.trim();
    if (!shortcut || (!deps.registerDesktopShortcut && !hasDesktopBridge)) {
      journal = markBotStepCompleted(journal, proposalKey, "shortcut");
      continue;
    }
    shortcutEntries.push({ proposalKey, botId, shortcut });
  }

  if (deps.registerDesktopShortcut) {
    for (const entry of shortcutEntries) {
      try {
        await deps.registerDesktopShortcut(entry.botId, entry.shortcut);
        journal = markBotStepCompleted(journal, entry.proposalKey, "shortcut");
      } catch (err) {
        warnings.push(
          `Shortcut skipped for ${entry.botId}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  } else if (shortcutEntries.length > 0) {
    try {
      await registerDesktopBotShortcutsViaBridge(shortcutEntries);
      for (const entry of shortcutEntries) {
        journal = markBotStepCompleted(journal, entry.proposalKey, "shortcut");
      }
    } catch (err) {
      warnings.push(
        `Shortcuts skipped: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }
  await persistJournal();

  // ── Step 8: Mark Onboarding Complete (only when journal is 100% done) ────
  const allProposalKeys = proposal.bots.map(
    (b) => proposalKeyByTempId.get(b.temp_id) ?? proposalKeyForBot(b),
  );
  const completed =
    !workspaceUiFailed &&
    missedProjects.length === 0 &&
    isOnboardingJournalComplete(journal, allProposalKeys);

  if (completed) {
    report("complete", "Opening your workspace…", 7);
    if (!journal.completed_at) {
      journal = {
        ...journal,
        completed_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      await persistJournal();
    }
    if (deps.completeOnboardingSettings) {
      await deps.completeOnboardingSettings();
    }
    const notes: string[] = [];
    if (skippedBots.length > 0) {
      notes.push(`kept existing ${skippedBots.join(", ")}`);
    }
    if (skippedProjects.length > 0) {
      notes.push(`skipped sync for ${skippedProjects.join(", ")}`);
    }
    report("complete", notes.length > 0 ? `Done · ${notes.join(" · ")}` : "Done", 8);
  } else {
    report("complete", "Some setup steps didn't finish. Retry to complete setup.", 7);
  }

  return {
    completed,
    mainBotId,
    starterDocId,
    widgetDocId,
    createdBotIds,
    keptBotIds: [...keptBotIds],
    extendedBotIds,
    missedProjects,
    botIdByTempId,
    syncedProjectCount,
    skippedProjects,
    skippedBots,
    warnings,
    journal,
  };
}
