/**
 * Cross-computer handover inventory collector & handover-plan client (Uno Work 2.0).
 *
 * - Parallel fan-out to `POST /api/manager/onboarding/inventory` across all
 *   connected/authorized environments with a hard 20 s per-computer timeout.
 * - Offline / sleeping / timed-out / 404 / 5xx computers never abort collection
 *   and are never swallowed into `null`: every unreachable computer is recorded
 *   in `offline_computers[]` with a structured `reason`.
 * - Deduplicates the same project across multiple computers via normalized
 *   `git_remote` and generates valid console `canonical_id` slugs.
 * - Calls `POST /api/v1/work/onboarding/handover-plan` (SSE + JSON, 120 s timeout)
 *   and deterministically enforces all safety invariants on the returned plan.
 *
 * @module uno2/onboarding/handoverInventoryClient
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { accountRequest, accountTransport } from "../../account/unoAccount";
import {
  EnvironmentHttpError,
  EnvironmentUnavailableError,
  isEnvironmentHttpError,
  isEnvironmentUnavailableError,
  isPrimaryEnvironmentId,
  resolveEnvironmentHttpTarget,
  type EnvironmentHttpTarget,
} from "../../environments/http/target";
import { getPrimaryKnownEnvironment, resolvePrimaryEnvironmentHttpUrl } from "../../environments/primary";
import { listSavedEnvironmentRecords } from "../../environments/runtime/catalog";
import type {
  HandoverBotProposal,
  HandoverCollectionProgress,
  HandoverCollectionTarget,
  HandoverDeal,
  HandoverExistingBotRef,
  HandoverInventoryComputer,
  HandoverInventoryRequest,
  HandoverInventoryResponse,
  HandoverOfflineComputer,
  HandoverOfflineReason,
  HandoverPlan,
  HandoverPlanErrorEvent,
  HandoverPlanProgressEvent,
  HandoverPlanProject,
  HandoverPlanRequest,
  HandoverProjectLocation,
} from "./handoverTypes";

export const DEFAULT_PER_COMPUTER_TIMEOUT_MS = 20_000;
export const DEFAULT_HANDOVER_PLAN_TIMEOUT_MS = 120_000;
export const DEFAULT_HANDOVER_IDLE_DAYS = 14;
export const DEFAULT_HANDOVER_MAX_DEEP_CHATS = 150;
export const CONSOLE_PROJECT_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;

const INVENTORY_PATHNAME = "/api/manager/onboarding/inventory";
const HANDOVER_PLAN_API_PATH = "/api/v1/work/onboarding/handover-plan";
const HANDOVER_PLAN_PROXY_PATH = `/_account${HANDOVER_PLAN_API_PATH}`;

// ── Errors ───────────────────────────────────────────────────────────────────

class HandoverTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TimeoutError";
  }
}

export class HandoverPlanError extends Error {
  readonly status?: number | undefined;
  readonly code?: string | undefined;

  constructor(
    message: string,
    options?: {
      readonly status?: number | undefined;
      readonly code?: string | undefined;
      readonly cause?: unknown;
    },
  ) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "HandoverPlanError";
    this.status = options?.status;
    this.code = options?.code;
  }
}

// ── Authorized Environment Fetch with AbortSignal ────────────────────────────

export interface HandoverEnvFetchRequest {
  readonly environmentId: EnvironmentId;
  readonly pathname: string;
  readonly method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  readonly body?: unknown;
  readonly signal?: AbortSignal | undefined;
}

export type HandoverEnvFetchJson = <T>(request: HandoverEnvFetchRequest) => Promise<T>;

function isTimeoutError(error: unknown): boolean {
  if (!error) return false;
  if (error instanceof HandoverTimeoutError) return true;
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "TimeoutError";
  }
  if (error instanceof Error) {
    if (error.name === "TimeoutError") return true;
    if ("cause" in error && isTimeoutError(error.cause)) return true;
  }
  return false;
}

function isAbortError(error: unknown): boolean {
  if (!error) return false;
  if (typeof DOMException !== "undefined" && error instanceof DOMException) {
    return error.name === "AbortError";
  }
  if (error instanceof Error) {
    if (error.name === "AbortError") return true;
    if ("cause" in error && isAbortError(error.cause)) return true;
  }
  return false;
}

function createTimeoutSignal(timeoutMs: number): AbortSignal {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    return AbortSignal.timeout(timeoutMs);
  }
  const controller = new AbortController();
  setTimeout(() => {
    controller.abort(new HandoverTimeoutError(`Timed out after ${timeoutMs}ms.`));
  }, timeoutMs);
  return controller.signal;
}

function combineSignals(
  timeoutSignal: AbortSignal,
  parentSignal?: AbortSignal,
): { readonly signal: AbortSignal; readonly cleanup: () => void } {
  if (!parentSignal) {
    return { signal: timeoutSignal, cleanup: () => {} };
  }
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.any === "function") {
    return { signal: AbortSignal.any([parentSignal, timeoutSignal]), cleanup: () => {} };
  }
  const controller = new AbortController();
  const forward = (src: AbortSignal) => {
    if (!controller.signal.aborted) {
      controller.abort(src.reason);
    }
  };
  if (parentSignal.aborted) {
    forward(parentSignal);
    return { signal: controller.signal, cleanup: () => {} };
  }
  if (timeoutSignal.aborted) {
    forward(timeoutSignal);
    return { signal: controller.signal, cleanup: () => {} };
  }
  const onParent = () => forward(parentSignal);
  const onTimeout = () => forward(timeoutSignal);
  parentSignal.addEventListener("abort", onParent, { once: true });
  timeoutSignal.addEventListener("abort", onTimeout, { once: true });
  return {
    signal: controller.signal,
    cleanup: () => {
      parentSignal.removeEventListener("abort", onParent);
      timeoutSignal.removeEventListener("abort", onTimeout);
    },
  };
}

async function raceWithTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new HandoverTimeoutError(`${label} timed out after ${timeoutMs}ms.`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function readHttpErrorText(response: Response): Promise<string> {
  const text = await response.text().catch(() => "");
  if (!text) return `Request failed with status ${response.status}.`;
  try {
    const parsed = JSON.parse(text) as { readonly error?: unknown; readonly message?: unknown };
    if (typeof parsed.error === "string" && parsed.error.trim().length > 0) {
      return parsed.error.trim();
    }
    if (typeof parsed.message === "string" && parsed.message.trim().length > 0) {
      return parsed.message.trim();
    }
  } catch {
    // Non-JSON response body.
  }
  if (
    (response.headers.get("content-type") ?? "").toLowerCase().includes("text/html") ||
    /^\s*<(?:!doctype|html|head|body)\b/i.test(text)
  ) {
    return `Request failed with status ${response.status}.`;
  }
  return text.slice(0, 300);
}

async function sendAuthorizedEnvRequest(
  target: EnvironmentHttpTarget,
  request: HandoverEnvFetchRequest,
): Promise<Response> {
  const method = request.method ?? "GET";
  const headers: Record<string, string> = {};
  if (request.body !== undefined) {
    headers["content-type"] = "application/json";
  }
  const init: RequestInit = {
    method,
    headers,
    ...(request.body !== undefined ? { body: JSON.stringify(request.body) } : {}),
    ...(request.signal ? { signal: request.signal } : {}),
  };

  const requestUrl =
    target.kind === "primary"
      ? resolvePrimaryEnvironmentHttpUrl(request.pathname)
      : (() => {
          const url = new URL(target.httpBaseUrl);
          url.pathname = request.pathname;
          url.search = "";
          url.hash = "";
          return url.toString();
        })();

  const finalInit: RequestInit =
    target.kind === "primary"
      ? { ...init, credentials: "include" }
      : {
          ...init,
          credentials: "omit",
          headers: { ...headers, authorization: `Bearer ${target.bearerToken}` },
        };

  try {
    return await fetch(requestUrl, finalInit);
  } catch (error) {
    if (isTimeoutError(error) || isAbortError(error)) {
      throw error;
    }
    throw new EnvironmentUnavailableError(
      request.environmentId,
      `Could not reach ${request.pathname} on environment ${request.environmentId}.`,
      { cause: error },
    );
  }
}

/**
 * Default environment-targeted JSON fetcher supporting `AbortSignal` while
 * reusing the app's exact `resolveEnvironmentHttpTarget` authentication rules.
 */
export async function defaultHandoverEnvFetchJson<T>(
  request: HandoverEnvFetchRequest,
): Promise<T> {
  const target = await resolveEnvironmentHttpTarget(request.environmentId);
  const response = await sendAuthorizedEnvRequest(target, request);
  if (!response.ok) {
    throw new EnvironmentHttpError(
      response.status,
      await readHttpErrorText(response),
      request.environmentId,
    );
  }
  return (await response.json()) as T;
}

// ── Target Discovery ─────────────────────────────────────────────────────────

function isDesktopAppRuntime(): boolean {
  return typeof window !== "undefined" && Boolean(window.desktopBridge);
}

/**
 * Discovers currently known environments from the primary environment descriptor
 * and saved remote environment registry.
 */
export function discoverHandoverTargets(): readonly HandoverCollectionTarget[] {
  const targets: HandoverCollectionTarget[] = [];
  const seen = new Set<string>();

  const primary = getPrimaryKnownEnvironment();
  if (primary?.environmentId) {
    seen.add(primary.environmentId);
    targets.push({
      environmentId: primary.environmentId,
      name: primary.label || "Uno Work",
      isLocalMachine: isDesktopAppRuntime(),
      status: "online",
    });
  }

  for (const record of listSavedEnvironmentRecords()) {
    if (seen.has(record.environmentId)) continue;
    seen.add(record.environmentId);
    targets.push({
      environmentId: record.environmentId,
      ...(record.unoBoxId !== undefined
        ? { boxId: record.unoBoxId, computerId: `computer:${record.unoBoxId}` }
        : {}),
      name: record.label,
      isLocalMachine: false,
      status: "online",
    });
  }

  return targets;
}

// ── Git Remote Normalization & Project Deduplication ─────────────────────────

const CYRILLIC_TO_LATIN: Readonly<Record<string, string>> = {
  а: "a",
  б: "b",
  в: "v",
  г: "g",
  д: "d",
  е: "e",
  ё: "e",
  ж: "zh",
  з: "z",
  и: "i",
  й: "y",
  к: "k",
  л: "l",
  м: "m",
  н: "n",
  о: "o",
  п: "p",
  р: "r",
  с: "s",
  т: "t",
  у: "u",
  ф: "f",
  х: "h",
  ц: "ts",
  ч: "ch",
  ш: "sh",
  щ: "sch",
  ъ: "",
  ы: "y",
  ь: "",
  э: "e",
  ю: "yu",
  я: "ya",
};

/**
 * Normalizes git remote URLs across SSH, HTTPS, HTTP, SCP and bare formats into
 * a canonical lowercase `host/org/repo` key (credentials and `.git` stripped).
 *
 * Examples:
 * - `git@github.com:org/repo.git` → `github.com/org/repo`
 * - `https://github.com/org/repo.git` → `github.com/org/repo`
 * - `ssh://git@github.com/org/repo` → `github.com/org/repo`
 */
export function normalizeGitRemote(remote: string | null | undefined): string | undefined {
  if (typeof remote !== "string") return undefined;
  let value = remote.trim();
  if (!value) return undefined;

  value = value.replace(/[?#].*$/, "");

  const hasScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(value);
  const scpMatch = !hasScheme ? /^(?:[^/@:\s]+@)?([a-zA-Z0-9.-]+):([^/].*)$/.exec(value) : null;

  if (scpMatch) {
    const host = scpMatch[1]!.toLowerCase();
    const pathPart = scpMatch[2]!;
    value = `${host}/${pathPart}`;
  } else if (hasScheme) {
    try {
      const parsed = new URL(value);
      const host = parsed.hostname.toLowerCase();
      const port =
        parsed.port && parsed.port !== "22" && parsed.port !== "80" && parsed.port !== "443"
          ? `:${parsed.port}`
          : "";
      const pathname = parsed.pathname.replace(/^\/+/, "");
      value = pathname ? `${host}${port}/${pathname}` : `${host}${port}`;
    } catch {
      value = value.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, "").replace(/^[^/@]+@/, "");
    }
  } else {
    value = value.replace(/^[^/@]+@/, "");
  }

  value = value
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "")
    .replace(/\.git$/i, "")
    .replace(/\/+$/g, "")
    .toLowerCase();

  return value.length > 0 ? value : undefined;
}

/**
 * Converts an arbitrary project name into a valid console project canonical ID
 * matching `^[a-z0-9][a-z0-9._-]{0,63}$`.
 */
export function toCanonicalProjectId(raw: string, fallback = "project"): string {
  const lowered = raw.trim().toLowerCase();
  let transliterated = "";
  for (const ch of lowered) {
    transliterated += CYRILLIC_TO_LATIN[ch] ?? ch;
  }

  let slug = transliterated
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .replace(/[-._]+$/, "");

  if (slug.length > 64) {
    slug = slug.slice(0, 64).replace(/[-._]+$/, "");
  }

  if (CONSOLE_PROJECT_ID_RE.test(slug)) {
    return slug;
  }

  const safeFallback = fallback
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64);

  return CONSOLE_PROJECT_ID_RE.test(safeFallback) ? safeFallback : "project";
}

function pickUniqueCanonicalId(
  preferred: string,
  used: Set<string>,
  gitRemote?: string,
): string {
  const base = toCanonicalProjectId(preferred);
  if (!used.has(base)) {
    used.add(base);
    return base;
  }

  // If the repo belongs to an org (e.g. `github.com/org/app`), try `org-app`.
  if (gitRemote) {
    const segments = gitRemote.split("/").filter(Boolean);
    if (segments.length >= 2) {
      const orgRepo = toCanonicalProjectId(`${segments.at(-2)}-${segments.at(-1)}`);
      if (!used.has(orgRepo)) {
        used.add(orgRepo);
        return orgRepo;
      }
    }
  }

  for (let suffix = 2; suffix < 1000; suffix += 1) {
    const tail = `-${suffix}`;
    const trimmedBase = base.slice(0, Math.max(1, 64 - tail.length)).replace(/[-._]+$/, "");
    const candidate = `${trimmedBase || "project"}${tail}`;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }

  const fallback = `project-${used.size + 1}`;
  used.add(fallback);
  return fallback;
}

function normalizePathForKey(path: string): string {
  return path.trim().replace(/\/+$/, "");
}

function basenameOfPath(path: string): string {
  const cleaned = normalizePathForKey(path);
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? "";
}

function repoNameFromNormalizedRemote(remote: string): string {
  const parts = remote.split("/").filter(Boolean);
  return parts.at(-1) ?? "";
}

interface MutableMergedProject {
  name: string;
  gitRemote?: string | undefined;
  locations: HandoverProjectLocation[];
  locationKeys: Set<string>;
  autoSyncEligible: boolean;
}

/**
 * Deduplicates projects discovered across multiple computers into unified
 * `HandoverPlanProject` records with merged `locations[]`.
 *
 * Projects sharing the same normalized `git_remote` are merged into one entry
 * even when their URL formats differ (`git@github.com:org/app.git` ≡
 * `https://github.com/org/app`). Projects without a `git_remote` are merged by
 * their canonical name.
 */
export function mergeProjectsAcrossInventories(
  inventories: readonly HandoverInventoryResponse[],
): HandoverPlanProject[] {
  const mergedByKey = new Map<string, MutableMergedProject>();

  const addEntry = (input: {
    readonly computer: HandoverInventoryComputer;
    readonly name: string;
    readonly path: string;
    readonly gitRemote?: string | undefined;
    readonly isUnoProject: boolean;
  }) => {
    const normalizedRemote = normalizeGitRemote(input.gitRemote);
    const cleanPath = input.path.trim();
    const resolvedName =
      input.name.trim() ||
      (normalizedRemote ? repoNameFromNormalizedRemote(normalizedRemote) : "") ||
      basenameOfPath(cleanPath);

    if (!resolvedName && !normalizedRemote) return;

    const mergeKey = normalizedRemote
      ? `remote:${normalizedRemote}`
      : `name:${toCanonicalProjectId(resolvedName)}`;

    let bucket = mergedByKey.get(mergeKey);
    if (!bucket) {
      bucket = {
        name: resolvedName || normalizedRemote || "project",
        ...(normalizedRemote ? { gitRemote: normalizedRemote } : {}),
        locations: [],
        locationKeys: new Set<string>(),
        autoSyncEligible: input.isUnoProject || Boolean(normalizedRemote),
      };
      mergedByKey.set(mergeKey, bucket);
    } else {
      if (!bucket.name && resolvedName) bucket.name = resolvedName;
      if (input.isUnoProject || Boolean(normalizedRemote)) {
        bucket.autoSyncEligible = true;
      }
    }

    if (cleanPath) {
      const computerKey =
        input.computer.environment_id ?? input.computer.computer_id ?? input.computer.name;
      const locKey = `${computerKey}::${normalizePathForKey(cleanPath)}`;
      if (!bucket.locationKeys.has(locKey)) {
        bucket.locationKeys.add(locKey);
        bucket.locations.push({
          ...(input.computer.computer_id ? { computer_id: input.computer.computer_id } : {}),
          ...(input.computer.environment_id
            ? { environment_id: input.computer.environment_id }
            : {}),
          computer_name: input.computer.name,
          path: cleanPath,
        });
      }
    }
  };

  for (const inventory of inventories) {
    const seenPathsOnComputer = new Set<string>();

    for (const project of inventory.projects) {
      if (project.path.trim()) {
        seenPathsOnComputer.add(normalizePathForKey(project.path));
      }
      addEntry({
        computer: inventory.computer,
        name: project.name,
        path: project.path,
        gitRemote: project.git_remote,
        isUnoProject: project.is_uno_project,
      });
    }

    // Also include projects referenced only by active threads when missing from `projects[]`.
    for (const thread of inventory.threads) {
      const root = thread.workspace_root?.trim() ?? "";
      const normRoot = root ? normalizePathForKey(root) : "";
      if (normRoot && seenPathsOnComputer.has(normRoot)) continue;
      if (!root && !thread.git_remote && !thread.project_name) continue;
      if (normRoot) seenPathsOnComputer.add(normRoot);
      addEntry({
        computer: inventory.computer,
        name: thread.project_name ?? basenameOfPath(root),
        path: root,
        gitRemote: thread.git_remote,
        isUnoProject: Boolean(thread.project_id),
      });
    }
  }

  const usedIds = new Set<string>();
  const result: HandoverPlanProject[] = [];

  for (const bucket of mergedByKey.values()) {
    const preferred =
      bucket.name || (bucket.gitRemote ? repoNameFromNormalizedRemote(bucket.gitRemote) : "project");
    const canonicalId = pickUniqueCanonicalId(preferred, usedIds, bucket.gitRemote);
    result.push({
      canonical_id: canonicalId,
      name: bucket.name,
      ...(bucket.gitRemote ? { git_remote: bucket.gitRemote } : {}),
      locations: bucket.locations,
      auto_sync_eligible: bucket.autoSyncEligible,
    });
  }

  return result;
}

// ── Cross-Computer Fan-Out Collector ─────────────────────────────────────────

export interface CollectHandoverInventoriesOptions {
  /** Targets to query. When omitted, auto-discovers primary + saved environments. */
  readonly targets?: readonly HandoverCollectionTarget[] | undefined;
  /** Include Uno Work threads. Default: `true`. */
  readonly includeUnoChats?: boolean | undefined;
  /**
   * Include local CLI history (Claude Code / Codex / Antigravity / Gemini).
   * Default: `false`. Even when `true`, it is sent ONLY to local Mac / primary
   * local machine targets and forced to `false` on remote cloud computers.
   */
  readonly includeCliHistory?: boolean | undefined;
  /** Idle thread lookback window in days (1..30). Default: `14`. */
  readonly idleDays?: number | undefined;
  /** Deep excerpt cap per computer (1..300). Default: `150`. */
  readonly maxDeepChats?: number | undefined;
  /** Hard per-computer timeout in milliseconds. Default: `20_000` (20 s). */
  readonly perComputerTimeoutMs?: number | undefined;
  /** Optional cancellation signal for the whole collection run. */
  readonly signal?: AbortSignal | undefined;
  /** Live progress callback fired at start and as each computer completes. */
  readonly onProgress?: ((progress: HandoverCollectionProgress) => void) | undefined;
  /** Injectable environment JSON fetcher (defaults to authorized `defaultHandoverEnvFetchJson`). */
  readonly fetchEnvJson?:
    | HandoverEnvFetchJson
    | ((request: HandoverEnvFetchRequest) => Promise<unknown>)
    | undefined;
}

export interface CollectHandoverInventoriesResult {
  readonly inventories: readonly HandoverInventoryResponse[];
  readonly offline_computers: readonly HandoverOfflineComputer[];
  readonly merged_projects: readonly HandoverPlanProject[];
  readonly stats: {
    readonly totalComputers: number;
    readonly onlineComputers: number;
    readonly offlineComputers: number;
    readonly foundThreads: number;
    readonly foundProjects: number;
  };
}

function clampInt(value: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

export function isLocalTargetForCliHistory(target: HandoverCollectionTarget): boolean {
  if (target.isLocalMachine !== undefined) {
    return target.isLocalMachine === true;
  }
  if (!isDesktopAppRuntime()) return false;
  if (target.boxId !== undefined) return false;
  if (target.computerId?.startsWith("computer:")) return false;
  return Boolean(target.environmentId && isPrimaryEnvironmentId(target.environmentId));
}

export function isValidHandoverInventoryResponse(raw: unknown): raw is HandoverInventoryResponse {
  if (!raw || typeof raw !== "object") return false;
  const obj = raw as Record<string, unknown>;
  return (
    obj["schema_version"] === 1 &&
    Boolean(obj["computer"] && typeof obj["computer"] === "object") &&
    Array.isArray(obj["projects"]) &&
    Array.isArray(obj["threads"]) &&
    Boolean(obj["audit"] && typeof obj["audit"] === "object")
  );
}

function unwrapInventoryResponse(raw: unknown): HandoverInventoryResponse | null {
  if (isValidHandoverInventoryResponse(raw)) return raw;
  if (raw && typeof raw === "object" && "inventory" in raw) {
    const inner = (raw as { readonly inventory?: unknown }).inventory;
    if (isValidHandoverInventoryResponse(inner)) return inner;
  }
  return null;
}

function enrichInventoryComputer(
  inventory: HandoverInventoryResponse,
  target: HandoverCollectionTarget,
): HandoverInventoryResponse {
  const existing = inventory.computer;
  const environmentId = existing.environment_id ?? target.environmentId;
  const computerId =
    existing.computer_id ??
    target.computerId ??
    (target.boxId !== undefined ? `computer:${target.boxId}` : undefined);
  const boxId = existing.box_id ?? target.boxId;
  const name = existing.name?.trim() || target.name;
  const isLocalMac =
    existing.is_local_mac ?? (target.isLocalMachine === true ? true : undefined);

  return {
    ...inventory,
    computer: {
      ...existing,
      ...(environmentId !== undefined ? { environment_id: environmentId } : {}),
      ...(computerId !== undefined ? { computer_id: computerId } : {}),
      ...(boxId !== undefined ? { box_id: boxId } : {}),
      name,
      ...(isLocalMac !== undefined ? { is_local_mac: isLocalMac } : {}),
    },
  };
}

function extractStatusCode(error: unknown): number | null {
  if (isEnvironmentHttpError(error)) return error.status;
  if (error && typeof error === "object" && "status" in error) {
    const status = (error as { readonly status?: unknown }).status;
    if (typeof status === "number" && Number.isFinite(status)) return status;
  }
  return null;
}

export function classifyComputerInventoryError(
  error: unknown,
  options: { readonly timedOut: boolean },
): { readonly reason: HandoverOfflineReason; readonly detail?: string | undefined } {
  const detail = error instanceof Error ? error.message : String(error);

  if (options.timedOut || isTimeoutError(error)) {
    return { reason: "timeout", detail };
  }

  const status = extractStatusCode(error);
  if (status !== null) {
    if (status === 401 || status === 403) {
      return { reason: "unauthorized", detail };
    }
    if (status === 404 || status === 405 || status === 501) {
      return { reason: "unsupported_version", detail };
    }
    if (status === 408 || status === 504) {
      return { reason: "timeout", detail };
    }
    if (status === 502 || status === 503 || (status >= 520 && status <= 530)) {
      return { reason: "offline", detail };
    }
    return { reason: "error", detail };
  }

  if (isEnvironmentUnavailableError(error)) {
    if (isTimeoutError(error.cause)) {
      return { reason: "timeout", detail };
    }
    if (/reconnect|unauthorized|auth|token|session/i.test(error.message)) {
      return { reason: "unauthorized", detail };
    }
    return { reason: "offline", detail };
  }

  if (/timed?\s*out|timeout|etimedout/i.test(detail)) {
    return { reason: "timeout", detail };
  }
  if (/unauthoriz|forbidden|\b401\b|\b403\b/i.test(detail)) {
    return { reason: "unauthorized", detail };
  }
  if (
    /econnrefused|enotfound|ehostunreach|enetunreach|failed to fetch|fetch failed|network|offline|sleeping|unreachable/i.test(
      detail,
    )
  ) {
    return { reason: "offline", detail };
  }

  return { reason: "error", detail };
}

function buildOfflineEntry(
  target: HandoverCollectionTarget,
  reason: HandoverOfflineReason,
  detail?: string,
): HandoverOfflineComputer {
  const computerId =
    target.computerId ?? (target.boxId !== undefined ? `computer:${target.boxId}` : undefined);
  return {
    ...(target.environmentId !== undefined ? { environment_id: target.environmentId } : {}),
    ...(computerId !== undefined ? { computer_id: computerId } : {}),
    name: target.name,
    reason,
    ...(detail ? { detail } : {}),
  };
}

/**
 * Queries `POST /api/manager/onboarding/inventory` across all targets in parallel
 * with a hard 20 s per-computer timeout, deduplicating discovered projects and
 * capturing every unreachable computer in `offline_computers[]`.
 */
export async function collectHandoverInventories(
  opts: CollectHandoverInventoriesOptions = {},
): Promise<CollectHandoverInventoriesResult> {
  const targets = opts.targets ?? discoverHandoverTargets();
  const includeUnoChats = opts.includeUnoChats ?? true;
  const includeCliHistory = opts.includeCliHistory ?? false;
  const idleDays = clampInt(opts.idleDays, DEFAULT_HANDOVER_IDLE_DAYS, 1, 30);
  const maxDeepChats = clampInt(opts.maxDeepChats, DEFAULT_HANDOVER_MAX_DEEP_CHATS, 1, 300);
  const perComputerTimeoutMs =
    typeof opts.perComputerTimeoutMs === "number" &&
    Number.isFinite(opts.perComputerTimeoutMs) &&
    opts.perComputerTimeoutMs > 0
      ? opts.perComputerTimeoutMs
      : DEFAULT_PER_COMPUTER_TIMEOUT_MS;
  const fetchEnvJson = opts.fetchEnvJson ?? defaultHandoverEnvFetchJson;

  const totalComputers = targets.length;
  const inventories: HandoverInventoryResponse[] = [];
  const offlineComputers: HandoverOfflineComputer[] = [];
  let completedComputers = 0;
  let foundThreads = 0;

  const emitProgress = () => {
    opts.onProgress?.({
      phase: "collecting",
      completedComputers,
      totalComputers,
      foundThreads,
      foundProjects: mergeProjectsAcrossInventories(inventories).length,
      offlineCount: offlineComputers.length,
    });
  };

  emitProgress();

  await Promise.all(
    targets.map(async (target) => {
      if (
        !target.environmentId ||
        target.status === "offline" ||
        target.status === "sleeping"
      ) {
        offlineComputers.push(
          buildOfflineEntry(
            target,
            "offline",
            target.status === "sleeping" ? "Computer is sleeping." : "Computer is offline.",
          ),
        );
        completedComputers += 1;
        emitProgress();
        return;
      }

      const allowCliForTarget = includeCliHistory && isLocalTargetForCliHistory(target);
      const body: HandoverInventoryRequest = {
        include_uno_chats: includeUnoChats,
        include_cli_history: allowCliForTarget,
        read_cli_history: allowCliForTarget,
        idle_days: idleDays,
        max_deep_chats: maxDeepChats,
      };

      const timeoutSignal = createTimeoutSignal(perComputerTimeoutMs);
      const combined = combineSignals(timeoutSignal, opts.signal);

      try {
        const raw = await raceWithTimeout(
          fetchEnvJson({
            environmentId: target.environmentId,
            pathname: INVENTORY_PATHNAME,
            method: "POST",
            body,
            signal: combined.signal,
          }),
          perComputerTimeoutMs,
          target.name,
        );

        const parsed = unwrapInventoryResponse(raw);
        if (!parsed) {
          offlineComputers.push(
            buildOfflineEntry(target, "error", "Invalid inventory payload from daemon."),
          );
        } else {
          const enriched = enrichInventoryComputer(parsed, target);
          inventories.push(enriched);
          foundThreads += enriched.threads.length;
        }
      } catch (error) {
        const timedOut =
          timeoutSignal.aborted && !(opts.signal?.aborted ?? false);
        const classified = classifyComputerInventoryError(error, { timedOut });
        offlineComputers.push(buildOfflineEntry(target, classified.reason, classified.detail));
      } finally {
        combined.cleanup();
        completedComputers += 1;
        emitProgress();
      }
    }),
  );

  const mergedProjects = mergeProjectsAcrossInventories(inventories);

  return {
    inventories,
    offline_computers: offlineComputers,
    merged_projects: mergedProjects,
    stats: {
      totalComputers,
      onlineComputers: inventories.length,
      offlineComputers: offlineComputers.length,
      foundThreads,
      foundProjects: mergedProjects.length,
    },
  };
}

// ── Handover Plan SSE Parser, Client & Deterministic Sanitizer ───────────────

export type ParsedHandoverSseFrame =
  | { readonly event: "progress"; readonly data: HandoverPlanProgressEvent }
  | { readonly event: "result"; readonly data: HandoverPlan }
  | { readonly event: "error"; readonly data: HandoverPlanErrorEvent };

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function asFiniteNumber(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

function parseProgressPayload(raw: unknown): HandoverPlanProgressEvent | null {
  if (!isRecord(raw)) return null;
  const phaseRaw = raw["phase"];
  const phase: HandoverPlanProgressEvent["phase"] =
    phaseRaw === "collecting" || phaseRaw === "classifying" || phaseRaw === "synthesizing"
      ? phaseRaw
      : "classifying";
  return {
    phase,
    processed: asFiniteNumber(raw["processed"], 0),
    total: asFiniteNumber(raw["total"], 0),
    projects_count: asFiniteNumber(raw["projects_count"], 0),
    active_count: asFiniteNumber(raw["active_count"], 0),
    message: typeof raw["message"] === "string" ? raw["message"] : "",
  };
}

export function isValidHandoverPlanShape(raw: unknown): raw is HandoverPlan {
  if (!isRecord(raw)) return false;
  return (
    raw["schema_version"] === 1 &&
    typeof raw["generated_at"] === "string" &&
    isRecord(raw["summary"]) &&
    Array.isArray(raw["projects"]) &&
    Array.isArray(raw["deals"]) &&
    Array.isArray(raw["bots"])
  );
}

function unwrapPlanPayload(raw: unknown): HandoverPlan | null {
  if (isValidHandoverPlanShape(raw)) return raw;
  if (isRecord(raw) && "plan" in raw && isValidHandoverPlanShape(raw["plan"])) {
    return raw["plan"];
  }
  return null;
}

/**
 * Parses SSE chunks for `POST /api/v1/work/onboarding/handover-plan`, handling
 * named `event: progress | result | error` blocks as well as unnamed `data:`
 * frames across arbitrary stream chunk boundaries.
 */
export function parseHandoverPlanSseChunk(chunk: string): {
  readonly frames: readonly ParsedHandoverSseFrame[];
  readonly rest: string;
} {
  const normalized = chunk.replaceAll("\r\n", "\n");
  const blocks = normalized.split("\n\n");
  const rest = blocks.pop() ?? "";
  const frames: ParsedHandoverSseFrame[] = [];

  for (const block of blocks) {
    let eventName = "";
    const dataLines: string[] = [];

    for (const line of block.split("\n")) {
      if (!line || line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim().toLowerCase();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }

    if (dataLines.length === 0) continue;
    const payloadText = dataLines.join("\n").trim();
    if (!payloadText || payloadText === "[DONE]") continue;

    let parsed: unknown;
    try {
      parsed = JSON.parse(payloadText);
    } catch {
      continue;
    }

    if (eventName === "error" || (eventName === "" && isRecord(parsed) && typeof parsed["error"] === "string")) {
      const errObj = isRecord(parsed) ? parsed : {};
      frames.push({
        event: "error",
        data: {
          error:
            typeof errObj["error"] === "string" && errObj["error"].trim().length > 0
              ? errObj["error"].trim()
              : "Handover plan failed.",
          ...(typeof errObj["code"] === "string" ? { code: errObj["code"] } : {}),
        },
      });
      continue;
    }

    if (eventName === "result") {
      const plan = unwrapPlanPayload(parsed);
      if (plan) {
        frames.push({ event: "result", data: plan });
      }
      continue;
    }

    if (eventName === "progress") {
      const progress = parseProgressPayload(parsed);
      if (progress) {
        frames.push({ event: "progress", data: progress });
      }
      continue;
    }

    // Unnamed `data:` frame — infer from shape.
    const plan = unwrapPlanPayload(parsed);
    if (plan) {
      frames.push({ event: "result", data: plan });
      continue;
    }
    if (isRecord(parsed) && "phase" in parsed) {
      const progress = parseProgressPayload(parsed);
      if (progress) {
        frames.push({ event: "progress", data: progress });
      }
    }
  }

  return { frames, rest };
}

function normalizeOfflineReason(reason: unknown): HandoverOfflineReason {
  if (
    reason === "offline" ||
    reason === "timeout" ||
    reason === "unauthorized" ||
    reason === "unsupported_version" ||
    reason === "error"
  ) {
    return reason;
  }
  return "error";
}

function matchExistingBot(
  bot: HandoverBotProposal,
  existingBots: readonly HandoverExistingBotRef[],
): HandoverExistingBotRef | undefined {
  if (bot.existing_bot_id) {
    const byId = existingBots.find((eb) => eb.id === bot.existing_bot_id);
    if (byId) return byId;
  }
  const byKey = existingBots.find((eb) => eb.id === bot.bot_key);
  if (byKey) return byKey;

  if (bot.is_main) {
    const existingMain = existingBots.find((eb) => eb.is_main === true);
    if (existingMain) return existingMain;
  }

  const normalizedName = bot.name.trim().toLowerCase();
  if (normalizedName) {
    return existingBots.find((eb) => eb.name.trim().toLowerCase() === normalizedName);
  }
  return undefined;
}

function sanitizeBotProjects(projects: readonly string[]): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const project of projects) {
    if (typeof project !== "string") continue;
    const trimmed = project.trim();
    if (!trimmed || trimmed === "*" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function sanitizeAllowedComputers(allowed: readonly string[]): readonly string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of allowed) {
    if (typeof entry !== "string") continue;
    const trimmed = entry.trim();
    if (!trimmed || trimmed === "*" || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

function buildAgentsClosedThreadSet(
  inventories: readonly HandoverInventoryResponse[],
): { readonly scoped: ReadonlySet<string>; readonly rawIds: ReadonlySet<string> } {
  const scoped = new Set<string>();
  const rawIds = new Set<string>();
  for (const inv of inventories) {
    const envId = inv.computer.environment_id;
    const compId = inv.computer.computer_id;
    for (const thread of inv.threads) {
      if (!thread.agents_closed) continue;
      rawIds.add(thread.thread_id);
      if (envId) scoped.add(`env:${envId}:${thread.thread_id}`);
      if (compId) scoped.add(`comp:${compId}:${thread.thread_id}`);
    }
  }
  return { scoped, rawIds };
}

function isDealAgentsClosed(
  deal: HandoverDeal,
  closedSets: { readonly scoped: ReadonlySet<string>; readonly rawIds: ReadonlySet<string> },
): boolean {
  if (deal.agents_closed) return true;
  if (!deal.thread_id) return false;
  if (deal.environment_id && closedSets.scoped.has(`env:${deal.environment_id}:${deal.thread_id}`)) {
    return true;
  }
  if (deal.computer_id && closedSets.scoped.has(`comp:${deal.computer_id}:${deal.thread_id}`)) {
    return true;
  }
  if (!deal.environment_id && !deal.computer_id && closedSets.rawIds.has(deal.thread_id)) {
    return true;
  }
  return false;
}

const ACTIVE_DEAL_STATES: ReadonlySet<HandoverDeal["state"]> = new Set([
  "active",
  "finishing",
  "bloated",
  "active_in_terminal",
]);

/**
 * Deterministic client-side safety sanitizer for `HandoverPlan`.
 *
 * Enforces hard architectural invariants regardless of LLM/backend output:
 * 1. No bot ever receives `"*"` in `projects` (or `allowed_computers`).
 * 2. Every `agents_closed` deal is locked to `recommended_mode: "ignore"` and
 *    excluded from `bot.deal_ids` and bot counters.
 * 3. Every bot matching `existing_bots` is marked `is_existing: true` with its
 *    `existing_bot_id` preserved so existing bots are never overwritten.
 * 4. Bot and summary counts + `offline_computers` stay consistent with the sanitized plan.
 */
export function sanitizeHandoverPlan(
  plan: HandoverPlan,
  context: {
    readonly existingBots?: readonly HandoverExistingBotRef[] | undefined;
    readonly inventories?: readonly HandoverInventoryResponse[] | undefined;
    readonly offlineComputers?: readonly HandoverOfflineComputer[] | undefined;
  } = {},
): HandoverPlan {
  const existingBots = context.existingBots ?? [];
  const closedSets = buildAgentsClosedThreadSet(context.inventories ?? []);

  const sanitizedDeals: HandoverDeal[] = plan.deals.map((deal) => {
    const agentsClosed = isDealAgentsClosed(deal, closedSets);
    if (!agentsClosed) return deal;
    return {
      ...deal,
      agents_closed: true,
      recommended_mode: "ignore",
      recommended_reason:
        deal.recommended_mode === "ignore" && deal.recommended_reason
          ? deal.recommended_reason
          : "Chat is closed to agents by the owner.",
    };
  });

  const dealById = new Map<string, HandoverDeal>();
  const dealsByBotKey = new Map<string, HandoverDeal[]>();
  for (const deal of sanitizedDeals) {
    dealById.set(deal.deal_id, deal);
    const list = dealsByBotKey.get(deal.assigned_bot_key);
    if (list) {
      list.push(deal);
    } else {
      dealsByBotKey.set(deal.assigned_bot_key, [deal]);
    }
  }

  const sanitizedBots: HandoverBotProposal[] = plan.bots.map((bot) => {
    const matchedExisting = matchExistingBot(bot, existingBots);
    const isExisting = bot.is_existing || Boolean(matchedExisting);
    const existingBotId = bot.existing_bot_id ?? matchedExisting?.id;

    const seenDealIds = new Set<string>();
    const cleanDealIds: string[] = [];
    for (const id of bot.deal_ids) {
      if (seenDealIds.has(id)) continue;
      const deal = dealById.get(id);
      if (deal?.agents_closed) continue;
      seenDealIds.add(id);
      cleanDealIds.push(id);
    }

    const botDealsMap = new Map<string, HandoverDeal>();
    for (const deal of dealsByBotKey.get(bot.bot_key) ?? []) {
      if (!deal.agents_closed) {
        botDealsMap.set(deal.deal_id, deal);
      }
    }
    for (const id of cleanDealIds) {
      const deal = dealById.get(id);
      if (deal && !deal.agents_closed) {
        botDealsMap.set(deal.deal_id, deal);
      }
    }

    let activeCount = 0;
    let waitingCount = 0;
    let recentMemoryCount = 0;
    for (const deal of botDealsMap.values()) {
      if (deal.recommended_mode === "ignore") {
        recentMemoryCount += 1;
      } else if (deal.state === "waiting_human") {
        waitingCount += 1;
      } else {
        activeCount += 1;
      }
    }

    return {
      ...bot,
      is_existing: isExisting,
      ...(existingBotId !== undefined ? { existing_bot_id: existingBotId } : {}),
      projects: sanitizeBotProjects(bot.projects),
      allowed_computers: sanitizeAllowedComputers(bot.allowed_computers),
      deal_ids: cleanDealIds,
      active_count: activeCount,
      waiting_count: waitingCount,
      recent_memory_count: recentMemoryCount,
    };
  });

  const usedProjectIds = new Set<string>();
  const sanitizedProjects: HandoverPlanProject[] = plan.projects.map((project) => {
    const normalizedRemote = normalizeGitRemote(project.git_remote);
    const canonicalId = CONSOLE_PROJECT_ID_RE.test(project.canonical_id)
      ? (() => {
          if (!usedProjectIds.has(project.canonical_id)) {
            usedProjectIds.add(project.canonical_id);
            return project.canonical_id;
          }
          return pickUniqueCanonicalId(project.canonical_id, usedProjectIds, normalizedRemote);
        })()
      : pickUniqueCanonicalId(project.canonical_id || project.name, usedProjectIds, normalizedRemote);

    return {
      ...project,
      canonical_id: canonicalId,
      ...(normalizedRemote ? { git_remote: normalizedRemote } : {}),
    };
  });

  const mergedOffline: HandoverOfflineComputer[] = [];
  const seenOffline = new Set<string>();
  for (const entry of [
    ...(plan.summary.offline_computers ?? []),
    ...(context.offlineComputers ?? []),
  ]) {
    const key = entry.environment_id ?? entry.computer_id ?? entry.name;
    if (seenOffline.has(key)) continue;
    seenOffline.add(key);
    mergedOffline.push({
      ...(entry.environment_id !== undefined ? { environment_id: entry.environment_id } : {}),
      ...(entry.computer_id !== undefined ? { computer_id: entry.computer_id } : {}),
      name: entry.name,
      reason: normalizeOfflineReason(entry.reason),
      ...(entry.detail !== undefined ? { detail: entry.detail } : {}),
    });
  }

  let toHandover = 0;
  let toIgnore = 0;
  let waitingHuman = 0;
  let active = 0;
  for (const deal of sanitizedDeals) {
    if (deal.recommended_mode === "ignore") {
      toIgnore += 1;
    } else {
      toHandover += 1;
    }
    if (deal.state === "waiting_human") {
      waitingHuman += 1;
    } else if (ACTIVE_DEAL_STATES.has(deal.state)) {
      active += 1;
    }
  }

  return {
    ...plan,
    projects: sanitizedProjects,
    deals: sanitizedDeals,
    bots: sanitizedBots,
    summary: {
      ...plan.summary,
      total_deals: sanitizedDeals.length,
      to_handover: toHandover,
      to_ignore: toIgnore,
      waiting_human: waitingHuman,
      active,
      projects_count: sanitizedProjects.length,
      offline_computers: mergedOffline,
    },
  };
}

export interface RequestHandoverPlanOptions {
  readonly inventories: readonly HandoverInventoryResponse[];
  readonly offline_computers: readonly HandoverOfflineComputer[];
  readonly existing_bots: readonly HandoverExistingBotRef[];
  readonly connected_ai_sources: readonly string[];
  readonly include_cli_sessions: boolean;
  readonly max_deep_chats?: number | undefined;
  /** ISO 639-1 language hint for bot summaries (deal cards follow each chat's language). */
  readonly lang?: string | undefined;
  /** Hard timeout for the whole plan request (default 120_000 ms). */
  readonly timeoutMs?: number | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly onProgress?: ((event: HandoverPlanProgressEvent) => void) | undefined;
  /** Injectable `fetch` implementation (for unit tests or custom transport). */
  readonly fetchImpl?: typeof fetch | undefined;
  /** Optional custom endpoint URL (defaults to `/_account/api/v1/work/onboarding/handover-plan`). */
  readonly endpointUrl?: string | undefined;
}

async function consumeHandoverPlanSse(
  response: Response,
  onProgress?: (event: HandoverPlanProgressEvent) => void,
): Promise<HandoverPlan> {
  if (!response.body) {
    throw new HandoverPlanError("Handover plan stream response had no readable body.");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let finalPlan: HandoverPlan | null = null;

  const processFrames = (frames: readonly ParsedHandoverSseFrame[]) => {
    for (const frame of frames) {
      if (frame.event === "progress") {
        onProgress?.(frame.data);
      } else if (frame.event === "error") {
        throw new HandoverPlanError(
          frame.data.error,
          frame.data.code !== undefined ? { code: frame.data.code } : undefined,
        );
      } else if (frame.event === "result") {
        finalPlan = frame.data;
      }
    }
  };

  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const parsed = parseHandoverPlanSseChunk(buffer);
      buffer = parsed.rest;
      processFrames(parsed.frames);
    }

    buffer += decoder.decode();
    if (buffer.trim().length > 0) {
      const tail = parseHandoverPlanSseChunk(`${buffer}\n\n`);
      processFrames(tail.frames);
    }
  } finally {
    reader.releaseLock();
  }

  if (!finalPlan) {
    throw new HandoverPlanError("Handover plan stream ended without returning a plan.");
  }

  return finalPlan;
}

/**
 * Calls `POST /api/v1/work/onboarding/handover-plan` with SSE streaming
 * (`Accept: text/event-stream, application/json`) and a 120 s timeout.
 *
 * Accepts both SSE (`progress`, `result`, `error`) and plain `application/json`
 * responses, and passes the result through `sanitizeHandoverPlan`.
 */
export async function requestHandoverPlan(
  opts: RequestHandoverPlanOptions,
): Promise<HandoverPlan> {
  const timeoutMs =
    typeof opts.timeoutMs === "number" && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0
      ? opts.timeoutMs
      : DEFAULT_HANDOVER_PLAN_TIMEOUT_MS;

  const requestBody: HandoverPlanRequest = {
    inventories: opts.inventories,
    offline_computers: opts.offline_computers,
    existing_bots: opts.existing_bots,
    connected_ai_sources: opts.connected_ai_sources,
    include_cli_sessions: opts.include_cli_sessions,
    ...(opts.max_deep_chats !== undefined ? { max_deep_chats: opts.max_deep_chats } : {}),
    ...(opts.lang ? { lang: opts.lang } : {}),
  };

  const sanitizeContext = {
    existingBots: opts.existing_bots,
    inventories: opts.inventories,
    offlineComputers: opts.offline_computers,
  };

  const transport = accountTransport();
  const useFetch = Boolean(opts.fetchImpl) || transport === "work-proxy";

  if (useFetch) {
    const fetchFn = opts.fetchImpl ?? globalThis.fetch;
    if (typeof fetchFn !== "function") {
      throw new HandoverPlanError("Fetch API is not available for handover plan request.");
    }

    const timeoutSignal = createTimeoutSignal(timeoutMs);
    const combined = combineSignals(timeoutSignal, opts.signal);
    const url = opts.endpointUrl ?? HANDOVER_PLAN_PROXY_PATH;

    try {
      const plan = await raceWithTimeout(
        (async () => {
          const response = await fetchFn(url, {
            method: "POST",
            credentials: "same-origin",
            headers: {
              "X-Uno-Account": "1",
              "Content-Type": "application/json",
              Accept: "text/event-stream, application/json",
            },
            body: JSON.stringify(requestBody),
            signal: combined.signal,
          });

          if (!response.ok) {
            const msg = await readHttpErrorText(response);
            throw new HandoverPlanError(msg, { status: response.status });
          }

          const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
          if (contentType.includes("text/event-stream")) {
            return await consumeHandoverPlanSse(response, opts.onProgress);
          }

          const rawJson = (await response.json().catch(() => null)) as unknown;
          const unwrapped = unwrapPlanPayload(rawJson);
          if (!unwrapped) {
            throw new HandoverPlanError("Backend returned an invalid handover plan response.");
          }
          return unwrapped;
        })(),
        timeoutMs,
        "Handover plan",
      );

      return sanitizeHandoverPlan(plan, sanitizeContext);
    } catch (error) {
      if (error instanceof HandoverPlanError) throw error;
      if (isTimeoutError(error) || (timeoutSignal.aborted && !(opts.signal?.aborted ?? false))) {
        throw new HandoverPlanError(
          `Handover plan request timed out after ${Math.round(timeoutMs / 1000)}s.`,
          { code: "timeout", cause: error },
        );
      }
      throw new HandoverPlanError(
        error instanceof Error ? error.message : "Handover plan request failed.",
        { cause: error },
      );
    } finally {
      combined.cleanup();
    }
  }

  if (transport === "desktop") {
    try {
      const raw = await raceWithTimeout(
        accountRequest("POST", HANDOVER_PLAN_API_PATH, requestBody),
        timeoutMs,
        "Handover plan",
      );
      const unwrapped = unwrapPlanPayload(raw);
      if (!unwrapped) {
        throw new HandoverPlanError("Backend returned an invalid handover plan response.");
      }
      return sanitizeHandoverPlan(unwrapped, sanitizeContext);
    } catch (error) {
      if (error instanceof HandoverPlanError) throw error;
      if (isTimeoutError(error)) {
        throw new HandoverPlanError(
          `Handover plan request timed out after ${Math.round(timeoutMs / 1000)}s.`,
          { code: "timeout", cause: error },
        );
      }
      throw new HandoverPlanError(
        error instanceof Error ? error.message : "Handover plan request failed.",
        { cause: error },
      );
    }
  }

  throw new HandoverPlanError("Sign in with Uno to build a handover plan.", {
    code: "account_unavailable",
  });
}
