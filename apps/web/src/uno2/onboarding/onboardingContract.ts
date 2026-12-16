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
}

export interface OnboardingSynthesizeRequestV1 {
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly quiz: OnboardingQuizAnswers;
  readonly connected_ai_sources: readonly OnboardingConnectedAiSourceRef[];
  readonly connected_environments: readonly OnboardingConnectedEnvRef[];
  readonly connected_connectors: readonly string[];
  readonly existing_bot_ids: readonly string[];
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
  readonly workspace_ui: {
    readonly preset: "default" | "founder" | "developer" | "minimal";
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
    lang: "ru",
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
        reason: `Найдено ${sessions} недавних сессий ${label}. Подключить подписку, чтобы боты могли её использовать?`,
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

/**
 * Deterministic local/fallback proposal generator used when the backend
 * `/api/v1/work/onboarding/synthesize` endpoint isn't deployed yet or fails.
 * Guarantees onboarding NEVER dead-ends and respects every architectural invariant.
 */
export function buildFallbackOnboardingProposal(
  req: OnboardingSynthesizeRequestV1,
): OnboardingProposalV1 {
  const existingSet = new Set(req.existing_bot_ids.map((id) => id.trim().toLowerCase()));
  const seenSlugs = new Set<string>();
  const proposedProjects: OnboardingProposedProject[] = [];

  for (const manifest of req.manifests) {
    for (const proj of manifest.projects) {
      if (seenSlugs.has(proj.slug) || proposedProjects.length >= 6) continue;
      seenSlugs.add(proj.slug);
      proposedProjects.push({
        slug: proj.slug,
        name: proj.name,
        environment_id: manifest.environment_id,
        path: proj.path,
        auto_unigit: proj.auto_sync_eligible,
        secrets_deferred: true,
        reason:
          proj.session_count_30d > 0
            ? `${proj.session_count_30d} недавних сессий за 30 дней`
            : proj.stack_hints.length > 0
              ? `Стек: ${proj.stack_hints.slice(0, 3).join(", ")}`
              : "Активный проект из рабочей папки",
      });
    }
  }

  const allHands = ["ephemeral", ...req.connected_environments.map((env) => `computer:${env.id}`)];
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
      ? "Без тихих часов — можно писать в любое время по важным событиям."
      : req.quiz.quiet_hours === "weekends"
        ? "Тихий режим по выходным: несрочные апдейты складываются в Приёмку."
        : `Тихие часы ${req.quiz.quiet_hours}: несрочные уведомления уходят в дайджест и Приёмку.`;
  const focusNote =
    req.quiz.focus_style === "deep_focus"
      ? "Режим глубокого фокуса: минимум пингов, результаты и вопросы копятся в Приёмке."
      : "Активная пара: пингуй сразу, если нужен ответ или разблокировка.";

  const mainTempId = pickUniqueBotTempId("uno-main", existingSet);
  const projectSlugs = proposedProjects.map((p) => p.slug);

  const mainSchedules: OnboardingProposedSchedule[] =
    req.quiz.enable_morning_brief && req.quiz.morning_brief_time !== "off"
      ? [
          {
            name: "Morning Brief",
            cron: morningBriefToUtcCron(req.quiz.morning_brief_time),
            timezone: req.quiz.timezone,
            label: `Ежедневно в ${req.quiz.morning_brief_time}`,
            prompt:
              "Собери короткую утреннюю сводку: что готово за ночь, что ждёт решения в Приёмке и главные приоритеты на сегодня. Если новостей нет — промолчи.",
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
          ? "Предпочитает подробные разборы и аргументацию."
          : "Предпочитает короткие ответы по делу: сначала итог, потом детали по запросу.",
    },
    ...(req.quiz.weekly_goal?.trim()
      ? [
          {
            scope: "bot" as const,
            kind: "decision" as const,
            text: `Главная цель недели: ${req.quiz.weekly_goal.trim()}`,
          },
        ]
      : []),
  ];

  const bots: OnboardingProposedBot[] = [
    {
      temp_id: mainTempId,
      is_main: true,
      name: "Uno",
      emoji: "🧭",
      role: "Главный координатор: утренние сводки, приоритеты и распределение задач между ботами",
      character,
      instruction:
        "Ты главный бот рабочего пространства. Держи общую картину по всем проектам, собирай утреннюю сводку, маршрутизируй узкие задачи профильным ботам и соблюдай тихие часы.",
      duties: [
        "Утренний бриф и сводка «Пока тебя не было»",
        "Координация задач и приоритетов недели",
        "Контроль очереди Приёмки и готовых артефактов",
      ],
      projects: projectSlugs,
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

  if (req.quiz.team_split === "by_project" && proposedProjects.length > 0) {
    for (const proj of proposedProjects.slice(0, 4)) {
      specialistBlueprints.push({
        baseId: `bot-${proj.slug}`,
        name: proj.name,
        emoji: "🛠️",
        role: `Выделенный бот проекта ${proj.name}: код, релизы и документация`,
        duties: [
          `Разработка и ревью изменений в ${proj.name}`,
          "Запуск проверок и подготовка артефактов",
        ],
        projects: [proj.slug],
        connectors: req.connected_connectors.filter((c) => c === "github" || c === "notion"),
      });
    }
  } else {
    specialistBlueprints.push({
      baseId: "code-uno",
      name: "Инженер",
      emoji: "⚡",
      role: "Разработка, правки кода, тесты и пул-реквесты в изолированных облачных ВМ",
      duties: [
        "Писать и проверять код в эфемерных Uno ВМ",
        "Готовить PR, отчёты о тестах и технические заметки",
      ],
      projects: projectSlugs,
      connectors: req.connected_connectors.filter((c) => c === "github"),
    });
    specialistBlueprints.push({
      baseId: "research-uno",
      name: "Аналитик",
      emoji: "🔍",
      role: "Исследования, сводки по документам, письмам и конкурентам",
      duties: [
        "Готовить структурированные отчёты и сравнения",
        "Вытягивать главное из почты, Drive и Notion",
      ],
      projects: projectSlugs.slice(0, 3),
      connectors: req.connected_connectors.filter(
        (c) => c === "gmail" || c === "google-drive" || c === "notion",
      ),
    });
    if (req.quiz.team_split !== "lean") {
      specialistBlueprints.push({
        baseId: "ops-uno",
        name: "Операционка",
        emoji: "📋",
        role: "Коммуникации, календарь, контроль дедлайнов и публикация материалов",
        duties: [
          "Следить за сроками и напоминаниями без шума",
          "Собирать регулярные дайджесты и публиковать отчёты",
        ],
        projects: projectSlugs.slice(0, 2),
        connectors: req.connected_connectors.filter(
          (c) => c === "gmail" || c === "telegram" || c === "slack",
        ),
      });
    }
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
      instruction: `Ты профильный бот «${spec.name}». ${spec.role}. Всегда запрашивай секреты только по мере необходимости и складывай готовые артефакты аккуратно на полку.`,
      duties: spec.duties,
      projects: spec.projects,
      allowed_computers: allHands,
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
          text: "Никогда не копировать .env без явного разрешения; запрашивать секреты точечно.",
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
    ? `**Фокус недели:** ${req.quiz.weekly_goal.trim()}`
    : "**Фокус недели:** Запустить рабочее пространство и передать первые рутинные задачи ботам.";

  const projectBullets =
    proposedProjects.length > 0
      ? proposedProjects.map((p) => `- **${p.name}** (\`${p.path}\`) — ${p.reason}`).join("\n")
      : "- Проекты можно подключить в любой момент через Unigit или в настройках бота.";

  const starterDocContent = [
    "# План недели и карта пространства",
    "",
    goalLine,
    "",
    "## Команда ботов",
    ...bots.map((b) => `- **${b.name}** — ${b.role}`),
    "",
    "## Активные проекты",
    projectBullets,
    "",
    "## Режим работы",
    `- ${focusNote}`,
    `- ${quietNote}`,
    req.quiz.enable_morning_brief && req.quiz.morning_brief_time !== "off"
      ? `- Утренний бриф: каждый день в ${req.quiz.morning_brief_time} (на отдельной быстрой модели Uno AI, не тратит лимиты подписок).`
      : "- Утренний бриф выключен (можно включить в Настройках).",
  ].join("\n");

  const botChipsHtml = bots
    .map(
      (b) =>
        `<button type="button" onclick="window.uno && window.uno.send('Расскажи, с чего лучше начать работу с ботом ${escapeHtml(b.name)}')" style="display:inline-flex;align-items:center;gap:6px;padding:6px 10px;border-radius:8px;border:1px solid var(--uno-border,#e4e4e7);background:var(--uno-card,#ffffff);color:var(--uno-fg,#18181b);font-size:12px;cursor:pointer;"><span>${escapeHtml(b.name)}</span></button>`,
    )
    .join("");

  const welcomeHtml = `<!doctype html>
<html>
<body style="margin:0;padding:14px;font-family:system-ui,-apple-system,sans-serif;background:transparent;color:var(--uno-fg,#18181b);">
  <div style="display:flex;flex-direction:column;gap:10px;">
    <div style="font-size:13px;font-weight:600;">Пространство собрано · ${bots.length} ${bots.length === 1 ? "бот" : bots.length < 5 ? "бота" : "ботов"}</div>
    <div style="font-size:12px;opacity:0.78;line-height:1.45;">${escapeHtml(req.quiz.weekly_goal?.trim() || "Справа открыт стартовый документ с планом недели — его можно править вместе с ботом.")}</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;">${botChipsHtml}</div>
    <div style="display:flex;flex-wrap:wrap;gap:6px;padding-top:4px;">
      <button type="button" onclick="window.uno && window.uno.send('Собери первую сводку по моим проектам и предложи 3 следующих шага')" style="padding:7px 12px;border-radius:8px;border:none;background:var(--uno-primary,#18181b);color:var(--uno-primary-fg,#ffffff);font-size:12px;font-weight:500;cursor:pointer;">Собрать первую сводку</button>
      <button type="button" onclick="window.uno && window.uno.send('Покажи, какие коннекторы и проекты сейчас доступны команде')" style="padding:7px 12px;border-radius:8px;border:1px solid var(--uno-border,#e4e4e7);background:transparent;color:inherit;font-size:12px;cursor:pointer;">Проверить доступы</button>
    </div>
  </div>
</body>
</html>`;

  const miniWidgetHtml = `<!doctype html>
<html>
<body style="margin:0;padding:12px;font-family:system-ui,-apple-system,sans-serif;background:transparent;color:var(--uno-fg,#18181b);">
  <div style="font-size:12px;font-weight:600;margin-bottom:6px;">Пульс недели</div>
  <div style="font-size:12px;opacity:0.8;line-height:1.45;">${escapeHtml(req.quiz.weekly_goal?.trim() || "Все боты готовы. Запусти задачу или проверь полку «Готовое».")}</div>
</body>
</html>`;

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
    workspace_ui: {
      preset,
      pinned_items: [
        {
          kind: "doc",
          label: "План недели",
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
          label: "Ждёт тебя",
          size: "m",
          block_type: "needs-you",
        },
        {
          kind: "ai_mini_widget",
          label: "Пульс недели",
          size: "s",
          block_type: "bot-doc",
          html_doc: {
            key: "weekly-pulse-widget",
            title: "Пульс недели",
            html: miniWidgetHtml,
          },
        },
      ],
    },
    first_dialog: {
      main_bot_temp_id: mainTempId,
      starter_doc: {
        key: "starter-dashboard",
        title: "План недели и карта пространства",
        kind: "markdown",
        content: starterDocContent,
      },
      welcome_message: {
        text: "Рабочее пространство готово. Справа открыт ваш стартовый план — выберите быстрый шаг ниже или напишите, с чего начнём.",
        html_block: {
          id: `welcome-card-${runId}`,
          title: "Обзор пространства",
          html: welcomeHtml,
          height: 220,
        },
      },
    },
  };
}
