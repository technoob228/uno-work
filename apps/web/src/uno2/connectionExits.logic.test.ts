import type {
  NetworkState,
  ProviderInstanceId,
  ServerProvider,
  ServerSettings,
} from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  aiConnectionRows,
  botConnectionChoices,
  botConnectionValue,
  botHarnesses,
  CONNECTION_AUTOMATIC,
  connectionExitKept,
  connectionExitOptions,
  connectionExitPatch,
  connectionOverrides,
  connectionViaWords,
  defaultConnectionRow,
  directExitLabel,
  describeConnectionExit,
  driverOfHarness,
  driverOfSource,
} from "./connectionExits.logic";

const id = (value: string) => value as ProviderInstanceId;

function provider(input: {
  instanceId: string;
  driver: string;
  displayName?: string;
  auth?: "authenticated" | "unauthenticated";
  status?: "ready" | "warning" | "error" | "disabled";
}): ServerProvider {
  return {
    instanceId: input.instanceId,
    driver: input.driver,
    ...(input.displayName ? { displayName: input.displayName } : {}),
    enabled: true,
    installed: true,
    version: null,
    status: input.status ?? "ready",
    auth: { status: input.auth ?? "authenticated" },
  } as unknown as ServerProvider;
}

/** Without a known computer: never "this computer" (a browser has none). */
const DIRECT_LABEL = "Its computer's own internet";

const network = (patch: Partial<NetworkState> = {}): NetworkState =>
  ({
    available: true,
    tunnel: true,
    enabled: false,
    status: "off",
    exitId: null,
    exits: [
      {
        id: "uno-de",
        kind: "uno",
        label: "Germany",
        country: "DE",
        city: null,
        address: "185.1.1.1",
        latencyMs: null,
        online: true,
        addressType: "clean",
        protocols: [],
        note: null,
      },
      {
        id: "config-office",
        kind: "config",
        label: "Office VPN",
        country: null,
        city: null,
        address: null,
        latencyMs: null,
        online: true,
        addressType: "unknown",
        protocols: ["wireguard"],
      },
      {
        id: "uno-fr",
        kind: "uno",
        label: "France",
        country: "FR",
        city: null,
        address: null,
        latencyMs: null,
        online: false,
        addressType: "clean",
        protocols: [],
        note: "Soon",
      },
    ],
    computers: [],
    proxy: null,
    ...patch,
  }) as unknown as NetworkState;

describe("connectionExitOptions", () => {
  it("offers Automatic, the usable exits and this computer's internet", () => {
    expect(connectionExitOptions(network())).toEqual([
      { value: CONNECTION_AUTOMATIC, label: "Automatic" },
      { value: "uno-de", label: "Germany" },
      { value: "config-office", label: "Office VPN" },
      { value: "direct", label: DIRECT_LABEL },
    ]);
  });

  it("without the daemon: Automatic and direct only", () => {
    expect(connectionExitOptions(null).map((option) => option.value)).toEqual([
      CONNECTION_AUTOMATIC,
      "direct",
    ]);
  });
});

describe("describeConnectionExit", () => {
  it("reads inherit, direct, pinned and a removed exit", () => {
    expect(describeConnectionExit(undefined, network())).toEqual({
      label: "Automatic",
      state: "automatic",
    });
    expect(describeConnectionExit("inherit", network()).state).toBe("automatic");
    expect(describeConnectionExit("direct", network()).label).toBe(DIRECT_LABEL);
    expect(describeConnectionExit("uno-de", network())).toEqual({
      label: "Germany",
      state: "pinned",
    });
    expect(describeConnectionExit("proxy-gone", network())).toEqual({
      label: "Exit removed",
      state: "missing",
    });
  });

  it("doesn't call an exit removed before the daemon answers", () => {
    expect(describeConnectionExit("proxy-1", null).state).toBe("pinned");
  });
});

describe("aiConnectionRows", () => {
  const settings = {
    providerInstances: { codex_work: { driver: "codex", networkExitId: "uno-de" } },
  } as unknown as ServerSettings;

  it("lists signed-in defaults and every extra connection, skips Uno's own", () => {
    const rows = aiConnectionRows({
      providers: [
        provider({ instanceId: "claudeAgent", driver: "claudeAgent" }),
        provider({
          instanceId: "codex",
          driver: "codex",
          auth: "unauthenticated",
          status: "error",
        }),
        provider({ instanceId: "codex_work", driver: "codex", displayName: "Work" }),
        provider({ instanceId: "uno", driver: "uno" }),
      ],
      settings,
      network: network(),
    });
    expect(rows.map((row) => [row.instanceId, row.name, row.valueLabel])).toEqual([
      ["claudeAgent", "Claude", "Automatic"],
      ["codex_work", "Codex · Work", "Germany"],
    ]);
    expect(connectionOverrides(rows)).toBe(1);
    expect(defaultConnectionRow(rows, "claudeAgent")?.instanceId).toBe("claudeAgent");
    expect(defaultConnectionRow(rows, "codex")).toBeNull();
  });

  it("keeps a signed-out default that has its own exit", () => {
    const rows = aiConnectionRows({
      providers: [
        provider({
          instanceId: "gemini",
          driver: "gemini",
          auth: "unauthenticated",
          status: "error",
        }),
      ],
      settings: {
        providerInstances: { gemini: { driver: "gemini", networkExitId: "direct" } },
      } as unknown as ServerSettings,
      network: network(),
    });
    expect(rows.map((row) => row.value)).toEqual(["direct"]);
  });
});

describe("connectionExitPatch", () => {
  const settings = {
    providers: { claudeAgent: { enabled: true, binaryPath: "claude" } },
    providerInstances: {
      codex_work: { driver: "codex", displayName: "Work", networkExitId: "uno-de" },
    },
  } as unknown as ServerSettings;

  it("pins an extra connection and keeps the rest of its envelope", () => {
    const patch = connectionExitPatch({
      settings,
      instanceId: id("codex_work"),
      driver: "codex" as never,
      value: "config-office",
    });
    expect(patch.providerInstances?.[id("codex_work")]).toEqual({
      driver: "codex",
      displayName: "Work",
      networkExitId: "config-office",
    });
  });

  it("Automatic drops the field", () => {
    const patch = connectionExitPatch({
      settings,
      instanceId: id("codex_work"),
      driver: "codex" as never,
      value: CONNECTION_AUTOMATIC,
    });
    expect(patch.providerInstances?.[id("codex_work")]).toEqual({
      driver: "codex",
      displayName: "Work",
    });
  });

  it("a default connection carries its legacy settings into the envelope", () => {
    const patch = connectionExitPatch({
      settings,
      instanceId: id("claudeAgent"),
      driver: "claudeAgent" as never,
      value: "uno-de",
    });
    expect(patch.providerInstances?.[id("claudeAgent")]).toEqual({
      driver: "claudeAgent",
      enabled: true,
      config: { enabled: true, binaryPath: "claude" },
      networkExitId: "uno-de",
    });
    // The legacy slot goes back to defaults, as the v1 screen does.
    expect(patch.providers).toBeDefined();
  });
});

describe("connectionExitKept", () => {
  it("notices an older Uno Work that dropped the field", () => {
    const saved = {
      providerInstances: { codex: { driver: "codex" } },
    } as unknown as ServerSettings;
    expect(connectionExitKept(saved, id("codex"), "uno-de")).toBe(false);
    expect(connectionExitKept(saved, id("codex"), CONNECTION_AUTOMATIC)).toBe(true);
    const kept = {
      providerInstances: { codex: { driver: "codex", networkExitId: "uno-de" } },
    } as unknown as ServerSettings;
    expect(connectionExitKept(kept, id("codex"), "uno-de")).toBe(true);
    expect(connectionExitKept(undefined, id("codex"), "uno-de")).toBe(true);
  });
});

describe("connectionViaWords", () => {
  it("says the pinned exit, or on Automatic the computer's current one", () => {
    expect(connectionViaWords({ state: "pinned", valueLabel: "Germany" }, network())).toBe(
      "via Germany",
    );
    expect(connectionViaWords({ state: "automatic", valueLabel: "Automatic" }, network())).toBe(
      null,
    );
    expect(
      connectionViaWords(
        { state: "automatic", valueLabel: "Automatic" },
        network({ enabled: true, exitId: "config-office" }),
      ),
    ).toBe("via Office VPN");
    expect(connectionViaWords({ state: "missing", valueLabel: "Exit removed" }, network())).toBe(
      "exit removed",
    );
    expect(connectionViaWords(null, network())).toBe(null);
  });
});

describe("bots and subscriptions map to drivers", () => {
  it("harness and provider to the driver", () => {
    expect(driverOfHarness("claude")).toBe("claudeAgent");
    expect(driverOfHarness("codex")).toBe("codex");
    expect(driverOfSource("anthropic")).toBe("claudeAgent");
    expect(driverOfSource("openrouter")).toBeNull();
  });

  it("a bot uses Claude, plus what its rules name or imply", () => {
    expect(botHarnesses(undefined)).toEqual(["claude"]);
    expect(
      botHarnesses([{ harness: "gemini" }, { model: "gpt-6-luna" }, { model: "claude-opus" }]),
    ).toEqual(["claude", "gemini", "codex"]);
  });
});

describe("a bot's own AI connection on its computer", () => {
  const rows = aiConnectionRows({
    providers: [
      provider({ instanceId: "claudeAgent", driver: "claudeAgent" }),
      provider({ instanceId: "claude_work", driver: "claudeAgent", displayName: "Work" }),
      provider({ instanceId: "codex", driver: "codex" }),
    ],
    settings: {
      providerInstances: { claude_work: { driver: "claudeAgent", networkExitId: "uno-de" } },
    } as unknown as ServerSettings,
    network: network(),
  });
  const work = {
    task_type: "work",
    tier: "coder",
    model: "claude-opus-5-5",
    harness: "claude",
  } as const;

  it("old rules use the default connection; two Claude plans can be picked between", () => {
    const [claude] = botConnectionChoices([work], rows);
    expect(claude?.harness).toBe("claude");
    expect(claude?.selected?.instanceId).toBe("claudeAgent");
    expect(claude?.candidates.map((row) => row.instanceId)).toEqual(["claudeAgent", "claude_work"]);
    expect(claude?.missing).toBe(false);
    expect(claude?.pickable).toBe(true);
  });

  it("a bot on its own connection gets that connection and its exit", () => {
    const [claude] = botConnectionChoices([{ ...work, connection: "claude_work" }], rows);
    expect(claude?.selected?.instanceId).toBe("claude_work");
    expect(claude?.selected?.valueLabel).toBe("Germany");
  });

  it("a connection gone from the computer is said, not swapped for another", () => {
    const [claude] = botConnectionChoices([{ ...work, connection: "claude_old" }], rows);
    expect(claude?.selected).toBeNull();
    expect(claude?.missing).toBe(true);
  });

  it("no pick is offered for a harness none of the rules use", () => {
    const codexOnly = [{ task_type: "x", tier: "coder", model: "gpt-6-luna" } as const];
    const choices = botConnectionChoices(codexOnly, rows);
    expect(choices.find((choice) => choice.harness === "claude")?.pickable).toBe(false);
    expect(choices.find((choice) => choice.harness === "codex")?.pickable).toBe(true);
    expect(botConnectionChoices(undefined, rows)[0]?.pickable).toBe(true);
  });

  it("the default connection is stored as nothing", () => {
    expect(
      botConnectionValue({ instanceId: id("claudeAgent"), driver: "claudeAgent" as never }),
    ).toBe(null);
    expect(
      botConnectionValue({ instanceId: id("claude_work"), driver: "claudeAgent" as never }),
    ).toBe("claude_work");
  });
});

describe("directExitLabel", () => {
  it("names the computer, never 'this computer'", () => {
    const named = network({
      computers: [{ id: "env-1", name: "uno-work", current: true }] as never,
    });
    expect(directExitLabel(named)).toBe("uno-work's own internet");
    expect(directExitLabel(network())).toBe(DIRECT_LABEL);
    expect(directExitLabel(null)).toBe(DIRECT_LABEL);
  });
});
