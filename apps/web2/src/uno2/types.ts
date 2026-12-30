/**
 * Uno 2.0 domain contracts for Uno Work 2.0 UI (Stream C).
 *
 * Strictly mirrors `strategy/uno-2.0/CONTRACTS.md` §§1, 2, 3.
 *
 * @module uno2/types
 */
import type { BotPageRef } from "./pageWords";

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
  /**
   * The account's personal cloud session behind this plan (`host_kind:
   * "token_vm"`, newer console only): it never comes with a machine id.
   */
  readonly host_state?: "ready" | "starting" | "error" | (string & {}) | null;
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

export interface AISourceModel {
  readonly id: string;
  readonly label: string;
  readonly description?: string | null;
  readonly default?: boolean;
}

export interface AISourceModelsResponse {
  readonly source_id: string;
  readonly provider: string;
  readonly models: readonly AISourceModel[];
  readonly from: "cli" | "catalog";
  readonly fetched_at: string;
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
  /** The plan works again: forgets a limit or an ended sign-in. */
  readonly clear?: boolean;
}

// ── §2. Fluid Bots ────────────────────────────────────────────────────────────

export interface BotModelRoles {
  readonly voice: "voice";
  readonly worker: "coder" | "deep";
  readonly distill: "distill";
}

export type BotTelegramDmPolicy = "owner" | "anyone";
export type BotTelegramGroupMode = "mentions" | "all";

export interface BotTelegramGroup {
  readonly chat_id: string;
  readonly title: string;
  readonly enabled: boolean;
  readonly mode?: BotTelegramGroupMode;
}

export interface BotTelegramBinding {
  readonly username?: string;
  readonly chat_id?: string;
  readonly connected: boolean;
  /** Who may message the bot in Telegram (`owner` by default, or `anyone`). */
  readonly dm_policy?: BotTelegramDmPolicy;
  /** Group chats the bot has been added to and whether it may work in each. */
  readonly groups?: readonly BotTelegramGroup[];
  /** The old bot that still runs on a computer in parallel (`@old_helper_bot`). */
  readonly legacy_username?: string;
  /** Where that old bot runs (`box-395`). */
  readonly legacy_host?: string;
  /** Only in an answer of the service: it was connected, and the service has no token for it. */
  readonly token_missing?: boolean;
}

/** `POST /v1/bots/{id}/telegram/link`: opens once, for 15 minutes. Never cache or log it. */
export interface BotTelegramLink {
  readonly url: string;
  readonly username: string;
  readonly expires_at: string;
}

export type BotRoutingTier = "voice" | "coder" | "deep";

/** Where a background task runs: a personal AI plan's own tool, or Uno's cloud. */
export type BotTaskExecutor = "spark" | "native_harness";

export type BotHarnessKind = "claude" | "codex" | "antigravity" | "gemini";

export type BotRoutingEffort = "low" | "medium" | "high" | "max";

/**
 * `UI work → deep`: which worker tier a kind of task goes to (WORK_V2_OVERHAUL §2.1).
 * The settings screen keeps three fixed rows as `task_type` `chat` / `work` / `hard`
 * (`botRouting.logic.ts`); any other rule is kept as it is and shown in Advanced.
 */
export interface BotRoutingRule {
  readonly task_type: string;
  readonly tier: BotRoutingTier;
  readonly model?: string;
  readonly note?: string;
  readonly executor?: BotTaskExecutor;
  readonly harness?: BotHarnessKind;
  readonly effort?: BotRoutingEffort;
  /**
   * The AI connection on the bot's computer this rule runs on (an Uno Work
   * provider instance id, e.g. `claude_work`); unset — that harness's default
   * connection there. One per bot and harness: see `withBotConnection`.
   */
  readonly connection?: string;
  /**
   * The saved AI plan (console AI source id) this row runs on, when the
   * person has more than one of a kind (work and personal Claude). Written
   * by Work 2.0; a bot service that doesn't read it yet runs the harness's
   * default sign-in.
   */
  readonly source_id?: string;
}

/** `off` is also what has no rule at all. */
export type BotTeamRule = "off" | "read" | "ask" | "full";

/** Where a talk with others took place (`telegram`, `doinc`, `call`, `slack`, …). */
export type BotTalkPlace = "telegram" | "doinc" | "call" | "slack" | (string & {});

/** Who else may set work for the bot, and with what of the owner's it does that work. */
export interface BotTeam {
  /** Account id such as `telegram:<number>` or `doinc:<id>`; the name is only to show. */
  readonly people: readonly { readonly id: string; readonly name: string }[];
  readonly projects: readonly string[];
  /** By the key of a connector (as in `connectors`) or `computer:<id>`. */
  readonly rules: Readonly<Record<string, BotTeamRule>>;
}

export interface BotKnownPerson {
  readonly id: string;
  readonly name: string;
  /** The group they were seen in; empty for a private chat. */
  readonly where: string;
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
  /** Saved self-authored instruction from onboarding ("What this bot should know"). */
  readonly instruction?: string;
  /** Secret key names granted to this bot per project slug (values never stored here). */
  readonly allowed_secrets?: Readonly<Record<string, readonly string[]>>;
  /** Connected personal Mac hand IDs known to this bot (never auto-granted by `"*"`). */
  readonly personal_mac_ids?: readonly string[];
  readonly onboarding?: BotOnboardingState;
  readonly team?: BotTeam;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotOnboardingState {
  readonly status: "not_started" | "in_progress" | "completed" | "skipped";
  readonly step?: number;
  readonly draft_instruction?: string;
  readonly updated_at?: string;
}

export interface BotChoiceCardMeta {
  readonly kind?:
    | "confirm_schedule"
    | "pause_schedule"
    | "confirm_onboarding"
    | "grant_secrets"
    /** A key of `project` isn't in the cloud: `names` says which. An option `key_sent` goes on. */
    | "missing_key"
    | "mac_offline"
    | "mac_approval"
    | "connector_approval"
    | "create_bot"
    | "access"
    | (string & {});
  readonly schedule?: {
    readonly name?: string;
    readonly cron?: string;
    readonly rhythm?: unknown;
    readonly timezone?: string;
    readonly label?: string;
    readonly prompt?: string;
    readonly quiet_when_empty?: boolean;
    readonly once?: boolean;
    readonly one_shot?: boolean;
  };
  readonly schedule_id?: string;
  readonly instruction?: string;
  readonly project?: string;
  readonly names?: readonly string[];
  /** `create_bot`: the bot another bot has prepared. The app creates it when the person presses Create. */
  readonly bot?: {
    readonly name?: string;
    readonly role?: string;
    readonly instruction?: string;
    readonly projects?: readonly string[];
    readonly project_titles?: readonly string[];
  };
  /** `access`: what the bot lacks. The app draws `own_computer` and `subscription` itself, the rest is a plain choice. */
  readonly need?: "project" | "computer" | "own_computer" | "subscription" | (string & {});
  readonly name?: string;
  readonly bot_id?: string;
  readonly computer_id?: string;
  readonly folders?: readonly string[];
  /** The person's request the access is for, in their words. */
  readonly said?: string;
  readonly lang?: "ru" | "en";
  /** `connector_approval`: what the service will do, in parts. */
  readonly shows?: BotActionShown;
}

/** What a connected service will do on Allow. The same stands in the card's question in words. */
export interface BotActionShown {
  readonly ask: string;
  readonly kind?: "mail";
  readonly lang?: "ru" | "en";
  /** The name of a field and what stands in it, to the letter. */
  readonly rows: readonly (readonly [string, string])[];
  /** The texts that go out, whole. */
  readonly texts?: readonly (readonly [string, string])[];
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
  /** Set when the card shows an earlier question again; otherwise its number is the card's `id`. */
  readonly question_id?: string;
  readonly options: readonly BotChoiceOption[];
  readonly selected?: string;
  readonly closed?: boolean;
  /** The question of an approval shown once more. The approval itself has it in `meta`. */
  readonly shows?: BotActionShown;
  readonly meta?: BotChoiceCardMeta;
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

export interface BotReportTable {
  readonly columns: readonly string[];
  readonly rows: readonly (readonly string[])[];
}

/** A titled part of a report: Markdown and/or a small table. */
export interface BotReportSection {
  readonly heading?: string;
  readonly markdown?: string;
  readonly table?: BotReportTable;
}

/** A follow-up the report offers: one click sends `prompt ?? label` to the bot. */
export interface BotReportAction {
  readonly label: string;
  readonly prompt?: string;
  readonly recommended?: boolean;
}

export interface BotReportCard {
  readonly kind: "report";
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly metrics?: readonly BotReportMetric[];
  readonly links?: readonly BotReportLink[];
  readonly sections?: readonly BotReportSection[];
  readonly actions?: readonly BotReportAction[];
}

export type BotCard = BotChoiceCard | BotReportCard;

export interface BotMessageRoute {
  readonly source_id?: string;
  readonly provider: string;
  readonly model: string;
  readonly role?: AISourceRole;
  /**
   * The chosen plan couldn't answer: `auto` — Uno AI answered instead; `ask`
   * — the reply asks whether to (uno-fluid-bot `voice.ts`).
   */
  readonly fallback?: {
    readonly mode: "auto" | "ask";
    readonly from_source_id?: string;
    readonly reason?: string;
  };
}

// ── Collaborative cloud docs (BOT_WORKSPACE_CANVAS_SPEC §2.1) ────────────────

export type BotDocKind = "markdown" | "html" | "csv" | "code";

export type BotDocAuthor = "bot" | "user";

/** A document the person and the bot co-edit; it lives with the bot, not on a computer. */
export interface BotDoc {
  readonly id: string;
  readonly bot_id: string;
  readonly title: string;
  readonly kind: BotDocKind;
  /** `ts`, `sql`, `json`… when `kind === "code"`. */
  readonly language?: string;
  readonly content: string;
  readonly version: number;
  readonly updated_by: BotDocAuthor;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotDocSummary {
  readonly id: string;
  readonly bot_id: string;
  readonly title: string;
  readonly kind: BotDocKind;
  readonly language?: string;
  readonly excerpt: string;
  readonly version: number;
  readonly updated_by: BotDocAuthor;
  readonly updated_at: string;
}

export interface CreateBotDocInput {
  /** A fixed id for a doc the app itself keeps (the Later list); taken ids are refused. */
  readonly id?: string;
  readonly title: string;
  readonly kind: BotDocKind;
  readonly content: string;
  readonly language?: string;
  readonly updated_by?: BotDocAuthor;
}

export interface UpdateBotDocInput {
  readonly title?: string;
  readonly content?: string;
  readonly kind?: BotDocKind;
  readonly language?: string;
  readonly updated_by?: BotDocAuthor;
}

// ── Dynamic message blocks (BOT_WORKSPACE_CANVAS_SPEC §2.2) ──────────────────

export interface BotFormField {
  readonly name: string;
  readonly label: string;
  readonly kind: "text" | "textarea" | "select" | "checkbox" | "number";
  readonly placeholder?: string;
  readonly required?: boolean;
  readonly default_value?: string | boolean;
  /** For `select`. */
  readonly options?: readonly string[];
}

export interface BotBoardItem {
  readonly id: string;
  readonly title: string;
  readonly note?: string;
  readonly tag?: string;
}

export interface BotBoardColumn {
  readonly id: string;
  readonly title: string;
  readonly items: readonly BotBoardItem[];
}

export interface BotGalleryImage {
  readonly url: string;
  readonly alt?: string;
  readonly caption?: string;
}

export interface BotHtmlBlock {
  readonly kind: "html";
  readonly id: string;
  readonly title: string;
  /** A self-contained document, rendered sandboxed. */
  readonly html: string;
  readonly height?: number;
  readonly open_in_panel_doc_id?: string;
  /** Conversation-card key and version: same key = same object, version grows on edits. */
  readonly card_key?: string;
  readonly card_version?: number;
}

export interface BotFormBlock {
  readonly kind: "form";
  readonly id: string;
  readonly title: string;
  /** Conversation-card key and version (see BotHtmlBlock). */
  readonly card_key?: string;
  readonly card_version?: number;
  readonly description?: string;
  readonly submit_label?: string;
  readonly fields: readonly BotFormField[];
  readonly submitted?: Readonly<Record<string, string | boolean>>;
}

export interface BotBoardBlock {
  readonly kind: "board";
  readonly id: string;
  readonly title: string;
  readonly summary?: string;
  readonly columns: readonly BotBoardColumn[];
}

export interface BotGalleryBlock {
  readonly kind: "gallery";
  readonly id: string;
  readonly title?: string;
  readonly images: readonly BotGalleryImage[];
}

export interface BotArtifactBlock {
  readonly kind: "artifact";
  readonly id: string;
  readonly doc_id: string;
  readonly title: string;
  readonly doc_kind: BotDocKind;
  readonly excerpt?: string;
  readonly version?: number;
  readonly action?: "created" | "updated";
}

/** A bot changed the account's workspace UI (sidebar, Home, look); one click undoes it. */
export interface BotWorkspaceChangeBlock {
  readonly kind: "workspace_change";
  readonly id: string;
  readonly summary: string;
  /** The `WorkspaceUISettings.version` the change produced. */
  readonly version: number;
  /** 1–4 short human bullets of what changed. */
  readonly changes: readonly string[];
  readonly undone?: boolean;
}

export type BotBlock =
  | BotHtmlBlock
  | BotFormBlock
  | BotBoardBlock
  | BotGalleryBlock
  | BotArtifactBlock
  | BotWorkspaceChangeBlock;

/** The bot asks Work to show something in the right panel (new messages only). */
export interface BotPanelAction {
  readonly action: "open";
  readonly doc_id?: string;
  readonly url?: string;
  readonly title: string;
  /** `task`: the card of `task_id`; `report`: the report on it. */
  readonly kind?: BotDocKind | "url" | "app" | "task" | "report";
  readonly task_id?: string;
}

/** What the person has open on the right while they write (§2.3). */
export interface BotActivePanelContext {
  /** `task`: a task's card or its report. */
  readonly source: "bot_doc" | "file" | "app" | "url" | "task";
  /** The task it is, or the one that made what is open. */
  readonly task_id?: string;
  readonly doc_id?: string;
  readonly path?: string;
  readonly url?: string;
  readonly title: string;
  readonly kind?: string;
  /** Capped at 6000 characters. */
  readonly content_excerpt?: string;
  readonly updated_by_user?: boolean;
}

export interface VoiceInterimUpdate {
  readonly text: string;
  readonly eta: string;
  readonly tools: readonly string[];
  readonly step: number;
  readonly at: string;
}

export interface BotMessage {
  readonly seq: number;
  readonly id: string;
  readonly sender: "user" | "bot" | "system";
  /** With `private`: only a note that the words are elsewhere. */
  readonly text: string;
  /** Words read on the person's own computer, for the account they belong to (`personalMessage.ts`). */
  readonly private?: { readonly for: string; readonly text: string };
  readonly task_ids?: readonly string[];
  readonly route?: BotMessageRoute;
  readonly cards?: readonly BotCard[];
  readonly blocks?: readonly BotBlock[];
  readonly panel_action?: BotPanelAction;
  /** Said in the quick bar / voice and recorded here. */
  readonly surface?: "quick";
  /** True when this message is an interim/handoff ack while slow lookup or background tasks run. */
  readonly interim?: boolean;
  /** Calibrated ETA string (e.g. "~15–25 сек", "~1–3 мин") shown alongside interim handoffs. */
  readonly eta?: string;
  /** One summary that changes in place while the person is away; `text` says the same in words. */
  readonly digest?: BotMessageDigest;
  readonly created_at: string;
}

export interface BotMessageDigest {
  readonly updated_at: string;
  readonly items: readonly {
    readonly task_id: string;
    readonly title: string;
    readonly state: "done" | "failed" | "needs_you" | "working";
    readonly line?: string;
  }[];
}

export type BotTaskMode = "micro" | "focused";

export type BotTaskStatus = "queued" | "running" | "waiting_user" | "done" | "failed" | "cancelled";

export type BotTaskRoleTier = "coder" | "deep" | "voice";

export interface TaskLiveSnapshot {
  readonly phase: string;
  readonly step: number;
  readonly max_steps?: number;
  readonly current_action: string;
  readonly files_touched?: readonly string[];
  readonly last_output?: string;
  readonly blocker?: string;
  /** 1-based FIFO position when waiting in the bridge/sandbox queue (`phase === "queued"`). */
  readonly queue_position?: number;
  readonly updated_at: string;
}

export type BotBurstStatus = "running" | "done" | "partial_failed" | "cancelled";

export interface BotBurst {
  readonly id: string;
  readonly bot_id: string;
  readonly title: string;
  readonly goal?: string;
  readonly project?: string;
  readonly task_ids: readonly string[];
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly status: BotBurstStatus;
  readonly synthesized?: boolean;
  readonly summary?: string;
  readonly origin_seq?: number;
  readonly created_at: string;
  readonly updated_at: string;
}

export interface BotBurstDetailResponse {
  readonly burst: BotBurst;
  readonly tasks: readonly BotTask[];
}

export interface SharedBoardTaskEntry {
  readonly bot_id: string;
  readonly bot_name: string;
  readonly bot_emoji: string;
  readonly task_id: string;
  readonly title: string;
  readonly status: BotTaskStatus;
  readonly needs_review?: boolean;
  readonly project?: string;
  readonly summary: string;
  readonly burst_id?: string;
  readonly burst_title?: string;
  readonly queue_position?: number;
  readonly artifact_urls?: readonly string[];
  readonly updated_at: string;
}

export interface SharedBoardBurstEntry {
  readonly bot_id: string;
  readonly bot_name: string;
  readonly bot_emoji: string;
  readonly burst_id: string;
  readonly title: string;
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly running: number;
  readonly queued: number;
  readonly waiting_user: number;
  readonly status: BotBurstStatus;
  readonly needs_review?: boolean;
  readonly updated_at: string;
}

export type BotProjectChatStatus =
  | "running"
  | "waiting_user"
  | "waiting"
  | "idle"
  | "done"
  | "error"
  | (string & {});

export type BotProjectChatApp = "Uno Work" | "Claude Code" | "Codex" | (string & {});

export type BotProjectChatSource =
  | "cloud_scan"
  | "mac_look"
  | "daemon_sync"
  | "attached_thread"
  | (string & {});

export interface BotProjectChat {
  readonly id?: string | undefined;
  readonly thread_id: string;
  readonly project: string;
  readonly title: string;
  readonly status: BotProjectChatStatus;
  readonly app?: BotProjectChatApp | undefined;
  readonly computer_id?: string | undefined;
  readonly computer_name?: string | undefined;
  readonly is_own_computer?: boolean | undefined;
  /** Display name of the computer (mirrors `computer_name` for backward compatibility). */
  readonly computer: string;
  readonly computer_kind?: "mac" | "cloud" | "other" | undefined;
  readonly environment_id?: string | undefined;
  readonly updated_at: string;
  readonly started_at?: string | undefined;
  readonly last_human_ask?: string | undefined;
  readonly last_assistant_snippet?: string | undefined;
  readonly ended_note?: string | undefined;
  /** Derived preview line (or legacy `last_summary` from older servers). */
  readonly last_summary?: string | undefined;
  readonly source?: BotProjectChatSource | undefined;
  readonly attached_task_id?: string | undefined;
  readonly attached_bot_id?: string | undefined;
}

export interface BotProjectChatComputerStatus {
  readonly computer_id: string;
  readonly computer_name: string;
  readonly is_own_computer: boolean;
  readonly state: "ok" | "offline" | "closed" | "timeout" | "error" | (string & {});
  readonly synced_at?: string | undefined;
  readonly chats_count: number;
  readonly note?: string | undefined;
}

export interface BotProjectChatCounts {
  readonly total: number;
  readonly running: number;
  readonly waiting_user: number;
  readonly done: number;
  readonly error: number;
}

export interface BotProjectChatsResponse {
  readonly bot_id: string;
  readonly projects: readonly string[];
  readonly synced_at: string;
  readonly stale: boolean;
  readonly chats: readonly BotProjectChat[];
  readonly computers: readonly BotProjectChatComputerStatus[];
  readonly counts: BotProjectChatCounts;
}

export interface ProjectChatSyncItemInput {
  readonly thread_id: string;
  readonly project?: string | undefined;
  readonly cwd?: string | undefined;
  readonly project_title?: string | undefined;
  readonly title: string;
  readonly status?: "running" | "waiting_user" | "done" | "error" | undefined;
  readonly app?: "Uno Work" | "Claude Code" | "Codex" | undefined;
  readonly updated_at?: string | undefined;
  readonly started_at?: string | undefined;
  readonly last_human_ask?: string | undefined;
  readonly last_assistant_snippet?: string | undefined;
  readonly ended_note?: string | undefined;
  readonly is_helper?: boolean | undefined;
  readonly deleted?: boolean | undefined;
}

export interface ProjectChatSyncInput {
  readonly computer_id: string;
  readonly computer_name?: string | undefined;
  readonly is_own_computer?: boolean | undefined;
  readonly box_id?: number | undefined;
  /** Full snapshot replacement for this computer (default true). */
  readonly replace?: boolean | undefined;
  readonly chats: readonly ProjectChatSyncItemInput[];
}

export interface ProjectChatSyncResponse {
  readonly ok: boolean;
  readonly computer_id: string;
  readonly synced_count: number;
  readonly synced_at: string;
}

export interface AccountSharedBoard {
  readonly updated_at: string;
  readonly bots_count: number;
  readonly active_count: number;
  readonly waiting_review_count: number;
  readonly tasks: readonly SharedBoardTaskEntry[];
  readonly bursts: readonly SharedBoardBurstEntry[];
  /** Live or recent Mac & cloud chats linked to the bots' projects, when sent by the service. */
  readonly project_chats?: readonly BotProjectChat[];
  readonly project_chats_computers?: readonly BotProjectChatComputerStatus[];
  readonly project_chats_synced_at?: string;
}

// ── What a task needs, who works on it, what came out ───────────────────────
//
// All of it is optional: an older bot service sends none. The words and the
// addresses are written by models and other people's sites: they are data. A
// `kind`, `status`, `reason` or `action.type` can also be one this version has
// never heard of; `uno2/taskWork.logic.ts` reads them.

/** A direction of work; tasks are put together by `id`, whatever the title. */
export interface TaskWorkstream {
  readonly id: string;
  readonly title: string;
}

export type NeedsYouAction =
  /** The same as pressing the card in the chat: `{ text: value, card_id }` as a message. */
  | {
      readonly type: "press_card";
      readonly card_id: string;
      readonly label: string;
      readonly value: string;
      readonly decline?: { readonly label: string; readonly value: string };
    }
  /** Only the card in the chat can do it: a sign-in, the person's own computer. */
  | { readonly type: "show_card"; readonly card_id: string; readonly label: string }
  /** A question of the task: `POST …/tasks/{id}/steer` with `{ text, question_id }`. */
  | {
      readonly type: "answer";
      readonly question_id?: string;
      readonly options?: readonly BotChoiceOption[];
    };

/** What the bot can't go on without; the same `id` in every task that needs the same. */
export interface NeedsYou {
  readonly id: string;
  readonly kind: "access" | "sign_in" | "answer" | "computer";
  readonly text: string;
  /** What exactly opens, or what the question is about: shown next to the button. */
  readonly detail?: string;
  readonly since: string;
  readonly action?: NeedsYouAction;
}

/** It stands by itself and goes on by itself: nobody has to come. */
export interface TaskWaiting {
  readonly reason: "computer" | "limit" | "subscription" | "queue";
  readonly text: string;
  readonly until?: string;
}

/** One go at a part of the task: which model, on whose plan, where. */
export interface TaskRun {
  readonly id: string;
  readonly status: "running" | "waiting" | "done" | "failed" | "cancelled";
  readonly model: string;
  /** Absent: it didn't work on a plan. */
  readonly subscription?: { readonly id: string; readonly label: string };
  /** Absent: no commands ran on a computer. */
  readonly computer?: {
    readonly id: string;
    readonly name: string;
    readonly kind: "cloud" | "own" | "temporary";
  };
  readonly started_at: string;
  readonly ended_at?: string;
  readonly part?: string;
  /** Why it ended without success, in words. */
  readonly note?: string;
  /** No `cost_usd`: unknown, or on a plan. Never `$0`. */
  readonly usage?: {
    readonly tokens_in?: number;
    readonly tokens_out?: number;
    readonly cost_usd?: number;
  };
}

/** Something the task handed over. With both addresses `doc_id` is the one to open. */
export interface TaskDeliverable {
  readonly id: string;
  readonly kind: "pr" | "report" | "file" | "site" | "image";
  readonly title: string;
  readonly url?: string;
  readonly doc_id?: string;
  readonly created_at?: string;
}

/** The report on the task: `doc_id` first, then `url`, then `text`. */
export interface TaskReportRef {
  readonly title: string;
  readonly url?: string;
  readonly doc_id?: string;
  /** Markdown; only in the full form (`GET …/tasks/{id}`). */
  readonly text?: string;
  readonly updated_at: string;
}

/** What the whole task spent, added up by the bot service. `cost_usd: null`: unknown. */
export interface TaskUsageSummary {
  readonly tokens_in?: number;
  readonly tokens_out?: number;
  readonly cost_usd?: number | null;
}

/** Somebody else's words a task began with. */
export interface BotTaskOrigin {
  readonly talk_id: string;
  readonly seq: number;
  readonly who: string;
  readonly place: BotTalkPlace;
  readonly title: string;
  readonly text: string;
  readonly at: string;
}

/** A talk the bot has with others: a Telegram group, a DOINC channel, a call, or a private chat. */
export interface BotTalk {
  readonly id: string;
  readonly place: BotTalkPlace;
  readonly title: string;
  readonly people: readonly string[];
  readonly direct: boolean;
  /** `who`: null is the bot itself. */
  readonly last: { readonly who: string | null; readonly text: string; readonly at: string };
  readonly refused: number;
}

export interface BotTalkLine {
  readonly seq: number;
  readonly who: string | null;
  /** The owner's own words in a group. */
  readonly me?: true;
  readonly text: string;
  readonly at: string;
  readonly note?: {
    readonly kind: "refused" | "asked" | "task";
    readonly what?: string;
    readonly task_id?: string;
  };
}

export interface BotTalkPage {
  readonly talk: BotTalk;
  readonly lines: readonly BotTalkLine[];
  readonly more: boolean;
  readonly newer: boolean;
}

export interface BotRefusal {
  readonly talk_id: string;
  readonly place?: BotTalkPlace;
  readonly title: string;
  readonly seq: number;
  readonly ask_seq?: number;
  readonly who: string | null;
  readonly text: string;
  readonly at: string;
  readonly what: string;
}

export interface BotTalksResponse {
  readonly talks: readonly BotTalk[];
  readonly refused?: readonly BotRefusal[];
  /** Set where the bot service keeps rules for a team: whoever has written to the bot. */
  readonly team?: { readonly known: readonly BotKnownPerson[] };
}

export interface BotTask {
  readonly id: string;
  readonly bot_id: string;
  readonly title: string;
  readonly goal?: string;
  readonly project?: string;
  readonly mode: BotTaskMode;
  /** Finished without changing or making anything: its answer is words. */
  readonly only_looked?: boolean;
  readonly status: BotTaskStatus;
  readonly role_tier: BotTaskRoleTier;
  readonly target_hand?: string;
  readonly rules: readonly string[];
  readonly summary: string;
  readonly result?: string;
  readonly artifact_urls?: readonly string[];
  readonly steering_queue?: readonly string[];
  /** Why it failed, in the bot service's words. */
  readonly error?: string;
  /** The earlier attempt this task runs again. */
  readonly retry_of?: string;
  /** It fell and went on by itself once more: what had stopped it. */
  readonly second_try?: { readonly error: string; readonly at: string };
  /** What the person said was wrong with that attempt. */
  readonly feedback?: string;
  /** Set when the task began with somebody else's message. */
  readonly origin?: BotTaskOrigin;
  /** Set while `waiting_user`: what the task asks. */
  readonly waiting_question?: string;
  readonly waiting_options?: readonly BotChoiceOption[];
  /** The number of that question; an older bot service has none. */
  readonly question_id?: string;
  /** Live execution progress snapshot (includes optional `queue_position`). */
  readonly live_snapshot?: TaskLiveSnapshot;
  /** Optional direct 1-based queue position when waiting in FIFO queue. */
  readonly queue_position?: number;
  /** Human-worded wish (from user's own prompt, if stored separately from title). */
  readonly wish?: string;
  /** Internal sub-task spawned by another task — hidden from human task lists. */
  readonly parent_task_id?: string | null;
  readonly closed_at?: string | null;
  readonly schedule_id?: string | null;
  readonly silent?: boolean;
  /** Parallel Microthread Burst ("Залп") grouping metadata. */
  readonly burst_id?: string;
  readonly burst_title?: string;
  readonly burst_index?: number;
  readonly burst_total?: number;
  /** What came of it in one line, without Markdown. */
  readonly headline?: string;
  readonly workstream?: TaskWorkstream;
  /** Only while it can't go on without the person. */
  readonly needs_you?: NeedsYou;
  /** Never together with `needs_you`. */
  readonly waiting?: TaskWaiting;
  /** Oldest first. In lists only the last one, with `runs_total` beside it. */
  readonly runs?: readonly TaskRun[];
  readonly runs_total?: number;
  /** The main one first. An older task has `artifact_urls` only. */
  readonly deliverables?: readonly TaskDeliverable[];
  readonly report?: TaskReportRef;
  readonly usage_summary?: TaskUsageSummary;
  readonly created_at: string;
  readonly updated_at: string;
}

export type MemoryFactKind = "decision" | "preference" | "fact" | "convention";

export interface MemoryFact {
  readonly id: string;
  readonly kind: MemoryFactKind;
  readonly text: string;
  readonly source_seq?: number;
  /** An old note that would have the bot ask less: no task gets it until the person confirms it. */
  readonly awaits_confirmation?: boolean;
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

export interface BotDiaryEntry {
  readonly id: string;
  readonly kind: string;
  readonly text: string;
  readonly project?: string;
  readonly task_id?: string;
  readonly created_at: string;
}

export interface BotDiaryDay {
  readonly date: string;
  readonly updated_at: string;
  readonly entries: readonly BotDiaryEntry[];
}

export interface BotWorkspacePulse {
  readonly summary: string;
  readonly updated_at: string;
  readonly source?: string;
  readonly hash?: string;
}

export interface BotMemoryResponse {
  readonly index: readonly BotMemoryIndexEntry[];
  readonly scopes: Readonly<Record<string, BotMemoryScope>>;
  readonly diary?: readonly BotDiaryDay[];
  readonly workspace_pulse?: BotWorkspacePulse | null;
}

/** In-progress reply words written during background/timer turns (`GET /stream`). */
export interface BotLiveReply {
  readonly text: string;
  readonly updated_at: string;
  readonly run_id: string;
  readonly task_id?: string;
}

export interface BotStreamResponse {
  readonly messages: readonly BotMessage[];
  readonly active_tasks: readonly BotTask[];
  /** Transient live interim status while a slow Voice lookup is in-flight; cleared on turn finish. */
  readonly live_interim?: VoiceInterimUpdate;
  /** In-progress reply words from a wake-up / timer-triggered turn; cleared once the final message lands. */
  readonly live_reply?: BotLiveReply;
  /** Active parallel bursts for this bot. */
  readonly bursts?: readonly BotBurst[];
}

export interface SendBotMessageInput {
  readonly text: string;
  readonly project_hint?: string;
  readonly active_panel?: BotActivePanelContext;
  readonly card_id?: string;
  /** Cards this place draws and answers itself; without it the bot replies with text. */
  readonly ui_can?: readonly string[];
  /** It says again what was read on the person's computer (`personalMessage.ts`). */
  readonly personal?: true;
  readonly surface?: "quick" | "chat";
  readonly stream?: boolean;
  /** This message's own mark: sent again with it, it stays one message for the bot. */
  readonly sent_id?: string;
  /** Pressed in a page or a form of the bot, not typed (`pageWords.ts`). */
  readonly page?: BotPageRef;
}

export interface RecordBotMessageItem {
  readonly id?: string;
  readonly sender: "user" | "bot";
  readonly text: string;
  readonly personal?: true;
  readonly task_ids?: readonly string[];
  /** Where it was said ("quick" = the quick bar on the Mac). */
  readonly surface?: "quick";
  /** Rich blocks kept with the message (e.g. `{ kind: "html", title, html }` for a picture drawn in the quick bar). */
  readonly blocks?: ReadonlyArray<Readonly<Record<string, unknown>>>;
}

export interface RecordBotMessagesResponse {
  readonly messages: readonly BotMessage[];
}

/** A text file attached in the bot composer (kept per bot until sent). */
export interface BotComposerAttachment {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly content: string;
}

export interface SendBotMessageResponse {
  readonly reply: BotMessage | null;
  readonly user_message?: BotMessage;
  readonly queued?: boolean;
  readonly coalesced_into_turn?: string;
  readonly mode?: "reply" | "hold" | "no_reply";
  readonly drain_scheduled?: { readonly scheduled?: boolean };
  readonly interim?: VoiceInterimUpdate;
  readonly bursts?: readonly BotBurst[];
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
  /** The question the person was answering, "" when they saw none; words to one that is over are refused. */
  readonly question_id?: string;
  readonly cancel?: boolean;
}

export interface BotTaskAttachedThread {
  readonly computer_id: string;
  readonly box_id?: number | undefined;
  readonly thread_id: string;
  readonly mode: "takeover" | "drain_and_close";
  readonly title?: string | undefined;
  readonly project_name?: string | undefined;
}

export interface BotTaskSourceRef {
  readonly kind: "uno_thread" | "cli_session";
  readonly computer_id?: string | undefined;
  readonly computer_name?: string | undefined;
  readonly thread_id?: string | undefined;
  readonly cli_provider?: string | undefined;
  readonly cli_session_id?: string | undefined;
  readonly title?: string | undefined;
}

export interface CreateBotTaskInput {
  readonly id?: string | undefined;
  readonly title: string;
  readonly goal?: string | undefined;
  readonly wish?: string | undefined;
  readonly summary?: string | undefined;
  readonly project?: string | undefined;
  readonly target_hand?: string | undefined;
  readonly mode?: BotTaskMode | undefined;
  readonly attached_thread?: BotTaskAttachedThread | undefined;
  readonly source_ref?: BotTaskSourceRef | undefined;
}

export interface HandoverImportAutomationInput {
  readonly id: string;
  readonly title: string;
  readonly schedule?: string | undefined;
  readonly prompt_excerpt?: string | undefined;
  readonly project?: string | undefined;
}

export interface HandoverImportInput {
  readonly notes_excerpt?: string | undefined;
  readonly instructions_excerpt?: string | undefined;
  readonly facts?: readonly string[] | undefined;
  readonly linked_projects?: readonly string[] | undefined;
  readonly automations?: readonly HandoverImportAutomationInput[] | undefined;
  readonly computer_id?: string | undefined;
}

export interface HandoverImportResponse {
  readonly ok: boolean;
  readonly bot_id?: string | undefined;
  readonly facts_added?: number | undefined;
  readonly facts_skipped?: number | undefined;
  readonly automations_created?: number | undefined;
  readonly automations_skipped?: number | undefined;
  readonly secrets_redacted_count?: number | undefined;
  readonly schedules?: readonly BotSchedule[] | undefined;
}

export interface CreateBotInput {
  readonly name: string;
  readonly emoji?: string;
  readonly role: string;
  readonly instruction?: string;
  readonly idempotency_key?: string;
  readonly projects?: readonly string[];
  readonly allowed_computers?: readonly string[];
  readonly personal_mac_ids?: readonly string[];
  readonly allowed_secrets?: Readonly<Record<string, readonly string[]>>;
  readonly workspace_paths?: Readonly<Record<string, string>>;
  readonly default_hand?: string;
  readonly connectors?: readonly string[];
  readonly worker_tier?: "coder" | "deep";
  readonly character?: string;
  readonly duties?: readonly string[];
  readonly routing_rules?: readonly BotRoutingRule[];
  readonly initial_memory_facts?: readonly CreateMemoryFactInput[];
  /** Start the 3–4 question onboarding dialogue immediately in the bot's stream. */
  readonly start_onboarding?: boolean;
  readonly lang?: "ru" | "en";
}

export interface UpdateBotInput {
  readonly name?: string;
  readonly emoji?: string;
  readonly role?: string;
  readonly instruction?: string;
  readonly projects?: readonly string[];
  readonly allowed_computers?: readonly string[];
  readonly personal_mac_ids?: readonly string[];
  readonly allowed_secrets?: Readonly<Record<string, readonly string[]>>;
  readonly worker_tier?: "coder" | "deep";
  readonly character?: string;
  readonly duties?: readonly string[];
  readonly default_hand?: string;
  readonly connectors?: readonly string[];
  /** null takes the team away. */
  readonly team?: BotTeam | null;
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
  /** Extra cadence rules when 5-field cron is incomplete (every N days, biweekly, hours). */
  readonly rhythm?: unknown;
  /** One-shot reminder flag when provided by the service. */
  readonly once?: boolean;
  readonly one_shot?: boolean;
  /** Display timezone, e.g. `Europe/Moscow`. */
  readonly timezone?: string;
  /** Human words, e.g. `Fridays at 15:00 MSK`. */
  readonly label?: string;
  readonly prompt: string;
  readonly project?: string;
  readonly target_hand?: string;
  readonly enabled: boolean;
  readonly quiet_when_empty?: boolean;
  readonly consecutive_failures?: number;
  readonly last_outcome?: "ok" | "silent" | "failed" | "waiting_user";
  readonly last_summary?: string;
  readonly next_run_at?: string;
  readonly timer_id?: string;
  readonly last_run_at?: string;
  readonly last_task_id?: string;
  readonly created_at: string;
  readonly updated_at: string;
}

// ── Human Tasks API (`GET /v1/tasks`, BOT_API_TASKS.md §2) ───────────────────

export type HumanTaskGroup = "needs_you" | "in_progress" | "recurring" | "done_week";

export type HumanTaskAction =
  | "close"
  | "retry"
  | "not_right"
  | "answer"
  | "cancel"
  | "pause"
  | "resume"
  | "run_now"
  | "delete";

export interface HumanTaskBurst {
  readonly id: string;
  readonly title: string;
  readonly total: number;
  readonly done: number;
  readonly failed: number;
  readonly cancelled: number;
  readonly running: number;
  readonly status: BotBurstStatus;
}

export interface HumanTaskItem {
  readonly id: string;
  readonly kind: "task" | "schedule";
  readonly group: HumanTaskGroup;
  readonly wish: string;
  readonly bot: { readonly id: string; readonly name: string; readonly emoji: string };
  readonly status: string;
  readonly status_text: string;
  readonly needs_from_user?: {
    readonly question: string;
    readonly options?: readonly BotChoiceOption[];
  };
  readonly result_line?: string;
  readonly result_links?: readonly string[];
  readonly how_it_worked: {
    readonly bot_id: string;
    readonly task_id?: string;
    readonly schedule_id?: string;
    readonly stream_seq?: number;
    readonly trace_path?: string;
  };
  readonly schedule?: {
    readonly id: string;
    readonly cron: string;
    readonly rhythm?: unknown;
    readonly once?: boolean;
    readonly one_shot?: boolean;
    readonly label?: string;
    readonly timezone?: string;
    readonly enabled: boolean;
    readonly quiet_when_empty?: boolean;
    readonly last_run_at?: string;
    readonly last_outcome?: string;
    readonly next_run_at?: string;
    readonly consecutive_failures?: number;
  };
  readonly project?: string;
  readonly burst?: HumanTaskBurst;
  readonly queue_position?: number;
  readonly actions: readonly HumanTaskAction[];
  readonly created_at: string;
  readonly updated_at: string;
}

export interface HumanTasksResponse {
  readonly counts: {
    readonly needs_you: number;
    readonly in_progress: number;
    readonly recurring: number;
    readonly done_week: number;
  };
  readonly groups: {
    readonly needs_you: readonly HumanTaskItem[];
    readonly in_progress: readonly HumanTaskItem[];
    readonly recurring: readonly HumanTaskItem[];
    readonly done_week: readonly HumanTaskItem[];
  };
  readonly items: readonly HumanTaskItem[];
}

export interface BotSecretsResponse {
  readonly bot_id: string;
  readonly allowed_secrets: Readonly<Record<string, readonly string[]>>;
  readonly items: readonly { readonly project: string; readonly name: string }[];
}

export interface ProjectSecretsAccessResponse {
  readonly project: string;
  readonly project_keys: readonly string[];
  readonly bots: readonly {
    readonly bot_id: string;
    readonly name: string;
    readonly emoji: string;
    readonly allowed_keys: readonly string[];
  }[];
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
  /** The number of the question that waits; an older bot service has none. */
  readonly question_id?: string;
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
  /**
   * The account's own service machine (token VM, console `role: harness`):
   * not one of the person's computers. Lists and pickers leave it out
   * (`baseHosts.ts`); labels call it Uno cloud.
   */
  readonly serviceHost?: boolean;
  /** Persistent cloud computer configured with economy auto-sleep turned off. */
  readonly alwaysOn?: boolean;
  readonly environmentId?: string | null;
  readonly boxId?: number | null;
  /** Additional ids (e.g. local-helper computer id) folded into this same physical computer. */
  readonly aliasIds?: readonly string[];
  /** Explicit `connect_computers` helper id when backed by `uno-connect` (standalone or merged). */
  readonly helperComputerId?: string | null;
  /** True when this computer is backed by a "My computers" local-helper tunnel (directly or merged). */
  readonly connectedViaHelper?: boolean;
  readonly lastSeenAt?: string | null;
  readonly source: "daemon" | "local-helper" | "thin-connect";
}

// ── Workspace UI (`/v1/workspace/ui`, WORKSPACE_CUSTOMIZATION_SPEC.md §2) ────

export type WorkspaceBlockType =
  | "places"
  | "bots"
  | "needs-you"
  | "pinned"
  | "threads"
  | "apps"
  | "widget"
  | "bot-doc"
  | "custom-view";

export type WorkspaceBlockSize = "s" | "m" | "l";

export interface WorkspaceBlock {
  readonly id: string;
  readonly type: WorkspaceBlockType;
  readonly label?: string;
  readonly hidden?: boolean;
  readonly size?: WorkspaceBlockSize;
  readonly bot_id?: string;
  readonly doc_id?: string;
  readonly env_id?: string;
  readonly app_id?: string;
  readonly url?: string;
}

export type WorkspacePreset = "default" | "founder" | "developer" | "minimal";

export type WorkspaceAccentPreset =
  | "indigo"
  | "graphite"
  | "emerald"
  | "amber"
  | "rose"
  | "sky"
  | "violet";

export interface WorkspaceLook {
  /** An accent preset name, or a custom `#RRGGBB`. */
  readonly accent: string;
  readonly sidebar: "plain" | "tinted";
  readonly density: "normal" | "compact";
  readonly text_size: "s" | "m" | "l";
  /** Optional sanitized CSS authored by an agent or the person to restyle workspace chrome. */
  readonly custom_css?: string;
}

export interface KnowledgeProjectInfo {
  readonly slug: string;
  readonly label: string;
  readonly summary: string;
  readonly last_activity: string;
  readonly commit_count: number;
  readonly session_count: number;
}

export interface KnowledgeProjectsResponse {
  readonly projects: readonly KnowledgeProjectInfo[];
  readonly total_chunks: number;
  readonly updated_at: string;
}

export interface WorkspaceChangeMeta {
  readonly kind: "user" | "preset" | "bot" | "reset" | "undo";
  readonly label: string;
  readonly summary?: string;
  readonly at: string;
}

/** What a "Pinned" row opens: a computer's file or folder, a site, a bot's doc, an app. */
export type PinnedItemKind = "file" | "folder" | "site" | "doc" | "app";

/** One account-synced pin (`WorkspaceUISettings.pinned_items`), set by the person or a bot. */
export interface PinnedItem {
  readonly id: string;
  readonly kind: PinnedItemKind;
  readonly label: string;
  readonly subtitle?: string;
  /** For `file` / `folder`. */
  readonly path?: string;
  /** For `site` / `app`: `https://`, `http://` or an app path `/…`. */
  readonly url?: string;
  /** For `doc`. */
  readonly bot_id?: string;
  /** For `doc`. */
  readonly doc_id?: string;
  /** For `app`. */
  readonly app_id?: string;
  /** For `file` / `folder` / `app`: the computer it lives on. */
  readonly env_id?: string;
  readonly pinned_by?: "user" | "bot";
  readonly created_at: string;
}

/** `pin_item`: upserts by `id` or by target (same path, url, doc or app). */
export type WorkspacePinItemOp = Partial<Omit<PinnedItem, "kind">> & {
  readonly kind: PinnedItemKind;
};

export interface WorkspaceUISettings {
  readonly version: number;
  readonly preset?: WorkspacePreset;
  readonly sidebar: readonly WorkspaceBlock[];
  readonly home: readonly WorkspaceBlock[];
  readonly look: WorkspaceLook;
  readonly pinned_items?: readonly PinnedItem[];
  /** Custom order of bot ids in the sidebar and collapsed rail (unlisted bots follow). */
  readonly bot_order?: readonly string[];
  /** Whether the sidebar is collapsed to its icon rail. */
  readonly sidebar_collapsed?: boolean;
  readonly changed_by?: WorkspaceChangeMeta;
  readonly can_undo?: boolean;
  readonly updated_at: string;
}

/** `PATCH /v1/workspace/ui` — never PUT: the `/_bots` proxy forwards GET / POST / PATCH / DELETE. */
export interface WorkspaceUIPatch {
  readonly preset?: WorkspacePreset;
  readonly sidebar?: readonly WorkspaceBlock[];
  readonly home?: readonly WorkspaceBlock[];
  readonly look?: Partial<WorkspaceLook>;
  /** The whole list (drag-reorder, offline flush). */
  readonly pinned_items?: readonly PinnedItem[];
  /** Upserts one pin and surfaces the sidebar's "Pinned" block. */
  readonly pin_item?: WorkspacePinItemOp;
  readonly unpin_item_id?: string;
  /** Custom order of bot ids in the sidebar and collapsed rail. */
  readonly bot_order?: readonly string[];
  /** Collapsed state of the sidebar rail. */
  readonly sidebar_collapsed?: boolean;
  readonly summary?: string;
  readonly changed_by?: Partial<WorkspaceChangeMeta>;
}

export interface WorkspaceUIUndoResponse {
  readonly ui: WorkspaceUISettings;
  readonly undone: boolean;
}

// ── Onboarding apply journal (`onboarding:apply:v1`, `/v1/workspace/onboarding-journal`) ─

export type OnboardingBotStepKey =
  | "profile"
  | "projects"
  | "memory"
  | "schedules"
  | "docs"
  | "welcome"
  | "shortcut";

export type OnboardingBotJournalStatus =
  | "in_progress"
  | "applied"
  | "skipped_existing_name"
  | "skipped_by_user";

export interface OnboardingBotJournalEntry {
  readonly proposal_key: string;
  readonly bot_id: string | null;
  readonly bot_name: string;
  readonly status: OnboardingBotJournalStatus;
  readonly completed_steps: readonly OnboardingBotStepKey[];
  readonly starter_doc_id?: string | null | undefined;
  readonly widget_doc_id?: string | null | undefined;
  readonly updated_at: string;
}

export interface OnboardingHandoverDealJournalEntry {
  readonly deal_id: string;
  readonly bot_id: string;
  readonly task_id: string;
  readonly mode: "takeover" | "drain_and_close" | "restart_fresh";
  readonly updated_at: string;
}

export interface OnboardingApplyJournal {
  readonly schema_version: 1;
  readonly run_id: string;
  readonly bots: Readonly<Record<string, OnboardingBotJournalEntry>>;
  readonly handover_deals?:
    | Readonly<Record<string, OnboardingHandoverDealJournalEntry>>
    | undefined;
  readonly projects_done: boolean;
  readonly workspace_ui_done: boolean;
  readonly completed_at: string | null;
  readonly updated_at: string;
}

export interface OnboardingJournalRecord {
  readonly version: number;
  readonly journal: OnboardingApplyJournal | null;
}
