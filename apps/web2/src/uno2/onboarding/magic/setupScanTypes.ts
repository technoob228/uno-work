/**
 * Contracts for the Work 2.0 "magic" onboarding:
 *
 * 1. `POST /api/manager/onboarding/setup-scan` (local server2, owner session only):
 *    reads how the person's coding agents are set up on this computer — global and
 *    project rules, skills, MCP servers, agent memory, sign-in state, permission
 *    habits — without ever returning a secret value.
 * 2. `POST /api/v1/work/onboarding/profile` (fishcode, account auth):
 *    turns the redacted rules/memory into three human facts, a bot instruction
 *    digest and memory facts, in the person's own language.
 *
 * Invariants (enforced server-side, re-checked client-side before apply):
 * - No secret values anywhere: env/header VALUES are never read into the payload,
 *   only their names (`env_keys`, `header_keys`). Text excerpts pass the server2
 *   secret redactor before they leave the machine.
 * - Paths are home-relative (`~/…`), never absolute `/home/<user>/…`.
 * - Everything is optional: a computer without any agent returns empty arrays.
 *
 * @module uno2/onboarding/magic/setupScanTypes
 */

export const SETUP_SCAN_PATH = "/api/manager/onboarding/setup-scan";
export const ONBOARDING_PROFILE_PATH = "/api/v1/work/onboarding/profile";

export type SetupAgentId = "claude" | "codex" | "gemini" | "antigravity";

export interface SetupAgentState {
  readonly id: SetupAgentId;
  /** The CLI or its config folder exists on this computer. */
  readonly installed: boolean;
  /** A login/credentials file exists. Its content is never read. */
  readonly signed_in: boolean;
  /** Sessions in the last 30 days (0 when unknown). */
  readonly sessions_30d: number;
  readonly last_active_at?: string | undefined;
}

export type SetupScope = "global" | "project" | "plugin";

export interface SetupRuleFile {
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  /** `~/.claude/CLAUDE.md`, `~/projects/app/AGENTS.md`. */
  readonly path: string;
  /** Project display name for `scope: "project"`. */
  readonly project?: string | undefined;
  readonly bytes: number;
  /** Redacted, ≤ 6000 chars. */
  readonly excerpt: string;
}

export interface SetupSkill {
  readonly source: SetupAgentId;
  readonly scope: SetupScope;
  readonly name: string;
  /** From SKILL.md frontmatter `description`, ≤ 400 chars. */
  readonly description: string;
  readonly path: string;
  /** Redacted SKILL.md body without frontmatter, ≤ 4000 chars. */
  readonly body_excerpt: string;
  /** Number of files in the skill folder (scripts, references). */
  readonly files: number;
  readonly plugin?: string | undefined;
}

export type SetupKnownConnector =
  | "github"
  | "notion"
  | "linear"
  | "google-drive"
  | "gmail"
  | "google-calendar"
  | "slack"
  | "figma"
  | "sentry"
  | "postgres";

export interface SetupMcpServer {
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  readonly project?: string | undefined;
  readonly name: string;
  readonly transport: "stdio" | "http" | "sse";
  /** Executable basename only (`npx`, `uvx`, `docker`) — never full args. */
  readonly command?: string | undefined;
  /** Origin only (`https://mcp.linear.app`), never query or path tokens. */
  readonly url_origin?: string | undefined;
  /** Names of env vars / headers the server needs. Values are never read. */
  readonly env_keys: readonly string[];
  readonly header_keys: readonly string[];
  readonly known_connector?: SetupKnownConnector | undefined;
}

export interface SetupMemoryStore {
  readonly source: SetupAgentId;
  readonly scope: "global" | "project";
  readonly project?: string | undefined;
  readonly path: string;
  readonly entries: number;
  /** Redacted, ≤ 4000 chars (index or newest entries first). */
  readonly excerpt: string;
}

export interface SetupPermissionHabits {
  /** `permissions.defaultMode` from Claude Code settings, if set. */
  readonly claude_default_mode?:
    | "default"
    | "acceptEdits"
    | "bypassPermissions"
    | "plan"
    | undefined;
  /** Claude Code `skipDangerousModePermissionPrompt` was accepted. */
  readonly claude_skips_permission_prompt?: boolean | undefined;
  /** Codex `approval_policy` (`never`, `on-request`, `untrusted`, …). */
  readonly codex_approval_policy?: string | undefined;
  /** Codex `sandbox_mode` (`danger-full-access`, `workspace-write`, …). */
  readonly codex_sandbox_mode?: string | undefined;
}

export interface SetupLanguageHint {
  /** ISO 639-1 (`ru`, `en`, `de`). */
  readonly code: string;
  /** 0..1 — share of sampled first messages in this language. */
  readonly confidence: number;
  readonly sampled: number;
}

export interface SetupScanV1 {
  readonly schema_version: 1;
  readonly scanned_at: string;
  readonly duration_ms: number;
  readonly agents: readonly SetupAgentState[];
  readonly rules: readonly SetupRuleFile[];
  readonly skills: readonly SetupSkill[];
  readonly mcp_servers: readonly SetupMcpServer[];
  readonly memory: readonly SetupMemoryStore[];
  readonly permissions: SetupPermissionHabits;
  readonly language_hint?: SetupLanguageHint | undefined;
  /** Up to 20 recent first user messages (redacted, ≤ 300 chars) for the profile call. */
  readonly sample_messages: readonly string[];
  readonly audit: {
    readonly files_read: number;
    readonly sensitive_skipped: number;
    readonly secrets_redacted: number;
    readonly payload_bytes: number;
  };
}

// ── fishcode profile ────────────────────────────────────────────────────────

export interface OnboardingProfileRequestV1 {
  readonly rules: readonly Pick<SetupRuleFile, "source" | "scope" | "project" | "excerpt">[];
  readonly memory: readonly Pick<SetupMemoryStore, "source" | "scope" | "project" | "excerpt">[];
  readonly skills: readonly Pick<SetupSkill, "name" | "description">[];
  readonly sample_messages: readonly string[];
  readonly lang_hint?: string | undefined;
}

export interface OnboardingProfileV1 {
  readonly schema_version: 1;
  /** ISO 639-1 language the person writes in. */
  readonly language: string;
  /** ≤ 3 short facts (≤ 90 chars each) in `language`, phrased as the person's own rules. */
  readonly facts: readonly string[];
  /** ≤ 3000 chars: a digest of the person's rules for every bot, in English. */
  readonly bot_instruction: string;
  /** ≤ 12 durable facts (≤ 200 chars) for the main bot's memory, in `language`. */
  readonly memory_facts: readonly string[];
  readonly generated_by: "model" | "fallback";
}
