/**
 * HTTP endpoints for Uno Work 2.0 Canonical Onboarding & Handover Inventory
 * (owner sessions only, like all other `/api/manager/*` routes):
 *
 * - `POST /api/manager/onboarding/scan`
 *   Body: `{ consent: true, include_cli_history?: boolean, read_cli_history?: boolean, include_projects?: boolean, scan_projects?: boolean, environment_id?: string, environment_label?: string, environment_kind?: "mac" | "cloud_vm" | "vps" }`
 *   Returns: `OnboardingScanManifestV1` (strictly metadata-only + `scan_audit`, <= 64 KB).
 *
 * - `POST /api/manager/onboarding/inventory`
 * - `GET /api/manager/onboarding/rhythm`
 *   Body: `{ include_uno_chats?: boolean, include_cli_history?: boolean, read_cli_history?: boolean, idle_days?: number, max_deep_chats?: number }`
 *   Returns: `HandoverInventoryResponse` (strictly read-only, secret-redacted, <= 2 KB excerpt per deep thread).
 *
 * - `POST /api/manager/onboarding/setup-scan`
 *   Body: `{ consent: true }`
 *   Returns: `SetupScanV1` — how the coding agents are set up here (rules,
 *   skills, MCP server shapes, memory, sign-in state, permission habits),
 *   secret-free and redacted, <= 200 KB (`setupScanner.ts`).
 *
 * - `POST /api/manager/onboarding/carry` — the assistant's memory and time
 *   schedules go to the main bot and back (`assistantCarry.ts`).
 *
 * Scan, inventory and carry outputs are never logged.
 *
 * @module onboarding/http
 */
import * as os from "node:os";
import * as path from "node:path";

import { ASSISTANT_PROJECT_ID, ProjectId } from "@t3tools/contracts";
import { Data, Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import {
  AutomationsService,
  type AutomationsServiceShape,
} from "../automations/AutomationsService.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import { ASSISTANT_INSTRUCTIONS_TEMPLATE } from "../manager/Layers/AssistantService.ts";
import { callMachineConsole, readWorkMachineIdentity } from "../manager/workConsole.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import {
  assistantHomeDir,
  carryStep,
  lookAtCarry,
  makeOldSchedules,
  ONBOARDING_CARRY_PATH,
  readCarriedMemory,
  rememberedFile,
} from "./assistantCarry.ts";
import { readChatRhythms } from "./chatRhythm.ts";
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
import { ScheduleCarry } from "./scheduleCarry.ts";
import { runSetupScan, SETUP_SCAN_PATH, type SetupScanV1 } from "./setupScanner.ts";

export const ONBOARDING_SCAN_PATH = "/api/manager/onboarding/scan";
export const ONBOARDING_INVENTORY_PATH = "/api/manager/onboarding/inventory";
export const ONBOARDING_RHYTHM_PATH = "/api/manager/onboarding/rhythm";
const SCAN_HTTP_TIMEOUT_MS = 25_000;
export const INVENTORY_HTTP_TIMEOUT_MS = 22_000;
export const ONBOARDING_SETUP_SCAN_PATH = SETUP_SCAN_PATH;
/** The client gives up at 20 s; the scanner itself stops starting reads ~3 s earlier. */
export const SETUP_SCAN_HTTP_TIMEOUT_MS = 15_000;
const SETUP_SCAN_READ_MARGIN_MS = 3_000;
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

export async function handleSetupScanPayload(
  body: Record<string, unknown>,
  defaults: {
    readonly homeDir?: string;
    readonly env?: Readonly<Record<string, string | undefined>>;
    readonly timeoutMs?: number;
    readonly skipSqlite?: boolean;
  } = {},
): Promise<{
  readonly status: number;
  readonly body: SetupScanV1 | { readonly error: string; readonly code: string };
}> {
  if (body["consent"] !== true) {
    return {
      status: 400,
      body: {
        code: "CONSENT_REQUIRED",
        error: "Explicit consent (consent: true) is required before reading agent setup.",
      },
    };
  }

  const timeoutMs = defaults.timeoutMs ?? SETUP_SCAN_HTTP_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });
  const scan = runSetupScan({
    timeoutMs: Math.max(2_000, timeoutMs - SETUP_SCAN_READ_MARGIN_MS),
    ...(defaults.homeDir !== undefined ? { homeDir: defaults.homeDir } : {}),
    ...(defaults.env !== undefined ? { env: defaults.env } : {}),
    ...(defaults.skipSqlite ? { skipSqlite: true } : {}),
  });
  // The timeout may win; a late failure must not become an unhandled rejection.
  void scan.catch(() => undefined);
  try {
    const result = await Promise.race([scan, timedOut]);
    if (result === null) {
      return {
        status: 504,
        body: { code: "SETUP_SCAN_TIMEOUT", error: "Reading the agent setup timed out." },
      };
    }
    return { status: 200, body: result };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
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

export const onboardingSetupScanRouteLayer = HttpRouter.add(
  "POST",
  ONBOARDING_SETUP_SCAN_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const body = yield* readJsonBody;

    const result = yield* Effect.tryPromise({
      try: () => handleSetupScanPayload(body),
      catch: (cause) =>
        new OnboardingScanError({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.catchTag("OnboardingScanError", () =>
        Effect.succeed({
          status: 500,
          body: {
            code: "SETUP_SCAN_FAILED",
            error: "Reading the agent setup failed unexpectedly.",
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

const listedAutomations = (service: Pick<AutomationsServiceShape, "list">) =>
  service.list.pipe(
    Effect.timeoutOption(AUTOMATIONS_LIST_TIMEOUT_MS),
    Effect.map((listResult) =>
      Option.isSome(listResult) && listResult.value.available ? listResult.value.automations : [],
    ),
    Effect.catchCause(() => Effect.succeed([])),
  );

/** For the line in the sidebar that offers the entry: what the list of chats there doesn't say. */
export const onboardingRhythmRouteLayer = HttpRouter.add(
  "GET",
  ONBOARDING_RHYTHM_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const sqlOption = yield* Effect.serviceOption(SqlClient.SqlClient);
    if (Option.isNone(sqlOption)) return json({ code: "RHYTHM_UNAVAILABLE" }, 503);
    const rhythms = yield* readChatRhythms(
      yield* listedAutomations(yield* AutomationsService),
      Date.now(),
    ).pipe(Effect.provideService(SqlClient.SqlClient, sqlOption.value));
    const those = (is: "passes" | "barely") =>
      [...rhythms].flatMap(([threadId, rhythm]) => (rhythm[is] ? [threadId] : []));
    return json({ passes: those("passes"), barely: those("barely") });
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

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
        listAutomations: () => listedAutomations(automationsService),
      }).pipe(Effect.provideService(SqlClient.SqlClient, sqlOption.value)),
    );

    return json(result.body, result.status);
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

/** The steps of one computer go one after another, whichever window asks. */
let carrying: Promise<unknown> = Promise.resolve();
const oneCarryAtATime = <A>(work: () => Promise<A>): Promise<A> => {
  const next = carrying.then(work, work);
  carrying = next.catch(() => undefined);
  return next;
};

class CarryError extends Data.TaggedError("CarryError")<{ readonly cause: unknown }> {}

export const onboardingCarryRouteLayer = HttpRouter.add(
  "POST",
  ONBOARDING_CARRY_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const body = yield* readJsonBody;
    const config = yield* ServerConfig;
    const settings = yield* (yield* ServerSettingsService).getSettings.pipe(
      Effect.orElseSucceed(() => null),
    );
    const { client } = yield* AutomationsService;
    const project = yield* (yield* ProjectionSnapshotQuery)
      .getProjectShellById(ProjectId.make(ASSISTANT_PROJECT_ID))
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const descriptor = yield* (yield* ServerEnvironment).getDescriptor;
    const run = Effect.runPromiseWith(yield* Effect.context<never>());

    const identity = readWorkMachineIdentity(settings?.uno);
    const workspaceRoot = assistantHomeDir(
      Option.isSome(project) ? project.value.workspaceRoot : null,
    );
    const computerId = String(descriptor.environmentId);
    const old = makeOldSchedules({
      automations: {
        list: () => run(client.list),
        setEnabled: (id, enabled) => run(client.update(id, { enabled })),
        runs: (id) => run(client.runs(id, 100)),
        runNow: (id) => run(client.runNow(id)),
      },
      console:
        identity === null
          ? null
          : (method, at) =>
              run(
                callMachineConsole({
                  identity,
                  method,
                  path: at,
                  ...(method === "GET" ? {} : { body: {} }),
                }),
              ),
      boxId: identity?.boxId ?? 0,
      workspaceRoot,
    });
    const carry = new ScheduleCarry({
      file: path.join(config.stateDir, "onboarding", "carried-schedules.json"),
      computerId,
      old,
    });
    const answer = yield* Effect.tryPromise({
      try: () =>
        body["action"] === "look"
          ? lookAtCarry({
              present: Option.isSome(project),
              computerId,
              carry,
              old,
              memory: () =>
                readCarriedMemory({
                  workspaceRoot,
                  stateDir: config.stateDir,
                  template: ASSISTANT_INSTRUCTIONS_TEMPLATE,
                }),
              rememberedFile: rememberedFile(config.stateDir),
              withMemory: body["memory"] === true,
            })
          : oneCarryAtATime(() => carryStep(carry, body, rememberedFile(config.stateDir))),
      catch: (cause) => new CarryError({ cause }),
    }).pipe(Effect.catchTag("CarryError", () => Effect.succeed("failed" as const)));
    if (answer === "failed") {
      return json({ code: "CARRY_FAILED", error: "It didn’t work this time. Try again." }, 502);
    }
    return answer === null
      ? json({ code: "INVALID_REQUEST", error: "Unknown step." }, 400)
      : json(answer);
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const onboardingRouteLayers = [
  onboardingCarryRouteLayer,
  onboardingScanRouteLayer,
  onboardingSetupScanRouteLayer,
  onboardingInventoryRouteLayer,
  onboardingRhythmRouteLayer,
] as const;
