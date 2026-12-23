/**
 * Typed HTTP/SSE clients for Canonical Onboarding & Auto-Setup (Wave 2 Track 2B):
 * - `GET /api/v1/compute/pool` (Compute Pool CU-hours & reservations)
 * - `POST /api/manager/onboarding/scan` (multi-environment metadata scanner)
 * - `POST /api/v1/work/onboarding/synthesize` (SSE frontier-model synthesis)
 * - `GET /api/v1/computers/ssh-public-key` & `POST /api/v1/computers/ssh`
 *
 * Every endpoint degrades gracefully when a backend route isn't deployed yet so
 * onboarding never dead-ends on 404/503.
 *
 * @module uno2/onboarding/onboardingClient
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { accountRequest, accountTransport } from "../../account/unoAccount";
import { environmentFetchJson, isEnvironmentHttpError } from "../../environments/http/target";
import {
  buildFallbackOnboardingProposal,
  type ComputePoolReservation,
  type ComputePoolState,
  type OnboardingCliProvider,
  type OnboardingConnectedEnvRef,
  type OnboardingEnvironmentKind,
  type OnboardingMissingAiSuggestion,
  type OnboardingProposalV1,
  type OnboardingProposedBot,
  type OnboardingProposedPinnedItem,
  type OnboardingProposedStarterWidget,
  type OnboardingProviderUsageEntry,
  type OnboardingRecentSessionSummary,
  type OnboardingScanConsent,
  type OnboardingScanManifestV1,
  type OnboardingScanRequestV1,
  type OnboardingSynthesizeRequestV1,
  type OnboardingSynthesizeSseEvent,
  type RegisterSshComputerInput,
  type RegisterSshComputerResponse,
  resolveConnectedEnvBotHandId,
  type SshPublicKeyResponse,
} from "./onboardingContract";
import {
  normalizeOnboardingProjectPath,
  onboardingProjectCanonicalKey,
} from "./onboardingPaths";

// ── Compute Pool (Step 2) ────────────────────────────────────────────────────

function num(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function roundCuHours(value: number): number {
  return Math.round(Math.max(0, value) * 10) / 10;
}

export function parseComputePoolResponse(raw: unknown): ComputePoolState | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const monthlyRaw = num(
    obj["monthly_pool_cu_hours"] ??
      obj["monthlyPoolCuHours"] ??
      obj["monthly_cu_hours"] ??
      obj["monthlyCuHours"],
    -1,
  );
  if (monthlyRaw < 0) return null;
  const monthly = roundCuHours(monthlyRaw);
  const reserved = roundCuHours(
    num(obj["always_on_reserved_cu_hours"] ?? obj["alwaysOnReservedCuHours"], 0),
  );
  const used = roundCuHours(
    num(
      obj["ephemeral_used_cu_hours"] ??
        obj["ephemeralUsedCuHours"] ??
        obj["used_cu_hours"] ??
        obj["usedCuHours"],
      0,
    ),
  );
  const freeRaw = obj["free_cu_hours"] ?? obj["freeCuHours"];
  const free =
    typeof freeRaw === "number" && Number.isFinite(freeRaw)
      ? roundCuHours(freeRaw)
      : roundCuHours(monthly - reserved - used);
  const cap = Math.max(
    1,
    num(obj["ephemeral_concurrency_cap"] ?? obj["ephemeralConcurrencyCap"], 4),
  );
  const rawRes = Array.isArray(obj["reservations"]) ? obj["reservations"] : [];
  const reservations: ComputePoolReservation[] = rawRes.flatMap(
    (item): ComputePoolReservation[] => {
      if (!item || typeof item !== "object") return [];
      const r = item as Record<string, unknown>;
      const name = typeof r["name"] === "string" ? r["name"].trim() : "";
      if (!name) return [];
      // Never surface invisible Token VM / harness box in user compute pool reservations.
      if (
        r["is_token_vm"] === true ||
        r["service_host"] === true ||
        r["role"] === "harness" ||
        name.toLowerCase() === "harness-box"
      ) {
        return [];
      }
      const boxId = typeof r["box_id"] === "number" ? r["box_id"] : undefined;
      return [
        {
          ...(boxId !== undefined ? { box_id: boxId } : {}),
          name,
          cu_hours_per_month: roundCuHours(
            num(
              r["reserved_cu_hours"] ??
                r["reservedCuHours"] ??
                r["cu_hours_per_month"] ??
                r["cuHoursPerMonth"],
              0,
            ),
          ),
          always_on: r["always_on"] !== false,
        },
      ];
    },
  );
  return {
    monthly_cu_hours: monthly,
    always_on_reserved_cu_hours: reserved,
    used_cu_hours: used,
    free_cu_hours: free,
    ephemeral_concurrency_cap: cap,
    reservations,
    source: "live",
  };
}

/**
 * Reads the account's Compute Pool (`GET /api/v1/compute/pool`). Returns a calm
 * fallback estimate derived from visible always-on computers when the endpoint
 * isn't deployed yet.
 */
export async function fetchComputePoolState(
  options: {
    readonly alwaysOnNames?: readonly string[];
    readonly monthlyEstimateCuHours?: number;
  } = {},
): Promise<ComputePoolState> {
  if (accountTransport() !== "none") {
    try {
      const raw = await accountRequest("GET", "/api/v1/compute/pool");
      const parsed = parseComputePoolResponse(raw);
      if (parsed) return parsed;
    } catch {
      // Fall back gracefully when /api/v1/compute/pool isn't live yet.
    }
  }
  const monthly = options.monthlyEstimateCuHours ?? 120;
  const reservations: ComputePoolReservation[] = (options.alwaysOnNames ?? []).map((name) => ({
    name,
    cu_hours_per_month: 24,
    always_on: true,
  }));
  const reserved = reservations.reduce((acc, r) => acc + r.cu_hours_per_month, 0);
  return {
    monthly_cu_hours: monthly,
    always_on_reserved_cu_hours: reserved,
    used_cu_hours: 0,
    free_cu_hours: Math.max(0, monthly - reserved),
    ephemeral_concurrency_cap: 4,
    reservations,
    source: "fallback",
  };
}

// ── Custom SSH Servers (Step 2 Advanced) ─────────────────────────────────────

export async function fetchUnoSshPublicKey(): Promise<SshPublicKeyResponse> {
  if (accountTransport() !== "none") {
    try {
      const raw = (await accountRequest("GET", "/api/v1/computers/ssh-public-key")) as Record<
        string,
        unknown
      > | null;
      const key =
        raw && typeof raw["public_key"] === "string" && raw["public_key"].trim()
          ? raw["public_key"].trim()
          : null;
      if (key) {
        const fingerprint =
          typeof raw?.["fingerprint"] === "string" ? raw["fingerprint"] : undefined;
        const installCmd =
          typeof raw?.["install_command"] === "string" && raw["install_command"].trim()
            ? raw["install_command"].trim()
            : `mkdir -p ~/.ssh && echo '${key}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`;
        return {
          public_key: key,
          ...(fingerprint ? { fingerprint } : {}),
          install_command: installCmd,
          source: "live",
        };
      }
    } catch {
      // Fallback below when backend endpoint isn't deployed yet.
    }
  }
  const placeholderKey =
    "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIUnoWorkAccountKeyPending uno@uno.place";
  return {
    public_key: placeholderKey,
    install_command: `mkdir -p ~/.ssh && echo '${placeholderKey}' >> ~/.ssh/authorized_keys && chmod 600 ~/.ssh/authorized_keys`,
    source: "fallback",
  };
}

export async function registerCustomSshComputer(
  input: RegisterSshComputerInput,
): Promise<RegisterSshComputerResponse> {
  const host = input.host.trim();
  const user = input.user.trim() || "root";
  const label = input.label.trim() || host;
  const port = Number.isFinite(input.port) && input.port > 0 ? Math.floor(input.port) : 22;
  if (!host) throw new Error("Enter the server's IP or host.");

  const raw = (await accountRequest("POST", "/api/v1/computers/ssh", {
    host,
    user,
    port,
    label,
  })) as Record<string, unknown> | null;

  return {
    id: typeof raw?.["id"] === "string" && raw["id"].trim() ? raw["id"] : `ssh-${label}`,
    label: typeof raw?.["label"] === "string" && raw["label"].trim() ? raw["label"] : label,
    host,
    status: raw?.["status"] === "pending" ? "pending" : "online",
  };
}

// ── Multi-Environment Metadata Scanner (Step 4 Phase 1) ──────────────────────

export interface ScanEnvironmentTarget {
  readonly id: string;
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly kind: OnboardingEnvironmentKind;
}

function nonEmptyString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function isValidScanManifest(raw: unknown): raw is OnboardingScanManifestV1 {
  if (!raw || typeof raw !== "object") return false;
  const m = raw as Record<string, unknown>;
  return (
    m["schema_version"] === 1 &&
    nonEmptyString(m["environment_id"]) !== null &&
    nonEmptyString(m["environment_label"]) !== null &&
    Array.isArray(m["provider_usage"]) &&
    Array.isArray(m["projects"]) &&
    Boolean(m["scan_audit"] && typeof m["scan_audit"] === "object")
  );
}

export function sanitizeScanManifest(raw: unknown): OnboardingScanManifestV1 | null {
  if (!isValidScanManifest(raw)) return null;
  const m = raw as unknown as Record<string, unknown>;
  const environmentId = nonEmptyString(m["environment_id"]);
  const environmentLabel = nonEmptyString(m["environment_label"]);
  if (!environmentId || !environmentLabel) return null;

  const rawProjects = Array.isArray(m["projects"]) ? m["projects"] : [];
  const projects = rawProjects.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const p = entry as Record<string, unknown>;
    const slug = nonEmptyString(p["slug"]);
    const name = nonEmptyString(p["name"]);
    const dirPath = nonEmptyString(p["path"]);
    if (!slug || !name || !dirPath) return [];
    return [
      {
        slug,
        name,
        path: dirPath,
        auto_sync_eligible: p["auto_sync_eligible"] === true,
        session_count_30d: num(p["session_count_30d"], 0),
        ...(typeof p["session_count_14d"] === "number"
          ? { session_count_14d: num(p["session_count_14d"], 0) }
          : {}),
        ...(Array.isArray(p["recent_titles"])
          ? {
              recent_titles: p["recent_titles"]
                .filter((t): t is string => typeof t === "string" && t.trim() !== "")
                .slice(0, 3),
            }
          : {}),
        git_remote: typeof p["git_remote"] === "string" ? p["git_remote"] : null,
        stack_hints: Array.isArray(p["stack_hints"])
          ? p["stack_hints"].filter((s): s is string => typeof s === "string")
          : [],
        recent_commits: Array.isArray(p["recent_commits"])
          ? p["recent_commits"].flatMap((c) => {
              if (!c || typeof c !== "object") return [];
              const rec = c as Record<string, unknown>;
              if (typeof rec["date"] !== "string" || typeof rec["subject"] !== "string") return [];
              return [{ date: rec["date"], subject: rec["subject"] }];
            })
          : [],
        readme_excerpt: typeof p["readme_excerpt"] === "string" ? p["readme_excerpt"] : null,
      },
    ];
  });

  const rawUsage = Array.isArray(m["provider_usage"]) ? m["provider_usage"] : [];
  const provider_usage: OnboardingProviderUsageEntry[] = rawUsage.flatMap(
    (entry): OnboardingProviderUsageEntry[] => {
      if (!entry || typeof entry !== "object") return [];
      const u = entry as Record<string, unknown>;
      const provider = u["provider"];
      if (provider !== "claude" && provider !== "codex" && provider !== "antigravity") return [];
      return [
        {
          provider: provider as OnboardingCliProvider,
          sessions_30d: num(u["sessions_30d"], 0),
          sessions_scanned: num(u["sessions_scanned"], 0),
          last_active_at: typeof u["last_active_at"] === "string" ? u["last_active_at"] : null,
        },
      ];
    },
  );

  const rawSessions = Array.isArray(m["recent_sessions"]) ? m["recent_sessions"] : [];
  const recent_sessions: OnboardingRecentSessionSummary[] = rawSessions.flatMap(
    (entry): OnboardingRecentSessionSummary[] => {
      if (!entry || typeof entry !== "object") return [];
      const s = entry as Record<string, unknown>;
      const provider = s["provider"];
      if (provider !== "claude" && provider !== "codex" && provider !== "antigravity") return [];
      if (typeof s["title"] !== "string" || typeof s["last_active_at"] !== "string") return [];
      return [
        {
          provider: provider as OnboardingCliProvider,
          title: s["title"],
          cwd: typeof s["cwd"] === "string" ? s["cwd"] : null,
          last_active_at: s["last_active_at"],
        },
      ];
    },
  );

  const rawAudit = m["scan_audit"] as Record<string, unknown>;
  const environmentKind: OnboardingEnvironmentKind =
    m["environment_kind"] === "mac" || m["environment_kind"] === "vps"
      ? m["environment_kind"]
      : "cloud_vm";

  const homeDir = nonEmptyString(m["home_dir"]);
  return {
    schema_version: 1,
    environment_id: environmentId,
    environment_label: environmentLabel,
    environment_kind: environmentKind,
    ...(homeDir ? { home_dir: homeDir } : {}),
    scanned_at: typeof m["scanned_at"] === "string" ? m["scanned_at"] : "",
    duration_ms: num(m["duration_ms"], 0),
    provider_usage,
    recent_sessions,
    projects,
    scan_audit: {
      roots_checked: Array.isArray(rawAudit["roots_checked"])
        ? rawAudit["roots_checked"].filter((r): r is string => typeof r === "string")
        : [],
      session_files_peeked: num(rawAudit["session_files_peeked"], 0),
      project_dirs_inspected: num(rawAudit["project_dirs_inspected"], 0),
      sensitive_files_skipped: num(rawAudit["sensitive_files_skipped"], 0),
      secrets_redacted_count: num(rawAudit["secrets_redacted_count"], 0),
      payload_bytes: num(rawAudit["payload_bytes"], 0),
    },
  };
}

// Environments whose daemon does not expose `/api/manager/onboarding/scan`
// (older cloud boxes returning HTTP 404/405/501) are remembered temporarily so
// repeated scans do not spam 404 requests, while expiring after 10 minutes or
// when a new wizard run starts.
export const DEFAULT_UNSUPPORTED_SCAN_CACHE_TTL_MS = 10 * 60 * 1000;
const unsupportedScanEnvironments = new Map<string, number>();

/** Per-computer client timeout (just above the server's 25 s scan budget). */
export const DEFAULT_SCAN_ENVIRONMENT_TIMEOUT_MS = 30_000;

export type ScanEnvironmentOutcomeStatus = "ok" | "unsupported" | "timeout" | "error";

export interface ScanEnvironmentOutcome {
  readonly target: ScanEnvironmentTarget;
  readonly status: ScanEnvironmentOutcomeStatus;
  readonly manifest?: OnboardingScanManifestV1;
}

export function clearUnsupportedScanCache(): void {
  unsupportedScanEnvironments.clear();
}

export function resetUnsupportedScanEnvironmentsForTests(): void {
  clearUnsupportedScanCache();
}

const SCAN_TIMEOUT_SENTINEL = Symbol("scan-timeout");

export async function scanEnvironmentOutcomeForOnboarding(
  target: ScanEnvironmentTarget,
  consent: OnboardingScanConsent,
  deps: {
    readonly fetchEnvJson?: typeof environmentFetchJson;
    readonly timeoutMs?: number;
    readonly now?: () => number;
    readonly unsupportedCacheTtlMs?: number;
  } = {},
): Promise<ScanEnvironmentOutcome> {
  const nowFn = deps.now ?? Date.now;
  const cacheTtlMs =
    typeof deps.unsupportedCacheTtlMs === "number" &&
    Number.isFinite(deps.unsupportedCacheTtlMs) &&
    deps.unsupportedCacheTtlMs >= 0
      ? deps.unsupportedCacheTtlMs
      : DEFAULT_UNSUPPORTED_SCAN_CACHE_TTL_MS;
  const cachedExpiresAt = unsupportedScanEnvironments.get(target.environmentId);
  if (cachedExpiresAt !== undefined) {
    if (nowFn() < cachedExpiresAt) {
      return { target, status: "unsupported" };
    }
    unsupportedScanEnvironments.delete(target.environmentId);
  }
  const fetchJson = deps.fetchEnvJson ?? environmentFetchJson;
  const timeoutMs =
    typeof deps.timeoutMs === "number" && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
      ? deps.timeoutMs
      : DEFAULT_SCAN_ENVIRONMENT_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const body: OnboardingScanRequestV1 = {
      consent: true,
      include_cli_history: consent.read_cli_history,
      include_projects: consent.scan_projects,
      environment_id: target.id,
      environment_label: target.label,
      environment_kind: target.kind,
    };
    const requestPromise = fetchJson<unknown>({
      environmentId: target.environmentId,
      pathname: "/api/manager/onboarding/scan",
      method: "POST",
      body,
      signal: controller.signal,
    });
    // Prevent an unhandled rejection if the timeout wins first and the request rejects later.
    void requestPromise.catch(() => undefined);

    const timeoutPromise = new Promise<typeof SCAN_TIMEOUT_SENTINEL>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(SCAN_TIMEOUT_SENTINEL);
      }, timeoutMs);
    });

    const raw = await Promise.race([requestPromise, timeoutPromise]);
    if (raw === SCAN_TIMEOUT_SENTINEL) {
      return { target, status: "timeout" };
    }
    const directManifest = sanitizeScanManifest(raw);
    if (directManifest) return { target, status: "ok", manifest: directManifest };
    if (raw && typeof raw === "object" && "manifest" in raw) {
      const innerManifest = sanitizeScanManifest((raw as { manifest?: unknown }).manifest);
      if (innerManifest) return { target, status: "ok", manifest: innerManifest };
    }
    return { target, status: "error" };
  } catch (error) {
    if (
      isEnvironmentHttpError(error) &&
      (error.status === 404 || error.status === 405 || error.status === 501)
    ) {
      if (cacheTtlMs > 0) {
        unsupportedScanEnvironments.set(target.environmentId, nowFn() + cacheTtlMs);
      }
      return { target, status: "unsupported" };
    }
    if (controller.signal.aborted) {
      return { target, status: "timeout" };
    }
    return { target, status: "error" };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function scanEnvironmentForOnboarding(
  target: ScanEnvironmentTarget,
  consent: OnboardingScanConsent,
  deps: {
    readonly fetchEnvJson?: typeof environmentFetchJson;
    readonly timeoutMs?: number;
    readonly now?: () => number;
    readonly unsupportedCacheTtlMs?: number;
  } = {},
): Promise<OnboardingScanManifestV1 | null> {
  const outcome = await scanEnvironmentOutcomeForOnboarding(target, consent, deps);
  return outcome.manifest ?? null;
}

export async function scanAuthorizedEnvironments(
  targets: readonly ScanEnvironmentTarget[],
  consent: OnboardingScanConsent,
  options: {
    readonly onManifest?: (manifest: OnboardingScanManifestV1) => void;
    readonly fetchEnvJson?: typeof environmentFetchJson;
    readonly timeoutMs?: number;
    readonly now?: () => number;
    readonly unsupportedCacheTtlMs?: number;
  } = {},
): Promise<{
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly skippedCount: number;
  readonly outcomes: readonly ScanEnvironmentOutcome[];
}> {
  if (!consent.read_cli_history && !consent.scan_projects) {
    return { manifests: [], skippedCount: targets.length, outcomes: [] };
  }
  let skippedCount = 0;

  const outcomes = await Promise.all(
    targets.map(async (target) => {
      const outcome = await scanEnvironmentOutcomeForOnboarding(target, consent, {
        ...(options.fetchEnvJson ? { fetchEnvJson: options.fetchEnvJson } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
        ...(options.now ? { now: options.now } : {}),
        ...(options.unsupportedCacheTtlMs !== undefined
          ? { unsupportedCacheTtlMs: options.unsupportedCacheTtlMs }
          : {}),
      });
      if (outcome.manifest) {
        options.onManifest?.(outcome.manifest);
      } else {
        skippedCount += 1;
      }
      return outcome;
    }),
  );

  // Preserve target order deterministically regardless of which daemon responded first.
  const manifests = outcomes.flatMap((o) => (o.manifest ? [o.manifest] : []));

  return { manifests, skippedCount, outcomes };
}

// ── SSE Parser + Frontier-Model Synthesis (Step 4 Phase 2) ───────────────────

export function parseSseEvents(chunk: string): {
  readonly events: readonly OnboardingSynthesizeSseEvent[];
  readonly rest: string;
} {
  const normalized = chunk.replaceAll("\r\n", "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const events: OnboardingSynthesizeSseEvent[] = [];

  for (const block of blocks) {
    const dataLines: string[] = [];
    for (const line of block.split("\n")) {
      if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trim());
      }
    }
    if (dataLines.length === 0) continue;
    const payload = dataLines.join("\n").trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      const parsed = JSON.parse(payload) as OnboardingSynthesizeSseEvent;
      if (parsed && typeof parsed === "object") events.push(parsed);
    } catch {
      // Ignore malformed SSE comment/heartbeat frames.
    }
  }

  return { events, rest };
}

export interface SanitizeOnboardingProposalContext {
  readonly manifests?: readonly OnboardingScanManifestV1[];
  readonly connectedEnvironments?: readonly OnboardingConnectedEnvRef[];
}

const RAW_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function buildComputerHandTranslator(
  connectedEnvironments: readonly OnboardingConnectedEnvRef[] | undefined,
): (rawId: string) => string | null {
  if (!connectedEnvironments) {
    return (rawId) => {
      const trimmed = rawId.trim();
      if (!trimmed) return null;
      if (trimmed === "ephemeral" || trimmed === "spark") return trimmed;
      if (trimmed.startsWith("computer:")) {
        const inner = trimmed.slice("computer:".length).trim();
        if (!inner || RAW_UUID_RE.test(inner)) return null;
        return `computer:${inner}`;
      }
      return null;
    };
  }

  const map = new Map<string, string | null>();
  for (const env of connectedEnvironments) {
    const handId = resolveConnectedEnvBotHandId(env);
    const cleanId = env.id.trim();
    if (cleanId) {
      map.set(cleanId, handId);
      map.set(`computer:${cleanId}`, handId);
    }
    if (handId) {
      map.set(handId, handId);
      const bare = handId.slice("computer:".length);
      if (bare) map.set(bare, handId);
    }
  }

  return (rawId) => {
    const trimmed = rawId.trim();
    if (!trimmed) return null;
    if (trimmed === "ephemeral" || trimmed === "spark") return trimmed;
    if (map.has(trimmed)) {
      return map.get(trimmed) ?? null;
    }
    return null;
  };
}

function disambiguateTempId(rawId: string, usedLower: Set<string>): string {
  const base = rawId.trim();
  const baseLower = base.toLowerCase();
  if (!usedLower.has(baseLower)) {
    usedLower.add(baseLower);
    return base;
  }
  for (let n = 2; n < 1000; n += 1) {
    const candidate = `${base}-${n}`;
    const lower = candidate.toLowerCase();
    if (!usedLower.has(lower)) {
      usedLower.add(lower);
      return candidate;
    }
  }
  const fallback = `${base}-${Date.now().toString(36)}`;
  usedLower.add(fallback.toLowerCase());
  return fallback;
}

export function sanitizeOnboardingProposal(
  raw: unknown,
  context?: SanitizeOnboardingProposalContext,
): OnboardingProposalV1 | null {
  if (!raw || typeof raw !== "object") return null;
  const p = raw as Record<string, unknown>;
  const runId = nonEmptyString(p["run_id"]);
  if (p["schema_version"] !== 1 || !runId || !Array.isArray(p["bots"])) {
    return null;
  }
  const firstDialogRaw = p["first_dialog"];
  if (!firstDialogRaw || typeof firstDialogRaw !== "object") return null;
  const fd = firstDialogRaw as Record<string, unknown>;
  const starterDocRaw = fd["starter_doc"];
  const welcomeMsgRaw = fd["welcome_message"];
  if (!starterDocRaw || typeof starterDocRaw !== "object") return null;
  if (!welcomeMsgRaw || typeof welcomeMsgRaw !== "object") return null;
  const sd = starterDocRaw as Record<string, unknown>;
  const wm = welcomeMsgRaw as Record<string, unknown>;
  const htmlBlockRaw = wm["html_block"];
  if (
    nonEmptyString(sd["title"]) === null ||
    typeof sd["content"] !== "string" ||
    !htmlBlockRaw ||
    typeof htmlBlockRaw !== "object"
  ) {
    return null;
  }

  const workspaceUiRaw = p["workspace_ui"];
  if (!workspaceUiRaw || typeof workspaceUiRaw !== "object") return null;
  const wui = workspaceUiRaw as Record<string, unknown>;

  // Build scanned (computer, path) index when manifests context is supplied (Finding 1).
  const hasManifestContext = context?.manifests !== undefined;
  const scannedProjectKeys = new Set<string>();
  const manifestInfoByEnv = new Map<
    string,
    { readonly homeDir?: string; readonly environmentKind?: string }
  >();
  if (hasManifestContext) {
    for (const manifest of context.manifests ?? []) {
      if (!manifest) continue;
      const envId = typeof manifest.environment_id === "string" ? manifest.environment_id.trim() : "";
      if (!envId) continue;
      const homeDir =
        typeof manifest.home_dir === "string" && manifest.home_dir.trim()
          ? manifest.home_dir.trim()
          : undefined;
      manifestInfoByEnv.set(envId, {
        ...(homeDir ? { homeDir } : {}),
        environmentKind: manifest.environment_kind,
      });
      for (const scanned of manifest.projects ?? []) {
        if (typeof scanned?.path !== "string") continue;
        const key = onboardingProjectCanonicalKey(envId, scanned.path, {
          homeDir,
          environmentKind: manifest.environment_kind,
        });
        if (key) scannedProjectKeys.add(key);
      }
    }
  }

  const rawProjects = Array.isArray(p["projects"]) ? p["projects"] : [];
  const projects = rawProjects.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const proj = entry as Record<string, unknown>;
    const slug = nonEmptyString(proj["slug"]);
    const name = nonEmptyString(proj["name"]);
    const dirPath = nonEmptyString(proj["path"]);
    const envId = nonEmptyString(proj["environment_id"]);
    if (!slug || !name || !dirPath || !envId) return [];

    let finalPath = dirPath;
    if (hasManifestContext) {
      const envInfo = manifestInfoByEnv.get(envId);
      const key = onboardingProjectCanonicalKey(envId, dirPath, {
        homeDir: envInfo?.homeDir,
        environmentKind: envInfo?.environmentKind,
      });
      if (!key || !scannedProjectKeys.has(key)) {
        return [];
      }
      const normalized = normalizeOnboardingProjectPath(dirPath, envInfo?.homeDir);
      if (!normalized) return [];
      finalPath = normalized;
    }

    return [
      {
        slug,
        name,
        environment_id: envId,
        path: finalPath,
        auto_unigit: proj["auto_unigit"] === true,
        secrets_deferred: true as const,
        reason: typeof proj["reason"] === "string" ? proj["reason"] : "",
      },
    ];
  });

  const translateComputerHand = buildComputerHandTranslator(context?.connectedEnvironments);
  const usedTempIds = new Set<string>();

  const bots: OnboardingProposedBot[] = p["bots"].flatMap((entry): OnboardingProposedBot[] => {
    if (!entry || typeof entry !== "object") return [];
    const b = entry as Record<string, unknown>;
    const rawTempId = nonEmptyString(b["temp_id"]);
    const name = nonEmptyString(b["name"]);
    if (!rawTempId || !name) return [];
    const tempId = disambiguateTempId(rawTempId, usedTempIds);

    const recRaw =
      b["model_recommendation"] && typeof b["model_recommendation"] === "object"
        ? (b["model_recommendation"] as Record<string, unknown>)
        : {};
    const workEffortRaw = recRaw["work_effort"];
    const workEffort: "low" | "medium" | "high" | "max" | undefined =
      workEffortRaw === "low" ||
      workEffortRaw === "medium" ||
      workEffortRaw === "high" ||
      workEffortRaw === "max"
        ? workEffortRaw
        : undefined;
    const stringArray = (val: unknown) =>
      Array.isArray(val) ? val.filter((s): s is string => typeof s === "string" && s.trim().length > 0) : [];
    const rawSchedules = Array.isArray(b["starter_schedules"]) ? b["starter_schedules"] : [];
    const starter_schedules = rawSchedules.flatMap((s) => {
      if (!s || typeof s !== "object") return [];
      const rec = s as Record<string, unknown>;
      if (nonEmptyString(rec["name"]) === null || nonEmptyString(rec["cron"]) === null) return [];
      return [
        {
          name: String(rec["name"]).trim(),
          cron: String(rec["cron"]).trim(),
          timezone: typeof rec["timezone"] === "string" ? rec["timezone"] : "UTC",
          label: typeof rec["label"] === "string" ? rec["label"] : "",
          prompt: typeof rec["prompt"] === "string" ? rec["prompt"] : "",
          quiet_when_empty: true as const,
          enabled: rec["enabled"] === true,
        },
      ];
    });
    const rawFacts = Array.isArray(b["initial_memory_facts"]) ? b["initial_memory_facts"] : [];
    const initial_memory_facts = rawFacts.flatMap((f) => {
      if (!f || typeof f !== "object") return [];
      const rec = f as Record<string, unknown>;
      const text = nonEmptyString(rec["text"]);
      if (!text) return [];
      const scope =
        typeof rec["scope"] === "string" &&
        (rec["scope"] === "bot" || rec["scope"].startsWith("project:"))
          ? (rec["scope"] as "bot" | `project:${string}`)
          : ("bot" as const);
      const kind: "decision" | "preference" | "fact" | "convention" =
        rec["kind"] === "decision" ||
        rec["kind"] === "preference" ||
        rec["kind"] === "fact" ||
        rec["kind"] === "convention"
          ? rec["kind"]
          : "fact";
      return [{ scope, kind, text }];
    });

    const allowedComputers = Array.from(
      new Set(
        stringArray(b["allowed_computers"])
          .map((rawComp) => translateComputerHand(rawComp))
          .filter((hand): hand is string => hand !== null),
      ),
    );
    const rawDefaultHand = nonEmptyString(b["default_hand"]);
    const translatedDefaultHand = rawDefaultHand ? translateComputerHand(rawDefaultHand) : null;

    return [
      {
        temp_id: tempId,
        is_main: b["is_main"] === true,
        name,
        emoji: typeof b["emoji"] === "string" && b["emoji"].trim() ? b["emoji"] : "🤖",
        role: typeof b["role"] === "string" ? b["role"] : "",
        character: typeof b["character"] === "string" ? b["character"] : "",
        instruction: typeof b["instruction"] === "string" ? b["instruction"] : "",
        duties: stringArray(b["duties"]),
        projects: stringArray(b["projects"]).filter((slug) => slug !== "*"),
        allowed_computers: allowedComputers,
        default_hand: translatedDefaultHand ?? "ephemeral",
        connectors: stringArray(b["connectors"]),
        secrets_policy: "ask_on_demand" as const,
        model_recommendation: {
          ...(typeof recRaw["chat_source_id"] === "string"
            ? { chat_source_id: recRaw["chat_source_id"] }
            : {}),
          ...(typeof recRaw["chat_model"] === "string" ? { chat_model: recRaw["chat_model"] } : {}),
          ...(typeof recRaw["work_source_id"] === "string"
            ? { work_source_id: recRaw["work_source_id"] }
            : {}),
          ...(typeof recRaw["work_model"] === "string" ? { work_model: recRaw["work_model"] } : {}),
          ...(workEffort ? { work_effort: workEffort } : {}),
          background_role: "uno_ai_fast" as const,
        },
        recommended_shortcut:
          typeof b["recommended_shortcut"] === "string" && b["recommended_shortcut"].trim()
            ? b["recommended_shortcut"].trim()
            : null,
        starter_schedules,
        initial_memory_facts,
      },
    ];
  });

  // Require exactly one main bot on entry (Finding 6).
  const mainBots = bots.filter((b) => b.is_main === true);
  if (bots.length === 0 || mainBots.length !== 1) return null;
  const mainBot = mainBots[0]!;

  const rawPins = Array.isArray(wui["pinned_items"]) ? wui["pinned_items"] : [];
  const pinned_items: OnboardingProposedPinnedItem[] = rawPins.flatMap(
    (entry): OnboardingProposedPinnedItem[] => {
      if (!entry || typeof entry !== "object") return [];
      const pin = entry as Record<string, unknown>;
      const kind = pin["kind"];
      const label = nonEmptyString(pin["label"]);
      if ((kind !== "doc" && kind !== "folder" && kind !== "site") || !label) return [];
      if (kind === "folder") {
        const pinPath = nonEmptyString(pin["path"]);
        if (!pinPath) return [];
        const pinEnvId = nonEmptyString(pin["env_id"]);
        if (hasManifestContext && pinEnvId) {
          const envInfo = manifestInfoByEnv.get(pinEnvId);
          const key = onboardingProjectCanonicalKey(pinEnvId, pinPath, {
            homeDir: envInfo?.homeDir,
            environmentKind: envInfo?.environmentKind,
          });
          if (!key || !scannedProjectKeys.has(key)) return [];
        }
      }
      return [
        {
          kind: kind as "doc" | "folder" | "site",
          label,
          ...(typeof pin["subtitle"] === "string" ? { subtitle: pin["subtitle"] } : {}),
          ...(typeof pin["bot_temp_id"] === "string" ? { bot_temp_id: pin["bot_temp_id"] } : {}),
          ...(typeof pin["doc_key"] === "string" ? { doc_key: pin["doc_key"] } : {}),
          ...(typeof pin["path"] === "string" ? { path: pin["path"].trim() } : {}),
          ...(typeof pin["env_id"] === "string" ? { env_id: pin["env_id"] } : {}),
        },
      ];
    },
  );

  const rawWidgets = Array.isArray(wui["starter_widgets"]) ? wui["starter_widgets"] : [];
  const starter_widgets: OnboardingProposedStarterWidget[] = rawWidgets.flatMap(
    (entry): OnboardingProposedStarterWidget[] => {
      if (!entry || typeof entry !== "object") return [];
      const w = entry as Record<string, unknown>;
      const kind: "builtin" | "ai_mini_widget" =
        w["kind"] === "ai_mini_widget" ? "ai_mini_widget" : "builtin";
      const label = nonEmptyString(w["label"]);
      const blockType = w["block_type"];
      if (
        !label ||
        (blockType !== "threads" &&
          blockType !== "apps" &&
          blockType !== "needs-you" &&
          blockType !== "bot-doc")
      ) {
        return [];
      }
      const size: "s" | "m" | "l" = w["size"] === "s" || w["size"] === "l" ? w["size"] : "m";
      const htmlDocRaw =
        w["html_doc"] && typeof w["html_doc"] === "object"
          ? (w["html_doc"] as Record<string, unknown>)
          : null;
      const html_doc =
        htmlDocRaw &&
        nonEmptyString(htmlDocRaw["key"]) &&
        nonEmptyString(htmlDocRaw["title"]) &&
        typeof htmlDocRaw["html"] === "string"
          ? {
              key: String(htmlDocRaw["key"]).trim(),
              title: String(htmlDocRaw["title"]).trim(),
              html: htmlDocRaw["html"],
            }
          : undefined;
      return [
        {
          kind,
          label,
          size,
          block_type: blockType as "threads" | "apps" | "needs-you" | "bot-doc",
          ...(html_doc ? { html_doc } : {}),
        },
      ];
    },
  );

  const rawMissing = Array.isArray(p["missing_ai_suggestions"]) ? p["missing_ai_suggestions"] : [];
  const missing_ai_suggestions: OnboardingMissingAiSuggestion[] = rawMissing.flatMap(
    (entry): OnboardingMissingAiSuggestion[] => {
      if (!entry || typeof entry !== "object") return [];
      const item = entry as Record<string, unknown>;
      const provider = item["provider"];
      if (provider !== "claude" && provider !== "codex" && provider !== "antigravity") return [];
      return [
        {
          provider: provider as OnboardingCliProvider,
          sessions_30d: num(item["sessions_30d"], 0),
          reason: typeof item["reason"] === "string" ? item["reason"] : "",
        },
      ];
    },
  );

  const hb = htmlBlockRaw as Record<string, unknown>;
  const preset =
    wui["preset"] === "founder" ||
    wui["preset"] === "developer" ||
    wui["preset"] === "minimal"
      ? wui["preset"]
      : "default";
  const genRaw =
    p["generated_by"] && typeof p["generated_by"] === "object"
      ? (p["generated_by"] as Record<string, unknown>)
      : {};

  return {
    schema_version: 1,
    run_id: runId,
    generated_by: {
      provider: typeof genRaw["provider"] === "string" ? genRaw["provider"] : "uno",
      model: typeof genRaw["model"] === "string" ? genRaw["model"] : "uno/smart",
    },
    missing_ai_suggestions,
    projects,
    bots,
    workspace_ui: {
      preset,
      pinned_items,
      starter_widgets,
    },
    first_dialog: {
      main_bot_temp_id: mainBot.temp_id,
      starter_doc: {
        key: nonEmptyString(sd["key"]) ?? "starter-dashboard",
        title: String(sd["title"]).trim(),
        kind: sd["kind"] === "html" ? "html" : "markdown",
        content: String(sd["content"]),
      },
      welcome_message: {
        text: typeof wm["text"] === "string" ? wm["text"] : "",
        html_block: {
          id: nonEmptyString(hb["id"]) ?? `welcome-${runId}`,
          title: typeof hb["title"] === "string" ? hb["title"] : "Workspace overview",
          html: typeof hb["html"] === "string" ? hb["html"] : "",
          height: num(hb["height"], 220),
        },
      },
    },
  };
}

export interface SynthesizeOnboardingResult {
  readonly proposal: OnboardingProposalV1;
  readonly source: "live" | "fallback";
}

/** A JSON answer in the shape of the stream's last event (the proposal may come bare). */
function answerEvent(raw: unknown): OnboardingSynthesizeSseEvent {
  if (!raw || typeof raw !== "object") return {};
  const body = raw as Record<string, unknown>;
  return "proposal" in body
    ? { ...(body as OnboardingSynthesizeSseEvent), done: true }
    : { done: true, proposal: raw as OnboardingProposalV1 };
}

/**
 * The proposal in this event when a model designed it. The service's stock
 * team (no model answered) is not one: it is the same for everybody, while the
 * team built here follows the projects setup found.
 */
function designedProposal(
  ev: OnboardingSynthesizeSseEvent,
  context: SanitizeOnboardingProposalContext,
): OnboardingProposalV1 | null {
  if (!ev.done || ev.fallback_used === true) return null;
  const proposal = sanitizeOnboardingProposal(ev.proposal, context);
  return proposal?.generated_by.provider === "uno_fallback" ? null : proposal;
}

/**
 * Calls `POST /api/v1/work/onboarding/synthesize` (SSE or JSON) via the active
 * account transport. Falls back cleanly to `buildFallbackOnboardingProposal`
 * when the backend endpoint isn't deployed yet or fails, so onboarding is
 * always resilient.
 */
export async function synthesizeOnboardingProposal(
  request: OnboardingSynthesizeRequestV1,
  options: {
    readonly onProgress?: (event: OnboardingSynthesizeSseEvent) => void;
    readonly signal?: AbortSignal | undefined;
    readonly fetchImpl?: typeof fetch | undefined;
  } = {},
): Promise<SynthesizeOnboardingResult> {
  const { existing_bots: existingBots, ...wireRequest } = request;
  // The service never learns which bots the person has (their names stay in the
  // app), so its team would come with a second main bot and second bots for
  // projects that have one. The team built here knows them and adds only what
  // is missing.
  const transport = (existingBots?.length ?? 0) > 0 ? null : accountTransport();
  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  const sanitizeContext: SanitizeOnboardingProposalContext = {
    manifests: request.manifests,
    connectedEnvironments: request.connected_environments,
  };

  if (transport === "work-proxy" && typeof fetchFn === "function") {
    try {
      const response = await fetchFn("/_account/api/v1/work/onboarding/synthesize", {
        method: "POST",
        credentials: "same-origin",
        headers: {
          "X-Uno-Account": "1",
          "Content-Type": "application/json",
          Accept: "text/event-stream, application/json",
        },
        body: JSON.stringify(wireRequest),
        ...(options.signal ? { signal: options.signal } : {}),
      });

      if (response.ok) {
        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
        if (contentType.includes("text/event-stream") && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let proposal: OnboardingProposalV1 | null = null;
          const take = (events: readonly OnboardingSynthesizeSseEvent[]) => {
            for (const ev of events) {
              options.onProgress?.(ev);
              proposal = designedProposal(ev, sanitizeContext) ?? proposal;
            }
          };

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parsed = parseSseEvents(buffer);
            buffer = parsed.rest;
            take(parsed.events);
          }
          if (buffer.trim()) take(parseSseEvents(`${buffer}\n\n`).events);
          if (proposal) return { proposal, source: "live" };
        } else {
          const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
          const sanitized = designedProposal(answerEvent(raw), sanitizeContext);
          if (sanitized) {
            options.onProgress?.({ stage: "ready", pct: 100, done: true, proposal: sanitized });
            return { proposal: sanitized, source: "live" };
          }
        }
      }
    } catch {
      // Fall through to deterministic fallback below.
    }
  } else if (transport === "desktop") {
    try {
      // The desktop bridge hands a streamed answer over whole, as text.
      const raw = await accountRequest(
        "POST",
        "/api/v1/work/onboarding/synthesize",
        wireRequest,
      );
      const events =
        typeof raw === "string" ? parseSseEvents(`${raw}\n\n`).events : [answerEvent(raw)];
      const sanitized = events.reduce<OnboardingProposalV1 | null>(
        (found, ev) => designedProposal(ev, sanitizeContext) ?? found,
        null,
      );
      if (sanitized) {
        options.onProgress?.({ stage: "ready", pct: 100, done: true, proposal: sanitized });
        return { proposal: sanitized, source: "live" };
      }
    } catch {
      // Fall through to deterministic fallback below.
    }
  }

  options.onProgress?.({
    stage: "bots",
    message: "Building your bots and workspace…",
    pct: 75,
  });
  const fallback = buildFallbackOnboardingProposal(request);
  options.onProgress?.({
    stage: "ready",
    message: "Ready to review",
    pct: 100,
    done: true,
    proposal: fallback,
  });
  return { proposal: fallback, source: "fallback" };
}
