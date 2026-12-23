/**
 * "Window first": a person can press Start before the computer has told what is
 * on it. Its projects are then unknown, not absent: making one for the home
 * folder would leave the person with two, and a new project would get a default
 * agent the computer may not have.
 */
import type { EnvironmentId } from "@t3tools/contracts";

import { isPrimaryEnvironmentId } from "../environments/http/target";
import { whenServerConfigReady } from "../rpc/serverState";
import { selectEnvironmentState, useStore } from "../store";
import { isWindowFirst, whenHandsReady } from "./hands";

/** From the moment the server is up; a large history takes seconds to arrive. */
export const COMPUTER_KNOWN_MAX_WAIT_MS = 30_000;

function whenProjectsKnown(environmentId: EnvironmentId, signal: AbortSignal): Promise<void> {
  const known = () => selectEnvironmentState(useStore.getState(), environmentId).bootstrapComplete;
  if (known()) return Promise.resolve();
  return new Promise((resolve) => {
    const stop = useStore.subscribe(() => {
      if (!known()) return;
      stop();
      resolve();
    });
    signal.addEventListener("abort", stop, { once: true });
  });
}

/** Resolves once this computer's projects and agents are here. At once without "window first". */
export async function whenComputerKnown(environmentId: EnvironmentId): Promise<void> {
  if (!isWindowFirst() || !isPrimaryEnvironmentId(environmentId)) return;
  await whenHandsReady();
  const waiting = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      Promise.all([whenProjectsKnown(environmentId, waiting.signal), whenServerConfigReady()]),
      new Promise((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("Your projects are still loading. Try again in a moment.")),
          COMPUTER_KNOWN_MAX_WAIT_MS,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    waiting.abort();
  }
}
