/**
 * The live "Add your computer" row of step 2 (`canonAddComputer.ts`). The
 * pairing is the one of "Connect my computer": a code from the cloud computer
 * that answers for the person's own computers (`useMyComputersHostId`),
 * `usePairStatus` and the computers list watched until the new one is online
 * (`pairProgress`). Only the row's state lives here, for the setup page.
 *
 * Nothing runs while the step is off screen or the row is closed. A failed ask
 * for a code is asked again on its own, slower each time (`pairRetryDelayMs`);
 * a code that expired is replaced.
 *
 * @module uno2/onboarding/canon/useCanonAddComputer
 */
import { useEffect, useReducer, useState } from "react";

import {
  type LocalOs,
  pairProgress,
} from "../../../components/localComputer/connectComputer.logic";
import { useMyComputersHostId } from "../../../computersLifecycle/useComputers";
import { ensureEnvironmentApi } from "../../../environmentApi";
import { browserSystem } from "../../../localComputer/localComputerStore";
import {
  STATUS_POLL_PAIRING_MS,
  useMyComputers,
  usePairStatus,
  useRefreshMyComputers,
} from "../../../localComputer/useMyComputers";
import {
  ADD_COMPUTER_START,
  addComputerFlow,
  addComputerOpen,
  addComputerState,
  type CanonAddComputerState,
  currentPairing,
  pairingIsDead,
  pairRetryDelayMs,
} from "./canonAddComputer";

export interface CanonAddComputer {
  readonly open: boolean;
  readonly state: CanonAddComputerState;
  readonly os: LocalOs;
  /** A phone or tablet: the command runs on another computer. */
  readonly phone: boolean;
  readonly setOs: (os: LocalOs) => void;
  /** Opens the row with a fresh code (another computer after one connected). */
  readonly openRow: () => void;
  readonly hide: () => void;
}

export function useCanonAddComputer(options: {
  /** Step 2 is on screen. */
  readonly onScreen: boolean;
  /** The browser: the row starts open. The desktop app has "This Mac" instead. */
  readonly openByDefault: boolean;
}): CanonAddComputer {
  const hostId = useMyComputersHostId();
  const [system] = useState(browserSystem);
  const [os, setOs] = useState<LocalOs>(system.os);
  const [flow, dispatch] = useReducer(addComputerFlow, ADD_COMPUTER_START);
  const pairing = currentPairing(flow, hostId);

  const own = useMyComputers(hostId);
  const open = addComputerOpen(flow, {
    openByDefault: options.openByDefault,
    hasOwnComputer: own.computers.length > 0,
  });
  const active = options.onScreen && open;

  // A code for the command: once, and again after a failed ask.
  const asking = active && hostId !== null && pairing === null;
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
  useEffect(() => {
    if (!active || flow.failures === 0) return;
    const timer = window.setTimeout(
      () => dispatch({ type: "retry" }),
      pairRetryDelayMs(flow.failures),
    );
    return () => window.clearTimeout(timer);
  }, [active, flow.failures]);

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

  return {
    open,
    state: addComputerState({
      hostId,
      commands: pairing?.commands ?? null,
      failures: flow.failures,
      progress,
      os,
      connectedId: flow.connectedId,
      ranBefore: flow.ranBefore,
    }),
    os,
    phone: system.phone,
    setOs,
    openRow: () => dispatch({ type: "open" }),
    hide: () => dispatch({ type: "hide" }),
  };
}
