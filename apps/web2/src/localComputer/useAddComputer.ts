/**
 * The live "Add your computer" (`components/localComputer/addComputer.logic.ts`):
 * the setup's row and the Add computer dialog. The pairing is the one of
 * "Connect my computer": a code from the cloud computer that answers for the
 * person's own computers (`useMyComputersHostId`), `usePairStatus` and the
 * computers list watched until the new one is online (`pairProgress`).
 *
 * Nothing runs while the screen is away or the row is closed. A failed ask for
 * a code is asked again on its own, slower each time (`pairRetryDelayMs`); a
 * code that expired is replaced. An account that can't connect computers is
 * not asked again.
 *
 * @module localComputer/useAddComputer
 */
import { useCallback, useEffect, useReducer, useState } from "react";

import {
  ADD_COMPUTER_START,
  addComputerFlow,
  addComputerOpen,
  addComputerState,
  type AddComputerState,
  currentPairing,
  pairingIsDead,
  pairRetryDelayMs,
} from "../components/localComputer/addComputer.logic";
import { type LocalOs, pairProgress } from "../components/localComputer/connectComputer.logic";
import { useMyComputersHostId } from "../computersLifecycle/useComputers";
import { ensureEnvironmentApi } from "../environmentApi";
import { browserSystem } from "./localComputerStore";
import {
  STATUS_POLL_PAIRING_MS,
  useMyComputers,
  usePairStatus,
  useRefreshMyComputers,
} from "./useMyComputers";

export interface AddComputer {
  readonly open: boolean;
  readonly state: AddComputerState;
  readonly os: LocalOs;
  /** A phone or tablet: the command runs on another computer. */
  readonly phone: boolean;
  /** The connected computer's name, once there is one. */
  readonly connectedName: string | null;
  readonly setOs: (os: LocalOs) => void;
  /** Opens it with a fresh code (another computer after one connected). */
  readonly openRow: () => void;
  readonly hide: () => void;
}

export function useAddComputer(options: {
  /** The screen that shows it is up. */
  readonly onScreen: boolean;
  /** The setup's row in the browser starts open; a dialog opens it itself. */
  readonly openByDefault: boolean;
}): AddComputer {
  const hostId = useMyComputersHostId();
  const [system] = useState(browserSystem);
  const [os, setOs] = useState<LocalOs>(system.os);
  const [flow, dispatch] = useReducer(addComputerFlow, ADD_COMPUTER_START);
  const pairing = currentPairing(flow, hostId);

  const own = useMyComputers(hostId);
  const open = addComputerOpen(flow, {
    openByDefault: options.openByDefault,
    hasOwnComputer: own.computers.length > 0,
    off: own.off,
  });
  const active = options.onScreen && open;

  // A code for the command: once, and again after a failed ask.
  const asking = active && hostId !== null && pairing === null && !own.off;
  useEffect(() => {
    if (!asking || hostId === null) return;
    let gone = false;
    Promise.resolve()
      .then(() => ensureEnvironmentApi(hostId).myComputer.pair())
      .then(
        (next) => {
          if (!gone) dispatch({ type: "paired", host: hostId, pairing: next });
        },
        () => {
          if (!gone) dispatch({ type: "ask-failed" });
        },
      );
    return () => {
      gone = true;
    };
  }, [asking, flow.attempt, hostId]);
  const retrying = active && !own.off && flow.failures > 0;
  useEffect(() => {
    if (!retrying) return;
    const timer = window.setTimeout(
      () => dispatch({ type: "retry" }),
      pairRetryDelayMs(flow.failures),
    );
    return () => window.clearTimeout(timer);
  }, [retrying, flow.failures]);

  // Watching for the computer while the command is on screen.
  const watching = active && pairing !== null;
  const pairStatus = usePairStatus(hostId, watching ? pairing : null);
  const { computers } = useMyComputers(hostId, {
    pollMs: watching ? STATUS_POLL_PAIRING_MS : undefined,
  });
  const progress =
    pairing === null
      ? null
      : pairProgress({
          status: pairStatus.data,
          computers,
          expiresAt: pairing.expiresAt,
          nowMs: Date.now(),
        });

  const refresh = useRefreshMyComputers();
  const justConnected = progress?.kind === "connected" ? progress.computerId : null;
  useEffect(() => {
    if (justConnected === null) return;
    dispatch({ type: "connected", computerId: justConnected });
    void refresh();
  }, [justConnected, refresh]);

  const dead = pairingIsDead(progress);
  const failedRun = progress?.kind === "failed";
  useEffect(() => {
    if (dead) dispatch({ type: "code-dead", failedRun });
  }, [dead, failedRun]);

  const openRow = useCallback(() => dispatch({ type: "open" }), []);
  const hide = useCallback(() => dispatch({ type: "hide" }), []);
  const state = addComputerState({
    hostId,
    commands: pairing?.commands ?? null,
    failures: flow.failures,
    progress,
    os,
    connectedId: flow.connectedId,
    ranBefore: flow.ranBefore,
    off: own.off,
  });
  const connectedId = state.kind === "connected" ? state.computerId : null;
  return {
    open,
    state,
    os,
    phone: system.phone,
    connectedName: computers.find((one) => one.id === connectedId)?.name ?? null,
    setOs,
    openRow,
    hide,
  };
}
