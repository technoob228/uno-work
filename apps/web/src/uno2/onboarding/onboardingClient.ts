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
  type OnboardingEnvironmentKind,
  type OnboardingProposalV1,
  type OnboardingScanConsent,
  type OnboardingScanManifestV1,
  type OnboardingScanRequestV1,
  type OnboardingSynthesizeRequestV1,
  type OnboardingSynthesizeSseEvent,
  type RegisterSshComputerInput,
  type RegisterSshComputerResponse,
  type SshPublicKeyResponse,
} from "./onboardingContract";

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

export function isValidScanManifest(raw: unknown): raw is OnboardingScanManifestV1 {
  if (!raw || typeof raw !== "object") return false;
  const m = raw as Record<string, unknown>;
  return (
    m["schema_version"] === 1 &&
    typeof m["environment_id"] === "string" &&
    Array.isArray(m["provider_usage"]) &&
    Array.isArray(m["projects"]) &&
    Boolean(m["scan_audit"] && typeof m["scan_audit"] === "object")
  );
}

// Environments whose daemon does not expose `/api/manager/onboarding/scan`
// (older cloud boxes returning HTTP 404/405/501) are remembered for the
// session so re-running onboarding does not spam repeated 404 requests.
const unsupportedScanEnvironments = new Set<string>();

/** Per-computer client timeout (just above the server's 25 s scan budget). */
export const DEFAULT_SCAN_ENVIRONMENT_TIMEOUT_MS = 30_000;

export type ScanEnvironmentOutcomeStatus = "ok" | "unsupported" | "timeout" | "error";

export interface ScanEnvironmentOutcome {
  readonly target: ScanEnvironmentTarget;
  readonly status: ScanEnvironmentOutcomeStatus;
  readonly manifest?: OnboardingScanManifestV1;
}

export function resetUnsupportedScanEnvironmentsForTests(): void {
  unsupportedScanEnvironments.clear();
}

const SCAN_TIMEOUT_SENTINEL = Symbol("scan-timeout");

export async function scanEnvironmentOutcomeForOnboarding(
  target: ScanEnvironmentTarget,
  consent: OnboardingScanConsent,
  deps: {
    readonly fetchEnvJson?: typeof environmentFetchJson;
    readonly timeoutMs?: number;
  } = {},
): Promise<ScanEnvironmentOutcome> {
  if (unsupportedScanEnvironments.has(target.environmentId)) {
    return { target, status: "unsupported" };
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
    if (isValidScanManifest(raw)) return { target, status: "ok", manifest: raw };
    if (raw && typeof raw === "object" && "manifest" in raw) {
      const inner = (raw as { manifest?: unknown }).manifest;
      if (isValidScanManifest(inner)) return { target, status: "ok", manifest: inner };
    }
    return { target, status: "error" };
  } catch (error) {
    if (
      isEnvironmentHttpError(error) &&
      (error.status === 404 || error.status === 405 || error.status === 501)
    ) {
      unsupportedScanEnvironments.add(target.environmentId);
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
  } = {},
): Promise<{
  readonly manifests: readonly OnboardingScanManifestV1[];
  readonly skippedCount: number;
  readonly outcomes: readonly ScanEnvironmentOutcome[];
}> {
  if (!consent.read_cli_history && !consent.scan_projects) {
    return { manifests: [], skippedCount: targets.length, outcomes: [] };
  }
  const manifests: OnboardingScanManifestV1[] = [];
  let skippedCount = 0;

  const outcomes = await Promise.all(
    targets.map(async (target) => {
      const outcome = await scanEnvironmentOutcomeForOnboarding(target, consent, {
        ...(options.fetchEnvJson ? { fetchEnvJson: options.fetchEnvJson } : {}),
        ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      });
      if (outcome.manifest) {
        manifests.push(outcome.manifest);
        options.onManifest?.(outcome.manifest);
      } else {
        skippedCount += 1;
      }
      return outcome;
    }),
  );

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

function isValidProposal(raw: unknown): raw is OnboardingProposalV1 {
  if (!raw || typeof raw !== "object") return false;
  const p = raw as Record<string, unknown>;
  return (
    p["schema_version"] === 1 &&
    typeof p["run_id"] === "string" &&
    Array.isArray(p["bots"]) &&
    p["bots"].length > 0 &&
    Boolean(p["first_dialog"] && typeof p["first_dialog"] === "object")
  );
}

export interface SynthesizeOnboardingResult {
  readonly proposal: OnboardingProposalV1;
  readonly source: "live" | "fallback";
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
  const transport = accountTransport();
  const fetchFn = options.fetchImpl ?? globalThis.fetch;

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
        body: JSON.stringify(request),
        ...(options.signal ? { signal: options.signal } : {}),
      });

      if (response.ok) {
        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
        if (contentType.includes("text/event-stream") && response.body) {
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          let proposal: OnboardingProposalV1 | null = null;
          let fallbackProposal: OnboardingProposalV1 | null = null;

          while (true) {
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });
            const parsed = parseSseEvents(buffer);
            buffer = parsed.rest;
            for (const ev of parsed.events) {
              options.onProgress?.(ev);
              if (ev.done && isValidProposal(ev.proposal)) {
                proposal = ev.proposal;
              }
              if (isValidProposal(ev.fallback_proposal)) {
                fallbackProposal = ev.fallback_proposal;
              }
            }
          }
          if (buffer.trim()) {
            const tail = parseSseEvents(`${buffer}\n\n`);
            for (const ev of tail.events) {
              options.onProgress?.(ev);
              if (ev.done && isValidProposal(ev.proposal)) proposal = ev.proposal;
              if (isValidProposal(ev.fallback_proposal)) fallbackProposal = ev.fallback_proposal;
            }
          }
          if (proposal) return { proposal, source: "live" };
          if (fallbackProposal) return { proposal: fallbackProposal, source: "fallback" };
        } else {
          const raw = (await response.json().catch(() => null)) as Record<string, unknown> | null;
          const candidate = raw && "proposal" in raw ? raw["proposal"] : raw;
          if (isValidProposal(candidate)) {
            options.onProgress?.({ stage: "ready", pct: 100, done: true, proposal: candidate });
            return { proposal: candidate, source: "live" };
          }
        }
      }
    } catch {
      // Fall through to deterministic fallback below.
    }
  } else if (transport === "desktop") {
    try {
      const raw = (await accountRequest(
        "POST",
        "/api/v1/work/onboarding/synthesize",
        request,
      )) as Record<string, unknown> | null;
      const candidate = raw && "proposal" in raw ? raw["proposal"] : raw;
      if (isValidProposal(candidate)) {
        options.onProgress?.({ stage: "ready", pct: 100, done: true, proposal: candidate });
        return { proposal: candidate, source: "live" };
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
