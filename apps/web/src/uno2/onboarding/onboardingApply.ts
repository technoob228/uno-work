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

import {
  type AiPick,
  type AiSetup,
  botRulesWithRow,
  withPick,
  type YourAiPlan,
} from "../aiSetup.logic";
import { type FluidBotsClient, getSharedFluidBotsClient } from "../fluidBotsClient";
import type {
  BotArtifactBlock,
  BotHtmlBlock,
  BotPanelAction,
  BotProfile,
  BotRoutingRule,
  PinnedItem,
  WorkspaceBlock,
  WorkspaceUIPatch,
} from "../types";
import { enqueueSummonShortcutsWrite } from "../useSummonShortcuts";
import { refreshWorkspaceUI, useWorkspaceUiStore } from "../workspaceUiStore";
import {
  onboardingProjectSelectionKey,
  type OnboardingProposalV1,
  type OnboardingProposedBot,
  type OnboardingQuizAnswers,
  type OnboardingScanManifestV1,
} from "./onboardingContract";
import { normalizeOnboardingProjectPath } from "./onboardingProjectSync";

export interface OnboardingBotReviewOverride {
  readonly included: boolean;
  readonly name: string;
  readonly role: string;
  readonly projects: readonly string[];
  readonly allowed_computers: readonly string[];
  readonly connectors: readonly string[];
  readonly modelPick: AiPick | null;
  readonly shortcut: string | null;
}

export interface OnboardingReviewSelections {
  readonly bots: Readonly<Record<string, OnboardingBotReviewOverride>>;
  readonly projectAutoUnigit: Readonly<Record<string, boolean>>;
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
  readonly enableProjectSync?: (projectId: ProjectId) => Promise<void>;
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
}

export interface ApplyOnboardingProposalInput {
  readonly proposal: OnboardingProposalV1;
  readonly selections: OnboardingReviewSelections;
  readonly quiz: OnboardingQuizAnswers;
  readonly manifests?: readonly OnboardingScanManifestV1[];
  readonly rerun?: boolean;
  readonly onProgress?: (progress: OnboardingApplyProgress) => void;
  readonly deps?: OnboardingApplyDeps;
}

export interface ApplyOnboardingProposalResult {
  readonly mainBotId: string;
  readonly starterDocId: string | null;
  readonly widgetDocId: string | null;
  readonly createdBotIds: readonly string[];
  readonly botIdByTempId: Readonly<Record<string, string>>;
  readonly syncedProjectCount: number;
  readonly skippedProjects: readonly string[];
  readonly warnings: readonly string[];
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
    const chatSlot = withPick(accountSetup, "chat", modelPick, plans).chat;
    const withWork = botRulesWithRow([], "work", workSlot, accountSetup, plans);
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

/** Collects every occupied canonical shortcut from desktop summon settings (global + all bots). */
export function collectOccupiedSummonShortcuts(
  config: DesktopSummonShortcutsConfig | null | undefined,
): ReadonlySet<string> {
  const occupied = new Set<string>();
  if (!config) return occupied;
  const add = (raw: unknown) => {
    const clean = normalizeOnboardingShortcut(raw);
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
  options?: { readonly occupiedShortcuts?: ReadonlySet<string> },
): OnboardingReviewSelections {
  const takenShortcuts = new Set<string>();
  for (const raw of options?.occupiedShortcuts ?? []) {
    const clean = normalizeOnboardingShortcut(raw);
    if (clean) takenShortcuts.add(clean);
  }
  const bots: Record<string, OnboardingBotReviewOverride> = {};
  for (const bot of proposal.bots) {
    let shortcut = bot.recommended_shortcut;
    if (shortcut) {
      const normalized = normalizeOnboardingShortcut(shortcut);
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
    projectAutoUnigit[key] = proj.auto_unigit;
  }
  const includedWidgets: Record<string, boolean> = {};
  proposal.workspace_ui.starter_widgets.forEach((widget, idx) => {
    includedWidgets[widget.html_doc?.key ?? `${widget.block_type}:${idx}`] = true;
  });
  const includedPins: Record<string, boolean> = {};
  proposal.workspace_ui.pinned_items.forEach((pin, idx) => {
    includedPins[pin.doc_key ?? pin.path ?? `${pin.kind}:${idx}`] = true;
  });
  return { bots, projectAutoUnigit, includedWidgets, includedPins };
}

export { buildInitialReviewSelections };

function normalizeBotKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

function pickUniqueBotName(baseName: string, takenNameKeys: Set<string>): string {
  const cleanBase = baseName.trim().replace(/\s+/g, " ") || "Bot";
  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const candidate = `${cleanBase} ${suffix}`;
    const key = normalizeBotKey(candidate);
    if (!takenNameKeys.has(key)) {
      takenNameKeys.add(key);
      return candidate;
    }
  }
  const fallback = `${cleanBase} ${Date.now().toString(36)}`;
  takenNameKeys.add(normalizeBotKey(fallback));
  return fallback;
}

function buildProjectPathBySlug(
  proposal: OnboardingProposalV1,
  manifests: readonly OnboardingScanManifestV1[] | undefined,
): Map<string, string> {
  const homeDirByEnv = new Map<string, string>();
  for (const manifest of manifests ?? []) {
    if (!manifest) continue;
    const envId = typeof manifest.environment_id === "string" ? manifest.environment_id.trim() : "";
    const homeDir = typeof manifest.home_dir === "string" ? manifest.home_dir.trim() : "";
    if (envId && homeDir) homeDirByEnv.set(envId, homeDir);
  }

  // Track every distinct (computer, normalizedPath) seen per slug. Because
  // BotProfile.workspace_paths is a flat `Record<slug, path>` without a
  // per-computer dimension, any slug present on multiple computers or multiple
  // distinct folders is ambiguous and must NOT be written into workspace_paths.
  const entriesBySlug = new Map<string, Map<string, string>>();
  const record = (slug: string, environmentId: string, rawPath: string) => {
    const cleanSlug = slug.trim();
    const cleanEnv = environmentId.trim();
    const cleanPath = normalizeOnboardingProjectPath(rawPath, homeDirByEnv.get(cleanEnv));
    if (!cleanSlug || !cleanPath) return;
    const pairKey = `${cleanEnv}::${cleanPath}`;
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

export async function registerDesktopBotShortcutsViaBridge(
  entries: ReadonlyArray<{ readonly botId: string; readonly shortcut: string }>,
  summonOverride?: Pick<DesktopSummonBridge, "getState" | "setShortcuts"> | null,
): Promise<void> {
  if (entries.length === 0) return;
  const summon =
    summonOverride ?? (typeof window !== "undefined" ? window.desktopBridge?.summon : undefined);
  if (
    !summon ||
    typeof summon.getState !== "function" ||
    typeof summon.setShortcuts !== "function"
  ) {
    return;
  }

  await enqueueSummonShortcutsWrite(async () => {
    // Always read fresh config right before writing, mutating only our new bots' keys.
    const currentState = await summon.getState();
    if (!currentState?.shortcuts) return;

    const occupied = new Set(collectOccupiedSummonShortcuts(currentState.shortcuts));
    const nextBotShortcuts: Record<string, string | readonly string[]> = {
      ...currentState.shortcuts.botShortcuts,
    };
    const attemptedByBotId = new Map<string, string>();

    for (const { botId, shortcut } of entries) {
      const clean = normalizeOnboardingShortcut(shortcut);
      if (!botId || !clean) continue;
      const existing = nextBotShortcuts[botId];
      const existingList =
        typeof existing === "string"
          ? [normalizeOnboardingShortcut(existing)].filter(Boolean)
          : Array.isArray(existing)
            ? existing.map((s) => normalizeOnboardingShortcut(s)).filter(Boolean)
            : [];
      // Never overwrite a bot's existing shortcut binding, and never steal an occupied key.
      if (existingList.length > 0) continue;
      if (occupied.has(clean)) continue;
      nextBotShortcuts[botId] = [clean];
      occupied.add(clean);
      attemptedByBotId.set(botId, clean);
    }
    if (attemptedByBotId.size === 0) return;

    const savedState = await summon.setShortcuts({
      ...currentState.shortcuts,
      botShortcuts: nextBotShortcuts,
    });

    // Verify registration results: if any new bot's shortcut was refused by Electron/OS
    // or flagged as duplicate/invalid, re-read fresh config immediately before rollback
    // and remove only the refused new-bot entries that still match what we wrote.
    const registrations = Array.isArray(savedState?.registrations) ? savedState.registrations : [];
    if (registrations.length === 0) return;
    const shortcutsEnabled = savedState.shortcuts?.enabled !== false;
    const refusedBotIds: string[] = [];
    for (const botId of attemptedByBotId.keys()) {
      const reg = registrations.find(
        (r) => r.target.kind === "bot" && r.target.botId === botId,
      );
      if (isRefusedBotRegistration(reg, shortcutsEnabled)) {
        refusedBotIds.push(botId);
      }
    }
    if (refusedBotIds.length === 0) return;

    const latestState = await summon.getState();
    if (!latestState?.shortcuts) return;
    const rolledBackBotShortcuts: Record<string, string | readonly string[]> = {
      ...latestState.shortcuts.botShortcuts,
    };
    let rollbackChanged = false;
    for (const botId of refusedBotIds) {
      const attempted = attemptedByBotId.get(botId);
      const currentBinding = rolledBackBotShortcuts[botId];
      const currentList =
        typeof currentBinding === "string"
          ? [normalizeOnboardingShortcut(currentBinding)].filter(Boolean)
          : Array.isArray(currentBinding)
            ? currentBinding.map((s) => normalizeOnboardingShortcut(s)).filter(Boolean)
            : [];
      if (attempted && currentList.length === 1 && currentList[0] === attempted) {
        delete rolledBackBotShortcuts[botId];
        rollbackChanged = true;
      }
    }
    if (!rollbackChanged) return;

    await summon.setShortcuts({
      ...latestState.shortcuts,
      botShortcuts: rolledBackBotShortcuts,
    });
  });
}

export async function applyOnboardingProposal(
  input: ApplyOnboardingProposalInput,
): Promise<ApplyOnboardingProposalResult> {
  const { proposal, selections, quiz, manifests, rerun = false, onProgress } = input;
  const deps = input.deps ?? {};
  const client = deps.botsClient ?? getSharedFluidBotsClient();
  const warnings: string[] = [];
  const projectPathBySlug = buildProjectPathBySlug(proposal, manifests);

  const report = (stage: OnboardingApplyStage, label: string, completedSteps: number) => {
    onProgress?.({ stage, label, completedSteps, totalSteps: TOTAL_APPLY_STEPS });
  };

  // ── Step 1: Projects → Auto-Unigit ────────────────────────────────────────
  report("projects", "Turning on project sync…", 0);
  let syncedProjectCount = 0;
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
          ? Boolean(selections.projectAutoUnigit[projectKey])
          : Boolean(selections.projectAutoUnigit[projectSlug]);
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
        await deps.enableProjectSync(localProjectId);
        syncedProjectIds.add(localProjectId);
        syncedProjectCount += 1;
      } catch (err) {
        skippedProjects.push(project.name);
        warnings.push(
          `Project sync skipped for ${project.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // ── Step 2: Create / Reuse Bots (idempotent, additive on rerun) ──────────
  report("bots", "Creating bots…", 1);
  let existingBots: readonly BotProfile[] = [];
  try {
    existingBots = await client.listBots();
  } catch {
    existingBots = [];
  }
  const existingMatchesByName = new Map<string, BotProfile[]>();
  const takenNameKeys = new Set<string>();
  for (const bot of existingBots) {
    const key = normalizeBotKey(bot.name);
    takenNameKeys.add(key);
    const list = existingMatchesByName.get(key) ?? [];
    list.push(bot);
    existingMatchesByName.set(key, list);
  }

  const includedProposedBots = proposal.bots.filter((bot) => {
    if (bot.is_main) return true; // Main bot is always included.
    return selections.bots[bot.temp_id]?.included !== false;
  });

  const botIdByTempId: Record<string, string> = {};
  const createdBotIds: string[] = [];
  const newlyCreatedBotIds = new Set<string>();
  const claimedKeysInRun = new Set<string>();

  for (const proposed of includedProposedBots) {
    const override = selections.bots[proposed.temp_id];
    const requestedName = (override?.name?.trim() || proposed.name).trim();
    const requestedKey = normalizeBotKey(requestedName);
    const role = override?.role?.trim() || proposed.role;
    const projects = override?.projects ?? proposed.projects;
    const allowedComputers = override?.allowed_computers ?? proposed.allowed_computers;
    const connectors = override?.connectors ?? proposed.connectors;
    const routingRules = resolveBotRoutingRules(
      proposed,
      override?.modelPick ?? null,
      deps.accountAiSetup,
      deps.aiPlans,
    );

    const existingMatches = existingMatchesByName.get(requestedKey) ?? [];
    const alreadyClaimedInRun = claimedKeysInRun.has(requestedKey);
    const isAmbiguousExisting = existingMatches.length > 1;
    const unambiguousExisting =
      !alreadyClaimedInRun && existingMatches.length === 1 ? existingMatches[0] : undefined;

    const workspacePaths = buildBotWorkspacePaths(projects, projectPathBySlug);
    const hasWorkspacePaths = Object.keys(workspacePaths).length > 0;
    let targetBot: BotProfile;

    if (unambiguousExisting && !rerun) {
      // Never modify an existing bot outside an explicit rerun.
      claimedKeysInRun.add(requestedKey);
      targetBot = unambiguousExisting;
    } else if (unambiguousExisting && rerun) {
      // Explicit rerun: reuse existing bot and build additive patch from fresh bot data;
      // never overwrite role/instruction/connectors or clear allowed_secrets.
      claimedKeysInRun.add(requestedKey);
      const freshList = await client.listBots().catch(() => null);
      const freshMatch =
        freshList?.find((b) => b.id === unambiguousExisting.id) ?? unambiguousExisting;
      targetBot = freshMatch;

      const existingProjects = freshMatch.projects ?? [];
      const mergedProjects = Array.from(new Set([...existingProjects, ...projects]));
      const addedProjects = mergedProjects.length > existingProjects.length;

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
          ...(addedComputers ? { allowed_computers: mergedComputers } : {}),
          ...(hasAddedWorkspacePaths
            ? { workspace_paths: { ...existingWorkspacePaths, ...addedWorkspacePaths } }
            : {}),
        });
        targetBot = updated ?? targetBot;
        existingMatchesByName.set(requestedKey, [targetBot]);
      }
    } else {
      const createName =
        isAmbiguousExisting || alreadyClaimedInRun
          ? pickUniqueBotName(requestedName, takenNameKeys)
          : requestedName;
      const createKey = normalizeBotKey(createName);
      takenNameKeys.add(createKey);
      claimedKeysInRun.add(createKey);

      targetBot = await client.createBot({
        name: createName,
        emoji: proposed.emoji,
        role,
        projects,
        allowed_computers: allowedComputers,
        character: proposed.character,
        duties: proposed.duties,
        ...(routingRules ? { routing_rules: routingRules } : {}),
        start_onboarding: false,
        lang: quiz.lang,
      });

      // Apply full primitive patch strictly enforcing allowed_secrets: {} on new bots.
      const updated = await client.updateBot(targetBot.id, {
        role,
        instruction: proposed.instruction,
        projects,
        ...(hasWorkspacePaths ? { workspace_paths: workspacePaths } : {}),
        allowed_computers: allowedComputers,
        default_hand: proposed.default_hand || "ephemeral",
        connectors,
        allowed_secrets: {},
        character: proposed.character,
        duties: proposed.duties,
        ...(routingRules ? { routing_rules: routingRules } : {}),
      });
      targetBot = updated ?? targetBot;
      newlyCreatedBotIds.add(targetBot.id);
    }

    botIdByTempId[proposed.temp_id] = targetBot.id;
    createdBotIds.push(targetBot.id);
  }

  const hadExistingBots = existingBots.length > 0;
  const mainBotTempId = proposal.first_dialog.main_bot_temp_id;
  const mainBotId =
    botIdByTempId[mainBotTempId] ?? createdBotIds[0] ?? existingBots[0]?.id ?? "uno-main";
  const mainBotWasCreated = newlyCreatedBotIds.has(mainBotId);
  const preserveExistingWorkspace = rerun || hadExistingBots;

  // ── Step 3: Seed Memory & Quiet Starter Schedules ────────────────────────
  report("memory_schedules", "Saving memory and schedules…", 2);
  for (const proposed of includedProposedBots) {
    const botId = botIdByTempId[proposed.temp_id];
    if (!botId || !newlyCreatedBotIds.has(botId)) continue;

    // Idempotent memory check
    let existingFactTexts = new Set<string>();
    try {
      const mem = await client.getMemory(botId);
      existingFactTexts = new Set(
        Object.values(mem.scopes).flatMap((s) => s.facts.map((f) => f.text.trim())),
      );
    } catch {
      // Proceed even if memory isn't readable yet.
    }

    for (const fact of proposed.initial_memory_facts) {
      if (existingFactTexts.has(fact.text.trim())) continue;
      try {
        await client.addMemoryFact(botId, {
          scope: fact.scope,
          kind: fact.kind,
          text: fact.text,
        });
      } catch (err) {
        warnings.push(
          `Memory fact skipped for ${proposed.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // Idempotent schedule check
    let existingScheduleNames = new Set<string>();
    try {
      const schedules = await client.listSchedules(botId);
      existingScheduleNames = new Set(schedules.map((s) => s.name.trim().toLowerCase()));
    } catch {
      // Proceed
    }

    for (const schedule of proposed.starter_schedules) {
      if (!schedule.enabled) continue;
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
        warnings.push(
          `Schedule skipped for ${proposed.name}: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // ── Step 4: Create Starter Doc & Optional AI Mini-Widget Doc ─────────────
  // Only bots created in this run receive starter docs, mini-widgets, and the welcome dialog.
  report("starter_docs", "Creating the starter doc and widgets…", 3);
  let existingDocs: readonly { readonly id: string; readonly title: string }[] = [];
  if (mainBotWasCreated) {
    try {
      existingDocs = await client.listDocs(mainBotId);
    } catch {
      existingDocs = [];
    }
  }

  let starterDocId: string | null = null;
  const starterSpec = proposal.first_dialog.starter_doc;
  if (mainBotWasCreated) {
    const existingStarterDoc = existingDocs.find(
      (d) => d.title.trim().toLowerCase() === starterSpec.title.trim().toLowerCase(),
    );
    if (existingStarterDoc && !rerun) {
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
        warnings.push(`Starter doc skipped: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
  }

  let widgetDocId: string | null = null;
  const aiMiniWidget = proposal.workspace_ui.starter_widgets.find((w, idx) => {
    const key = w.html_doc?.key ?? `${w.block_type}:${idx}`;
    return w.kind === "ai_mini_widget" && w.html_doc && selections.includedWidgets[key] !== false;
  });
  if (mainBotWasCreated && aiMiniWidget?.html_doc) {
    const existingWidgetDoc = existingDocs.find(
      (d) => d.title.trim().toLowerCase() === aiMiniWidget.html_doc!.title.trim().toLowerCase(),
    );
    if (existingWidgetDoc && !rerun) {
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
        warnings.push(
          `Mini-widget doc skipped: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
  }

  // ── Step 5: Seed First Live Interactive HTML Dialog ──────────────────────
  report("welcome_dialog", "Preparing the first chat…", 4);
  if (mainBotWasCreated && typeof client.requestEndpoint === "function") {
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
    } catch {
      // Older uno-fluid-bot without extended /messages/record ignores gracefully;
      // `?doc=<starterDocId>` still opens the starter artifact cleanly.
    }
  }

  // ── Step 6: Configure Workspace UI ───────────────────────────────────────
  report("workspace_ui", "Setting up Home and pins…", 5);
  try {
    const currentUi = await client.getWorkspaceUI().catch(() => useWorkspaceUiStore.getState().ui);
    const nowIso = new Date().toISOString();

    const newPins: PinnedItem[] = [];
    proposal.workspace_ui.pinned_items.forEach((pin, idx) => {
      const key = pin.doc_key ?? pin.path ?? `${pin.kind}:${idx}`;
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
        newPins.push({
          id: `onb-pin-folder-${idx}-${pin.label.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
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

    const existingPins = currentUi.pinned_items ?? [];
    const existingPinKeys = new Set(
      existingPins.map((p) => `${p.kind}:${p.doc_id ?? p.path ?? p.url ?? p.id}`),
    );
    const mergedPins = [
      ...existingPins,
      ...newPins.filter(
        (p) => !existingPinKeys.has(`${p.kind}:${p.doc_id ?? p.path ?? p.url ?? p.id}`),
      ),
    ];

    const existingHome = currentUi.home ?? [];
    const addedHomeBlocks: WorkspaceBlock[] = [];
    if (
      !preserveExistingWorkspace &&
      mainBotWasCreated &&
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
        ...(preserveExistingWorkspace ? {} : { preset: proposal.workspace_ui.preset }),
        ...(orderChanged ? { bot_order: orderedBots } : {}),
        ...(pinsAdded || !preserveExistingWorkspace ? { pinned_items: mergedPins } : {}),
        ...(addedHomeBlocks.length > 0 ? { home: [...existingHome, ...addedHomeBlocks] } : {}),
        summary: "Workspace set up by Uno Auto-Setup",
      };

      await client.patchWorkspaceUI(patch);
      await (deps.refreshUi ? deps.refreshUi() : refreshWorkspaceUI());
    }
  } catch (err) {
    warnings.push(
      `Workspace UI patch skipped: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // Best-effort sync of proactive settings (Morning Brief + Quiet Hours + Primary Bot)
  if (deps.syncProactivePreferences && (mainBotWasCreated || !hadExistingBots)) {
    await deps.syncProactivePreferences({ primaryBotId: mainBotId, quiz }).catch(() => undefined);
  }

  // ── Step 7: Register Desktop Summon Shortcuts (Electron only) ────────────
  report("shortcuts", "Saving shortcuts…", 6);
  const shortcutEntries: Array<{ readonly botId: string; readonly shortcut: string }> = [];
  for (const proposed of includedProposedBots) {
    const botId = botIdByTempId[proposed.temp_id];
    const shortcut = selections.bots[proposed.temp_id]?.shortcut?.trim();
    if (!botId || !shortcut || !newlyCreatedBotIds.has(botId)) continue;
    shortcutEntries.push({ botId, shortcut });
  }
  if (deps.registerDesktopShortcut) {
    for (const entry of shortcutEntries) {
      try {
        await deps.registerDesktopShortcut(entry.botId, entry.shortcut);
      } catch {
        // Shortcuts are Desktop-only enhancement; never fail onboarding.
      }
    }
  } else if (shortcutEntries.length > 0) {
    try {
      await registerDesktopBotShortcutsViaBridge(shortcutEntries);
    } catch {
      // Shortcuts are Desktop-only enhancement; never fail onboarding.
    }
  }

  // ── Step 8: Mark Onboarding Complete ─────────────────────────────────────
  report("complete", "Opening your workspace…", 7);
  if (deps.completeOnboardingSettings) {
    await deps.completeOnboardingSettings();
  }
  report(
    "complete",
    skippedProjects.length > 0 ? `Done · skipped sync for ${skippedProjects.join(", ")}` : "Done",
    8,
  );

  return {
    mainBotId,
    starterDocId,
    widgetDocId,
    createdBotIds,
    botIdByTempId,
    syncedProjectCount,
    skippedProjects,
    warnings,
  };
}
