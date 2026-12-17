import type {
  AiExecutionMode,
  ProviderInstanceEnvironmentVariable,
  ServerProviderAuth,
} from "@t3tools/contracts";

export interface ClassifyAiExecutionModeInput {
  readonly driver?: string | undefined;
  readonly executionMode?: AiExecutionMode | undefined;
  readonly auth?: ServerProviderAuth | undefined;
  readonly environment?: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined;
  readonly config?: unknown;
}

export interface AiExecutionModeTierDetail {
  readonly plan: string;
  readonly detail: string;
}

export interface AiExecutionModePresentation {
  readonly mode: AiExecutionMode;
  readonly title: string;
  readonly shortBadge: string;
  readonly passportLabel: string;
  readonly summary: string;
  readonly hostFootprint: string;
  readonly planTiers: ReadonlyArray<AiExecutionModeTierDetail>;
}

const API_ZERO_HOST_DRIVERS = new Set(["uno", "opencode", "hermes", "openrouter", "gateway"]);
const OAUTH_SUBSCRIPTION_DRIVERS = new Set([
  "claudeAgent",
  "claude",
  "codex",
  "cursor",
  "antigravity",
]);

const API_ENV_VAR_PATTERNS = [
  /API_KEY$/i,
  /^OPENROUTER_/i,
  /^UNO_API_KEY$/i,
  /^OPENAI_BASE_URL$/i,
  /^ANTHROPIC_BASE_URL$/i,
  /^ANTHROPIC_AUTH_TOKEN$/i,
];

const API_AUTH_TYPE_KEYWORDS = [
  "api",
  "apikey",
  "api_key",
  "gateway",
  "openrouter",
  "token",
  "uno",
];
const OAUTH_AUTH_TYPE_KEYWORDS = [
  "oauth",
  "chatgpt",
  "subscription",
  "claude",
  "max",
  "pro",
  "plus",
];

function hasApiKeyEnvironment(
  environment: ReadonlyArray<ProviderInstanceEnvironmentVariable> | undefined,
): boolean {
  if (!environment || environment.length === 0) return false;
  return environment.some((entry) => {
    const name = entry.name.trim();
    return API_ENV_VAR_PATTERNS.some((pattern) => pattern.test(name));
  });
}

function hasCustomGatewayEndpoint(config: unknown): boolean {
  if (!config || typeof config !== "object") return false;
  const record = config as Record<string, unknown>;
  for (const key of ["apiEndpoint", "serverUrl", "baseUrl", "gatewayUrl"]) {
    const value = record[key];
    if (typeof value === "string" && value.trim().length > 0) {
      return true;
    }
  }
  return false;
}

/**
 * Classify how an AI source runs in Uno Compute 2.0:
 * - `"api_zero_host"` (API Key / Gateway / Uno AI): 0 persistent VM hosts;
 *   chat runs directly from the cloud and coding tasks launch the native CLI
 *   inside an Instant VM using a one-time gateway token.
 * - `"oauth_cloud_session"` (Personal subscription: Claude Max/Pro,
 *   ChatGPT/Codex, Antigravity): runs in a Clean IP Cloud subscription session
 *   (included from Plus+) or via your Mac on Free/Small.
 */
export function classifyAiExecutionMode(input: ClassifyAiExecutionModeInput): AiExecutionMode {
  if (input.executionMode === "api_zero_host" || input.executionMode === "oauth_cloud_session") {
    return input.executionMode;
  }

  const authType = input.auth?.type?.trim().toLowerCase() ?? "";
  const authLabel = input.auth?.label?.trim().toLowerCase() ?? "";
  const combinedAuth = `${authType} ${authLabel}`.trim();

  if (combinedAuth.length > 0) {
    if (API_AUTH_TYPE_KEYWORDS.some((keyword) => combinedAuth.includes(keyword))) {
      return "api_zero_host";
    }
    if (OAUTH_AUTH_TYPE_KEYWORDS.some((keyword) => combinedAuth.includes(keyword))) {
      return "oauth_cloud_session";
    }
  }

  if (hasApiKeyEnvironment(input.environment) || hasCustomGatewayEndpoint(input.config)) {
    return "api_zero_host";
  }

  const normalizedDriver = input.driver?.trim() ?? "";
  if (API_ZERO_HOST_DRIVERS.has(normalizedDriver)) {
    return "api_zero_host";
  }
  if (OAUTH_SUBSCRIPTION_DRIVERS.has(normalizedDriver)) {
    return "oauth_cloud_session";
  }

  return "api_zero_host";
}

export const AI_EXECUTION_MODE_PRESENTATIONS: Readonly<
  Record<AiExecutionMode, AiExecutionModePresentation>
> = {
  api_zero_host: {
    mode: "api_zero_host",
    title: "API Key / Gateway / Uno AI",
    shortBadge: "0 VM hosts · scales without ceiling",
    passportLabel: "0-host API",
    summary:
      "Chat runs directly from the cloud. Coding tasks launch the native CLI inside an Instant VM using a one-time gateway token.",
    hostFootprint: "0 persistent VM hosts",
    planTiers: [
      {
        plan: "All plans",
        detail:
          "0 VM hosts reserved · scales in parallel across Instant VMs without a host ceiling",
      },
    ],
  },
  oauth_cloud_session: {
    mode: "oauth_cloud_session",
    title: "Personal subscription (OAuth)",
    shortBadge: "Cloud subscription session (Clean IP, Plus+) or your Mac",
    passportLabel: "OAuth session",
    summary:
      "Uses your Claude Max/Pro, ChatGPT/Codex, or Antigravity subscription in a Clean IP cloud session (included from Plus+) or via your Mac.",
    hostFootprint: "Cloud subscription session (Clean IP) or your Mac",
    planTiers: [
      { plan: "Free / Small", detail: "Runs via your Mac" },
      { plan: "Plus", detail: "Auto-sizing 512 MB -> 8 GB / 4 vCPU · Clean IP included" },
      { plan: "Pro / Max", detail: "Auto-sizing 512 MB -> 16 GB / 8 vCPU · Clean IP included" },
    ],
  },
};

export const AI_EXECUTION_MODE_OPTIONS: ReadonlyArray<AiExecutionModePresentation> = [
  AI_EXECUTION_MODE_PRESENTATIONS.api_zero_host,
  AI_EXECUTION_MODE_PRESENTATIONS.oauth_cloud_session,
];

export function getAiExecutionModePresentation(mode: AiExecutionMode): AiExecutionModePresentation {
  return AI_EXECUTION_MODE_PRESENTATIONS[mode];
}
