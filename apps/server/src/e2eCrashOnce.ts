/**
 * Desktop switch E2E only (`scripts/uno2-switch-electron-e2e.mjs`): simulates
 * "the backend fails to start" without a second, separately-built broken
 * binary — there is only one server entry now, so the old trick of swapping
 * in a stub `apps/server2/dist/bin.mjs` no longer works.
 *
 * A no-op unless `UNO_E2E_CRASH_ONCE_FLAG` points at a file that exists and
 * holds a positive integer: no real launch ever sets it. Each read decrements
 * the count and exits; once the count reaches zero the flag file is removed
 * and the next launch starts for real. The count lets a test outlast the
 * desktop shell's own retry-before-fallback logic
 * (`UNO2_SERVER_RESTART_LIMIT` in `apps/desktop/src/uno2Restart.ts`), which
 * silently restarts a 2.0 backend that stops on its own — a single simulated
 * crash gets absorbed by that retry and the server just starts cleanly next
 * time, never exercising the "gave up on 2.0, fell back to classic" path.
 */
import { readFileSync, unlinkSync, writeFileSync } from "node:fs";

/** Returns `true` when it simulated a crash — the caller must not run the real CLI. */
export function maybeSimulateE2ECrashOnce(): boolean {
  const flagPath = process.env.UNO_E2E_CRASH_ONCE_FLAG;
  if (!flagPath) return false;
  let remaining: number;
  try {
    remaining = Number.parseInt(readFileSync(flagPath, "utf8"), 10);
  } catch {
    return false;
  }
  if (!Number.isFinite(remaining) || remaining <= 0) {
    try {
      unlinkSync(flagPath);
    } catch {
      // Already gone, or never held a usable count; nothing left to simulate.
    }
    return false;
  }
  try {
    if (remaining > 1) writeFileSync(flagPath, String(remaining - 1), "utf8");
    else unlinkSync(flagPath);
  } catch {
    // Best effort: still simulate the crash even if the flag could not be updated.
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
