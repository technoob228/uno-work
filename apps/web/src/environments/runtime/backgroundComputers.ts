/**
 * Background computers: account computers Uno Work connected by itself
 * (accountComputers/), which the person has not opened yet.
 *
 * Any request to a sleeping Uno computer wakes it (wake on request), and a
 * saved connection retries on its own. So before a background computer is
 * dialed, the Uno account is asked whether it is running: that question goes
 * to the console and never wakes anything. Asleep, unknown or declined by the
 * person — the dial waits at the economy gate until the sync opens it.
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { holdEconomyGate, waitEconomyGate } from "../../rpc/economyGate";
import type { SavedEnvironmentRecord } from "./catalog";

export interface BackgroundComputersDeps {
  /** Asks the account (not the computer). Throws when it can't tell. */
  readonly isBoxRunning: (boxId: number) => Promise<boolean>;
  /** The person removed or disconnected this computer on this device. */
  readonly isDeclined: (boxId: number) => boolean;
}

type BackgroundRecord = Pick<SavedEnvironmentRecord, "autoConnected" | "unoBoxId">;

let deps: BackgroundComputersDeps | null = null;

export function configureBackgroundComputers(next: BackgroundComputersDeps | null): void {
  deps = next;
}

/** True for a computer that may be dialed now; every ordinary one always may. */
export async function backgroundComputerMayDial(record: BackgroundRecord | null): Promise<boolean> {
  if (record?.autoConnected !== true) return true;
  // Nobody to ask (signed out, browser build) or no box behind it: leave it be.
  if (deps === null || record.unoBoxId === undefined) return false;
  if (deps.isDeclined(record.unoBoxId)) return false;
  try {
    return await deps.isBoxRunning(record.unoBoxId);
  } catch {
    return false;
  }
}

/** Holds a background computer's dial until it is known to be awake (or stops being background). */
export async function waitBackgroundComputerAwake(
  environmentId: EnvironmentId,
  readRecord: () => BackgroundRecord | null,
): Promise<void> {
  while (!(await backgroundComputerMayDial(readRecord()))) {
    holdEconomyGate(environmentId);
    await waitEconomyGate(environmentId);
  }
}
