import { afterEach, describe, expect, it, vi } from "vitest";

import { TASK_STATUS_LABEL } from "../components/uno2/BotTaskTrace";
import { HAND_PROTOCOL_V1 } from "./handProtocol";
import {
  botHandIdForComputer,
  classifyComputerForBot,
  computerHostNamesMatch,
  handLabel,
  mergeLocalHelperComputers,
  withoutSignInConnections,
} from "./useUno2Computers";

describe("the personal cloud session is never a computer", () => {
  it("leaves the plan's sign-in connection out of the account's computers", () => {
    const rows = [
      { environmentId: "env-mac", label: "MacBook" },
      { environmentId: "env-session", label: "Personal cloud session" },
      { environmentId: null, label: "Asleep box" },
    ];
    expect(withoutSignInConnections(rows, ["env-session"]).map((row) => row.label)).toEqual([
      "MacBook",
      "Asleep box",
    ]);
    expect(withoutSignInConnections(rows, [])).toBe(rows);
  });

  it("names the place a plan's task runs as Uno cloud, never token-vm", () => {
    expect(handLabel("token-vm")).toBe("Uno cloud");
    expect(handLabel("computer:token-vm")).toBe("Uno cloud");
    expect(handLabel("ephemeral")).toBe("Uno cloud");
    expect(
      handLabel("computer:42", [{ id: "a", name: "Office", environmentId: null, boxId: 42 }]),
    ).toBe("Office");
    expect(
      handLabel("computer:helper-7", [
        {
          id: "env-mac",
          name: "Mikhail’s MacBook Air (2)",
          environmentId: "env-mac",
          boxId: null,
          aliasIds: ["helper-7"],
        },
      ]),
    ).toBe("Mikhail’s MacBook Air (2)");
  });

  it("calls a task waiting for room in Uno cloud calmly", () => {
    expect(TASK_STATUS_LABEL.queued).toBe("Waiting in line");
  });
});

describe("deduplicating the same Mac between Work daemon and My computers helper", () => {
  it("matches macOS ComputerName (with apostrophe & Bonjour counter) against LocalHostName", () => {
    expect(computerHostNamesMatch("Mikhail’s MacBook Air (2)", "Mikhails-MacBook-Air")).toBe(true);
    expect(computerHostNamesMatch("Mikhail's MacBook Air (2)", "Mikhails-MacBook-Air.local")).toBe(
      true,
    );
    expect(computerHostNamesMatch("Mikhail’s MacBook Air (2)", "Mikhails-MacBook-Air-2")).toBe(
      true,
    );
    expect(computerHostNamesMatch("Mikhail’s MacBook Air", "Mikhails-MacBook-Pro")).toBe(false);
  });

  it("folds a matching local-helper into the daemon entry while keeping distinct Macs separate", () => {
    const merged = mergeLocalHelperComputers(
      [
        {
          computer: {
            id: "env-mac-air",
            name: "Mikhail’s MacBook Air (2)",
            kind: "mac",
            status: "online",
            protocol: HAND_PROTOCOL_V1,
            serverVersion: "0.0.210",
            detail: "Uno Work runs here",
            capabilities: ["exec", "files"],
            environmentId: "env-mac-air",
            boxId: null,
            source: "daemon",
          },
          os: "darwin",
          arch: "arm64",
        },
        {
          computer: {
            id: "env-box-1",
            name: "uno-work",
            kind: "cloud_vm",
            status: "online",
            protocol: HAND_PROTOCOL_V1,
            serverVersion: "0.0.210",
            detail: "4 vCPU · 8 GB",
            capabilities: ["exec", "files"],
            environmentId: "env-box-1",
            boxId: 142,
            source: "daemon",
          },
          os: "linux",
          arch: "x64",
        },
      ],
      [
        {
          id: "helper-mac-1",
          name: "Mikhails-MacBook-Air",
          os: "darwin",
          arch: "arm64",
          online: true,
        },
        {
          id: "helper-mac-pro",
          name: "Mikhails-MacBook-Pro",
          os: "darwin",
          arch: "arm64",
          online: true,
        },
      ],
    );

    expect(merged.map((comp) => comp.name)).toEqual([
      "Mikhail’s MacBook Air (2)",
      "uno-work",
      "Mikhails-MacBook-Pro",
    ]);
    expect(merged[0]?.aliasIds).toEqual(["helper-mac-1"]);
  });

  it("never merges when OS or arch differs", () => {
    const merged = mergeLocalHelperComputers(
      [
        {
          computer: {
            id: "env-mac-arm",
            name: "Mikhail’s MacBook Air",
            kind: "mac",
            status: "online",
            protocol: HAND_PROTOCOL_V1,
            serverVersion: "0.0.210",
            detail: "Connected",
            capabilities: ["exec", "files"],
            environmentId: "env-mac-arm",
            boxId: null,
            source: "daemon",
          },
          os: "darwin",
          arch: "arm64",
        },
      ],
      [
        {
          id: "helper-mac-intel",
          name: "Mikhails-MacBook-Air",
          os: "darwin",
          arch: "x64",
          online: true,
        },
      ],
    );

    expect(merged).toHaveLength(2);
  });

  it("classifies cloud boxes and connected personal Macs as selectable, while keeping raw local UUIDs hidden from bots", () => {
    const cloudBox = { id: "env-box", boxId: 142, source: "daemon" as const };
    const helperOnly = {
      id: "10",
      boxId: null,
      source: "local-helper" as const,
      helperComputerId: "10",
      connectedViaHelper: true,
    };
    const mergedMac = {
      id: "550e8400-e29b-41d4-a716-446655440000",
      boxId: null,
      source: "daemon" as const,
      aliasIds: ["helper-10"],
      helperComputerId: "helper-10",
      connectedViaHelper: true,
    };
    const mergedMacWithoutHelperId = {
      id: "550e8400-e29b-41d4-a716-446655440000",
      boxId: null,
      source: "daemon" as const,
      connectedViaHelper: true,
    };
    const localUuidOnly = {
      id: "550e8400-e29b-41d4-a716-446655440000",
      boxId: null,
      source: "daemon" as const,
    };

    expect(classifyComputerForBot(cloudBox)).toBe("cloud");
    expect(botHandIdForComputer(cloudBox)).toBe("computer:142");

    expect(classifyComputerForBot(helperOnly)).toBe("personal_mac");
    expect(botHandIdForComputer(helperOnly)).toBe("computer:10");

    expect(classifyComputerForBot(mergedMac)).toBe("personal_mac");
    expect(botHandIdForComputer(mergedMac)).toBe("computer:helper-10");

    // Never leaks raw local daemon UUID even if connectedViaHelper is true
    expect(classifyComputerForBot(mergedMacWithoutHelperId)).toBe("personal_mac");
    expect(botHandIdForComputer(mergedMacWithoutHelperId)).toBeNull();

    expect(classifyComputerForBot(localUuidOnly)).toBe("local_only");
    expect(botHandIdForComputer(localUuidOnly)).toBeNull();
  });
});

describe("sample computers gate", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  async function loadComputersForSearch(search: string) {
    vi.resetModules();
    vi.stubGlobal("window", { location: { search } });
    return await import("./useUno2Computers");
  }

  it("never shows sample computers without ?demo=1, even with no account and no machines", async () => {
    const mod = await loadComputersForSearch("");
    expect(mod.shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: false })).toBe(
      false,
    );
    expect(mod.shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: true })).toBe(
      false,
    );
    expect(mod.shouldShowSampleComputers({ liveComputerCount: 1, accountConnected: false })).toBe(
      false,
    );
  });

  it("shows sample computers in ?demo=1 only when no real machines or account are connected", async () => {
    const mod = await loadComputersForSearch("?demo=1");
    expect(mod.shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: false })).toBe(
      true,
    );
    expect(mod.shouldShowSampleComputers({ liveComputerCount: 1, accountConnected: false })).toBe(
      false,
    );
    expect(mod.shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: true })).toBe(
      false,
    );
  });
});
