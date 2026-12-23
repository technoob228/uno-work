/**
 * "Window first" in the page: the desktop shell opened the window without
 * waiting for this computer's server ("hands") and says how it is doing
 * (`desktopBridge.hands`, apps/desktop/src/windowFirst). Everywhere else — the
 * browser, a cloud computer, the desktop with the switch off — there is no such
 * bridge, and every wait here ends at once.
 */
import type { DesktopHandsBridge, DesktopHandsState } from "@t3tools/contracts";
import { create } from "zustand";

import { useWsConnectionStatus } from "../rpc/wsConnectionState";
import { useEffect } from "react";

const bridge = (): DesktopHandsBridge | undefined =>
  typeof window === "undefined" ? undefined : window.desktopBridge?.hands;

export const isWindowFirst = (): boolean => bridge() !== undefined;

interface HandsStore {
  readonly state: DesktopHandsState | null;
  /** When the server last came up (ms, `performance.now`); null until it did. */
  readonly readySince: number | null;
}

export const useHandsStore = create<HandsStore>()(() => ({ state: null, readySince: null }));

function accept(state: DesktopHandsState): void {
  useHandsStore.setState((current) => ({
    state,
    readySince:
      state.status !== "ready"
        ? null
        : current.state?.status === "ready"
          ? current.readySince
          : performance.now(),
  }));
}

let watched: DesktopHandsBridge | undefined;
/** Reads the state once and follows it from then on. */
function watchHands(): DesktopHandsState | null {
  const hands = bridge();
  if (hands && hands !== watched) {
    watched = hands;
    // Listen first: a change between the two must not be lost.
    hands.onState(accept);
    const state = hands.getState();
    if (state) accept(state);
  }
  return hands ? useHandsStore.getState().state : null;
}

/** Null when there is nothing to wait for or tell about. */
export function useHands(): DesktopHandsState | null {
  watchHands();
  return useHandsStore((store) => store.state);
}

export function handsReady(): boolean {
  const state = watchHands();
  return state === null || state.status === "ready";
}

/** Resolves when the server takes requests. However long it takes, and also after "Try again". */
export function whenHandsReady(signal?: AbortSignal): Promise<void> {
  return whenHands((state) => state.status === "ready", signal);
}

export function whenHands(
  arrived: (state: DesktopHandsState) => boolean,
  signal?: AbortSignal,
): Promise<void> {
  const state = watchHands();
  if (state === null || arrived(state)) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const stop = () => {
      unsubscribe();
      signal?.removeEventListener("abort", onAbort);
    };
    const onAbort = () => {
      stop();
      reject(signal?.reason);
    };
    const unsubscribe = useHandsStore.subscribe((store) => {
      if (store.state === null || !arrived(store.state)) return;
      stop();
      resolve();
    });
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * The start of a wait that has a limit (both in `Date.now`): it doesn't run
 * out while the server is not there to be waited for.
 */
export function countedFrom(startedAt: number): number {
  if (watchHands() === null) return startedAt;
  const { readySince } = useHandsStore.getState();
  if (readySince === null) return Date.now();
  return Math.max(startedAt, Date.now() - (performance.now() - readySince));
}

export const retryHands = (): void =>
  void bridge()
    ?.retry()
    .catch(() => undefined);
export const openClassicInstead = (): void =>
  void bridge()
    ?.openClassic()
    .catch(() => undefined);

const CHECK_EVERY_MS = 15_000;
let lastCheckAt = Number.NEGATIVE_INFINITY;

/**
 * The page gets no answer although the shell thinks the server is fine: it may hang
 * (alive, silent). Ask the shell to look — it restarts one that never answers.
 */
export function checkHands(): void {
  if (performance.now() - lastCheckAt < CHECK_EVERY_MS) return;
  lastCheckAt = performance.now();
  void bridge()
    ?.check()
    .catch(() => undefined);
}

export function useHandsCheckOnLostConnection(): void {
  const hands = useHands();
  const { phase } = useWsConnectionStatus();
  const lost = hands?.status === "ready" && phase === "disconnected";
  useEffect(() => {
    if (lost) checkHands();
  }, [lost]);
}

export function __resetHandsForTests(): void {
  watched = undefined;
  lastCheckAt = Number.NEGATIVE_INFINITY;
  useHandsStore.setState({ state: null, readySince: null });
}
