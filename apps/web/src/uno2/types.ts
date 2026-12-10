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
  readonly created_at: string;
  readonly updated_at: string;
}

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

// ── Fluid Apps ────────────────────────────────────────────────────────────────

export type FluidAppCapability =
  | "cloud_ui"
  | "spark"
  | "render_farm"
  | "local_files"
  | "local_gpu"
  | "devices"
  | "s3_drive"
  | "kv_data";

export interface FluidAppManifest {
  readonly id: string;
  readonly name: string;
  readonly emoji: string;
  readonly tagline: string;
  readonly description: string;
  readonly status: "live" | "beta" | "ready";
  readonly featured?: boolean;
  readonly capabilities: readonly FluidAppCapability[];
  readonly openRoute?: string;
  readonly externalUrl?: string;
  readonly metricsLabel?: string;
}
