/**
 * Frozen TypeScript contracts for Canonical 4-Step Onboarding & Auto-Setup
 * (Wave 2 Track 2 Blueprint, Uno Work 2.0).
 *
 * Zero private onboarding runtime state: every field maps directly onto
 * standard editable Uno Work primitives (AI Sources, Computers, Connectors,
 * Projects/Unigit, Fluid Bots, Workspace UI, Desktop Shortcuts).
 *
 * @module uno2/onboarding/onboardingContract
 */

import { newBotAvatar } from "../../components/uno2/botProfile.logic";
import {
  normalizeOnboardingProjectPath,
  onboardingProjectComparisonPath,
} from "./onboardingPaths";
import {
  type BotExtension,
  designTeam,
  type ExistingBotRef,
  existingMainBot,
  rankProjects,
} from "./teamDesign";

// ── Scanner wire schema (POST /api/manager/onboarding/scan) ──────────────────

export type OnboardingCliProvider = "claude" | "codex" | "antigravity";

export type OnboardingEnvironmentKind = "mac" | "cloud_vm" | "vps";

export interface OnboardingProviderUsageEntry {
  readonly provider: OnboardingCliProvider;
  readonly sessions_30d: number;
  readonly sessions_scanned: number;
  readonly last_active_at: string | null;
}

export interface OnboardingRecentSessionSummary {
  readonly provider: OnboardingCliProvider;
  /** Redacted title, <= 160 chars. */
  readonly title: string;
  /** ~-relative where inside $HOME. */
  readonly cwd: string | null;
  readonly last_active_at: string;
}

export interface OnboardingScannedCommit {
  readonly date: string;
  readonly subject: string;
}

export interface OnboardingScannedProject {
  readonly slug: string;
  readonly name: string;
  readonly path: string;
  readonly auto_sync_eligible: boolean;
  readonly session_count_30d: number;
  /** Chats of the last two weeks (absent from older computers). */
  readonly session_count_14d?: number | undefined;
  /** Titles of its newest chats, secrets taken out (absent from older computers). */
  readonly recent_titles?: readonly string[] | undefined;
  /** Sanitized host/org/repo only — never credentials. */
  readonly git_remote: string | null;
  readonly stack_hints: readonly string[];
  readonly recent_commits: readonly OnboardingScannedCommit[];
  /** Redacted excerpt <= 800 chars. */
  readonly readme_excerpt: string | null;
}

export interface OnboardingScanAudit {
  readonly roots_checked: readonly string[];
  readonly session_files_peeked: number;
  readonly project_dirs_inspected: number;
  readonly sensitive_files_skipped: number;
  readonly secrets_redacted_count: number;
  readonly payload_bytes: number;
}

export interface OnboardingScanManifestV1 {
  readonly schema_version: 1;
  readonly environment_id: string;
  readonly environment_label: string;
  readonly environment_kind: OnboardingEnvironmentKind;
  readonly home_dir?: string | undefined;
  readonly scanned_at: string;
  readonly duration_ms: number;
  readonly provider_usage: readonly OnboardingProviderUsageEntry[];
  readonly recent_sessions: readonly OnboardingRecentSessionSummary[];
  readonly projects: readonly OnboardingScannedProject[];
  readonly scan_audit: OnboardingScanAudit;
}

export interface OnboardingScanConsent {
  readonly read_cli_history: boolean;
  readonly scan_projects: boolean;
}

export interface OnboardingScanRequestV1 {
  readonly consent: true;
  readonly include_cli_history: boolean;
  readonly include_projects: boolean;
  readonly environment_id: string;
  readonly environment_label: string;
  readonly environment_kind: OnboardingEnvironmentKind;
}

// ── Parallel Interactive Quiz (Step 4) ───────────────────────────────────────

export type MorningBriefTimeOption = "08:00" | "09:00" | "10:00" | "off";

export type QuietHoursPreset = "22:30-08:30" | "21:00-09:00" | "weekends" | "none";

export type TeamSplitPreference = "auto" | "by_project" | "by_role" | "lean";

export type FocusStylePreference = "deep_focus" | "active_pair";

export type CommunicationStylePreference = "direct_brief" | "detailed";

export interface OnboardingQuizAnswers {
  readonly morning_brief_time: MorningBriefTimeOption;
  readonly enable_morning_brief: boolean;
  readonly quiet_hours: QuietHoursPreset;
  readonly timezone: string;
  readonly team_split: TeamSplitPreference;
  readonly focus_style: FocusStylePreference;
  readonly communication_style: CommunicationStylePreference;
  readonly weekly_goal?: string | undefined;
  readonly lang: "ru" | "en";
}

// ── Compute Pool & Custom SSH contracts (Step 2) ─────────────────────────────

export interface ComputePoolReservation {
  readonly box_id?: number | undefined;
  readonly name: string;
  readonly cu_hours_per_month: number;
  readonly always_on: boolean;
}

export interface ComputePoolState {
  readonly monthly_cu_hours: number;
  readonly always_on_reserved_cu_hours: number;
  readonly used_cu_hours: number;
  readonly free_cu_hours: number;
  readonly ephemeral_concurrency_cap: number;
  readonly reservations: readonly ComputePoolReservation[];
  readonly source: "live" | "fallback";
}

export interface SshPublicKeyResponse {
  readonly public_key: string;
  readonly fingerprint?: string | undefined;
  readonly install_command: string;
  readonly source: "live" | "fallback";
}

export interface RegisterSshComputerInput {
  readonly host: string;
  readonly user: string;
  readonly port: number;
  readonly label: string;
}

export interface RegisterSshComputerResponse {
  readonly id: string;
  readonly label: string;
  readonly host: string;
  readonly status: "online" | "pending";
}

// ── Synthesis request & proposal schema (POST /api/v1/work/onboarding/synthesize)

export interface OnboardingConnectedAiSourceRef {
  readonly id: string;
  readonly provider: string;
  readonly label: string;
  readonly default_model: string;
}

export interface OnboardingConnectedEnvRef {
  readonly id: string;
  readonly label: string;
  readonly kind: OnboardingEnvironmentKind;
  readonly box_id?: number | undefined;
  /** Bot-compatible hand id (`computer:<boxId>` or `computer:<helperId>`), or `null` when unreachable by cloud bots. */
  readonly bot_hand_id?: string | null | undefined;
}

export interface OnboardingSynthesizeRequestV1 {
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly quiz: OnboardingQuizAnswers;
  readonly connected_ai_sources: readonly OnboardingConnectedAiSourceRef[];
  readonly connected_environments: readonly OnboardingConnectedEnvRef[];
  readonly connected_connectors: readonly string[];
  readonly existing_bot_ids: readonly string[];
  /** The person's bots with their projects. Stays in the app, never sent with the request. */
  readonly existing_bots?: readonly ExistingBotRef[] | undefined;
}

export interface OnboardingMissingAiSuggestion {
  readonly provider: OnboardingCliProvider;
  readonly sessions_30d: number;
  readonly reason: string;
}

export interface OnboardingProposedProject {
  readonly slug: string;
  readonly name: string;
  readonly environment_id: string;
  readonly path: string;
  readonly auto_unigit: boolean;
  /** Invariant: onboarding never extracts .env files. */
  readonly secrets_deferred: true;
  readonly reason: string;
}

export interface OnboardingProposedModelRecommendation {
  readonly chat_source_id?: string | undefined;
  readonly chat_model?: string | undefined;
  readonly work_source_id?: string | undefined;
  readonly work_model?: string | undefined;
  readonly work_effort?: "low" | "medium" | "high" | "max" | undefined;
  /** Invariant: proactive starter routines stay on cheap Uno AI, never user subscriptions. */
  readonly background_role: "uno_ai_fast";
}

export interface OnboardingProposedSchedule {
  readonly name: string;
  /** 5-field UTC cron. */
  readonly cron: string;
  readonly timezone: string;
  readonly label: string;
  readonly prompt: string;
  readonly quiet_when_empty: true;
  readonly enabled: boolean;
}

export interface OnboardingProposedMemoryFact {
  readonly scope: "bot" | `project:${string}`;
  readonly kind: "decision" | "preference" | "fact" | "convention";
  readonly text: string;
}

export interface OnboardingProposedBot {
  readonly temp_id: string;
  readonly is_main: boolean;
  readonly name: string;
  readonly emoji: string;
  readonly role: string;
  readonly character: string;
  readonly instruction: string;
  readonly duties: readonly string[];
  readonly projects: readonly string[];
  readonly allowed_computers: readonly string[];
  readonly default_hand: string;
  readonly connectors: readonly string[];
  /** Invariant: allowed_secrets starts strictly empty (`{}`). */
  readonly secrets_policy: "ask_on_demand";
  readonly model_recommendation: OnboardingProposedModelRecommendation;
  readonly recommended_shortcut: string | null;
  readonly starter_schedules: readonly OnboardingProposedSchedule[];
  readonly initial_memory_facts: readonly OnboardingProposedMemoryFact[];
}

export interface OnboardingProposedPinnedItem {
  readonly kind: "doc" | "folder" | "site";
  readonly label: string;
  readonly subtitle?: string | undefined;
  readonly bot_temp_id?: string | undefined;
  readonly doc_key?: string | undefined;
  readonly path?: string | undefined;
  readonly env_id?: string | undefined;
}

export interface OnboardingProposedStarterWidget {
  readonly kind: "builtin" | "ai_mini_widget";
  readonly label: string;
  readonly size: "s" | "m" | "l";
  readonly block_type: "threads" | "apps" | "needs-you" | "bot-doc";
  readonly html_doc?: {
    readonly key: string;
    readonly title: string;
    readonly html: string;
  };
}

export interface OnboardingProposedFirstDialog {
  readonly main_bot_temp_id: string;
  readonly starter_doc: {
    readonly key: string;
    readonly title: string;
    readonly kind: "markdown" | "html";
    readonly content: string;
  };
  readonly welcome_message: {
    readonly text: string;
    readonly html_block: {
      readonly id: string;
      readonly title: string;
      readonly html: string;
      readonly height: number;
    };
  };
}

export interface OnboardingProposalV1 {
  readonly schema_version: 1;
  readonly run_id: string;
  readonly generated_by: { readonly provider: string; readonly model: string };
  readonly missing_ai_suggestions: readonly OnboardingMissingAiSuggestion[];
  readonly projects: readonly OnboardingProposedProject[];
  readonly bots: readonly OnboardingProposedBot[];
  /** Projects for bots the person already has: added to theirs, nothing else changes. */
  readonly bot_extensions?: readonly BotExtension[] | undefined;
  readonly workspace_ui: {
    /** Without one the sidebar stays as the person has it. */
    readonly preset?: "default" | "founder" | "developer" | "minimal" | undefined;
    readonly pinned_items: readonly OnboardingProposedPinnedItem[];
    readonly starter_widgets: readonly OnboardingProposedStarterWidget[];
  };
  readonly first_dialog: OnboardingProposedFirstDialog;
}

export interface OnboardingSynthesizeSseEvent {
  readonly stage?: "analyzing" | "projects" | "bots" | "workspace" | "ready" | (string & {});
  readonly message?: string | undefined;
  readonly pct?: number | undefined;
  readonly done?: boolean | undefined;
  readonly proposal?: OnboardingProposalV1 | undefined;
  readonly error?: string | undefined;
  readonly code?: string | undefined;
  readonly fallback_proposal?: OnboardingProposalV1 | undefined;
  /** No model designed this: the service filled in its stock team. */
  readonly fallback_used?: boolean | undefined;
}

// ── Defaults & Pure Helpers ──────────────────────────────────────────────────

export const MISSING_SUBSCRIPTION_THRESHOLD_30D = 5;

export function detectBrowserTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

export function createDefaultQuizAnswers(): OnboardingQuizAnswers {
  return {
    morning_brief_time: "09:00",
    enable_morning_brief: true,
    quiet_hours: "22:30-08:30",
    timezone: detectBrowserTimezone(),
    team_split: "auto",
    focus_style: "deep_focus",
    communication_style: "direct_brief",
    weekly_goal: "",
    lang: "en",
  };
}

export function mapCliProviderToFamily(
  provider: OnboardingCliProvider,
): "claude" | "chatgpt" | "gemini" {
  if (provider === "claude") return "claude";
  if (provider === "codex") return "chatgpt";
  return "gemini";
}

export function cliProviderDisplayName(provider: OnboardingCliProvider): string {
  if (provider === "claude") return "Claude";
  if (provider === "codex") return "ChatGPT (Codex)";
  return "Antigravity (Gemini)";
}

/**
 * Computes combined scan audit totals across all scanned environments for the
 * "What was read" audit disclosure.
 */
export function mergeScanAudits(manifests: readonly OnboardingScanManifestV1[]): {
  readonly environments: readonly {
    readonly id: string;
    readonly label: string;
    readonly kind: OnboardingEnvironmentKind;
    readonly duration_ms: number;
    readonly audit: OnboardingScanAudit;
  }[];
  readonly totalSessionFilesPeeked: number;
  readonly totalProjectsInspected: number;
  readonly totalSensitiveSkipped: number;
  readonly totalSecretsRedacted: number;
  readonly totalPayloadBytes: number;
} {
  let totalSessionFilesPeeked = 0;
  let totalProjectsInspected = 0;
  let totalSensitiveSkipped = 0;
  let totalSecretsRedacted = 0;
  let totalPayloadBytes = 0;

  const environments = manifests.map((manifest) => {
    totalSessionFilesPeeked += manifest.scan_audit.session_files_peeked;
    totalProjectsInspected += manifest.scan_audit.project_dirs_inspected;
    totalSensitiveSkipped += manifest.scan_audit.sensitive_files_skipped;
    totalSecretsRedacted += manifest.scan_audit.secrets_redacted_count;
    totalPayloadBytes += manifest.scan_audit.payload_bytes;
    return {
      id: manifest.environment_id,
      label: manifest.environment_label,
      kind: manifest.environment_kind,
      duration_ms: manifest.duration_ms,
      audit: manifest.scan_audit,
    };
  });

  return {
    environments,
    totalSessionFilesPeeked,
    totalProjectsInspected,
    totalSensitiveSkipped,
    totalSecretsRedacted,
    totalPayloadBytes,
  };
}

/** Aggregates CLI session counts across manifests per provider. */
export function aggregateProviderUsage(
  manifests: readonly OnboardingScanManifestV1[],
): Readonly<Record<OnboardingCliProvider, number>> {
  const counts: Record<OnboardingCliProvider, number> = {
    claude: 0,
    codex: 0,
    antigravity: 0,
  };
  for (const manifest of manifests) {
    for (const entry of manifest.provider_usage) {
      counts[entry.provider] = (counts[entry.provider] ?? 0) + entry.sessions_30d;
    }
  }
  return counts;
}

/**
 * Detects heavy CLI provider usage (>= 5 sessions in 30d) where that family
 * was not yet connected in Step 1.
 */
export function detectMissingAiSuggestions(
  manifests: readonly OnboardingScanManifestV1[],
  connectedFamilies: ReadonlySet<"claude" | "chatgpt" | "gemini">,
): readonly OnboardingMissingAiSuggestion[] {
  const counts = aggregateProviderUsage(manifests);
  const providers: readonly OnboardingCliProvider[] = ["claude", "codex", "antigravity"];
  const out: OnboardingMissingAiSuggestion[] = [];
  for (const provider of providers) {
    const sessions = counts[provider];
    const family = mapCliProviderToFamily(provider);
    if (sessions >= MISSING_SUBSCRIPTION_THRESHOLD_30D && !connectedFamilies.has(family)) {
      const label = cliProviderDisplayName(provider);
      out.push({
        provider,
        sessions_30d: sessions,
        reason: `Found ${sessions} recent ${label} sessions. Connect the subscription so bots can use it?`,
      });
    }
  }
  return out;
}

/** Converts a local HH:MM morning brief option to an approximate UTC cron string. */
export function morningBriefToUtcCron(time: MorningBriefTimeOption): string {
  const hourMap: Record<MorningBriefTimeOption, number> = {
    "08:00": 8,
    "09:00": 9,
    "10:00": 10,
    off: 9,
  };
  const localHour = hourMap[time];
  const offsetHours = Math.round(new Date().getTimezoneOffset() / 60);
  const utcHour = (((localHour + offsetHours) % 24) + 24) % 24;
  return `0 ${utcHour} * * *`;
}

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function pickUniqueBotTempId(base: string, existingIds: ReadonlySet<string>): string {
  if (!existingIds.has(base)) return base;
  for (let i = 2; i < 20; i += 1) {
    const candidate = `${base}-${i}`;
    if (!existingIds.has(candidate)) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/** Stable selection key distinguishing same-slug projects across computers by `(computer, path)`. */
export function onboardingProjectSelectionKey(
  project: Pick<OnboardingProposedProject, "environment_id" | "path">,
  homeDir?: string | null,
  environmentKind?: string | null,
): string {
  const envId = typeof project.environment_id === "string" ? project.environment_id.trim() : "";
  const dir =
    typeof project.path === "string"
      ? onboardingProjectComparisonPath(project.path, { homeDir, environmentKind }) ||
        project.path.trim()
      : "";
  return `${envId}::${dir}`;
}

/**
 * Stable selection key for pinned items in Review & Apply.
 * Folder pins are keyed by `(computer, path)` so two computers with the same
 * folder path never share a single checkbox toggle.
 */
export function onboardingPinSelectionKey(
  pin: Pick<OnboardingProposedPinnedItem, "kind" | "doc_key" | "path" | "env_id">,
  idx: number,
  homeDir?: string | null,
  environmentKind?: string | null,
): string {
  if (pin.kind === "folder" && typeof pin.path === "string" && pin.path.trim()) {
    const envId = typeof pin.env_id === "string" ? pin.env_id.trim() : "";
    const dir =
      onboardingProjectComparisonPath(pin.path, { homeDir, environmentKind }) || pin.path.trim();
    return `folder:${envId}::${dir}`;
  }
  if (typeof pin.doc_key === "string" && pin.doc_key.trim()) {
    return pin.doc_key.trim();
  }
  if (typeof pin.path === "string" && pin.path.trim()) {
    const envId = typeof pin.env_id === "string" ? pin.env_id.trim() : "";
    return `${pin.kind}:${envId}::${pin.path.trim()}`;
  }
  return `${pin.kind}:${idx}`;
}

const LOCAL_ENV_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the `allowed_computers` hand id for an environment using the same
 * rule as the rest of Uno Work (`computer:<boxId>` for cloud boxes,
 * `computer:<helperId>` for helper-connected Macs, and `null` for local
 * computers without a connected helper).
 */
export function resolveConnectedEnvBotHandId(env: OnboardingConnectedEnvRef): string | null {
  if (env.bot_hand_id === null) return null;
  if (typeof env.bot_hand_id === "string") {
    const trimmed = env.bot_hand_id.trim();
    if (!trimmed) return null;
    const rawId = trimmed.startsWith("computer:") ? trimmed.slice("computer:".length) : trimmed;
    if (!rawId || LOCAL_ENV_UUID_RE.test(rawId)) return null;
    return `computer:${rawId}`;
  }
  if (typeof env.box_id === "number" && Number.isFinite(env.box_id)) {
    return `computer:${env.box_id}`;
  }
  return null;
}

/** The card the main bot greets with. Colors are the page theme's own (`htmlRenderTheme`), light and dark. */
export function welcomeCardHtml(bots: readonly { readonly name: string }[], goal: string): string {
  const botChipsHtml = bots
    .map(
      (b) =>
        `<button type="button" onclick="window.uno && window.uno.send('How do I best start working with the ' + this.textContent.trim() + ' bot?')" style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;border:1px solid var(--border);background:var(--card);color:var(--foreground);font-size:12px;cursor:pointer;"><span>${escapeHtml(b.name)}</span></button>`,
    )
    .join("");

  return `<!doctype html>
<html>
<body style="margin:0;padding:14px;background:transparent;color:var(--foreground);">
  <div style="display:flex;flex-direction:column;gap:10px;">
    <div style="font-size:13px;font-weight:600;">Workspace ready · ${bots.length} ${bots.length === 1 ? "bot" : "bots"}</div>
    <div style="font-size:12px;opacity:0.78;line-height:1.45;">${goal ? `This week: ${escapeHtml(goal)}` : "Your weekly plan is below. You can edit it together with the bot."}</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;">${botChipsHtml}</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:4px;">
      <button type="button" onclick="window.uno && window.uno.send('Summarize my projects and suggest 3 next steps')" style="padding:7px 12px;border-radius:8px;border:none;background:var(--primary);color:var(--primary-foreground);font-size:12px;font-weight:500;cursor:pointer;">Summarize my projects</button>
      <button type="button" onclick="window.uno && window.uno.send('Show which apps and projects the bots can use now')" style="padding:7px 12px;border-radius:8px;border:1px solid var(--border);background:transparent;color:inherit;font-size:12px;cursor:pointer;">Check access</button>
    </div>
  </div>
</body>
</html>`;
}

/** The small "This week" widget: its card already carries the title. */
export function weekWidgetHtml(goal: string): string {
  return `<!doctype html>
<html>
<body style="margin:0;padding:12px;background:transparent;color:var(--foreground);">
  <div style="font-size:14px;line-height:1.5;">${escapeHtml(goal || "All bots are ready. Start a task or check finished work.")}</div>
</body>
</html>`;
}

/** Enough for everything active in a month; the rest stays on the computer until asked for. */
const MAX_PROPOSED_PROJECTS = 12;

/**
 * Deterministic local/fallback proposal generator used when the backend
 * `/api/v1/work/onboarding/synthesize` endpoint isn't deployed yet or fails.
 * Guarantees onboarding NEVER dead-ends and respects every architectural invariant.
 */
export function buildFallbackOnboardingProposal(
  req: OnboardingSynthesizeRequestV1,
): OnboardingProposalV1 {
  const existingSet = new Set(req.existing_bot_ids.map((id) => id.trim().toLowerCase()));
  const seenProjectKeys = new Set<string>();
  const proposedProjects: OnboardingProposedProject[] = [];
  const auto = req.quiz.team_split === "auto";
  // The projects the person really works in come first; the list is capped.
  const rank = new Map(rankProjects(req.manifests).map((p, idx) => [p.slug, idx] as const));
  const candidates = req.manifests.flatMap((manifest) =>
    manifest.projects.map((proj) => ({ manifest, proj })),
  );
  if (auto) {
    candidates.sort((a, b) => (rank.get(a.proj.slug) ?? 0) - (rank.get(b.proj.slug) ?? 0));
  }

  const anyActive = !auto || candidates.some(({ proj }) => proj.session_count_30d > 0);

  for (const { manifest, proj } of candidates) {
    const normalizedPath = normalizeOnboardingProjectPath(proj.path, manifest.home_dir);
    if (!normalizedPath) continue;
    const projKey = onboardingProjectSelectionKey(
      { environment_id: manifest.environment_id, path: normalizedPath },
      manifest.home_dir,
      manifest.environment_kind,
    );
    if (seenProjectKeys.has(projKey) || proposedProjects.length >= MAX_PROPOSED_PROJECTS) continue;
    seenProjectKeys.add(projKey);
    proposedProjects.push({
      slug: proj.slug,
      name: proj.name,
      environment_id: manifest.environment_id,
      path: normalizedPath,
      // Nothing is moved that the person didn't touch for a month, unless nothing is active.
      auto_unigit: proj.auto_sync_eligible === true && (proj.session_count_30d > 0 || !anyActive),
      secrets_deferred: true,
      reason:
        proj.session_count_30d > 0
          ? `${proj.session_count_30d} chats in the last 30 days`
          : proj.stack_hints.length > 0
            ? `Stack: ${proj.stack_hints.slice(0, 3).join(", ")}`
            : "Active project in your work folder",
    });
  }

  const computerHands = req.connected_environments
    .map((env) => resolveConnectedEnvBotHandId(env))
    .filter((hand): hand is string => hand !== null);
  const allHands = Array.from(new Set(["ephemeral", ...computerHands]));
  // A project bot gets the computers its projects live on, not every computer.
  const handByEnvironment = new Map(
    req.connected_environments.map((env) => [env.id, resolveConnectedEnvBotHandId(env)] as const),
  );
  const handsFor = (slugs: readonly string[]): readonly string[] => [
    ...new Set([
      "ephemeral",
      ...req.manifests
        .filter((manifest) => manifest.projects.some((p) => slugs.includes(p.slug)))
        .flatMap((manifest) => handByEnvironment.get(manifest.environment_id) ?? []),
    ]),
  ];
  const primarySource = req.connected_ai_sources[0];
  const defaultModelRec: OnboardingProposedModelRecommendation = {
    ...(primarySource
      ? {
          chat_source_id: primarySource.id,
          chat_model: primarySource.default_model,
          work_source_id: primarySource.id,
          work_model: primarySource.default_model,
          work_effort: "high" as const,
        }
      : { work_effort: "medium" as const }),
    background_role: "uno_ai_fast",
  };

  const character =
    req.quiz.communication_style === "detailed"
      ? "Structured · Thorough · Calm"
      : "Direct · Brief · Structured";
  const quietNote =
    req.quiz.quiet_hours === "none"
      ? "No quiet hours: message any time about important events."
      : req.quiz.quiet_hours === "weekends"
        ? "Quiet on weekends: non-urgent updates collect in Review."
        : `Quiet hours ${req.quiz.quiet_hours}: non-urgent notifications go to the digest and Review.`;
  const focusNote =
    req.quiz.focus_style === "deep_focus"
      ? "Deep focus: as few pings as possible; results and questions collect in Review."
      : "Active pairing: ping right away when you need an answer or are blocked.";

  const mainTempId = pickUniqueBotTempId("uno-main", existingSet);
  const projectSlugs = Array.from(new Set(proposedProjects.map((p) => p.slug)));

  const mainSchedules: OnboardingProposedSchedule[] =
    req.quiz.enable_morning_brief && req.quiz.morning_brief_time !== "off"
      ? [
          {
            name: "Morning Brief",
            cron: morningBriefToUtcCron(req.quiz.morning_brief_time),
            timezone: req.quiz.timezone,
            label: `Daily at ${req.quiz.morning_brief_time}`,
            prompt:
              "Write a short morning summary: what got done overnight, what is waiting for a decision in Review, and the top priorities for today. If there is no news, stay silent.",
            quiet_when_empty: true,
            enabled: true,
          },
        ]
      : [];

  const mainFacts: OnboardingProposedMemoryFact[] = [
    { scope: "bot", kind: "preference", text: focusNote },
    { scope: "bot", kind: "convention", text: quietNote },
    {
      scope: "bot",
      kind: "preference",
      text:
        req.quiz.communication_style === "detailed"
          ? "Prefers detailed breakdowns with reasoning."
          : "Prefers short, to-the-point answers: the result first, details on request.",
    },
    ...(req.quiz.weekly_goal?.trim()
      ? [
          {
            scope: "bot" as const,
            kind: "decision" as const,
            text: `Main goal this week: ${req.quiz.weekly_goal.trim()}`,
          },
        ]
      : []),
  ];

  // The person's own main bot stays the main one: Launch finds it by name and leaves it as it is.
  const currentMain = existingMainBot(req.existing_bots ?? []);
  // Every new bot gets a drawn face none of the others has.
  const faces = (req.existing_bots ?? []).map((bot) => ({ id: bot.id, emoji: bot.emoji ?? "" }));
  const nextFace = (): string => {
    const face = newBotAvatar(() => 0, faces);
    faces.push({ id: face, emoji: face });
    return face;
  };
  const bots: OnboardingProposedBot[] = [
    {
      temp_id: mainTempId,
      is_main: true,
      name: currentMain?.name ?? "Uno",
      emoji: auto ? nextFace() : "🧭",
      role: "Takes any task, keeps track and hands work to the others",
      character,
      instruction:
        "You are the main bot of this workspace. Keep the big picture across all projects, put together the morning summary, route narrow tasks to the specialist bots, and respect quiet hours.",
      duties: [
        "Morning brief and a catch-up when you come back",
        "Coordinate tasks and this week's priorities",
        "Keep an eye on the Review queue and finished artifacts",
      ],
      // A main bot the person already has keeps the projects it had: setup never widens access.
      projects: currentMain ? currentMain.projects.filter((slug) => slug !== "*") : projectSlugs,
      allowed_computers: allHands,
      default_hand: "ephemeral",
      connectors: [...req.connected_connectors],
      secrets_policy: "ask_on_demand",
      model_recommendation: defaultModelRec,
      recommended_shortcut: "Alt+1",
      starter_schedules: mainSchedules,
      initial_memory_facts: mainFacts,
    },
  ];

  const specialistBlueprints: Array<{
    baseId: string;
    name: string;
    emoji: string;
    role: string;
    duties: readonly string[];
    projects: readonly string[];
    connectors: readonly string[];
  }> = [];

  let extensions: readonly BotExtension[] = [];
  if (auto) {
    const team = designTeam({
      manifests: req.manifests,
      projectSlugs,
      connectors: req.connected_connectors,
      existingBots: req.existing_bots,
    });
    for (const spec of team.specialists) {
      specialistBlueprints.push({ ...spec, emoji: nextFace() });
    }
    extensions = team.extensions;
  } else if (req.quiz.team_split === "by_project" && proposedProjects.length > 0) {
    const seenBotSlugs = new Set<string>();
    for (const proj of proposedProjects) {
      if (seenBotSlugs.has(proj.slug) || specialistBlueprints.length >= 4) continue;
      seenBotSlugs.add(proj.slug);
      specialistBlueprints.push({
        baseId: `bot-${proj.slug}`,
        name: proj.name,
        emoji: "🛠️",
        role: `Dedicated bot for ${proj.name}: code, releases, and docs`,
        duties: [`Build and review changes in ${proj.name}`, "Run checks and prepare artifacts"],
        projects: [proj.slug],
        connectors: req.connected_connectors.filter((c) => c === "github" || c === "notion"),
      });
    }
  } else {
    specialistBlueprints.push({
      baseId: "code-uno",
      name: "Engineer",
      emoji: "⚡",
      role: "Code changes, tests, and pull requests in isolated cloud VMs",
      duties: [
        "Write and test code in temporary Uno VMs",
        "Prepare PRs, test reports, and tech notes",
      ],
      projects: projectSlugs,
      connectors: req.connected_connectors.filter((c) => c === "github"),
    });
    specialistBlueprints.push({
      baseId: "research-uno",
      name: "Analyst",
      emoji: "🔍",
      role: "Research and summaries of docs, email, and competitors",
      duties: [
        "Prepare structured reports and comparisons",
        "Pull the key points from email, Drive, and Notion",
      ],
      projects: projectSlugs.slice(0, 3),
      connectors: req.connected_connectors.filter(
        (c) => c === "gmail" || c === "google-drive" || c === "notion",
      ),
    });
    if (req.quiz.team_split !== "lean") {
      specialistBlueprints.push({
        baseId: "ops-uno",
        name: "Operations",
        emoji: "📋",
        role: "Communication, calendar, deadlines, and publishing",
        duties: [
          "Track deadlines and reminders without noise",
          "Put together regular digests and publish reports",
        ],
        projects: projectSlugs.slice(0, 2),
        connectors: req.connected_connectors.filter(
          (c) => c === "gmail" || c === "telegram" || c === "slack",
        ),
      });
    }
  }

  // With no other bots, now or already there, the main one has nobody to hand work to.
  if (specialistBlueprints.length === 0 && (req.existing_bots ?? []).length === 0) {
    bots[0] = { ...bots[0]!, role: "Takes any task and keeps track of it" };
  }

  specialistBlueprints.slice(0, 5).forEach((spec, idx) => {
    const tempId = pickUniqueBotTempId(spec.baseId, existingSet);
    existingSet.add(tempId);
    bots.push({
      temp_id: tempId,
      is_main: false,
      name: spec.name,
      emoji: spec.emoji,
      role: spec.role,
      character,
      instruction: `You are the “${spec.name}” specialist bot. ${spec.role}. Always ask for secrets only when you need them, and put finished artifacts neatly on the shelf.`,
      duties: spec.duties,
      projects: spec.projects,
      allowed_computers: auto ? handsFor(spec.projects) : allHands,
      default_hand: "ephemeral",
      connectors: spec.connectors,
      secrets_policy: "ask_on_demand",
      model_recommendation: defaultModelRec,
      recommended_shortcut: `Alt+${idx + 2}`,
      starter_schedules: [],
      initial_memory_facts: [
        { scope: "bot", kind: "convention", text: focusNote },
        {
          scope: "bot",
          kind: "convention",
          text: "Never copy .env files without explicit permission; ask only for the specific secrets you need.",
        },
      ],
    });
  });

  const connectedFamilies = new Set<"claude" | "chatgpt" | "gemini">();
  for (const src of req.connected_ai_sources) {
    if (src.provider === "anthropic" || src.provider === "claude") connectedFamilies.add("claude");
    if (src.provider === "openai" || src.provider === "chatgpt") connectedFamilies.add("chatgpt");
    if (src.provider === "gemini" || src.provider === "antigravity") {
      connectedFamilies.add("gemini");
    }
  }

  const goalLine = req.quiz.weekly_goal?.trim()
    ? `**This week's focus:** ${req.quiz.weekly_goal.trim()}`
    : "**This week's focus:** Launch the workspace and hand the first routine tasks to the bots.";

  const projectBullets =
    proposedProjects.length > 0
      ? proposedProjects.map((p) => `- **${p.name}** (\`${p.path}\`) — ${p.reason}`).join("\n")
      : "- You can add projects any time with project sync or in the bot's settings.";

  const starterDocContent = [
    "# Weekly plan and workspace map",
    "",
    goalLine,
    "",
    "## Bots",
    ...bots.map((b) => `- **${b.name}** — ${b.role}`),
    "",
    "## Active projects",
    projectBullets,
    "",
    "## How we work",
    `- ${focusNote}`,
    `- ${quietNote}`,
    req.quiz.enable_morning_brief && req.quiz.morning_brief_time !== "off"
      ? `- Morning brief: daily at ${req.quiz.morning_brief_time}, on a separate fast Uno AI model, so it doesn't use your subscription limits.`
      : "- Morning brief is off. You can turn it on in Settings.",
  ].join("\n");

  const goal = req.quiz.weekly_goal?.trim() ?? "";
  const welcomeHtml = welcomeCardHtml(bots, goal);
  const miniWidgetHtml = weekWidgetHtml(goal);

  const runId = `onb_${Date.now().toString(36)}`;
  const preset =
    req.quiz.focus_style === "deep_focus"
      ? req.quiz.team_split === "by_project"
        ? "developer"
        : "founder"
      : "default";

  return {
    schema_version: 1,
    run_id: runId,
    generated_by: {
      provider: primarySource?.provider ?? "uno",
      model: primarySource?.default_model ?? "uno/smart",
    },
    missing_ai_suggestions: detectMissingAiSuggestions(req.manifests, connectedFamilies),
    projects: proposedProjects,
    bots,
    ...(extensions.length > 0 ? { bot_extensions: extensions } : {}),
    workspace_ui: {
      preset,
      pinned_items: [
        {
          kind: "doc",
          label: "Weekly plan",
          subtitle: "Uno",
          bot_temp_id: mainTempId,
          doc_key: "starter-dashboard",
        },
        ...proposedProjects.slice(0, 3).map((proj) => ({
          kind: "folder" as const,
          label: proj.name,
          subtitle: proj.path,
          path: proj.path,
          env_id: proj.environment_id,
        })),
      ],
      starter_widgets: [
        {
          kind: "builtin",
          label: "Needs you",
          size: "m",
          block_type: "needs-you",
        },
        {
          kind: "ai_mini_widget",
          label: "This week",
          size: "s",
          block_type: "bot-doc",
          html_doc: {
            key: "weekly-pulse-widget",
            title: "This week",
            html: miniWidgetHtml,
          },
        },
      ],
    },
    first_dialog: {
      main_bot_temp_id: mainTempId,
      starter_doc: {
        key: "starter-dashboard",
        title: "Weekly plan and workspace map",
        kind: "markdown",
        content: starterDocContent,
      },
      welcome_message: {
        text: "Your workspace is ready, and your starter plan is below. Pick a quick step or tell me where to start.",
        html_block: {
          id: `welcome-card-${runId}`,
          title: "Workspace overview",
          html: welcomeHtml,
          height: 220,
        },
      },
    },
  };
}
