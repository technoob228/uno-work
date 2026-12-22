/**
 * Desktop switch E2E only (`scripts/uno2-switch-electron-e2e.mjs`): simulates
 * "the backend fails to start" without a second, separately-built broken
 * binary — there is only one server entry now, so the old trick of swapping
 * in a stub `apps/server2/dist/bin.mjs` no longer works.
 *
 * A no-op unless `UNO_E2E_CRASH_ONCE_FLAG` points at a file that exists: no
 * real launch ever sets it. When it does, this consumes (deletes) the flag
 * file and exits — once. The next launch (e.g. the desktop shell's fallback
 * restart into classic mode) finds no flag and starts normally.
 */
import { readFileSync, unlinkSync } from "node:fs";

/** Returns `true` when it simulated a crash — the caller must not run the real CLI. */
export function maybeSimulateE2ECrashOnce(): boolean {
  const flagPath = process.env.UNO_E2E_CRASH_ONCE_FLAG;
  if (!flagPath) return false;
  try {
    readFileSync(flagPath);
  } catch {
    return false;
  }
  try {
    unlinkSync(flagPath);
  } catch {
    // Best effort: still simulate the crash even if the flag could not be removed.
  }

  if (process.env.UNO_E2E_CRASH_AFTER_FD3 === "1") {
    try {
      readFileSync(3);
    } catch {
      // Draining the bootstrap fd is all this branch needs; errors don't matter.
    }
    console.error("E2E simulated backend failure AFTER reading fd 3");
    setTimeout(() => process.exit(1), 200);
    return true;
  }

  console.error("E2E simulated backend failure BEFORE reading fd 3");
  process.exit(1);
  return true;
}
