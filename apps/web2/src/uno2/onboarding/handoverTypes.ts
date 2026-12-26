/**
 * TypeScript contracts for Uno Work 2.0 Handover ("Приёмка дел"):
 * - Contract A: daemon read-only inventory (`POST /api/manager/onboarding/inventory`)
 * - Contract B: handover classifier & bot proposal (`POST /api/v1/work/onboarding/handover-plan`)
 * - Client-side cross-computer fan-out & progress types
 *
 * Mirrors `reports/day_2026-12-19/handover-build/CONTRACTS.md`.
 *
 * @module uno2/onboarding/handoverTypes
 */
import type { EnvironmentId } from "@t3tools/contracts";

// ── Contract A: Daemon Inventory (`POST /api/manager/onboarding/inventory`) ───

export type HandoverCliProvider = "claude" | "codex" | "antigravity" | "gemini";

export type HandoverInventoryThreadStatus = "running" | "waiting" | "idle" | "error";

export type HandoverInventoryHandlerKind = "chat" | "assistant" | "bot" | null;

export interface HandoverInventoryRequest {
  /** Include Uno Work chats from SQLite projections. Default: `true`. */
  readonly include_uno_chats?: boolean | undefined;
  /** Include local CLI sessions (local Mac only, explicit opt-in). Default: `false`. */
  readonly include_cli_history?: boolean | undefined;
  /** Backwards-compatible alias for `include_cli_history`. */
  readonly read_cli_history?: boolean | undefined;
  /** Lookback window for recent idle threads in days (clamped 1..30). Default: `14`. */
  readonly idle_days?: number | undefined;
  /** Max threads to include deep message excerpts for (clamped 1..300). Default: `150`. */
  readonly max_deep_chats?: number | undefined;
}

export interface HandoverInventoryComputer {
  readonly environment_id?: string | undefined;
  readonly computer_id?: string | undefined;
  readonly box_id?: number | undefined;
  readonly name: string;
  readonly platform: string;
  readonly home_dir?: string | undefined;
  readonly is_local_mac?: boolean | undefined;
}

export interface HandoverInventoryProject {
  readonly id?: string | undefined;
  readonly name: string;
  readonly path: string;
  readonly git_remote?: string | undefined;
  readonly branch?: string | undefined;
  readonly is_uno_project: boolean;
}

export interface HandoverInventoryThreadMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly created_at?: string | undefined;
}

export interface HandoverInventoryPullRequest {
  readonly number: number;
  readonly title?: string | undefined;
  readonly state?: string | undefined;
}

export interface HandoverInventoryThread {
  readonly thread_id: string;
  readonly title: string;
  readonly project_id?: string | undefined;
  readonly project_name?: string | undefined;
  readonly workspace_root?: string | undefined;
  readonly git_remote?: string | undefined;
  readonly status: HandoverInventoryThreadStatus;
  readonly pending_approval_count: number;
  readonly pending_user_input_count: number;
  readonly has_actionable_plan: boolean;
  readonly pending_for_you: boolean;
  readonly goal_text?: string | undefined;
  readonly pinned: boolean;
  readonly archived: boolean;
  readonly agents_closed: boolean;
  readonly handler_kind?: HandoverInventoryHandlerKind | undefined;
  readonly handler_id?: string | undefined;
  readonly source?: string | undefined;
  readonly turn_count: number;
  readonly compacted: boolean;
  readonly created_at: string;
  readonly updated_at: string;
  readonly last_active_at: string;
  readonly first_user_message?: string | undefined;
  readonly last_messages?: readonly HandoverInventoryThreadMessage[] | undefined;
  readonly pull_requests?: readonly HandoverInventoryPullRequest[] | undefined;
  /** Combined text excerpt size in bytes (invariant: <= 2048). */
  readonly excerpt_bytes: number;
  /** False when `max_deep_chats` cap was exceeded and only titles/metadata were included. */
  readonly deep_included: boolean;
  /** Another chat's agent started it and the person never wrote there: it is that chat's work. */
  readonly by_agent?: boolean | undefined;
  /** The chat whose agent started this one; `computer_name`: it lives on another computer. */
  readonly parent?:
    | { readonly thread_id: string; readonly computer_name?: string | undefined }
    | undefined;
  /** A short helper of its parent, not work of its own. */
  readonly helper?: boolean | undefined;
  /** Its own copy of the project and branch, when it works in one. */
  readonly worktree_path?: string | undefined;
  readonly branch?: string | undefined;
  /** Its turn is over, but commands or agents it left behind still run. */
  readonly works_behind?: boolean | undefined;
  /** It works in passes or by a schedule: between two steps it is not finished. */
  readonly passes?: boolean | undefined;
  /** A step or two and no more: begun by the person and left for a day, or by somebody else. */
  readonly barely?: "theirs" | "others" | undefined;
  /** Why it stands still, when it does (`@t3tools/shared/chatStandstill`). */
  readonly stopped?: "limit" | "error" | "unanswered" | undefined;
  /** What it asks the person: its last question, or its card nobody answered. */
  readonly asks?: string | undefined;
  /** The question only offers more: the work asked for is done. */
  readonly offer?: boolean | undefined;
}

export interface HandoverInventoryAssistant {
  readonly present: boolean;
  /** Secret-redacted excerpt (<= 4096 bytes). */
  readonly notes_excerpt?: string | undefined;
  /** Secret-redacted excerpt (<= 2048 bytes). */
  readonly instructions_excerpt?: string | undefined;
  readonly facts?: readonly string[] | undefined;
  readonly linked_projects?: readonly string[] | undefined;
  readonly telegram_connected?: boolean | undefined;
  readonly slack_connected?: boolean | undefined;
}

export interface HandoverInventoryAutomation {
  readonly id: string;
  readonly title: string;
  readonly schedule?: string | undefined;
  /** Secret-redacted excerpt (<= 512 bytes). */
  readonly prompt_excerpt?: string | undefined;
  readonly enabled: boolean;
  readonly project_id?: string | undefined;
}

export interface HandoverInventoryApp {
  readonly id: string;
  readonly name: string;
  readonly type?: string | undefined;
  readonly port?: number | undefined;
  readonly runs?: string | undefined;
}

export interface HandoverInventoryCliSession {
  readonly provider: HandoverCliProvider;
  readonly session_id: string;
  readonly title?: string | undefined;
  readonly cwd: string;
  readonly git_remote?: string | undefined;
  readonly first_user_message?: string | undefined;
  readonly last_assistant_message?: string | undefined;
  readonly started_at?: string | undefined;
  readonly last_active_at?: string | undefined;
  readonly active_in_terminal: boolean;
}

export interface HandoverInventoryAudit {
  readonly total_threads: number;
  readonly active_or_waiting: number;
  readonly recent_idle: number;
  readonly deep_parsed: number;
  readonly titles_only: number;
  readonly skipped_archived: number;
  readonly skipped_agents_closed: number;
  readonly skipped_old_or_empty: number;
  readonly secrets_redacted_count: number;
  readonly cli_sessions_count: number;
  readonly duration_ms: number;
}

export interface HandoverInventoryResponse {
  readonly schema_version: 1;
  /** Chats say why they stand still; an older computer's excerpts have to tell it. */
  readonly tells_standstill?: true | undefined;
  /** Chats say who started them; without it only what other computers know of them does. */
  readonly tells_tree?: true | undefined;
  readonly collected_at: string;
  readonly computer: HandoverInventoryComputer;
  readonly projects: readonly HandoverInventoryProject[];
  readonly threads: readonly HandoverInventoryThread[];
  readonly assistant: HandoverInventoryAssistant;
  readonly automations: readonly HandoverInventoryAutomation[];
  readonly apps: readonly HandoverInventoryApp[];
  readonly cli_sessions?: readonly HandoverInventoryCliSession[] | undefined;
  readonly audit: HandoverInventoryAudit;
}

// ── Contract B: Handover Plan (`POST /api/v1/work/onboarding/handover-plan`) ─

export type HandoverOfflineReason =
  | "offline"
  | "timeout"
  | "unauthorized"
  | "unsupported_version"
  | "error";

export interface HandoverOfflineComputer {
  readonly environment_id?: string | undefined;
  readonly computer_id?: string | undefined;
  readonly name: string;
  readonly reason: HandoverOfflineReason;
  readonly detail?: string | undefined;
}

export interface HandoverExistingBotRef {
  readonly id: string;
  readonly name: string;
  readonly is_main?: boolean | undefined;
  readonly projects: readonly string[];
  readonly allowed_computers?: readonly string[] | undefined;
}

export interface HandoverPlanRequest {
  readonly inventories: readonly HandoverInventoryResponse[];
  readonly offline_computers: readonly HandoverOfflineComputer[];
  readonly existing_bots: readonly HandoverExistingBotRef[];
  readonly connected_ai_sources: readonly string[];
  readonly include_cli_sessions: boolean;
  readonly max_deep_chats?: number | undefined;
  /** ISO 639-1 language the person writes in; deal cards follow each chat's own language. */
  readonly lang?: string | undefined;
}

export type HandoverPlanPhase = "collecting" | "classifying" | "synthesizing";

export interface HandoverPlanProgressEvent {
  readonly phase: HandoverPlanPhase;
  readonly processed: number;
  readonly total: number;
  readonly projects_count: number;
  readonly active_count: number;
  readonly message: string;
}

export interface HandoverPlanResultEvent {
  readonly plan: HandoverPlan;
}

export interface HandoverPlanErrorEvent {
  readonly error: string;
  readonly code?: string | undefined;
}

export interface HandoverProjectLocation {
  readonly computer_id?: string | undefined;
  readonly environment_id?: string | undefined;
  readonly computer_name: string;
  readonly path: string;
}

export interface HandoverPlanProject {
  /** Normalized console project ID (`^[a-z0-9][a-z0-9._-]{0,63}$`). */
  readonly canonical_id: string;
  readonly name: string;
  readonly git_remote?: string | undefined;
  readonly locations: readonly HandoverProjectLocation[];
  readonly auto_sync_eligible: boolean;
}

export type HandoverDealSourceKind = "uno_thread" | "cli_session";

export type HandoverDealState =
  | "active"
  | "waiting_human"
  | "finishing"
  | "idle_unfinished"
  | "done"
  | "bloated"
  | "active_in_terminal";

export type HandoverDealMode = "takeover" | "drain_and_close" | "restart_fresh" | "ignore";

export interface HandoverDeal {
  /** Stable ID: `"thread:<computerKey>:<thread_id>"` or `"cli:<computerKey>:<provider>:<session_id>"`. */
  readonly deal_id: string;
  readonly source_kind: HandoverDealSourceKind;
  readonly computer_id?: string | undefined;
  readonly environment_id?: string | undefined;
  readonly computer_name: string;
  readonly box_id?: number | undefined;
  readonly thread_id?: string | undefined;
  readonly cli_provider?: HandoverCliProvider | undefined;
  readonly cli_session_id?: string | undefined;
  readonly project_canonical_id?: string | undefined;
  readonly project_name?: string | undefined;
  readonly title: string;
  readonly goal: string;
  readonly state: HandoverDealState;
  readonly last_result: string;
  readonly waiting_for?: string | undefined;
  readonly turn_count: number;
  readonly compacted: boolean;
  readonly agents_closed: boolean;
  readonly recommended_mode: HandoverDealMode;
  readonly recommended_reason: string;
  readonly assigned_bot_key: string;
}

export interface HandoverBotProposal {
  /** `"main"` or deterministic domain/project key (e.g. `"proj:<canonical_id>"`). */
  readonly bot_key: string;
  /** Set when `is_existing === true`. */
  readonly existing_bot_id?: string | undefined;
  /** When `true`, existing bot name/instructions/schedules/secrets MUST NEVER be overwritten. */
  readonly is_existing: boolean;
  readonly is_main: boolean;
  readonly name: string;
  readonly role_summary: string;
  /** Exact console project IDs; NEVER contains `"*"`. */
  readonly projects: readonly string[];
  readonly workspace_paths: Readonly<Record<string, string>>;
  /** `"computer:<id>"` entries or `"ephemeral"`. */
  readonly allowed_computers: readonly string[];
  readonly default_hand: string;
  readonly deal_ids: readonly string[];
  readonly active_count: number;
  readonly waiting_count: number;
  readonly recent_memory_count: number;
  /** 1–3 concise highlights of the bot's top deals. */
  readonly top_highlights: readonly string[];
  readonly inherit_assistant_memory?: boolean | undefined;
  readonly migrate_automation_ids?: readonly string[] | undefined;
}

export interface HandoverPlanSummary {
  readonly total_deals: number;
  readonly to_handover: number;
  readonly to_ignore: number;
  readonly waiting_human: number;
  readonly active: number;
  readonly projects_count: number;
  readonly offline_computers: readonly HandoverOfflineComputer[];
  readonly skipped_history_count: number;
}

export interface HandoverPlan {
  readonly schema_version: 1;
  readonly generated_at: string;
  readonly fallback_used: boolean;
  readonly model_used?: string | undefined;
  readonly summary: HandoverPlanSummary;
  readonly projects: readonly HandoverPlanProject[];
  readonly deals: readonly HandoverDeal[];
  readonly bots: readonly HandoverBotProposal[];
}

// ── Cross-computer fan-out & collection progress ─────────────────────────────

export interface HandoverCollectionTarget {
  readonly environmentId?: EnvironmentId | undefined;
  readonly computerId?: string | undefined;
  readonly boxId?: number | undefined;
  readonly name: string;
  /** True only for the local desktop/Mac machine eligible for local CLI history scanning. */
  readonly isLocalMachine?: boolean | undefined;
  /** Optional known computer power/connection state from the account list. */
  readonly status?: "online" | "offline" | "sleeping" | "starting" | (string & {}) | undefined;
}

export interface HandoverCollectionProgress {
  readonly phase: "collecting";
  readonly completedComputers: number;
  readonly totalComputers: number;
  readonly foundThreads: number;
  readonly foundProjects: number;
  readonly offlineCount: number;
}
