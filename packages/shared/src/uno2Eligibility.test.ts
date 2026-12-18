import { describe, expect, it } from "vitest";

import {
  isUno2BotsProbeEligible,
  isUno2ForceAllowedByEnv,
  UNO2_ALLOW_ENV_VAR,
} from "./uno2Eligibility.ts";

describe("isUno2ForceAllowedByEnv", () => {
  it("returns true only for truthy dev override values", () => {
    expect(isUno2ForceAllowedByEnv({})).toBe(false);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "0" })).toBe(false);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "false" })).toBe(false);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "" })).toBe(false);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "1" })).toBe(true);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: "true" })).toBe(true);
    expect(isUno2ForceAllowedByEnv({ [UNO2_ALLOW_ENV_VAR]: " YES " })).toBe(true);
  });
});

describe("isUno2BotsProbeEligible", () => {
  it("allows accounts when console does not answer 404/401/403", () => {
    expect(isUno2BotsProbeEligible({ status: 200, contentType: "application/json" })).toBe(true);
    expect(isUno2BotsProbeEligible({ status: 204 })).toBe(true);
    expect(isUno2BotsProbeEligible({ status: 502, contentType: "application/json" })).toBe(true);
    expect(isUno2BotsProbeEligible({ status: 503, body: { error: "UPSTREAM_RESTARTING" } })).toBe(
      true,
    );
  });

  it("denies accounts on 404, 401, 403, local network failure, or SPA HTML fallback", () => {
    expect(isUno2BotsProbeEligible({ status: 404, body: { error: "NOT_FOUND" } })).toBe(false);
    expect(isUno2BotsProbeEligible({ status: 401, body: { error: "UNAUTHORIZED" } })).toBe(false);
    expect(isUno2BotsProbeEligible({ status: 403, body: { error: "FORBIDDEN" } })).toBe(false);
    expect(isUno2BotsProbeEligible({ status: 503, body: { error: "BOTS_UNAVAILABLE" } })).toBe(
      false,
    );
    expect(isUno2BotsProbeEligible({ status: 200, contentType: "text/html; charset=utf-8" })).toBe(
      false,
    );
    expect(isUno2BotsProbeEligible({ status: 0 })).toBe(false);
  });
});
