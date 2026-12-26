/**
 * A schedule of the old assistant that was being moved when some window was
 * closed, here or on another device: nobody runs it meanwhile, so it is ended
 * as soon as the app is open anywhere. Shows nothing.
 *
 * @module components/onboarding/pickup/CarryHalfWay
 */
import { useEffect, useMemo, useRef } from "react";

import { useVisibleComputers } from "../../../uno2/baseHosts";
import { finishEverywhere } from "../../../uno2/onboarding/pickup/pickupCarryRest";
import { PICKUP_LOCK } from "../../../uno2/onboarding/pickup/pickupJob";
import { answering, botsHere } from "./carryHere";

/** The app opens first. */
const CALM_MS = 8_000;
const AGAIN_MS = 120_000;

export function CarryHalfWay() {
  const computers = useVisibleComputers();
  const now = useRef(computers);
  now.current = computers;
  const online = useMemo(
    () =>
      computers
        .filter((one) => one.status === "online")
        .map((one) => one.environmentId)
        .toSorted()
        .join(),
    [computers],
  );
  useEffect(() => {
    if (online === "") return;
    let open = true;
    let timer = window.setTimeout(go, CALM_MS);
    async function go() {
      const again = await inTurn(() => finishEverywhere(answering(now.current), botsHere()));
      if (open && again) timer = window.setTimeout(go, AGAIN_MS);
    }
    return () => {
      open = false;
      window.clearTimeout(timer);
    };
  }, [online]);
  return null;
}

/** Not while a press goes on: it does its own steps. */
async function inTurn(work: () => Promise<boolean>): Promise<boolean> {
  const locks = globalThis.navigator?.locks;
  if (!locks) return work().catch(() => true);
  return locks
    .request(PICKUP_LOCK, { ifAvailable: true }, (lock) => (lock ? work() : true))
    .catch(() => true);
}
