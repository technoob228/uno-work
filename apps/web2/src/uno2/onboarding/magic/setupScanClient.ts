/**
 * Clients for the Work 2.0 "magic" onboarding:
 *
 * - `fetchSetupScan` — `POST /api/manager/onboarding/setup-scan` on one
 *   computer's daemon (owner session, same transport as the onboarding scan).
 *   `null` when that daemon is older and has no such route; throws on other
 *   failures so the caller can tell "nothing to read" from "broken".
 * - `fetchOnboardingProfile` — `POST /api/v1/work/onboarding/profile` on the
 *   Uno console (account auth, same helper as the handover plan). `null` on
 *   any failure: the caller has a local fallback.
 *
 * Both re-check the answer's shape before handing it on: the scan's secret
 * invariants are enforced by the daemon, and here again for paths and MCP
 * fields so an unexpected field never travels further.
 *
 * @module uno2/onboarding/magic/setupScanClient
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { accountRequest, accountTransport, type AccountTransport } from "../../../account/unoAccount";
import { environmentFetchJson, isEnvironmentHttpError } from "../../../environments/http/target";
import { getPrimaryKnownEnvironment } from "../../../environments/primary";
import {
  ONBOARDING_PROFILE_PATH,
  SETUP_SCAN_PATH,
  type OnboardingProfileRequestV1,
  type OnboardingProfileV1,
  type SetupAgentId,
  type SetupKnownConnector,
  type SetupMcpServer,
  type SetupMemoryStore,
  type SetupPermissionHabits,
  type SetupRuleFile,
  type SetupScanV1,
  type SetupSkill,
} from "./setupScanTypes";

/** Just above the daemon's own 15 s budget. */
export const SETUP_SCAN_CLIENT_TIMEOUT_MS = 20_000;
export const ONBOARDING_PROFILE_TIMEOUT_MS = 30_000;

export type SetupScanErrorCode = "timeout" | "invalid-response";

export class SetupScanError extends Error {
  readonly code: SetupScanErrorCode;
  constructor(code: SetupScanErrorCode, message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "SetupScanError";
    this.code = code;
  }
}

// ── shape checks ─────────────────────────────────────────────────────────────

const AGENT_IDS: ReadonlySet<string> = new Set(["claude", "codex", "gemini", "antigravity"]);
const KNOWN_CONNECTORS: ReadonlySet<string> = new Set([
  "github",
  "notion",
  "linear",
  "google-drive",
  "gmail",
  "google-calendar",
  "slack",
  "figma",
  "sentry",
  "postgres",
]);

function record(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function list(value: unknown): readonly unknown[] {
  return Array.isArray(value) ? value : [];
}

const isHomePath = (value: unknown): value is string =>
  typeof value === "string" && (value === "~" || value.startsWith("~/"));

function homePathItems<T>(value: unknown): T[] {
  return list(value).filter((item): item is T => isHomePath(record(item)?.["path"]));
}

function stringList(value: unknown, maxItems: number): string[] {
  return list(value)
    .filter((item): item is string => typeof item === "string")
    .slice(0, maxItems);
}

/** Rebuilt field by field: only names, kinds, executable basename and URL origin pass. */
function sanitizeMcpServer(raw: unknown): SetupMcpServer | null {
  const entry = record(raw);
  if (!entry) return null;
  const source = entry["source"];
  const scope = entry["scope"];
  const transport = entry["transport"];
  const name = entry["name"];
  if (typeof source !== "string" || !AGENT_IDS.has(source)) return null;
  if (scope !== "global" && scope !== "project") return null;
  if (transport !== "stdio" && transport !== "http" && transport !== "sse") return null;
  if (typeof name !== "string" || !name) return null;
  const project = entry["project"];
  const command = entry["command"];
  const urlOriginRaw = entry["url_origin"];
  const connector = entry["known_connector"];
  let urlOrigin: string | undefined;
  if (typeof urlOriginRaw === "string") {
    try {
      urlOrigin = new URL(urlOriginRaw).origin;
    } catch {
      urlOrigin = undefined;
    }
  }
  return {
    source: source as SetupAgentId,
    scope,
    ...(typeof project === "string" && project ? { project } : {}),
    name,
    transport,
    ...(typeof command === "string" && /^[A-Za-z0-9][\w.+-]{0,39}$/.test(command)
      ? { command }
      : {}),
    ...(urlOrigin && urlOrigin !== "null" ? { url_origin: urlOrigin } : {}),
    env_keys: stringList(entry["env_keys"], 30),
    header_keys: stringList(entry["header_keys"], 30),
    ...(typeof connector === "string" && KNOWN_CONNECTORS.has(connector)
      ? { known_connector: connector as SetupKnownConnector }
      : {}),
  };
}

function sanitizePermissions(raw: Record<string, unknown>): SetupPermissionHabits {
  const mode = raw["claude_default_mode"];
  const skips = raw["claude_skips_permission_prompt"];
  const approval = raw["codex_approval_policy"];
  const sandbox = raw["codex_sandbox_mode"];
  return {
    ...(mode === "default" ||
    mode === "acceptEdits" ||
    mode === "bypassPermissions" ||
    mode === "plan"
      ? { claude_default_mode: mode }
      : {}),
    ...(typeof skips === "boolean" ? { claude_skips_permission_prompt: skips } : {}),
    ...(typeof approval === "string" ? { codex_approval_policy: approval } : {}),
    ...(typeof sandbox === "string" ? { codex_sandbox_mode: sandbox } : {}),
  };
}

/** The daemon's answer, or null when it isn't a v1 setup scan. */
export function sanitizeSetupScan(raw: unknown): SetupScanV1 | null {
  const scan = record(raw);
  if (!scan || scan["schema_version"] !== 1) return null;
  const audit = record(scan["audit"]);
  const permissions = sanitizePermissions(record(scan["permissions"]) ?? {});
  const num = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) ? value : 0;
  const languageHint = record(scan["language_hint"]);
  return {
    schema_version: 1,
    scanned_at: typeof scan["scanned_at"] === "string" ? scan["scanned_at"] : "",
    duration_ms: num(scan["duration_ms"]),
    agents: list(scan["agents"]).filter(
      (agent): agent is SetupScanV1["agents"][number] =>
        AGENT_IDS.has(String(record(agent)?.["id"])),
    ),
    rules: homePathItems<SetupRuleFile>(scan["rules"]),
    skills: homePathItems<SetupSkill>(scan["skills"]),
    mcp_servers: list(scan["mcp_servers"])
      .map(sanitizeMcpServer)
      .filter((server): server is SetupMcpServer => server !== null),
    memory: homePathItems<SetupMemoryStore>(scan["memory"]),
    permissions,
    ...(languageHint && typeof languageHint["code"] === "string"
      ? {
          language_hint: {
            code: languageHint["code"],
            confidence: num(languageHint["confidence"]),
            sampled: num(languageHint["sampled"]),
          },
        }
      : {}),
    sample_messages: stringList(scan["sample_messages"], 20),
    audit: {
      files_read: num(audit?.["files_read"]),
      sensitive_skipped: num(audit?.["sensitive_skipped"]),
      secrets_redacted: num(audit?.["secrets_redacted"]),
      payload_bytes: num(audit?.["payload_bytes"]),
    },
  };
}

// ── setup scan ───────────────────────────────────────────────────────────────

export interface FetchSetupScanDeps {
  readonly fetchEnvJson?: typeof environmentFetchJson;
  /** The daemon serving this window when no `environmentId` is given. */
  readonly primaryEnvironmentId?: () => EnvironmentId | null;
  readonly timeoutMs?: number;
}

const TIMEOUT = Symbol("setup-scan-timeout");

/**
 * Reads the agent setup on one computer (`environmentId`, else the one serving
 * this window). `null` when that daemon predates the route (404/405/501) or
 * there is no daemon; throws `SetupScanError` on timeout / a malformed answer
 * and the transport's own error otherwise.
 */
export async function fetchSetupScan(
  input: { readonly environmentId?: EnvironmentId; readonly signal?: AbortSignal },
  deps: FetchSetupScanDeps = {},
): Promise<SetupScanV1 | null> {
  const environmentId =
    input.environmentId ??
    (deps.primaryEnvironmentId
      ? deps.primaryEnvironmentId()
      : (getPrimaryKnownEnvironment()?.environmentId ?? null));
  if (!environmentId) return null;

  const fetchJson = deps.fetchEnvJson ?? environmentFetchJson;
  const timeoutMs =
    typeof deps.timeoutMs === "number" && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
      ? deps.timeoutMs
      : SETUP_SCAN_CLIENT_TIMEOUT_MS;

  const controller = new AbortController();
  const onParentAbort = () => controller.abort(input.signal?.reason);
  if (input.signal?.aborted) controller.abort(input.signal.reason);
  else input.signal?.addEventListener("abort", onParentAbort, { once: true });
  let timer: ReturnType<typeof setTimeout> | undefined;

  try {
    const request = fetchJson<unknown>({
      environmentId,
      pathname: SETUP_SCAN_PATH,
      method: "POST",
      body: { consent: true },
      signal: controller.signal,
    });
    // The timeout may win; a late rejection must not go unhandled.
    void request.catch(() => undefined);
    const timeout = new Promise<typeof TIMEOUT>((resolve) => {
      timer = setTimeout(() => {
        controller.abort();
        resolve(TIMEOUT);
      }, timeoutMs);
    });
    const raw = await Promise.race([request, timeout]);
    if (raw === TIMEOUT) {
      throw new SetupScanError(
        "timeout",
        `Reading the agent setup timed out after ${Math.round(timeoutMs / 1000)}s.`,
      );
    }
    const scan = sanitizeSetupScan(raw);
    if (!scan) {
      throw new SetupScanError("invalid-response", "The computer returned an unexpected setup scan.");
    }
    return scan;
  } catch (error) {
    if (
      isEnvironmentHttpError(error) &&
      (error.status === 404 || error.status === 405 || error.status === 501)
    ) {
      return null;
    }
    throw error;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    input.signal?.removeEventListener("abort", onParentAbort);
  }
}

// ── profile ─────────────────────────────────────────────────────────────────

const clampText = (value: string, maxChars: number): string =>
  value.length <= maxChars ? value : value.slice(0, maxChars);

/** The console's answer, or null when it isn't a v1 profile. */
export function sanitizeOnboardingProfile(raw: unknown): OnboardingProfileV1 | null {
  const outer = record(raw);
  const profile = outer && "profile" in outer ? record(outer["profile"]) : outer;
  if (!profile || profile["schema_version"] !== 1) return null;
  const language = profile["language"];
  const botInstruction = profile["bot_instruction"];
  const generatedBy = profile["generated_by"];
  if (typeof language !== "string" || !language.trim()) return null;
  if (typeof botInstruction !== "string") return null;
  return {
    schema_version: 1,
    language: language.trim().slice(0, 8),
    facts: stringList(profile["facts"], 3).map((fact) => clampText(fact.trim(), 90)),
    bot_instruction: clampText(botInstruction, 3_000),
    memory_facts: stringList(profile["memory_facts"], 12).map((fact) =>
      clampText(fact.trim(), 200),
    ),
    generated_by: generatedBy === "fallback" ? "fallback" : "model",
  };
}

export interface FetchOnboardingProfileDeps {
  readonly request?: typeof accountRequest;
  readonly transport?: () => AccountTransport;
  readonly timeoutMs?: number;
}

/**
 * Turns the redacted rules/memory into the person's profile on the console.
 * Never throws: `null` on no account, an error, a timeout, an abort or a
 * malformed answer — the caller falls back to its local guess.
 */
export async function fetchOnboardingProfile(
  req: OnboardingProfileRequestV1,
  signal?: AbortSignal,
  deps: FetchOnboardingProfileDeps = {},
): Promise<OnboardingProfileV1 | null> {
  if ((deps.transport ?? accountTransport)() === "none") return null;
  if (signal?.aborted) return null;
  const send = deps.request ?? accountRequest;
  const timeoutMs =
    typeof deps.timeoutMs === "number" && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
      ? deps.timeoutMs
      : ONBOARDING_PROFILE_TIMEOUT_MS;

  let timer: ReturnType<typeof setTimeout> | undefined;
  let onAbort: (() => void) | undefined;
  try {
    const request = send("POST", ONBOARDING_PROFILE_PATH, req);
    void request.catch(() => undefined);
    const stop = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      onAbort = () => resolve(null);
      signal?.addEventListener("abort", onAbort, { once: true });
    });
    const raw = await Promise.race([request, stop]);
    return raw === null ? null : sanitizeOnboardingProfile(raw);
  } catch {
    return null;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (onAbort) signal?.removeEventListener("abort", onAbort);
  }
}
