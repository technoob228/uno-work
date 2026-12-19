import { describe, expect, it } from "vitest";

import {
  isUno2BotsProbeEligible,
  isUno2ForceAllowedByEnv,
  UNO2_ALLOW_ENV_VAR,
} from "./uno2Eligibility.ts";

describe("isUno2ForceAllowedByEnv", () => {
  it("ignores UNO_WORK_ALLOW_UNO2 in packaged release builds", () => {
    const packagedRelease = { isPackaged: true, flavor: "release" as const };
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "1" }, packagedRelease)).toBe(false);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "true" }, packagedRelease)).toBe(false);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: " YES " }, packagedRelease)).toBe(false);
  });

  it("returns true for truthy override values in unpackaged runs and stage builds only", () => {
    const unpackagedRelease = { isPackaged: false, flavor: "release" as const };
    const packagedStage = { isPackaged: true, flavor: "stage" as const };
    const unpackagedStage = { isPackaged: false, flavor: "stage" as const };

    for (const ctx of [unpackagedRelease, packagedStage, unpackagedStage]) {
      expect(isUno2ForceAllowedByEnv({}, ctx)).toBe(false);
      expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "0" }, ctx)).toBe(false);
      expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "false" }, ctx)).toBe(false);
      expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "" }, ctx)).toBe(false);
      expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "1" }, ctx)).toBe(true);
      expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "true" }, ctx)).toBe(true);
      expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: " YES " }, ctx)).toBe(true);
    }
  });
});

describe("isUno2BotsProbeEligible", () => {
  it("allows accounts only on explicit HTTP 200 JSON responses with expected body shape", () => {
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: { ok: true },
      }),
    ).toBe(true);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json; charset=utf-8",
        body: { ok: true, service: "uno-fluid-bot", engine: "fluid", version: "0.7.0" },
      }),
    ).toBe(true);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/vnd.uno+json; charset=utf-8",
        body: { ok: true },
      }),
    ).toBe(true);
  });

  it("denies accounts on 401/403/404/429/5xx, 204, HTML, non-JSON, malformed body, or network failure", () => {
    // Explicit denial statuses
    expect(
      isUno2BotsProbeEligible({
        status: 404,
        contentType: "application/json",
        body: { error: "NOT_FOUND" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 401,
        contentType: "application/json",
        body: { error: "UNAUTHORIZED" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 403,
        contentType: "application/json",
        body: { error: "FORBIDDEN" },
      }),
    ).toBe(false);

    // Rate-limit and server errors (must NEVER grant eligibility)
    expect(
      isUno2BotsProbeEligible({
        status: 429,
        contentType: "application/json",
        body: { ok: true },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 500,
        contentType: "application/json",
        body: { error: "INTERNAL_ERROR" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 502,
        contentType: "application/json",
        body: { error: "BOTS_UPSTREAM_UNAVAILABLE" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 503,
        contentType: "application/json",
        body: { error: "BOTS_UNAVAILABLE" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 503,
        contentType: "application/json",
        body: { error: "UPSTREAM_RESTARTING" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 504,
        contentType: "application/json",
        body: { error: "BOTS_UPSTREAM_TIMEOUT" },
      }),
    ).toBe(false);
    expect(isUno2BotsProbeEligible({ status: 204, contentType: "application/json" })).toBe(false);
    expect(isUno2BotsProbeEligible({ status: 0 })).toBe(false);

    // Non-JSON / HTML / missing content-type on HTTP 200
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "text/html; charset=utf-8",
        body: "<!doctype html><html><body>Login</body></html>",
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "text/plain",
        body: { ok: true },
      }),
    ).toBe(false);
    expect(isUno2BotsProbeEligible({ status: 200, body: { ok: true } })).toBe(false);

    // Unexpected JSON body shapes on HTTP 200
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: "<html>not json</html>",
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: null,
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: {},
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: { ok: false },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: { ok: true, error: "SOMETHING" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: { ok: true, service: "" },
      }),
    ).toBe(false);
    expect(
      isUno2BotsProbeEligible({
        status: 200,
        contentType: "application/json",
        body: [{ ok: true }],
      }),
    ).toBe(false);
  });
});
