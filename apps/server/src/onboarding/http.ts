/**
 * HTTP endpoint for the Uno Work 2.0 onboarding on a cloud computer (owner
 * sessions only, like all other `/api/manager/*` routes):
 *
 * - `POST /api/manager/onboarding/setup-scan`
 *   Body: `{ consent: true }`
 *   Returns: `SetupScanV1` — how the coding agents are set up here (rules,
 *   skills, MCP server shapes, memory, sign-in state, permission habits),
 *   secret-free and redacted, <= 200 KB (`setupScanner.ts`).
 *
 * Same contract, budget and errors as the Mac server's route
 * (`apps/server2/src/onboarding/http.ts`): without it Step 4 of the onboarding
 * gets a 404 from every cloud computer. Scan outputs are never logged.
 *
 * @module onboarding/http
 */
import { Data, Effect } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";

import { authenticateOwnerSession, respondToAuthError } from "../manager/http.ts";
import { runSetupScan, SETUP_SCAN_PATH, type SetupScanV1 } from "./setupScanner.ts";

export const ONBOARDING_SETUP_SCAN_PATH = SETUP_SCAN_PATH;
/** The client gives up at 20 s; the scanner itself stops starting reads ~3 s earlier. */
export const SETUP_SCAN_HTTP_TIMEOUT_MS = 15_000;
const SETUP_SCAN_READ_MARGIN_MS = 3_000;

const json = (body: unknown, status = 200) => HttpServerResponse.jsonUnsafe(body, { status });

const readJsonBody = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const parsed = yield* request.json.pipe(Effect.orElseSucceed(() => null));
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
});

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

class SetupScanFailed extends Data.TaggedError("SetupScanFailed")<{
  readonly message: string;
}> {}

export const onboardingSetupScanRouteLayer = HttpRouter.add(
  "POST",
  ONBOARDING_SETUP_SCAN_PATH,
  Effect.gen(function* () {
    yield* authenticateOwnerSession;
    const body = yield* readJsonBody;

    const result = yield* Effect.tryPromise({
      try: () => handleSetupScanPayload(body),
      catch: (cause) =>
        new SetupScanFailed({
          message: cause instanceof Error ? cause.message : String(cause),
        }),
    }).pipe(
      Effect.catchTag("SetupScanFailed", () =>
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

export const onboardingRouteLayers = [onboardingSetupScanRouteLayer] as const;
