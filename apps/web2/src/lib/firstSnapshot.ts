/**
 * "The computer hasn't sent its chats yet" — one answer for every screen that
 * would otherwise draw an empty state on the first frames of a start or a
 * reload (Misha 29.10: "elements vanish, come back, vanish, come back").
 *
 * Before: the sidebar drew "Add a project / New chat" while the active
 * computer was still unknown, swapped it for grey rows once it was known, then
 * for the list; "/" showed "Start your first chat" to a person with chats
 * until the snapshot came and the redirect took them to the latest chat.
 *
 * Pending = a computer to wait for is known (the active one, or the primary
 * one before the welcome picks it) and its first snapshot hasn't arrived —
 * capped, so a computer that never answers still ends on the real empty state.
 * The cap counts from page load, not from each mount: a remounted sidebar
 * must not start its grey rows over. With "window first" the page may be here
 * long before this computer's server: for that computer the cap counts from
 * the moment the server is up, and while it isn't, "no chats yet" is not said.
 */
import { useEffect, useState } from "react";

import { usePrimaryEnvironmentId } from "../environments/primary";
import {
  type SavedEnvironmentConnectionState,
  useSavedEnvironmentRegistryStore,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime/catalog";
import { selectEnvironmentState, useStore } from "../store";
import { useHands, useHandsStore } from "../windowFirst/hands";

/** How long a screen waits for the computer's first snapshot before its empty state. */
export const FIRST_SNAPSHOT_MAX_WAIT_MS = 8_000;

const pageStartedAt = typeof performance !== "undefined" ? performance.now() : 0;

/** `since` null: what the wait counts from hasn't happened yet. */
export function graceLeftMs(since: number | null, now: number): number {
  return since === null ? Infinity : Math.max(0, FIRST_SNAPSHOT_MAX_WAIT_MS - (now - since));
}

/** Pure rule (tested): is the first snapshot still worth waiting for? */
export function isFirstSnapshotPending(input: {
  readonly waitedEnvironmentId: string | null;
  readonly bootstrapComplete: boolean;
  readonly graceOver: boolean;
}): boolean {
  return input.waitedEnvironmentId !== null && !input.bootstrapComplete && !input.graceOver;
}

function useGraceOver(since: number | null): boolean {
  const [graceOver, setGraceOver] = useState(() => graceLeftMs(since, performance.now()) === 0);
  useEffect(() => {
    if (graceOver || since === null) return;
    const timer = window.setTimeout(
      () => setGraceOver(true),
      graceLeftMs(since, performance.now()),
    );
    return () => window.clearTimeout(timer);
  }, [graceOver, since]);
  return graceOver;
}

/**
 * True once FIRST_SNAPSHOT_MAX_WAIT_MS have passed since page load — the same
 * cap for anything else a screen holds back on its first frames (Home's
 * "AI plan limits" sign-in check).
 */
export function useFirstSnapshotGraceOver(): boolean {
  const activeEnvironmentId = useStore((store) => store.activeEnvironmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const hands = useHands();
  const handsReadySince = useHandsStore((store) => store.readySince);
  const waitsForHands =
    hands !== null && (activeEnvironmentId ?? primaryEnvironmentId) === primaryEnvironmentId;
  return useGraceOver(
    waitsForHands
      ? handsReadySince === null
        ? null
        : Math.max(handsReadySince, pageStartedAt)
      : pageStartedAt,
  );
}

export function useFirstSnapshotPending(): boolean {
  const activeEnvironmentId = useStore((store) => store.activeEnvironmentId);
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const waitedEnvironmentId = activeEnvironmentId ?? primaryEnvironmentId;
  const bootstrapComplete = useStore(
    (store) => selectEnvironmentState(store, waitedEnvironmentId).bootstrapComplete,
  );
  const graceOver = useFirstSnapshotGraceOver();
  return isFirstSnapshotPending({ waitedEnvironmentId, bootstrapComplete, graceOver });
}

/** Pure rule (tested): is some other computer's list still on its way? */
export function isOtherComputerPending(input: {
  readonly computers: ReadonlyArray<{
    readonly connectionState: SavedEnvironmentConnectionState | undefined;
    readonly bootstrapComplete: boolean;
  }>;
  readonly graceOver: boolean;
}): boolean {
  if (input.graceOver) return false;
  return input.computers.some(
    (computer) =>
      !computer.bootstrapComplete &&
      // No state yet: the app has only just opened and hasn't dialed it.
      (computer.connectionState === undefined ||
        computer.connectionState === "connecting" ||
        computer.connectionState === "connected" ||
        // The first try failed; it is being tried again (service.ts).
        computer.connectionState === "error"),
  );
}

/**
 * The sidebar with every computer's chats in one list: an empty list isn't
 * "No chats yet" while another computer is still connecting (22.12: the
 * desktop app opened on an empty Mac while the chats were coming from the
 * cloud). Same cap from page load.
 */
export function useOtherComputersPending(): boolean {
  const records = useSavedEnvironmentRegistryStore((state) => state.byId);
  const runtime = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const graceOver = useGraceOver(pageStartedAt);
  return useStore((store) =>
    isOtherComputerPending({
      computers: Object.values(records).map((record) => ({
        connectionState: runtime[record.environmentId]?.connectionState,
        bootstrapComplete: selectEnvironmentState(store, record.environmentId).bootstrapComplete,
      })),
      graceOver,
    }),
  );
}
