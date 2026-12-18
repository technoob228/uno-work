/**
 * Pure Uno Work 2.0 account eligibility helpers shared by desktop and web.
 *
 * The bots engine does not yet isolate accounts, so Uno Work 2.0 is gated to
 * accounts allowed by the console (`UNO_V2_ACCOUNTS`): a probe to the console
 * bots proxy (`/api/v1/work/bots/health` on desktop, `/_bots/health` on web)
 * returns 404 for disallowed accounts and a non-404 response for allowed ones.
 *
 * @module uno2Eligibility
 */

export const UNO2_ALLOW_ENV_VAR = "UNO_WORK_ALLOW_UNO2";
export const UNO2_DESKTOP_BOTS_PROBE_PATH = "/api/v1/work/bots/health";
export const UNO2_WEB_BOTS_PROBE_PATH = "/_bots/health";
export const UNO2_FIRST_ENABLE_QUERY_PARAM = "uno2First";

export function isUno2ForceAllowedByEnv(
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  const raw = env[UNO2_ALLOW_ENV_VAR]?.trim().toLowerCase();
  return raw === "1" || raw === "true" || raw === "yes";
}

export interface Uno2BotsProbeResponse {
  readonly status: number;
  readonly body?: unknown;
  readonly contentType?: string | null | undefined;
}

/**
 * Classifies a console bots proxy probe response.
 *
 * - 401 / 403 / 404: not signed in, forbidden, or not in `UNO_V2_ACCOUNTS` -> false.
 * - Client-side network failure (`503` with `{ error: "BOTS_UNAVAILABLE" }`) -> false.
 * - HTML response (e.g. SPA fallback `index.html` on a non-proxy host) -> false.
 * - Any other HTTP status from the console (e.g. `200`, `204`, upstream `502`) -> true.
 */
export function isUno2BotsProbeEligible(response: Uno2BotsProbeResponse): boolean {
  const { status, body, contentType } = response;
  if (!Number.isInteger(status) || status < 200 || status >= 600) {
    return false;
  }
  if (status === 401 || status === 403 || status === 404) {
    return false;
  }
  if (
    status === 503 &&
    body !== null &&
    typeof body === "object" &&
    (body as { error?: unknown }).error === "BOTS_UNAVAILABLE"
  ) {
    return false;
  }
  if (typeof contentType === "string" && contentType.toLowerCase().includes("text/html")) {
    return false;
  }
  return true;
}
