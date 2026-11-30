import type { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  isEconomyGateHeld,
  releaseEconomyGate,
  resetEconomyGatesForTests,
} from "../../rpc/economyGate";
import {
  backgroundComputerMayDial,
  configureBackgroundComputers,
  waitBackgroundComputerAwake,
} from "./backgroundComputers";

const ENV = "env-bg" as EnvironmentId;
const background = { autoConnected: true, unoBoxId: 46356 };

afterEach(() => {
  configureBackgroundComputers(null);
  resetEconomyGatesForTests();
});

describe("backgroundComputerMayDial", () => {
  it("always lets an ordinary computer dial, without asking", async () => {
    const isBoxRunning = vi.fn(async () => false);
    configureBackgroundComputers({ isBoxRunning, isDeclined: () => true });
    expect(await backgroundComputerMayDial({ unoBoxId: 1 })).toBe(true);
    expect(await backgroundComputerMayDial(null)).toBe(true);
    expect(isBoxRunning).not.toHaveBeenCalled();
  });

  it("lets a background computer dial only while it runs", async () => {
    let running = false;
    configureBackgroundComputers({ isBoxRunning: async () => running, isDeclined: () => false });
    expect(await backgroundComputerMayDial(background)).toBe(false);
    running = true;
    expect(await backgroundComputerMayDial(background)).toBe(true);
  });

  it("doesn't dial when declined, when nobody can tell, or before the account is known", async () => {
    expect(await backgroundComputerMayDial(background)).toBe(false);
    configureBackgroundComputers({ isBoxRunning: async () => true, isDeclined: () => true });
    expect(await backgroundComputerMayDial(background)).toBe(false);
    configureBackgroundComputers({
      isBoxRunning: () => Promise.reject(new Error("offline")),
      isDeclined: () => false,
    });
    expect(await backgroundComputerMayDial(background)).toBe(false);
  });
});

describe("waitBackgroundComputerAwake", () => {
  it("holds the dial while asleep, asks again when the gate opens, and passes once awake", async () => {
    let running = false;
    let passed = false;
    configureBackgroundComputers({ isBoxRunning: async () => running, isDeclined: () => false });
    const wait = waitBackgroundComputerAwake(ENV, () => background).then(() => {
      passed = true;
    });
    await vi.waitFor(() => expect(isEconomyGateHeld(ENV)).toBe(true));
    // A click anywhere opens gates: a sleeping background computer stays asleep.
    releaseEconomyGate(ENV);
    await vi.waitFor(() => expect(isEconomyGateHeld(ENV)).toBe(true));
    expect(passed).toBe(false);
    running = true;
    releaseEconomyGate(ENV);
    await wait;
    expect(passed).toBe(true);
  });

  it("passes at once when the person opens the computer", async () => {
    let record: { autoConnected?: boolean; unoBoxId: number } = background;
    configureBackgroundComputers({ isBoxRunning: async () => false, isDeclined: () => false });
    const wait = waitBackgroundComputerAwake(ENV, () => record);
    await vi.waitFor(() => expect(isEconomyGateHeld(ENV)).toBe(true));
    record = { unoBoxId: 46356 };
    releaseEconomyGate(ENV);
    await wait;
  });
});
