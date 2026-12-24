/**
 * The calls that update Uno Work on one cloud computer and wake one that
 * sleeps: shared by "Update everything" and by the access card, which makes
 * the person's cloud ready for the bot after "Allow".
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { ensureEnvironmentConnectionBootstrapped } from "../environments/runtime";
import {
  fetchSelfUpdateStatus,
  requestSelfUpdate,
  type SelfUpdateWhen,
} from "../selfUpdate/selfUpdate";
import { connectUnoBoxById } from "../unoBoxConnect";
import { withTimeout } from "./updateEverything.logic";

export const POLL_MS = 2_000;
/** One status read while the daemon restarts; a hung request is just a miss. */
export const POLL_REQUEST_MS = 15_000;
/** The updater's own limit is 30 min; two minutes is usual. */
const WORK_TIMEOUT_MS = 12 * 60_000;
/** Pairing a woken box; the run's own limit for waking is a bit longer. */
const BOOTSTRAP_TIMEOUT_MS = 60_000;

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resolves when the update that runs on the computer now is done; rejects when it failed. */
export async function followWorkUpdate(environmentId: EnvironmentId): Promise<"updated"> {
  const deadline = Date.now() + WORK_TIMEOUT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    // The daemon restarts on the way: a failed read is part of the update.
    const status = await withTimeout(
      fetchSelfUpdateStatus(environmentId),
      POLL_REQUEST_MS,
      "no answer",
    ).catch(() => null);
    if (status?.state === "done") return "updated";
    if (status?.state === "failed") throw new Error(status.error ?? "The update didn't finish.");
  }
  throw new Error("The update took too long. It may still finish by itself.");
}

export async function waitForWorkUpdate(
  environmentId: EnvironmentId,
  when: SelfUpdateWhen,
): Promise<"updated" | "waiting"> {
  const started = await requestSelfUpdate(environmentId, when);
  // Held for its agents: the computer goes on by itself, and tells so in its
  // own notice. Nobody has to keep this window open for half an hour.
  if (started.waiting) return "waiting";
  return followWorkUpdate(environmentId);
}

/** Wakes (or just connects) a box on the account and pairs with it; resolves with its environment. */
export async function wakeBoxEnvironment(
  accountEnvironmentId: EnvironmentId | null,
  boxId: number | null,
  label: string,
): Promise<EnvironmentId> {
  if (boxId === null || accountEnvironmentId === null) {
    throw new Error("Couldn't reach the computer.");
  }
  const record = await connectUnoBoxById(accountEnvironmentId, boxId, label);
  const environmentId = record.environmentId;
  await withTimeout(
    ensureEnvironmentConnectionBootstrapped(environmentId),
    BOOTSTRAP_TIMEOUT_MS,
    "Woke up, but didn't connect. Update it when you open it.",
  );
  return environmentId;
}
