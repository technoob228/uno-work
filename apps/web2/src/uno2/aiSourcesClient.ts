/**
 * Typed HTTP client & routing policy logic for AI Sources
 * (`/api/v1/ai/sources`, `/api/v1/ai/sources/policy`, CONTRACTS.md §1).
 *
 * Uses `accountRequest` when signed in to Uno (desktop keychain or `/_account`
 * proxy) or an explicit base URL. Sample accounts appear only where samples
 * were asked for (`sampleData.ts`): with no account to ask it is "sign in", an
 * empty list stays empty and a failure is shown as a failure.
 *
 * @module uno2/aiSourcesClient
 */
import {
  AccountSignInRequiredError,
  accountRequest,
  accountTransport,
} from "../account/unoAccount";
import type {
  AISource,
  AISourceKind,
  AISourceModelsResponse,
  AISourceProvider,
  AISourceRole,
  AISourcesSnapshot,
  AISourceStatus,
  ConnectedComputer,
  CreateAISourceInput,
  ReportQuotaInput,
  RoleRoutingRule,
  RoutingPolicy,
  UpdateAISourceInput,
} from "./types";
import { isCloudSessionSource } from "./cloudSession.logic";
import type { ClientTransportMode } from "./fluidBotsClient";
import { samplesAllowed, samplesOnly } from "./sampleData";

export const AI_SOURCES_ROLES: readonly AISourceRole[] = ["voice", "coder", "deep", "distill"];

export const AI_SOURCE_PROVIDERS: readonly AISourceProvider[] = [
  "gemini",
  "anthropic",
  "openai",
  "openrouter",
  "uno",
  "custom",
];

export const AI_SOURCE_PROVIDER_LABELS: Readonly<Record<AISourceProvider, string>> = {
  gemini: "Google Gemini",
  anthropic: "Anthropic Claude",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  uno: "Uno AI",
  custom: "Custom",
};

/** Short provider names for rows and menus. */
export const AI_SOURCE_PROVIDER_SHORT: Readonly<Record<AISourceProvider, string>> = {
  gemini: "Gemini",
  anthropic: "Claude",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  uno: "Uno AI",
  custom: "Custom",
};

export const AI_SOURCE_DEFAULT_MODELS: Readonly<Record<AISourceProvider, string>> = {
  gemini: "gemini-3-flash",
  anthropic: "claude-opus-5.5",
  openai: "gpt-5.3-codex",
  openrouter: "google/gemini-3-flash",
  uno: "uno-smart",
  custom: "qwen3-coder-32b",
};

export const AI_SOURCE_KIND_LABELS: Readonly<Record<AISourceKind, string>> = {
  api_key: "API key",
  oauth_gateway: "Sign-in",
  harness_host: "AI host",
};

export const AI_SOURCE_ROLE_META: Readonly<
  Record<AISourceRole, { readonly label: string; readonly description: string }>
> = {
  voice: {
    label: "Quick replies",
    description: "Answers every message in a second or two",
  },
  coder: {
    label: "Coding",
    description: "Focused work on code and computers",
  },
  deep: {
    label: "Deep thinking",
    description: "Architecture, hard bugs and planning",
  },
  distill: {
    label: "Memory",
    description: "Keeps lasting notes and decisions",
  },
};

export const DEFAULT_ROUTING_POLICY: RoutingPolicy = {
  voice: { prefer_providers: ["gemini", "openrouter"], reasoning: "low", fallback: true },
  coder: {
    prefer_providers: ["anthropic", "openai", "gemini"],
    reasoning: "medium",
    fallback: true,
  },
  deep: { prefer_providers: ["anthropic", "gemini", "openai"], reasoning: "high", fallback: true },
  distill: { prefer_providers: ["gemini", "openrouter"], reasoning: "none", fallback: true },
};

export function effectiveSourceStatus(
  source: AISource,
  nowMs: number = Date.now(),
): AISourceStatus {
  if (!source.enabled) return "disabled";
  if (source.status === "auth_required") return "auth_required";
  if (source.cooldown_until) {
    const untilMs = Date.parse(source.cooldown_until);
    if (Number.isFinite(untilMs) && untilMs > nowMs) {
      return "cooldown";
    }
  }
  if (source.status === "cooldown" && !source.cooldown_until) {
    return "cooldown";
  }
  return "ready";
}

export function cooldownRemainingSeconds(
  cooldownUntil: string | null | undefined,
  nowMs: number = Date.now(),
): number {
  if (!cooldownUntil) return 0;
  const untilMs = Date.parse(cooldownUntil);
  if (!Number.isFinite(untilMs) || untilMs <= nowMs) return 0;
  return Math.ceil((untilMs - nowMs) / 1000);
}

export function formatCooldownRemaining(
  cooldownUntil: string | null | undefined,
  nowMs: number = Date.now(),
): string | null {
  const secs = cooldownRemainingSeconds(cooldownUntil, nowMs);
  if (secs <= 0) return null;
  const hours = Math.floor(secs / 3600);
  const mins = Math.floor((secs % 3600) / 60);
  const remSecs = secs % 60;
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${String(remSecs).padStart(2, "0")}s`;
  return `${remSecs}s`;
}

export interface RoleRouteResolution {
  readonly primary: AISource | null;
  readonly spillover: AISource | null;
  readonly coolingDown: readonly AISource[];
}

/**
 * Selects the best ready source and spillover backup for an intelligence role,
 * mirroring the backend router rules in CONTRACTS.md §1.2:
 *   1. enabled + role included + effectiveStatus === "ready"
 *   2. preferred provider order from `policy[role].prefer_providers`
 *   3. lower `priority` number wins (multi-account ordering inside a provider)
 */
export function selectSourcesForRole(
  sources: readonly AISource[],
  policy: RoutingPolicy,
  role: AISourceRole,
  nowMs: number = Date.now(),
): RoleRouteResolution {
  const rule = policy[role];
  const eligible = sources.filter((src) => src.enabled && src.roles.includes(role));
  const coolingDown = eligible.filter((src) => effectiveSourceStatus(src, nowMs) === "cooldown");
  const ready = eligible.filter((src) => effectiveSourceStatus(src, nowMs) === "ready");

  const providerRank = (provider: AISourceProvider): number => {
    const idx = rule.prefer_providers.indexOf(provider);
    return idx === -1 ? 999 : idx;
  };

  const sorted = ready.toSorted((a, b) => {
    const rankDiff = providerRank(a.provider) - providerRank(b.provider);
    if (rankDiff !== 0) return rankDiff;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return a.label.localeCompare(b.label);
  });

  const preferredOnly = rule.fallback
    ? sorted
    : sorted.filter((src) => rule.prefer_providers.includes(src.provider));

  return {
    primary: preferredOnly[0] ?? null,
    spillover: preferredOnly[1] ?? null,
    coolingDown,
  };
}

export interface ProviderSourceGroup {
  readonly provider: AISourceProvider;
  readonly label: string;
  readonly sources: readonly AISource[];
  readonly hasMultiAccount: boolean;
}

export function groupSourcesByProvider(
  sources: readonly AISource[],
): readonly ProviderSourceGroup[] {
  const byProvider = new Map<AISourceProvider, AISource[]>();
  for (const source of sources) {
    const list = byProvider.get(source.provider) ?? [];
    list.push(source);
    byProvider.set(source.provider, list);
  }
  return AI_SOURCE_PROVIDERS.flatMap((provider) => {
    const list = byProvider.get(provider);
    if (!list || list.length === 0) return [];
    const sorted = list.toSorted(
      (a, b) => a.priority - b.priority || a.label.localeCompare(b.label),
    );
    return [
      {
        provider,
        label: AI_SOURCE_PROVIDER_LABELS[provider],
        sources: sorted,
        hasMultiAccount: sorted.length > 1,
      },
    ];
  });
}

// ── Two rails: API & Uno AI vs personal subscription (STERILE_TOKEN_VM_SPEC §0) ──

/**
 * `api`: API keys, Uno AI and gateway sign-ins — tasks run in disposable cloud
 * sandboxes, no always-on computer. `subscription`: a personal Claude or
 * ChatGPT plan signed in on a Sterile Token VM (dedicated IP) or the person's Mac.
 */
export type AISourceRail = "api" | "subscription";

export function classifyAISourceRail(source: Pick<AISource, "kind" | "provider">): AISourceRail {
  if (source.provider === "uno") return "api";
  return source.kind === "harness_host" ? "subscription" : "api";
}

export interface AISourcesByRail {
  readonly api: readonly AISource[];
  readonly subscription: readonly AISource[];
}

/** Splits sources by rail, keeping provider order and priority inside each one. */
export function partitionSourcesByRail(sources: readonly AISource[]): AISourcesByRail {
  const ordered = groupSourcesByProvider(sources).flatMap((group) => group.sources);
  return {
    api: ordered.filter((source) => classifyAISourceRail(source) === "api"),
    subscription: ordered.filter((source) => classifyAISourceRail(source) === "subscription"),
  };
}

/** Where a subscription runs: a Sterile Token VM, the person's Mac, or not known yet. */
export type AISourceHostKind = "token_vm" | "mac" | "other";

type HostComputer = Pick<
  ConnectedComputer,
  "id" | "name" | "kind" | "isHarnessHost" | "environmentId" | "boxId"
>;

/** `macbook-pro`, `MacBook Pro`, `Mac mini`, `imac` — but not `machine`. */
const MAC_NAME_PATTERN = /(^|[^a-z])(i?mac|macbook)([^a-z]|$)/i;

/** A computer as a subscription host: cloud computers are Token VMs, Macs are Macs. */
export function hostKindForComputer(computer: Pick<HostComputer, "kind" | "isHarnessHost">) {
  if (computer.kind === "mac") return "mac" as const;
  if (computer.isHarnessHost === true || computer.kind === "cloud_vm") return "token_vm" as const;
  return "other" as const;
}

/**
 * The computer a plan is signed in on. A plan on the personal cloud session
 * has none: that session is never one of the person's computers, and the
 * console sends no machine id for it (`isCloudSessionSource`).
 */
export function findSourceHostComputer<C extends HostComputer>(
  source: Pick<AISource, "computer_id" | "harness_host_box_id"> &
    Partial<Pick<AISource, "kind" | "host_kind" | "host_state">>,
  computers: readonly C[],
): C | null {
  if (isCloudSessionSource(source)) return null;
  const ref = source.computer_id?.trim() || null;
  return (
    computers.find(
      (computer) =>
        (ref !== null && (computer.id === ref || computer.environmentId === ref)) ||
        (source.harness_host_box_id != null &&
          computer.boxId != null &&
          computer.boxId === source.harness_host_box_id),
    ) ?? null
  );
}

/**
 * Backend metadata first (`host_kind`, sterile mode, remote sandbox), then the
 * matched computer, then the host's name and box number.
 */
export function sourceHostKind(
  source: AISource,
  computers: readonly HostComputer[] = [],
): AISourceHostKind {
  if (source.host_kind === "token_vm") return "token_vm";
  if (source.host_kind === "mac") return "mac";
  if (source.host_kind) return "other";
  if (source.sterile_mode === true || source.execution_sandbox_mode === "remote_cow") {
    return "token_vm";
  }
  const computer = findSourceHostComputer(source, computers);
  if (computer) return hostKindForComputer(computer);
  const names = `${source.harness_host_label ?? ""} ${source.computer_id ?? ""}`;
  if (MAC_NAME_PATTERN.test(names)) return "mac";
  if (source.harness_host_box_id != null) return "token_vm";
  return "other";
}

/** `Cooling down, 14m left` / `Off` / `Sign in again`, or null when ready. */
export function describeSourceAttention(source: AISource, nowMs: number): string | null {
  const status = effectiveSourceStatus(source, nowMs);
  if (status === "disabled") return "Off";
  if (status === "auth_required") return "Sign in again";
  if (status === "cooldown") {
    const left = formatCooldownRemaining(source.cooldown_until, nowMs);
    return left ? `Cooling down, ${left.split(" ")[0]} left` : "Cooling down";
  }
  return null;
}

/**
 * The muted tail for a subscription source: where it runs and how clean that
 * place is. `harness-box · Dedicated IP · Sterile · Remote sandbox`,
 * `MacBook Pro · Residential IP · Local`, `MacBook Pro · Cooling down, 14m left`.
 */
export function describeTokenVmStatus(
  source: AISource,
  computers: readonly HostComputer[] = [],
  nowMs: number = Date.now(),
): string {
  const kind = sourceHostKind(source, computers);
  const computer = findSourceHostComputer(source, computers);
  const host =
    source.harness_host_label?.trim() ||
    computer?.name ||
    source.computer_id?.trim() ||
    (kind === "mac" ? "Your Mac" : kind === "token_vm" ? "Uno cloud" : "your computer");

  const attention = describeSourceAttention(source, nowMs);
  if (attention) return `${host} · ${attention}`;

  if (kind === "token_vm") {
    const ip =
      typeof source.dedicated_ip === "string" && source.dedicated_ip.trim()
        ? `Dedicated IP ${source.dedicated_ip.trim()}`
        : source.dedicated_ip !== false
          ? "Dedicated IP"
          : null;
    const sterile = source.sterile_mode !== false ? "Sterile" : null;
    const sandbox = source.execution_sandbox_mode === "local" ? "Local" : "Remote sandbox";
    return [host, ip, sterile, sandbox].filter(Boolean).join(" · ");
  }
  if (kind === "mac") {
    const sandbox =
      source.execution_sandbox_mode === "local"
        ? "Local"
        : source.execution_sandbox_mode === "remote_cow"
          ? "Remote sandbox"
          : null;
    return [host, "Residential IP", sandbox].filter(Boolean).join(" · ");
  }
  return `Runs on ${host}`;
}

// ── "Your AI": one list, a row per account (Settings → AI, Misha 14.12) ──────

/** `Claude · Work Max`: the provider, then the plan or whose account it is. */
export function sourceRowTitle(
  source: Pick<AISource, "label" | "provider" | "account_tag">,
): string {
  const [head, ...rest] = source.label.split(" · ");
  const title = head?.trim() || AI_SOURCE_PROVIDER_SHORT[source.provider];
  const detail =
    rest.join(" · ").trim() ||
    (source.account_tag
      ? source.account_tag.charAt(0).toUpperCase() + source.account_tag.slice(1)
      : "");
  return detail ? `${title} · ${detail}` : title;
}

/**
 * The words on the right of a row when the account isn't simply working:
 * `Resting · 14m` (its limit ran out, back in 14 minutes), `Paused`,
 * `Sign in again`, and for a plan on the personal cloud session `Starting`
 * or `Not answering`. Null when it is ready.
 */
export function sourceStateWords(source: AISource, nowMs: number = Date.now()): string | null {
  const status = effectiveSourceStatus(source, nowMs);
  if (status === "disabled") return "Paused";
  if (status === "auth_required") return "Sign in again";
  if (status === "cooldown") {
    const left = formatCooldownRemaining(source.cooldown_until, nowMs);
    return left ? `Resting · ${left.split(" ")[0]}` : "Resting";
  }
  if (isCloudSessionSource(source)) {
    if (source.host_state === "starting") return "Starting";
    if (source.host_state === "error") return "Not answering";
  }
  return null;
}

/** A host name that is one of the account's base machines, not a computer of the person. */
const BASE_HOST_NAME = /(token[-_\s]?vm|sterile-token|harness)/i;

/**
 * The small line under a row: where Uno keeps the sign-in (the person never
 * picks it here) or what the account is. `Kept in Uno cloud`, `On MacBook Pro`,
 * `API key ···k9a2`. A sign-in Uno's AI gateway holds (`oauth_gateway`) is kept
 * in Uno cloud — never a bare "Signed in" (QA 14.12).
 */
export function sourcePlaceLine(source: AISource, computers: readonly HostComputer[] = []): string {
  if (source.kind === "api_key") {
    return source.secret_hint ? `API key ${source.secret_hint.replace(/^\.+/, "···")}` : "API key";
  }
  if (source.kind !== "harness_host") return "Kept in Uno cloud";
  if (isCloudSessionSource(source)) return "Personal cloud session";
  const kind = sourceHostKind(source, computers);
  const computer = findSourceHostComputer(source, computers);
  const name = source.harness_host_label?.trim() || computer?.name || null;
  if (
    kind === "token_vm" ||
    computer?.isHarnessHost === true ||
    (name && BASE_HOST_NAME.test(name))
  ) {
    return "Kept in Uno cloud";
  }
  if (kind === "mac") return `On ${name ?? "your Mac"}`;
  return `On ${name ?? "your computer"}`;
}

/**
 * Which plan's limits a row can show: a Claude or ChatGPT plan, however it is
 * signed in (an API key has no plan limits).
 */
export function planLimitsProviderOf(
  source: Pick<AISource, "provider" | "kind">,
): "claude" | "chatgpt" | "antigravity" | null {
  if (source.kind === "api_key") return null;
  if (source.provider === "anthropic") return "claude";
  if (source.provider === "openai") return "chatgpt";
  if (source.provider === "gemini") return "antigravity";
  return null;
}

/** One plan as Home's "AI plan limits" pools it (`poolPlans`), only what matching needs. */
export interface PooledPlanForMatch {
  readonly account: { readonly id: string; readonly provider: string };
  readonly computers: ReadonlyArray<{ readonly environmentId: string }>;
}

/**
 * The plan numbers that belong to a row of "Your AI" — the same data as
 * Home's "AI plan limits" widget: same provider, and (in this order) read on
 * the computer that keeps the sign-in, or the account's email named in the
 * row, or the only plan of that provider. Null when it can't be told.
 */
export function matchPlanForSource<E extends PooledPlanForMatch>(
  source: Pick<AISource, "provider" | "kind" | "label" | "account_tag">,
  hostEnvironmentId: string | null,
  pooled: ReadonlyArray<E>,
): E | null {
  const provider = planLimitsProviderOf(source);
  if (!provider) return null;
  const same = pooled.filter((entry) => entry.account.provider === provider);
  if (same.length === 0) return null;
  if (hostEnvironmentId) {
    const onHost = same.find((entry) =>
      entry.computers.some((computer) => computer.environmentId === hostEnvironmentId),
    );
    if (onHost) return onHost;
  }
  const named = `${source.label} ${source.account_tag}`.toLowerCase();
  const byEmail = same.find((entry) => {
    const email = entry.account.id.split(":").slice(1).join(":").toLowerCase();
    return email.includes("@") && named.includes(email);
  });
  if (byEmail) return byEmail;
  return same.length === 1 ? (same[0] ?? null) : null;
}

/** How much of the plan is used now: the short window first (it is what runs out), else the most used. */
export function planUsedPercent(
  windows: ReadonlyArray<{ readonly kind: string; readonly usedPercent: number }>,
): number | null {
  if (windows.length === 0) return null;
  const session = windows.find((window) => window.kind === "session");
  const value = session
    ? session.usedPercent
    : Math.max(...windows.map((window) => window.usedPercent));
  return Math.round(value);
}

/** The list order: what Uno tries first on top (lower priority number), then by name. */
export function orderSourcesForList(sources: readonly AISource[]): readonly AISource[] {
  return sources.toSorted((a, b) => a.priority - b.priority || a.label.localeCompare(b.label));
}

export function validateCreateAISourceInput(input: CreateAISourceInput): string | null {
  if (!input.label.trim()) return "Give this account a name.";
  if (!input.account_tag.trim()) return "Say whose account this is, for example personal or work.";
  if (input.roles.length === 0) return "Pick at least one job for this account.";
  // A plan may leave the model to its own CLI (Antigravity); a key can't.
  if (input.kind === "api_key" && !input.default_model.trim()) return "Enter a default model.";
  if (input.kind === "api_key" && !(input.api_key?.trim() || input.secret?.trim())) {
    return "Paste the API key.";
  }
  if (input.kind === "harness_host" && !input.harness_host_box_id && !input.computer_id?.trim()) {
    return "Pick the computer that will run this AI account.";
  }
  return null;
}

function makeSecretHint(secret: string | undefined): string | undefined {
  const trimmed = secret?.trim();
  if (!trimmed) return undefined;
  return `...${trimmed.slice(-4)}`;
}

function seedDemoAISources(): AISourcesSnapshot {
  const now = Date.now();
  const isoNow = new Date(now).toISOString();
  const cooldownIso = new Date(now + 14 * 60_000).toISOString();

  return {
    sources: [
      {
        id: "aisrc_gemini_personal",
        label: "Gemini · Personal Ultra",
        provider: "gemini",
        kind: "oauth_gateway",
        account_tag: "personal",
        priority: 10,
        enabled: true,
        roles: ["voice", "coder", "deep", "distill"],
        default_model: "gemini-3-flash",
        base_url: "",
        harness_host_box_id: null,
        status: "ready",
        cooldown_until: null,
        last_error: "",
        created_at: "2026-12-01T10:00:00Z",
        updated_at: isoNow,
      },
      {
        id: "aisrc_anthropic_work",
        label: "Claude · Work Max",
        provider: "anthropic",
        kind: "harness_host",
        account_tag: "work",
        priority: 10,
        enabled: true,
        roles: ["coder", "deep"],
        default_model: "claude-opus-5.5",
        base_url: "",
        harness_host_box_id: 101,
        computer_id: "harness-box",
        harness_host_label: "harness-box",
        dedicated_ip: true,
        sterile_mode: true,
        execution_sandbox_mode: "remote_cow",
        host_kind: "token_vm",
        status: "ready",
        cooldown_until: null,
        last_error: "",
        created_at: "2026-12-02T10:00:00Z",
        updated_at: isoNow,
      },
      {
        id: "aisrc_anthropic_personal",
        label: "Claude · Personal Pro",
        provider: "anthropic",
        kind: "harness_host",
        account_tag: "personal",
        priority: 20,
        enabled: true,
        roles: ["coder", "deep"],
        default_model: "claude-opus-5.5",
        base_url: "",
        harness_host_box_id: null,
        computer_id: "macbook-pro",
        harness_host_label: "MacBook Pro",
        host_kind: "mac",
        execution_sandbox_mode: "local",
        status: "cooldown",
        cooldown_until: cooldownIso,
        last_error: "Usage limit reached — Work Max is covering",
        created_at: "2026-12-03T10:00:00Z",
        updated_at: isoNow,
      },
      {
        id: "aisrc_openai_work",
        label: "OpenAI · Work API key",
        provider: "openai",
        kind: "api_key",
        account_tag: "work",
        priority: 30,
        enabled: true,
        roles: ["coder", "deep"],
        default_model: "gpt-5.3-codex",
        base_url: "",
        harness_host_box_id: null,
        status: "ready",
        cooldown_until: null,
        last_error: "",
        secret_hint: "...k9a2",
        created_at: "2026-12-04T10:00:00Z",
        updated_at: isoNow,
      },
      {
        id: "aisrc_openrouter_fallback",
        label: "OpenRouter · Shared backup",
        provider: "openrouter",
        kind: "api_key",
        account_tag: "shared",
        priority: 50,
        enabled: true,
        roles: ["voice", "distill"],
        default_model: "google/gemini-3-flash",
        base_url: "https://openrouter.ai/api/v1",
        harness_host_box_id: null,
        status: "ready",
        cooldown_until: null,
        last_error: "",
        secret_hint: "...4f8e",
        created_at: "2026-12-05T10:00:00Z",
        updated_at: isoNow,
      },
    ],
    policy: { ...DEFAULT_ROUTING_POLICY },
  };
}

export interface AISourcesClientOptions {
  readonly baseUrl?: string | null | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
  readonly fallbackToDemo?: boolean | undefined;
  readonly useAccountRequest?: boolean | undefined;
}

export interface AISourcesClient {
  readonly getMode: () => ClientTransportMode;
  readonly getSnapshot: () => Promise<AISourcesSnapshot>;
  readonly getSourceModels: (
    id: string,
    options?: { readonly refresh?: boolean },
  ) => Promise<AISourceModelsResponse>;
  readonly createSource: (input: CreateAISourceInput) => Promise<AISource>;
  readonly updateSource: (id: string, patch: UpdateAISourceInput) => Promise<AISource>;
  readonly deleteSource: (id: string) => Promise<void>;
  readonly updatePolicy: (policy: RoutingPolicy) => Promise<RoutingPolicy>;
  readonly reportQuota: (id: string, input: ReportQuotaInput) => Promise<AISource>;
}

export function createDemoAISourcesStore(): AISourcesClient {
  let state = seedDemoAISources();

  return {
    getMode: () => "demo",
    async getSnapshot() {
      return {
        sources: [...state.sources],
        policy: { ...state.policy },
      };
    },
    async getSourceModels(id) {
      const source = state.sources.find((item) => item.id === id);
      return {
        source_id: id,
        provider: source?.provider ?? "",
        models: [],
        from: "catalog",
        fetched_at: new Date().toISOString(),
      };
    },
    async createSource(input) {
      const error = validateCreateAISourceInput(input);
      if (error) throw new Error(error);
      const now = new Date().toISOString();
      const hint = makeSecretHint(input.api_key ?? input.secret);
      const created: AISource = {
        id: `aisrc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
        label: input.label.trim(),
        provider: input.provider,
        kind: input.kind,
        account_tag: input.account_tag.trim(),
        priority: input.priority,
        enabled: input.enabled ?? true,
        roles: [...input.roles],
        default_model: input.default_model.trim(),
        base_url: input.base_url?.trim() ?? "",
        harness_host_box_id: input.harness_host_box_id ?? null,
        ...(input.computer_id !== undefined ? { computer_id: input.computer_id } : {}),
        ...(input.harness_host_label !== undefined
          ? { harness_host_label: input.harness_host_label }
          : {}),
        status: input.enabled === false ? "disabled" : "ready",
        cooldown_until: null,
        last_error: "",
        ...(hint ? { secret_hint: hint } : {}),
        created_at: now,
        updated_at: now,
      };
      state = { ...state, sources: [...state.sources, created] };
      return created;
    },
    async updateSource(id, patch) {
      const now = new Date().toISOString();
      let updated: AISource | null = null;
      const hint = makeSecretHint(patch.api_key ?? patch.secret);
      state = {
        ...state,
        sources: state.sources.map((src) => {
          if (src.id !== id) return src;
          const nextEnabled = patch.enabled ?? src.enabled;
          updated = {
            ...src,
            ...(patch.label !== undefined ? { label: patch.label.trim() } : {}),
            ...(patch.account_tag !== undefined ? { account_tag: patch.account_tag.trim() } : {}),
            ...(patch.priority !== undefined ? { priority: patch.priority } : {}),
            enabled: nextEnabled,
            ...(patch.roles !== undefined ? { roles: [...patch.roles] } : {}),
            ...(patch.default_model !== undefined
              ? { default_model: patch.default_model.trim() }
              : {}),
            ...(patch.base_url !== undefined ? { base_url: patch.base_url.trim() } : {}),
            ...(patch.harness_host_box_id !== undefined
              ? { harness_host_box_id: patch.harness_host_box_id }
              : {}),
            ...(patch.computer_id !== undefined ? { computer_id: patch.computer_id } : {}),
            ...(patch.harness_host_label !== undefined
              ? { harness_host_label: patch.harness_host_label }
              : {}),
            ...(hint ? { secret_hint: hint } : {}),
            status: !nextEnabled ? "disabled" : src.status === "disabled" ? "ready" : src.status,
            updated_at: now,
          };
          return updated;
        }),
      };
      if (!updated) throw new Error(`AI account "${id}" not found.`);
      return updated;
    },
    async deleteSource(id) {
      state = { ...state, sources: state.sources.filter((src) => src.id !== id) };
    },
    async updatePolicy(policy) {
      state = { ...state, policy: { ...policy } };
      return state.policy;
    },
    async reportQuota(id, input) {
      const now = Date.now();
      const cooldownUntil =
        input.cooldown_until ??
        new Date(now + (input.cooldown_seconds ?? 600) * 1000).toISOString();
      let updated: AISource | null = null;
      state = {
        ...state,
        sources: state.sources.map((src) => {
          if (src.id !== id) return src;
          updated = {
            ...src,
            status: "cooldown",
            cooldown_until: cooldownUntil,
            last_error: input.reason ?? "Usage limit reached",
            updated_at: new Date(now).toISOString(),
          };
          return updated;
        }),
      };
      if (!updated) throw new Error(`AI account "${id}" not found.`);
      return updated;
    },
  };
}

/**
 * A first visit answers `{ sources: null|[], policy }` (Go nil slices encode as
 * `null`); any role the policy leaves out gets its default rule.
 */
export function normalizeAISourcesSnapshot(
  raw: Partial<AISourcesSnapshot> | null | undefined,
): AISourcesSnapshot {
  const policy: Record<AISourceRole, RoleRoutingRule> = { ...DEFAULT_ROUTING_POLICY };
  for (const role of AI_SOURCES_ROLES) {
    const rule = raw?.policy?.[role];
    if (rule && Array.isArray(rule.prefer_providers)) {
      policy[role] = { ...DEFAULT_ROUTING_POLICY[role], ...rule };
    }
  }
  return {
    sources: Array.isArray(raw?.sources) ? raw.sources : [],
    policy,
  };
}

export function createAISourcesClient(options: AISourcesClientOptions = {}): AISourcesClient {
  const envUrl = (
    import.meta.env as Record<string, string | undefined> | undefined
  )?.VITE_AI_SOURCES_URL?.trim();
  // `?demo=1`: sample accounts only, nothing is read from or written to the real ones.
  const samples = samplesOnly();
  const setUpUrl = options.baseUrl !== undefined ? options.baseUrl?.trim() : envUrl;
  const baseUrl = samples ? null : setUpUrl?.replace(/\/+$/, "") || null;
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const fallbackToDemo = samples || (options.fallbackToDemo ?? samplesAllowed());
  const useAccount = options.useAccountRequest ?? true;
  const demo = createDemoAISourcesStore();
  const liveAccount = () => !samples && useAccount && accountTransport() !== "none";
  let mode: ClientTransportMode = baseUrl || liveAccount() || !fallbackToDemo ? "live" : "demo";

  const callApi = async <T>(
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    path: string,
    body: unknown,
    fallback: () => Promise<T>,
  ): Promise<T> => {
    if (baseUrl) {
      const response = await fetchImpl(`${baseUrl}${path}`, {
        method,
        headers: body === undefined ? {} : { "Content-Type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }
      mode = "live";
      if (response.status === 204) return undefined as T;
      return (await response.json()) as T;
    }

    if (liveAccount()) {
      const result = await accountRequest(method, path, body);
      mode = "live";
      return result as T;
    }

    if (fallbackToDemo) {
      mode = "demo";
      return fallback();
    }
    throw new AccountSignInRequiredError("Sign in to your Uno account to manage AI accounts.");
  };

  return {
    getMode: () => mode,
    async getSnapshot() {
      const raw = await callApi<Partial<AISourcesSnapshot> | null>(
        "GET",
        "/api/v1/ai/sources",
        undefined,
        () => demo.getSnapshot(),
      );
      return normalizeAISourcesSnapshot(raw);
    },
    async getSourceModels(id, options) {
      const qs = options?.refresh ? "?refresh=1" : "";
      const raw = await callApi<Partial<AISourceModelsResponse> | null>(
        "GET",
        `/api/v1/ai/sources/${encodeURIComponent(id)}/models${qs}`,
        undefined,
        () => demo.getSourceModels(id, options),
      );
      return {
        source_id: raw?.source_id ?? id,
        provider: raw?.provider ?? "",
        models: Array.isArray(raw?.models) ? raw.models : [],
        from: raw?.from === "cli" ? "cli" : "catalog",
        fetched_at: raw?.fetched_at ?? new Date().toISOString(),
      };
    },
    createSource(input) {
      return callApi<AISource>("POST", "/api/v1/ai/sources", input, () => demo.createSource(input));
    },
    updateSource(id, patch) {
      return callApi<AISource>("PATCH", `/api/v1/ai/sources/${encodeURIComponent(id)}`, patch, () =>
        demo.updateSource(id, patch),
      );
    },
    deleteSource(id) {
      return callApi<void>(
        "DELETE",
        `/api/v1/ai/sources/${encodeURIComponent(id)}`,
        undefined,
        () => demo.deleteSource(id),
      );
    },
    async updatePolicy(policy) {
      const data = await callApi<RoutingPolicy | { readonly policy: RoutingPolicy }>(
        "PUT",
        "/api/v1/ai/sources/policy",
        policy,
        () => demo.updatePolicy(policy),
      );
      return "policy" in data ? data.policy : data;
    },
    reportQuota(id, input) {
      return callApi<AISource>(
        "POST",
        `/api/v1/ai/sources/${encodeURIComponent(id)}/report-quota`,
        input,
        () => demo.reportQuota(id, input),
      );
    },
  };
}

let sharedAISourcesClient: AISourcesClient | null = null;

export function getSharedAISourcesClient(): AISourcesClient {
  if (!sharedAISourcesClient) {
    sharedAISourcesClient = createAISourcesClient();
  }
  return sharedAISourcesClient;
}
