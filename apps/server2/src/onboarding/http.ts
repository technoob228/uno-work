/**
 * HTTP endpoints for Uno Work 2.0 Canonical Onboarding & Handover Inventory
 * (owner sessions only, like all other `/api/manager/*` routes):
 *
 * - `POST /api/manager/onboarding/scan`
 *   Body: `{ consent: true, include_cli_history?: boolean, read_cli_history?: boolean, include_projects?: boolean, scan_projects?: boolean, environment_id?: string, environment_label?: string, environment_kind?: "mac" | "cloud_vm" | "vps" }`
 *   Returns: `OnboardingScanManifestV1` (strictly metadata-only + `scan_audit`, <= 64 KB).
 *
 * - `POST /api/manager/onboarding/inventory`
 *   Body: `{ include_uno_chats?: boolean, include_cli_history?: boolean, read_cli_history?: boolean, idle_days?: number, max_deep_chats?: number }`
 *   Returns: `HandoverInventoryResponse` (strictly read-only, secret-redacted, <= 2 KB excerpt per deep thread).
 *
 * Scan and inventory outputs are never logged.
 *
 * @module onboarding/http
 */
import * as os from "node:os";

import { Data, Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { AutomationsService } from "../automations/AutomationsService.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  collectHandoverInventory,
  resolveBooleanField,
  type CollectHandoverInventoryOptions,
  type HandoverInventoryRequest,
  type HandoverInventoryResponse,
} from "./handoverInventory.ts";
import {
  runOnboardingScan,
  type OnboardingEnvironmentKind,
  type OnboardingScanManifestV1,
} from "./onboardingScanner.ts";

export const ONBOARDING_SCAN_PATH = "/api/manager/onboarding/scan";
export const ONBOARDING_INVENTORY_PATH = "/api/manager/onboarding/inventory";
const SCAN_HTTP_TIMEOUT_MS = 25_000;
export const INVENTORY_HTTP_TIMEOUT_MS = 22_000;
const AUTOMATIONS_LIST_TIMEOUT_MS = 4_000;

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

export interface OnboardingScanRequestInput {
  readonly consent: unknown;
  readonly include_cli_history?: unknown;
  readonly read_cli_history?: unknown;
  readonly include_projects?: unknown;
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
  const includeCliHistory = resolveBooleanField(
    body,
    "include_cli_history",
    "read_cli_history",
    true,
  );
  const includeProjects = resolveBooleanField(body, "include_projects", "scan_projects", true);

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

export function handleOnboardingInventoryPayload(
  body: Record<string, unknown>,
  options: Omit<CollectHandoverInventoryOptions, "request">,
): Effect.Effect<
  { readonly status: number; readonly body: HandoverInventoryResponse },
  never,
  SqlClient.SqlClient
> {
  return collectHandoverInventory({
    ...options,
    request: body as HandoverInventoryRequest,
  }).pipe(Effect.map((inventory) => ({ status: 200, body: inventory })));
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

export function runHandoverInventoryWithTimeout<R>(
  effect: Effect.Effect<HandoverInventoryResponse, never, R>,
  timeoutMs = INVENTORY_HTTP_TIMEOUT_MS,
): Effect.Effect<
  | { readonly status: 200; readonly body: HandoverInventoryResponse }
  | { readonly status: 504; readonly body: { readonly code: string; readonly error: string } },
  never,
  R
> {
  return effect.pipe(
    Effect.timeoutOption(timeoutMs),
    Effect.map((result) =>
      Option.isSome(result)
        ? { status: 200 as const, body: result.value }
        : {
            status: 504 as const,
            body: {
              code: "INVENTORY_TIMEOUT",
              error: "Handover inventory collection timed out.",
            },
          },
    ),
  );
}

export const onboardingInventoryRouteLayer = HttpRouter.add(
  "POST",
  ONBOARDING_INVENTORY_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const body = yield* readJsonBody;
    const serverEnv = yield* ServerEnvironment;
    const config = yield* ServerConfig;
    const settingsService = yield* ServerSettingsService;
    const automationsService = yield* AutomationsService;
    const sqlOption = yield* Effect.serviceOption(SqlClient.SqlClient);

    if (Option.isNone(sqlOption)) {
      return json(
        {
          code: "INVENTORY_UNAVAILABLE",
          error: "Local SQLite store is unavailable for handover inventory.",
        },
        503,
      );
    }

    const descriptor = yield* serverEnv.getDescriptor;
    const settings = yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));

    const result = yield* runHandoverInventoryWithTimeout(
      collectHandoverInventory({
        request: body as HandoverInventoryRequest,
        environmentId: String(descriptor.environmentId),
        computerName: descriptor.label || os.hostname() || "This computer",
        boxId: settings?.uno?.boxId ?? null,
        stateDir: config.stateDir,
        listAutomations: () =>
          automationsService.list.pipe(
            Effect.timeoutOption(AUTOMATIONS_LIST_TIMEOUT_MS),
            Effect.map((listResult) =>
              Option.isSome(listResult) && listResult.value.available
                ? listResult.value.automations
                : [],
            ),
            Effect.catchCause(() => Effect.succeed([])),
          ),
      }).pipe(Effect.provideService(SqlClient.SqlClient, sqlOption.value)),
    );

    return json(result.body, result.status);
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const onboardingRouteLayers = [
  onboardingScanRouteLayer,
  onboardingInventoryRouteLayer,
] as const;
