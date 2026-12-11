/**
 * Uno 2.0 domain contracts for Uno Work 2.0 UI (Stream C).
 *
 * Strictly mirrors `strategy/uno-2.0/CONTRACTS.md` §§1, 2, 3.
 *
 * @module uno2/types
 */

// ── §1. AI Sources ────────────────────────────────────────────────────────────

export type AISourceProvider = "gemini" | "anthropic" | "openai" | "openrouter" | "uno" | "custom";

export type AISourceKind = "api_key" | "oauth_gateway" | "harness_host";

export type AISourceRole = "voice" | "coder" | "deep" | "distill";

export type AISourceStatus = "ready" | "cooldown" | "auth_required" | "disabled";

export type AISourceReasoning = "none" | "low" | "medium" | "high";

export interface AISource {
  readonly id: string;
  readonly label: string;
  readonly provider: AISourceProvider;
  readonly kind: AISourceKind;
  readonly account_tag: string;
  readonly priority: number;
  readonly enabled: boolean;
  readonly roles: readonly AISourceRole[];
  readonly default_model: string;
  readonly base_url: string;
  readonly harness_host_box_id: number | null;
  readonly computer_id?: string | null;
  readonly harness_host_label?: string | null;
  readonly status: AISourceStatus;
  readonly cooldown_until: string | null;
  readonly last_error: string;
  readonly secret_hint?: string;
  /**
   * Sterile Token VM metadata (STERILE_TOKEN_VM_SPEC §0, §3). Optional: older
   * services leave them out and the UI falls back to calm defaults.
   * `dedicated_ip` is the host's own IP when known, `true` when only the fact is.
   */
  readonly dedicated_ip?: string | boolean | null;
  readonly sterile_mode?: boolean | null;
  readonly execution_sandbox_mode?: "remote_cow" | "local" | (string & {}) | null;
  readonly host_kind?: "token_vm" | "mac" | "vps" | (string & {}) | null;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface RoleRoutingRule {
  readonly prefer_providers: readonly AISourceProvider[];
  readonly reasoning: AISourceReasoning;
  readonly fallback: boolean;
}

export type RoutingPolicy = Readonly<Record<AISourceRole, RoleRoutingRule>>;

export interface AISourcesSnapshot {
  readonly sources: readonly AISource[];
  readonly policy: RoutingPolicy;
}

export interface CreateAISourceInput {
  readonly label: string;
  readonly provider: AISourceProvider;
  readonly kind: AISourceKind;
  readonly account_tag: string;
  readonly priority: number;
  readonly enabled?: boolean;
  readonly roles: readonly AISourceRole[];
  readonly default_model: string;
  readonly base_url?: string;
  readonly harness_host_box_id?: number | null;
  readonly computer_id?: string | null;
  readonly harness_host_label?: string | null;
  /** Accepted on POST/PATCH only; never returned in GET. */
  readonly api_key?: string;
  readonly secret?: string;
}

export interface UpdateAISourceInput {
  readonly label?: string;
  readonly account_tag?: string;
  readonly priority?: number;
  readonly enabled?: boolean;
  readonly roles?: readonly AISourceRole[];
  readonly default_model?: string;
  readonly base_url?: string;
  readonly harness_host_box_id?: number | null;
  readonly computer_id?: string | null;
  readonly harness_host_label?: string | null;
  readonly api_key?: string;
  readonly secret?: string;
}

export interface ReportQuotaInput {
  readonly cooldown_seconds?: number;
  readonly cooldown_until?: string;
  readonly reason?: string;
}

// ── §2. Fluid Bots ────────────────────────────────────────────────────────────

export interface BotModelRoles {
  readonly voice: "voice";
  readonly worker: "coder" | "deep";
  readonly distill: "distill";
}

export interface BotTelegramBinding {
  readonly username?: string;
  readonly chat_id?: string;
  readonly connected: boolean;
  /** The old bot that still runs on a computer in parallel (`@cooper_helper_bot`). */
  readonly legacy_username?: string;
  /** Where that old bot runs (`box-395`). */
  readonly legacy_host?: string;
}

export type BotRoutingTier = "voice" | "coder" | "deep";

/** `UI work → deep`: which worker tier a kind of task goes to (WORK_V2_OVERHAUL §2.1). */
export interface BotRoutingRule {
  readonly task_type: string;
  readonly tier: BotRoutingTier;
  readonly model?: string;
  readonly note?: string;
}

export interface BotProfile {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly role: string;
  readonly projects: readonly string[];
  readonly allowed_computers: readonly string[];
  readonly model_roles: BotModelRoles;
  readonly telegram?: BotTelegramBinding;
  readonly engine: "fluid";
  /** Tone of voice: `Direct · Brief · Nerdy`. */
  readonly character?: string;
  readonly duties?: readonly string[];
  /** Where tasks run unless told otherwise: `ephemeral`, `spark`, `computer:<id>`. */
  readonly default_hand?: string;
  /** Account connectors this bot may use: `gmail`, `google-drive`, `notion`, `github`. */
  readonly connectors?: readonly string[];
  readonly routing_rules?: readonly BotRoutingRule[];
  /** Project → folder on a computer (`uno-project` → `~/projects/uno-project`). */
  readonly workspace_paths?: Readonly<Record<string, string>>;
  readonly created_at: string;
  readonly updated_at: string;
}

// ── Interactive cards on bot messages ────────────────────────────────────────

export interface BotChoiceOption {
  readonly label: string;
  readonly description?: string;
  readonly value?: string;
  readonly recommended?: boolean;
}

export interface BotChoiceCard {
  readonly kind: "choice";
  readonly id: string;
  readonly question: string;
  readonly task_id?: string;
  readonly options: readonly BotChoiceOption[];
  readonly selected?: string;
}

export interface BotReportMetric {
  readonly label: string;
  readonly value: string;
  readonly tone?: "good" | "bad" | "neutral";
}

export interface BotReportLink {
  readonly label: string;
  readonly url: string;
  readonly open_in?: "panel" | "external";
}

export interface BotReportCard {
  readonly kind: "report";
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly metrics?: readonly BotReportMetric[];
  readonly links?: readonly BotReportLink[];
}

export type BotCard = BotChoiceCard | BotReportCard;

export interface BotMessageRoute {
  readonly source_id?: string;
  readonly provider: string;
  readonly model: string;
  readonly role?: AISourceRole;
}

export interface BotMessage {
  readonly seq: number;
  readonly id: string;
  readonly sender: "user" | "bot" | "system";
  readonly text: string;
  readonly task_ids?: readonly string[];
  readonly route?: BotMessageRoute;
  readonly cards?: readonly BotCard[];
  readonly created_at: string;
}

export type BotTaskMode = "micro" | "focused";

export type BotTaskStatus = "queued" | "running" | "waiting_user" | "done" | "failed" | "cancelled";

export type BotTaskRoleTier = "coder" | "deep" | "voice";

export interface BotTask {
  readonly id: string;
  readonly bot_id: string;
  readonly title: string;
  readonly project?: string;
  readonly mode: BotTaskMode;
  readonly status: BotTaskStatus;
  readonly role_tier: BotTaskRoleTier;
  readonly target_hand?: string;
  readonly rules: readonly string[];
  readonly summary: string;
  readonly artifact_urls?: readonly string[];
  readonly steering_queue?: readonly string[];
  /** Set while `waiting_user`: what the task asks. */
  readonly waiting_question?: string;
  readonly waiting_options?: readonly BotChoiceOption[];
  readonly created_at: string;
  readonly updated_at: string;
}

export type MemoryFactKind = "decision" | "preference" | "fact" | "convention";

export interface MemoryFact {
  readonly id: string;
  readonly kind: MemoryFactKind;
  readonly text: string;
  readonly source_seq?: number;
  readonly updated_at: string;
}

export interface BotMemoryIndexEntry {
  readonly scope: string;
  readonly summary: string;
  readonly fact_count: number;
  readonly updated_at: string;
}

export interface BotMemoryScope {
  readonly scope: string;
  readonly updated_at: string;
  readonly facts: readonly MemoryFact[];
}

export interface BotMemoryResponse {
  readonly index: readonly BotMemoryIndexEntry[];
  readonly scopes: Readonly<Record<string, BotMemoryScope>>;
}

export interface BotStreamResponse {
  readonly messages: readonly BotMessage[];
  readonly active_tasks: readonly BotTask[];
}

export interface SendBotMessageInput {
  readonly text: string;
  readonly project_hint?: string;
}

export interface SendBotMessageResponse {
  readonly reply: BotMessage;
  readonly spawned_tasks: readonly BotTask[];
  readonly steered_tasks: readonly string[];
  readonly memory_updates: readonly MemoryFact[];
}

export interface BotTaskDetailResponse {
  readonly task: BotTask;
  readonly trace_url?: string;
}

export interface SteerTaskInput {
  readonly text: string;
  readonly cancel?: boolean;
}

export interface CreateBotInput {
  readonly name: string;
  readonly emoji?: string;
  readonly role: string;
  readonly projects?: readonly string[];
  readonly allowed_computers?: readonly string[];
  readonly worker_tier?: "coder" | "deep";
}

export interface UpdateBotInput {
  readonly name?: string;
  readonly emoji?: string;
  readonly role?: string;
  readonly projects?: readonly string[];
  readonly allowed_computers?: readonly string[];
  readonly worker_tier?: "coder" | "deep";
  readonly character?: string;
  readonly duties?: readonly string[];
  readonly default_hand?: string;
  readonly connectors?: readonly string[];
  readonly routing_rules?: readonly BotRoutingRule[];
  readonly workspace_paths?: Readonly<Record<string, string>>;
  /** Replace the Telegram binding (e.g. `{ connected: false }` to disconnect). */
  readonly telegram?: BotTelegramBinding;
  /** A BotFather token: the service checks it and binds the bot's Telegram. */
  readonly telegram_bot_token?: string;
}

export interface CreateMemoryFactInput {
  /** `bot` (General) or `project:<slug>`; the service defaults to `bot`. */
  readonly scope?: string;
  readonly kind: MemoryFactKind;
  readonly text: string;
}

export interface DistillMemoryResponse {
  readonly ok?: boolean;
  readonly facts_added?: number;
  readonly facts_removed?: number;
}

// ── Cloud schedules (`env.TIMERS.cron`, WORK_V2_OVERHAUL §2.1) ────────────────

export interface BotSchedule {
  readonly id: string;
  readonly bot_id: string;
  readonly name: string;
  /** 5-field cron in UTC. */
  readonly cron: string;
  /** Display timezone, e.g. `Europe/Moscow`. */
  readonly timezone?: string;
  /** Human words, e.g. `Fridays at 15:00 MSK`. */
  readonly label?: string;
  readonly prompt: string;
  readonly project?: string;
  readonly target_hand?: string;
  readonly enabled: boolean;
  readonly timer_id?: string;
  readonly last_run_at?: string;
  readonly last_task_id?: string;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface CreateBotScheduleInput {
  readonly name: string;
  readonly cron: string;
  readonly timezone?: string;
  readonly label?: string;
  readonly prompt: string;
  readonly project?: string;
  readonly target_hand?: string;
  readonly enabled?: boolean;
}

export interface UpdateBotScheduleInput {
  readonly name?: string;
  readonly cron?: string;
  readonly timezone?: string;
  readonly label?: string;
  readonly prompt?: string;
  readonly project?: string;
  readonly target_hand?: string;
  readonly enabled?: boolean;
}

export interface RunBotScheduleResponse {
  readonly schedule: BotSchedule;
  readonly task?: BotTask;
}

// ── Unified inbox (`GET /v1/inbox`) ──────────────────────────────────────────

export type BotInboxItemKind = "needs_input" | "completed" | "failed";

export interface BotInboxItem {
  /** `task:<botId>:<taskId>`. */
  readonly id: string;
  readonly kind: BotInboxItemKind;
  readonly bot_id: string;
  readonly bot_name: string;
  readonly task_id: string;
  readonly title: string;
  readonly summary: string;
  readonly options?: readonly BotChoiceOption[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotInboxResponse {
  readonly items: readonly BotInboxItem[];
  readonly waiting_count: number;
  readonly unread_count: number;
}

// ── Task trace (`GET /v1/bots/{botId}/tasks/{taskId}/trace`) ─────────────────

export type TaskTraceKind = "think" | "exec" | "ask" | "note" | "result" | "error";

export interface TaskTraceEntry {
  readonly step: number;
  readonly kind: TaskTraceKind;
  /** Short words: `Read the DNS records`. */
  readonly label?: string;
  readonly provider?: string;
  readonly model?: string;
  /** `ephemeral`, `spark`, `computer:<id>`. */
  readonly hand?: string;
  /** Friendly computer name when the service knows it (`uno-work`, `Mac`). */
  readonly hand_label?: string;
  readonly command?: string;
  readonly exit_code?: number;
  readonly duration_ms?: number;
  readonly output?: string;
  readonly at?: string;
}

export interface TaskTraceResponse {
  readonly task_id: string;
  readonly entries: readonly TaskTraceEntry[];
}

export interface ImportHermesInput {
  readonly name: string;
  readonly emoji?: string;
  readonly soul_md: string;
  readonly memory_md?: string;
  readonly daily_logs?: string;
  readonly projects?: readonly string[];
}

// ── §3. Compute Hand & Connected Computers ────────────────────────────────────

export interface ComputeHandRequest {
  readonly target: "spark" | "ephemeral" | `computer:${string}`;
  readonly script: string;
  readonly lang?: "sh" | "js" | "python";
  readonly image?: string;
  readonly size?: "micro" | "small" | "medium" | "large";
  readonly ttl_s?: number;
  readonly cwd?: string;
  readonly timeout_s?: number;
}

export interface ComputeHandResult {
  readonly ok: boolean;
  readonly target: string;
  readonly exit_code: number;
  readonly stdout_tail: string;
  readonly full_log_url?: string;
  readonly duration_ms: number;
  readonly machine_id?: string;
}

export type ComputerHandStatus = "online" | "idle" | "offline";

export type ComputerHandKind = "mac" | "vps" | "cloud_vm" | "device";

export interface ConnectedComputer {
  readonly id: string;
  readonly name: string;
  readonly kind: ComputerHandKind;
  readonly status: ComputerHandStatus;
  readonly protocol: string | null;
  readonly serverVersion: string | null;
  readonly detail: string;
  readonly capabilities: readonly string[];
  readonly isHarnessHost?: boolean;
  readonly environmentId?: string | null;
  readonly boxId?: number | null;
  readonly lastSeenAt?: string | null;
  readonly source: "daemon" | "local-helper" | "thin-connect";
}
