import { DEFAULT_SERVER_SETTINGS, type ServerSettings } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  autoUpdatedConnections,
  connectionEnvironment,
  isLookDue,
  nextLookAfter,
} from "./agentAutoUpdate.ts";

const MINUTE = 60_000;

const withInstances = (instances: Record<string, unknown>): ServerSettings =>
  ({ ...DEFAULT_SERVER_SETTINGS, providerInstances: instances }) as unknown as ServerSettings;

const ids = (settings: ServerSettings) =>
  autoUpdatedConnections("claude", settings).map(({ instanceId }) => instanceId);

describe("autoUpdatedConnections", () => {
  it("is the main connection, then further accounts on the same CLI", () => {
    expect(ids(DEFAULT_SERVER_SETTINGS)).toEqual(["claudeAgent"]);
    expect(
      ids(
        withInstances({
          second: { driver: "claudeAgent", config: {} },
          claudeAgent: { driver: "claudeAgent", config: { binaryPath: "claude" } },
          other: { driver: "codex", config: {} },
        }),
      ),
    ).toEqual(["claudeAgent", "second"]);
  });

  it("leaves out a connection that is off or has a path of its own", () => {
    expect(
      ids(
        withInstances({
          claudeAgent: { driver: "claudeAgent", config: { binaryPath: "/opt/claude" } },
          off: { driver: "claudeAgent", enabled: false, config: {} },
          offInConfig: { driver: "claudeAgent", config: { enabled: false } },
        }),
      ),
    ).toEqual([]);
  });
});

describe("connectionEnvironment", () => {
  it("looks for the CLI where the chats do: the daemon's PATH as it is, or the connection's own", () => {
    const [main] = autoUpdatedConnections("claude", DEFAULT_SERVER_SETTINGS);
    expect(connectionEnvironment(main!.instance).PATH).toBe(process.env.PATH);
    const own = { name: "PATH", value: "/opt/mine/bin", sensitive: false };
    expect(connectionEnvironment({ ...main!.instance, environment: [own] }).PATH).toBe(
      "/opt/mine/bin",
    );
  });
});

describe("when to look", () => {
  it("goes by the clock: due after a sleep, and not lost when the clock is set back", () => {
    const now = 1_000_000_000_000;
    const next = nextLookAfter("current", now);
    expect(isLookDue(next, now + 29 * MINUTE)).toBe(false);
    expect(isLookDue(next, now + 30 * MINUTE)).toBe(true);
    expect(isLookDue(next, now - 5 * 60 * MINUTE)).toBe(true);
  });

  it("comes back soon when the other daemon is at work", () => {
    expect(nextLookAfter("busy", 0)).toBe(2 * MINUTE);
  });
});
