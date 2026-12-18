/**
 * HTTP endpoint for Uno Work 2.0 Canonical Onboarding local metadata scan
 * (owner sessions only, like all other `/api/manager/*` routes):
 *
 * - `POST /api/manager/onboarding/scan`
 *   Body: `{ consent: true, include_cli_history?: boolean, include_projects?: boolean, environment_id?: string, environment_label?: string, environment_kind?: "mac" | "cloud_vm" | "vps" }`
 *   Returns: `OnboardingScanManifestV1` (strictly metadata-only + `scan_audit`, <= 64 KB).
 *
 * Explicit `consent: true` is REQUIRED before touching any directory or CLI
 * history metadata. Scan outputs are never logged.
 *
 * @module onboarding/http
 */
import * as os from "node:os";

import { Data, Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import {
  runOnboardingScan,
  type OnboardingEnvironmentKind,
  type OnboardingScanManifestV1,
} from "./onboardingScanner.ts";

export const ONBOARDING_SCAN_PATH = "/api/manager/onboarding/scan";
const SCAN_HTTP_TIMEOUT_MS = 25_000;

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });

const readJsonBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const parsed = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
});

function detectEnvironmentKind(raw: unknown): OnboardingEnvironmentKind {
  if (raw === "mac" || raw === "cloud_vm" || raw === "vps") return raw;
  if (process.platform === "darwin") return "mac";
  if (process.env["UNO_BOX_ID"] || process.env["UNO_BOX_TOKEN"]) return "cloud_vm";
  return "vps";
}

function optionalTrimmedString(value: unknown, maxLen = 120): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed.slice(0, maxLen) : null;
}

function readConsentFlag(
  body: Record<string, unknown>,
  canonicalKey: string,
  legacyKey: string,
): boolean {
  if (typeof body[canonicalKey] === "boolean") return body[canonicalKey];
  if (typeof body[legacyKey] === "boolean") return body[legacyKey];
  return true;
}

export interface OnboardingScanRequestInput {
  readonly consent: unknown;
  readonly include_cli_history?: unknown;
  readonly include_projects?: unknown;
  /** Legacy client aliases kept for backwards compatibility. */
  readonly read_cli_history?: unknown;
  readonly scan_projects?: unknown;
  readonly environment_id?: unknown;
  readonly environment_label?: unknown;
  readonly environment_kind?: unknown;
}

export async function handleOnboardingScanPayload(
  body: Record<string, unknown>,
  defaults: {
    readonly environmentId: string;
    readonly environmentLabel: string;
    readonly homeDir?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
  },
): Promise<{
  readonly status: number;
  readonly body: OnboardingScanManifestV1 | { readonly error: string; readonly code: string };
}> {
  if (body["consent"] !== true) {
    return {
      status: 400,
      body: {
        code: "CONSENT_REQUIRED",
        error: "Explicit consent (consent: true) is required before scanning workspace metadata.",
      },
    };
  }

  const environmentId =
    optionalTrimmedString(body["environment_id"], 120) ?? defaults.environmentId;
  const environmentLabel =
    optionalTrimmedString(body["environment_label"], 120) ?? defaults.environmentLabel;
  const environmentKind = detectEnvironmentKind(body["environment_kind"]);
  const includeCliHistory = readConsentFlag(body, "include_cli_history", "read_cli_history");
  const includeProjects = readConsentFlag(body, "include_projects", "scan_projects");

  const manifest = await runOnboardingScan({
    environmentId,
    environmentLabel,
    environmentKind,
    includeCliHistory,
    includeProjects,
    ...(defaults.homeDir !== undefined ? { homeDir: defaults.homeDir } : {}),
    ...(defaults.env !== undefined ? { env: defaults.env } : {}),
    timeoutMs: SCAN_HTTP_TIMEOUT_MS,
  });

  return { status: 200, body: manifest };
}

class OnboardingScanError extends Data.TaggedError("OnboardingScanError")<{
  readonly message: string;
}> {}

export const onboardingScanRouteLayer = HttpRouter.add(
  "POST",
  ONBOARDING_SCAN_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const body = yield* readJsonBody;
    const serverEnv = yield* ServerEnvironment;
    const descriptor = yield* serverEnv.getDescriptor;

    const result = yield* Effect.tryPromise({
      try: () =>
        handleOnboardingScanPayload(body, {
          environmentId: String(descriptor.environmentId),
          environmentLabel: descriptor.label || os.hostname() || "This computer",
        }),
      catch: (cause) =>
        new OnboardingScanError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.catchTag("OnboardingScanError", () =>
        Effect.succeed({
          status: 500,
          body: {
            code: "SCAN_FAILED",
            error: "Onboarding metadata scan failed unexpectedly.",
          },
        }),
      ),
    );

    return json(result.body, result.status);
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const onboardingRouteLayers = [onboardingScanRouteLayer] as const;
