import type { MyComputerPairing } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  ADD_COMPUTER_START,
  type AddComputerEvent,
  addComputerFlow,
  addComputerOpen,
  addComputerState,
  addComputerStatusLine,
  currentPairing,
  ownComputerSpecs,
  PAIR_RETRY_MAX_MS,
  pairingIsDead,
  pairRetryDelayMs,
  UNAVAILABLE_LINE,
  withOwnComputerSpecs,
} from "./addComputer.logic";

const PAIRING: MyComputerPairing = {
  code: "7KQ2-M9XF",
  url: "https://app.uno4.work/c/7KQ2-M9XF",
  commands: {
    mac: "curl -fsSL https://app.uno4.work/c/7KQ2-M9XF | sh",
    linux: "(curl -fsSL https://app.uno4.work/c/7KQ2-M9XF) | sh",
    windows: 'irm "https://app.uno4.work/c/7KQ2-M9XF?ps=1" | iex',
  },
  expiresAt: "2026-12-21T18:15:00Z",
} as MyComputerPairing;

const base = {
  hostId: "env-cloud",
  commands: PAIRING.commands,
  failures: 0,
  progress: null,
  os: "mac" as const,
  connectedId: null,
  ranBefore: false,
  off: false,
};

const run = (...events: AddComputerEvent[]) => events.reduce(addComputerFlow, ADD_COMPUTER_START);

describe("the Add your computer row", () => {
  it("shows the command for the browser's system, and the others on a switch", () => {
    expect(addComputerState(base)).toEqual({
      kind: "command",
      command: PAIRING.commands.mac,
      wait: "waiting",
    });
    expect(addComputerState({ ...base, os: "windows" })).toMatchObject({
      command: PAIRING.commands.windows,
    });
    expect(addComputerState({ ...base, progress: { kind: "finishing" } })).toMatchObject({
      wait: "finishing",
    });
  });

  it("never shows a dead command", () => {
    // No code yet: the first ask is on its way, or the cloud computer isn't ready.
    expect(addComputerState({ ...base, commands: null })).toEqual({ kind: "preparing" });
    expect(addComputerState({ ...base, commands: null, failures: 2 })).toEqual({
      kind: "not-ready",
    });
    expect(addComputerState({ ...base, hostId: null })).toEqual({ kind: "not-ready" });
    // An expired code, or one a failed run used up, is being replaced.
    expect(addComputerState({ ...base, progress: { kind: "expired" } })).toEqual({
      kind: "preparing",
    });
    const usedUp = { kind: "failed", step: "install", message: "x", codeUsable: false } as const;
    expect(addComputerState({ ...base, progress: usedUp })).toEqual({ kind: "preparing" });
    expect(pairingIsDead(usedUp)).toBe(true);
    expect(pairingIsDead({ ...usedUp, codeUsable: true })).toBe(false);
    expect(pairingIsDead({ kind: "waiting" })).toBe(false);
  });

  it("a run that didn't finish asks for the command again, calmly", () => {
    const failed = { kind: "failed", step: null, message: null, codeUsable: true } as const;
    const again = addComputerState({ ...base, progress: failed });
    expect(again).toMatchObject({ kind: "command", wait: "again" });
    expect(addComputerState({ ...base, ranBefore: true })).toMatchObject({ wait: "again" });
    expect(addComputerStatusLine(again)).toBe("It didn’t finish. Run the command again.");
  });

  it("turns into the computer once it is online", () => {
    expect(
      addComputerState({ ...base, progress: { kind: "connected", computerId: "pc-1" } }),
    ).toEqual({ kind: "connected", computerId: "pc-1" });
    expect(addComputerState({ ...base, commands: null, connectedId: "pc-1" })).toEqual({
      kind: "connected",
      computerId: "pc-1",
    });
    expect(addComputerStatusLine({ kind: "connected", computerId: "pc-1" })).toBeNull();
  });

  it("an account that can't add a computer gets one calm line, not a retry loop", () => {
    const off = addComputerState({ ...base, commands: null, failures: 3, off: true });
    expect(off).toEqual({ kind: "unavailable" });
    expect(addComputerStatusLine(off)).toBe(UNAVAILABLE_LINE);
    // Not pushed open by default; opened by hand it says so.
    const start = ADD_COMPUTER_START;
    expect(addComputerOpen(start, { openByDefault: true, hasOwnComputer: false, off: true })).toBe(
      false,
    );
    const opened = addComputerFlow(start, { type: "open" });
    expect(
      addComputerOpen(opened, { openByDefault: false, hasOwnComputer: false, off: true }),
    ).toBe(true);
    // A computer already connected still shows as connected.
    expect(addComputerState({ ...base, off: true, connectedId: "pc-1" })).toMatchObject({
      kind: "connected",
    });
  });

  it("status lines are calm: no error words", () => {
    for (const state of [
      { kind: "preparing" },
      { kind: "not-ready" },
      { kind: "unavailable" },
      { kind: "command", command: "x", wait: "waiting" },
      { kind: "command", command: "x", wait: "finishing" },
    ] as const) {
      expect(addComputerStatusLine(state)).not.toMatch(/error|fail|couldn|can’t|cannot/i);
    }
  });
});

describe("asking for a code", () => {
  it("asks again on its own, slower each time, up to a calm pace", () => {
    expect(pairRetryDelayMs(0)).toBe(0);
    const delays = [1, 2, 3, 4, 5, 6].map(pairRetryDelayMs);
    expect(delays).toEqual([2_000, 4_000, 8_000, 15_000, PAIR_RETRY_MAX_MS, PAIR_RETRY_MAX_MS]);
  });

  it("a failed ask counts up, a code resets the count", () => {
    const failedTwice = run({ type: "ask-failed" }, { type: "ask-failed" }, { type: "retry" });
    expect(failedTwice.failures).toBe(2);
    expect(failedTwice.attempt).toBe(1);
    const paired = addComputerFlow(failedTwice, {
      type: "paired",
      host: "env-cloud",
      pairing: PAIRING,
    });
    expect(paired.failures).toBe(0);
    expect(currentPairing(paired, "env-cloud")).toBe(PAIRING);
    // A code from another cloud computer can't pair through this one.
    expect(currentPairing(paired, "env-other")).toBeNull();
  });

  it("a dead code is dropped; a failed run is remembered for the next command", () => {
    const paired = run({ type: "paired", host: "env-cloud", pairing: PAIRING });
    const expired = addComputerFlow(paired, { type: "code-dead", failedRun: false });
    expect(expired.code).toBeNull();
    expect(expired.ranBefore).toBe(false);
    const usedUp = addComputerFlow(paired, { type: "code-dead", failedRun: true });
    expect(usedUp.ranBefore).toBe(true);
  });

  it("connected closes the row; Add another opens it fresh", () => {
    const flow = run(
      { type: "paired", host: "env-cloud", pairing: PAIRING },
      { type: "connected", computerId: "pc-1" },
    );
    expect(flow.connectedId).toBe("pc-1");
    expect(flow.code).toBeNull();
    expect(addComputerOpen(flow, { openByDefault: true, hasOwnComputer: false, off: false })).toBe(
      false,
    );

    const another = addComputerFlow(flow, { type: "open" });
    expect(another.connectedId).toBeNull();
    expect(another.code).toBeNull();
    expect(
      addComputerOpen(another, { openByDefault: false, hasOwnComputer: true, off: false }),
    ).toBe(true);
  });

  it("open by itself in the browser until the person has a computer; hidden by hand stays hidden", () => {
    const start = ADD_COMPUTER_START;
    expect(addComputerOpen(start, { openByDefault: true, hasOwnComputer: false, off: false })).toBe(
      true,
    );
    expect(addComputerOpen(start, { openByDefault: true, hasOwnComputer: true, off: false })).toBe(
      false,
    );
    // The desktop app: only when asked for.
    expect(
      addComputerOpen(start, { openByDefault: false, hasOwnComputer: false, off: false }),
    ).toBe(false);
    const hidden = addComputerFlow(start, { type: "hide" });
    expect(
      addComputerOpen(hidden, { openByDefault: true, hasOwnComputer: false, off: false }),
    ).toBe(false);
  });
});

describe("the connected computer's row", () => {
  it("says what the computer is", () => {
    expect(ownComputerSpecs({ os: "darwin", arch: "arm64" })).toBe("macOS · Apple silicon");
    expect(ownComputerSpecs({ os: "darwin", arch: "x64" })).toBe("macOS · Intel");
    expect(ownComputerSpecs({ os: "windows", arch: "amd64" })).toBe("Windows · x64");
    expect(ownComputerSpecs({ os: "linux", arch: "aarch64" })).toBe("Linux · ARM");
    expect(ownComputerSpecs({ os: "linux", arch: "riscv64" })).toBe("Linux");
    expect(ownComputerSpecs({ os: "", arch: "" })).toBe("Your computer");
  });

  it("replaces the generic line on the person's own computers only", () => {
    const rows = [
      { id: "pc-1", specs: "Connected" },
      { id: "env-cloud", specs: "8 vCPU · 16 GB · 160 GB disk" },
    ];
    const next = withOwnComputerSpecs(rows, [{ id: "pc-1", os: "darwin", arch: "arm64" }]);
    expect(next.map((row) => row.specs)).toEqual([
      "macOS · Apple silicon",
      "8 vCPU · 16 GB · 160 GB disk",
    ]);
    expect(withOwnComputerSpecs(rows, [])).toBe(rows);
  });
});
