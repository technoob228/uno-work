/**
 * Pure Uno Work 2.0 account eligibility helpers shared by desktop and web.
 *
 * The bots engine does not yet isolate accounts, so Uno Work 2.0 is gated to
 * accounts explicitly allowed by the console (`UNO_V2_ACCOUNTS`): a probe to
 * the console bots proxy (`/api/v1/work/bots/health` on desktop, `/_bots/health`
 * on web) must answer HTTP 200 with a JSON `{ ok: true, ... }` body.
 *
 * @module uno2Eligibility
 */

export const UNO2_ALLOW_ENV_VAR = "UNO_WORK_ALLOW_UNO2";
export const UNO2_DESKTOP_BOTS_PROBE_PATH = "/api/v1/work/bots/health";
export const UNO2_WEB_BOTS_PROBE_PATH = "/_bots/health";
export const UNO2_FIRST_ENABLE_QUERY_PARAM = "uno2First";
export const UNO2_ELIGIBILITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export interface Uno2ForceAllowContext {
  readonly isPackaged: boolean;
  readonly flavor: "release" | "stage";
}

/**
 * Dev/stage override (`UNO_WORK_ALLOW_UNO2=1`).
 * Always ignored in packaged release builds (`isPackaged && flavor === "release"`).
 */
export function isUno2ForceAllowedByEnv(
  env: Readonly<Record<string, string | undefined>>,
  context: Uno2ForceAllowContext,
): boolean {
  if (context.isPackaged && context.flavor === "release") {
    return false;
  }
  const raw = env[UNO2_ALLOW_ENV_VAR]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export interface Uno2BotsProbeResponse {
  readonly status: number;
  readonly body?: unknown;
  readonly contentType?: string | null | undefined;
}

export function isJsonContentType(contentType: string | null | undefined): boolean {
  if (typeof contentType !== "string") {
    return false;
  }
  const mediaType = contentType.split(";", 1)[0]?.trim().toLowerCase() ?? "";
  return mediaType === "application/json" || mediaType.endsWith("+json");
}

/**
 * Strictly classifies a console bots proxy probe response.
 *
 * Eligible ONLY on an explicit positive response for the current account:
 * - HTTP 200
 * - JSON `Content-Type` (`application/json` or `*+json`)
 * - Parsed JSON object body with `{ ok: true }` (no `error` field; if `service`
 *   is present, it must be a non-empty string).
 *
 * Everything else (401/403/404/429/5xx, 204, redirects, HTML/non-JSON,
 * unparsed strings, malformed/empty JSON, network errors, timeouts) -> false.
 */
export function isUno2BotsProbeEligible(response: Uno2BotsProbeResponse): boolean {
  const { status, body, contentType } = response;
  if (status !== 200) {
    return false;
  }
  if (!isJsonContentType(contentType)) {
    return false;
  }
  if (body === null || typeof body !== "object" || Array.isArray(body)) {
    return false;
  }
  const record = body as Record<string, unknown>;
  if (record.ok !== true) {
    return false;
  }
  if (record.error !== undefined) {
    return false;
  }
  if (
    record.service !== undefined &&
    (typeof record.service !== "string" || record.service.trim().length === 0)
  ) {
    return false;
  }
  return true;
}
