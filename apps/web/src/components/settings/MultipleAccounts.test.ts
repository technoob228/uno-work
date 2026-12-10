import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderInstanceConfig,
  type ServerProvider,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  defaultApiKeyEnvName,
  detectAuthTag,
  isAuthCapableDriver,
  MULTI_CONNECTION_DRIVERS,
  presetsForDriver,
  selectAdditionalConnections,
} from "./MultipleAccounts";

const antigravityDriver = ProviderDriverKind.make("antigravity");

function makeProvider(overrides: Partial<ServerProvider> = {}): ServerProvider {
  return {
    driver: antigravityDriver,
    instanceId: ProviderInstanceId.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.5.27",
    status: "ready",
    auth: { status: "authenticated", type: "google-keyring", label: "Google account" },
    checkedAt: "2026-12-10T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  };
}

describe("MultipleAccounts Antigravity support", () => {
  it("exposes Antigravity in the Add connection driver list with OAuth, API key, and Google Cloud presets", () => {
    expect(MULTI_CONNECTION_DRIVERS.some((option) => option.value === "antigravity")).toBe(true);
    expect(MULTI_CONNECTION_DRIVERS.some((option) => option.value === "uno")).toBe(false);
    expect(isAuthCapableDriver(antigravityDriver)).toBe(true);
    expect(presetsForDriver(antigravityDriver)).toEqual(["oauth", "apiKey", "vertex"]);
    expect(defaultApiKeyEnvName(antigravityDriver)).toBe("ANTIGRAVITY_GEMINI_API_KEY");
  });

  it("includes both the default Antigravity slot and additional Antigravity connections in the list", () => {
    const defaultSlot = makeProvider();
    const workSlot = makeProvider({
      instanceId: ProviderInstanceId.make("antigravity_account_work1234"),
      displayName: "Antigravity · Work",
      status: "error",
      auth: { status: "unauthenticated" },
    });
    const unoSlot = makeProvider({
      driver: ProviderDriverKind.make("uno"),
      instanceId: ProviderInstanceId.make("uno"),
    });

    const selected = selectAdditionalConnections([workSlot, unoSlot, defaultSlot], {});
    expect(selected.map((entry) => entry.instanceId)).toEqual([
      "antigravity",
      "antigravity_account_work1234",
    ]);
  });

  it("detects Google Cloud and Gemini API key tags on Antigravity connections", () => {
    const cloudConfig: ProviderInstanceConfig = {
      driver: antigravityDriver,
      enabled: true,
      environment: [
        { name: "ANTIGRAVITY_AUTH_METHOD", value: "agent-platform", sensitive: false },
        { name: "ANTIGRAVITY_GCP_PROJECT", value: "work-gcp", sensitive: false },
      ],
    };
    expect(detectAuthTag(makeProvider({ auth: { status: "unauthenticated" } }), cloudConfig)).toBe(
      "Google Cloud",
    );
    expect(
      detectAuthTag(
        makeProvider({ auth: { status: "authenticated", type: "gemini-api-key" } }),
        undefined,
      ),
    ).toBe("API key");
  });
});
