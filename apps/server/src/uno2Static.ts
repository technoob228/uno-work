/**
 * Uno Work 2.0 static directory selection and web-mode switch routes.
 *
 * - Classic UI lives in `staticDir` (`dist/client`, assets under `/assets/`).
 * - Uno Work 2.0 UI lives in `staticDir2` (`dist/client2`, assets under `/assets2/`).
 * - On desktop (`mode === "desktop"`), the desktop shell's `desktop-settings.json`
 *   owns the switch and signals 2.0 via `?uno2=1` (and subresource `Referer` /
 *   `/assets2/`). `settings.json` never overrides desktop mode.
 * - On web (`mode === "web"`, e.g. a cloud computer in browser), `ServerSettings.uno2Enabled`
 *   (persisted in that machine's `settings.json`, default `false`) decides which UI
 *   to serve.
 *
 * @module uno2Static
 */
import { Effect, Option } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/unstable/http";
import { isUno2ForceAllowedByEnv } from "@t3tools/shared/uno2Eligibility";

import { respondToAuthError } from "./auth/http.ts";
import { ServerAuth } from "./auth/Services/ServerAuth.ts";
import { resolveStaticDir2, ServerConfig, type RuntimeMode } from "./config.ts";
import { ServerSettingsService } from "./serverSettings.ts";

export interface SelectServerStaticDirInput {
  readonly mode: RuntimeMode;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly referer?: string | undefined;
  readonly uno2EnabledInSettings: boolean;
  readonly staticDir: string | undefined;
  readonly staticDir2: string | undefined;
}

export interface SelectServerStaticDirResult {
  readonly variant: "classic" | "uno2";
  readonly dir: string | undefined;
}

function refererRequestsUno2(referer: string | undefined): boolean {
  if (!referer) return false;
  try {
    return new URL(referer).searchParams.get("uno2") === "1";
  } catch {
    return false;
  }
}

/**
 * Pure static root selector for `staticAndDevRouteLayer`.
 *
 * Explicit asset prefixes (`/assets/` and `/assets2/`) always resolve to their
 * matching bundle so browser caches and mid-switch fetches never cross-contaminate.
 */
export function selectServerStaticDir(
  input: SelectServerStaticDirInput,
): SelectServerStaticDirResult {
  if (input.pathname.startsWith("/assets2/")) {
    return { variant: "uno2", dir: input.staticDir2 };
  }
  if (input.pathname.startsWith("/assets/")) {
    return { variant: "classic", dir: input.staticDir };
  }

  if (input.mode === "desktop") {
    const queryOverride = input.searchParams.get("uno2");
    if (queryOverride === "0") {
      return { variant: "classic", dir: input.staticDir };
    }
    if ((queryOverride === "1" || refererRequestsUno2(input.referer)) && input.staticDir2) {
      return { variant: "uno2", dir: input.staticDir2 };
    }
    return { variant: "classic", dir: input.staticDir };
  }

  if (input.uno2EnabledInSettings && input.staticDir2) {
    return { variant: "uno2", dir: input.staticDir2 };
  }
  return { variant: "classic", dir: input.staticDir };
}

const requireAuthenticatedHttpRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const serverAuth = yield* ServerAuth;
  yield* serverAuth.authenticateHttpRequest(request);
});

const resolveHasClient2 = Effect.gen(function* () {
  const config = yield* ServerConfig;
  if (config.staticDir2) return true;
  const discovered = yield* resolveStaticDir2().pipe(Effect.orElseSucceed(() => undefined));
  return Boolean(discovered);
});

export const uno2StatusRouteLayer = HttpRouter.add(
  "GET",
  "/api/uno2/status",
  Effect.gen(function* () {
    yield* requireAuthenticatedHttpRequest;
    const settingsService = yield* ServerSettingsService;
    const settings = yield* settingsService.getSettings.pipe(
      Effect.orElseSucceed(() => ({
        uno2Enabled: false,
        uno2FirstEnablePending: false,
      })),
    );
    const hasClient2 = yield* resolveHasClient2;
    return HttpServerResponse.jsonUnsafe(
      {
        enabled: settings.uno2Enabled === true,
        firstEnablePending: settings.uno2FirstEnablePending === true,
        forceEligible: isUno2ForceAllowedByEnv(process.env),
        hasClient2,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
);

export const uno2SwitchRouteLayer = HttpRouter.add(
  "POST",
  "/api/uno2/switch",
  Effect.gen(function* () {
    yield* requireAuthenticatedHttpRequest;
    const request = yield* HttpServerRequest.HttpServerRequest;
    const body = yield* request.json.pipe(Effect.catch(() => Effect.succeed(null)));
    if (
      body === null ||
      typeof body !== "object" ||
      typeof (body as { enabled?: unknown }).enabled !== "boolean"
    ) {
      return HttpServerResponse.jsonUnsafe(
        { error: 'Expected {"enabled": boolean}.' },
        { status: 400, headers: { "Cache-Control": "no-store" } },
      );
    }
    const nextEnabled = (body as { enabled: boolean }).enabled;
    const settingsService = yield* ServerSettingsService;
    const current = yield* settingsService.getSettings;
    const isFirstEnable = nextEnabled && !current.uno2HasEverBeenEnabled;
    const updated = yield* settingsService.updateSettings({
      uno2Enabled: nextEnabled,
      ...(isFirstEnable
        ? {
            uno2HasEverBeenEnabled: true,
            uno2FirstEnablePending: true,
          }
        : {}),
    });
    return HttpServerResponse.jsonUnsafe(
      {
        enabled: updated.uno2Enabled,
        firstEnablePending: updated.uno2FirstEnablePending,
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  }).pipe(
    Effect.catchTag("AuthError", respondToAuthError),
    Effect.catchTag("ServerSettingsError", (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: error.message },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        ),
      ),
    ),
  ),
);

export const uno2AckFirstEnableRouteLayer = HttpRouter.add(
  "POST",
  "/api/uno2/ack-first-enable",
  Effect.gen(function* () {
    yield* requireAuthenticatedHttpRequest;
    const settingsService = yield* ServerSettingsService;
    yield* settingsService.updateSettings({ uno2FirstEnablePending: false });
    return HttpServerResponse.jsonUnsafe(
      { ok: true },
      { headers: { "Cache-Control": "no-store" } },
    );
  }).pipe(
    Effect.catchTag("AuthError", respondToAuthError),
    Effect.catchTag("ServerSettingsError", (error) =>
      Effect.succeed(
        HttpServerResponse.jsonUnsafe(
          { error: error.message },
          { status: 500, headers: { "Cache-Control": "no-store" } },
        ),
      ),
    ),
  ),
);

export const uno2RouteLayers = [
  uno2StatusRouteLayer,
  uno2SwitchRouteLayer,
  uno2AckFirstEnableRouteLayer,
] as const;

export const readUno2EnabledSettingOption = Effect.gen(function* () {
  const settingsService = yield* Effect.serviceOption(ServerSettingsService);
  if (Option.isNone(settingsService)) return false;
  return yield* settingsService.value.getSettings.pipe(
    Effect.map((settings) => settings.uno2Enabled === true),
    Effect.orElseSucceed(() => false),
  );
});
