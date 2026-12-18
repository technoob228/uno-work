/**
 * The account's personal cloud session for AI plans (STERILE_TOKEN_VM_SPEC
 * §6.4, §6.9): the place in Uno cloud where a Claude, ChatGPT or Gemini plan
 * signs in. To the person it is never a computer — no row in any list, no
 * id, no "VM" or "machine" — only "Personal cloud session with clean IP".
 *
 * Two ways it works, picked in ONE place (`cloudSessionPathFrom`):
 *
 * - `legacy` — the console doesn't run it for this account yet (`404
 *   NOT_ENABLED`), is older (no route: a plain 404, 403 from the Work
 *   interface's route list, 405) or can't be asked (signed out, offline).
 *   Everything works as before: the sign-in place is an ordinary Uno computer.
 * - `session` — the console answers `200 {cloud_session}` or `404 NOT_FOUND`
 *   (not made yet). The console makes the session itself
 *   (`POST /api/v1/ai/sources/token-vm`), the sign-in opens through a
 *   one-time link (`POST …/token-vm/session`), the plan is saved bound to the
 *   session (`POST …/token-vm` with `provider`), never with a machine id.
 *
 * The one-time link is never logged, kept in state or shown.
 *
 * @module uno2/cloudSession.logic
 */
import type { AISource, AISourceProvider, AISourceRole } from "./types";

export type CloudSessionState = "ready" | "starting" | "error";

export interface CloudSession {
  readonly state: CloudSessionState;
  readonly cleanIp: boolean;
  readonly includedInPlan: boolean;
  /** `Plus`, `Pro`… — empty when the console didn't say. */
  readonly plan: string;
}

export type CloudSessionPath =
  | { readonly kind: "legacy" }
  /** `session: null` — the new way, nothing made yet. */
  | { readonly kind: "session"; readonly session: CloudSession | null };

export const LEGACY_CLOUD_SESSION_PATH: CloudSessionPath = { kind: "legacy" };

/** One call to the console as the signed-in person (`accountRequest`). */
export type CloudSessionRequest = (
  method: "GET" | "POST",
  path: string,
  body?: unknown,
) => Promise<unknown>;

export const CLOUD_SESSION_PATH = "/api/v1/ai/sources/token-vm";
export const CLOUD_SESSION_SIGN_IN_PATH = "/api/v1/ai/sources/token-vm/session";

// ── Reading the console's answers ────────────────────────────────────────────

const asRecord = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

export interface ConsoleRefusal {
  readonly status: number | null;
  /** `NOT_FOUND`, `TOKEN_VM_NOT_IN_PLAN`… (`WORK_MACHINE_STARTING: …` → `WORK_MACHINE_STARTING`). */
  readonly code: string | null;
}

/** Status and error code of a refusal (`AccountHttpError`: `.status`, `.body.error`). */
export function consoleRefusal(error: unknown): ConsoleRefusal {
  const record = asRecord(error);
  const status = typeof record?.["status"] === "number" ? (record["status"] as number) : null;
  const body = asRecord(record?.["body"]);
  const raw = typeof body?.["error"] === "string" ? (body["error"] as string) : "";
  const code = raw.split(":")[0]?.trim() || null;
  return { status, code: code && /^[A-Z][A-Z0-9_]*$/.test(code) ? code : null };
}

export function parseCloudSession(raw: unknown): CloudSession | null {
  const record = asRecord(raw);
  if (!record) return null;
  const state = record["state"];
  if (state !== "ready" && state !== "starting" && state !== "error") return null;
  return {
    state,
    cleanIp: record["clean_ip"] === true,
    includedInPlan: record["included_in_plan"] !== false,
    plan: typeof record["plan"] === "string" ? record["plan"].trim() : "",
  };
}

/**
 * THE switch between the two ways. The new way only on an answer that can
 * come from nowhere else: `200 {cloud_session: {state…}}` or `404 NOT_FOUND`.
 * Everything else — `NOT_ENABLED`, an older console, a refusal, offline —
 * is the old way, without a word to the person.
 */
export function cloudSessionPathFrom(
  outcome:
    | { readonly ok: true; readonly body: unknown }
    | { readonly ok: false; readonly error: unknown },
): CloudSessionPath {
  if (outcome.ok) {
    const session = parseCloudSession(asRecord(outcome.body)?.["cloud_session"]);
    return session ? { kind: "session", session } : LEGACY_CLOUD_SESSION_PATH;
  }
  const refusal = consoleRefusal(outcome.error);
  if (refusal.status === 404 && refusal.code === "NOT_FOUND") {
    return { kind: "session", session: null };
  }
  return LEGACY_CLOUD_SESSION_PATH;
}

/** `GET /api/v1/ai/sources/token-vm` → which way; never throws. */
export async function probeCloudSessionPath(
  request: CloudSessionRequest,
): Promise<CloudSessionPath> {
  try {
    return cloudSessionPathFrom({ ok: true, body: await request("GET", CLOUD_SESSION_PATH) });
  } catch (error) {
    return cloudSessionPathFrom({ ok: false, error });
  }
}

// ── What went wrong, in one sentence ─────────────────────────────────────────

export type CloudSessionProblem =
  /** 403 TOKEN_VM_NOT_IN_PLAN — Free and Small: the person's own computer, or Plus. */
  | "not_in_plan"
  /** 402 SUBSCRIPTION_INACTIVE */
  | "plan_paused"
  /** 503 TRY_AGAIN_LATER / BOXES_UNAVAILABLE */
  | "busy"
  /** 409 WORK_MACHINE_STARTING — still starting, ask again. */
  | "starting"
  /** 404 NOT_FOUND — not made yet (or gone). */
  | "missing"
  /** 404 NOT_ENABLED — the old way after all. */
  | "not_enabled"
  /** 400 INVALID_REQUEST and anything else. */
  | "failed";

export function cloudSessionProblem(error: unknown): CloudSessionProblem {
  const { status, code } = consoleRefusal(error);
  if (code === "TOKEN_VM_NOT_IN_PLAN") return "not_in_plan";
  if (code === "SUBSCRIPTION_INACTIVE" || status === 402) return "plan_paused";
  if (code === "TRY_AGAIN_LATER" || code === "BOXES_UNAVAILABLE" || status === 503) return "busy";
  if (code === "WORK_MACHINE_STARTING") return "starting";
  if (code === "NOT_ENABLED") return "not_enabled";
  if (status === 404 && code === "NOT_FOUND") return "missing";
  return "failed";
}

/** The person's words for each problem (never the console's own text). */
export const CLOUD_SESSION_PROBLEM_TEXT: Readonly<Record<CloudSessionProblem, string>> = {
  not_in_plan: "A personal cloud session for AI plans comes with Plus.",
  plan_paused: "Your Uno plan is paused. Renew it to keep this sign-in in Uno cloud.",
  busy: "Uno cloud is busy right now. Try again in a minute.",
  starting: "Your cloud session is starting. This takes a minute.",
  missing: "Your cloud session isn't set up yet.",
  not_enabled: "Your cloud session isn't available yet. Try again in a minute.",
  failed: "Couldn't set up your cloud session. Try again.",
};

// ── The words ────────────────────────────────────────────────────────────────

/**
 * `Personal cloud session with clean IP (included in Plus) — auth only, your
 * code never runs here` (Misha 14.12, §6.9). Built here, not taken from the
 * console, so no system word can slip in.
 */
export function cloudSessionLabel(session: CloudSession | null): string {
  const ip = session === null || session.cleanIp ? " with clean IP" : "";
  const plan =
    session && session.includedInPlan && session.plan ? ` (included in ${session.plan})` : "";
  return `Personal cloud session${ip}${plan} — auth only, your code never runs here`;
}

/** The calm line while it isn't ready; null when it is. */
export function cloudSessionStateLine(state: CloudSessionState): string | null {
  if (state === "starting") return "Starting your cloud session…";
  if (state === "error") return "Your cloud session isn't answering. Try again in a minute.";
  return null;
}

// ── Calls ────────────────────────────────────────────────────────────────────

export interface CloudSessionSourceBody {
  readonly provider: AISourceProvider;
  readonly label: string;
  readonly account_tag: string;
  readonly roles: readonly AISourceRole[];
  readonly default_model: string;
}

export interface EnsureCloudSessionResult {
  readonly created: boolean;
  readonly session: CloudSession | null;
  readonly source: AISource | null;
}

/**
 * `POST /api/v1/ai/sources/token-vm`: make the session (201) or return it
 * (200); with a `provider`, the plan is saved bound to it.
 */
export async function ensureCloudSession(
  request: CloudSessionRequest,
  body?: CloudSessionSourceBody,
): Promise<EnsureCloudSessionResult> {
  const raw = asRecord(await request("POST", CLOUD_SESSION_PATH, body ?? {}));
  const source = asRecord(raw?.["source"]);
  return {
    created: raw?.["created"] === true,
    session: parseCloudSession(raw?.["cloud_session"]),
    source: source && typeof source["id"] === "string" ? (source as unknown as AISource) : null,
  };
}

export interface CloudSessionSignInOptions {
  readonly sleep?: (ms: number) => Promise<void>;
  /** Asks again while the session says it is starting (409), this many times. */
  readonly maxStartingRetries?: number;
  readonly retryMs?: number;
  readonly signal?: AbortSignal;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * `POST …/token-vm/session` → the one-time sign-in link. While the session
 * starts (`409 WORK_MACHINE_STARTING`) it asks again; any other refusal is
 * thrown as is. The link goes straight to the caller, nowhere else.
 */
export async function requestCloudSessionSignInLink(
  request: CloudSessionRequest,
  options: CloudSessionSignInOptions = {},
): Promise<string> {
  const sleep = options.sleep ?? defaultSleep;
  const maxRetries = options.maxStartingRetries ?? 20;
  const retryMs = options.retryMs ?? 3_000;
  for (let attempt = 0; ; attempt += 1) {
    if (options.signal?.aborted) throw new Error("Cancelled.");
    try {
      const raw = asRecord(await request("POST", CLOUD_SESSION_SIGN_IN_PATH, {}));
      const url = raw?.["url"];
      if (typeof url !== "string" || url.trim() === "") {
        throw new Error("No sign-in link came back.");
      }
      return url;
    } catch (error) {
      if (cloudSessionProblem(error) !== "starting" || attempt >= maxRetries) throw error;
    }
    await sleep(retryMs);
  }
}

// ── Plans ────────────────────────────────────────────────────────────────────

/**
 * A plan's saved source sits on the personal cloud session: the console says
 * so (`host_kind: "token_vm"` with `host_state`) and sends no machine id.
 */
export function isCloudSessionSource(source: {
  readonly kind?: string | undefined;
  readonly host_kind?: string | null | undefined;
  readonly host_state?: string | null | undefined;
  readonly harness_host_box_id?: number | null | undefined;
}): boolean {
  return (
    (source.kind === undefined || source.kind === "harness_host") &&
    source.host_kind === "token_vm" &&
    source.harness_host_box_id == null &&
    typeof source.host_state === "string" &&
    source.host_state !== ""
  );
}
