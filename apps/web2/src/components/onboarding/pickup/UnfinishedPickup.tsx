/**
 * Brings in `PickupResume` when there is a "Hand over" to finish. It works
 * behind whatever page is open, so it is never in the way: a connection that
 * is down means "in a while", not an error over the page.
 *
 * @module components/onboarding/pickup/UnfinishedPickup
 */
import { type ComponentType, useEffect, useState, useSyncExternalStore } from "react";

import { backOfferText, subscribeBackOffer } from "../../../uno2/onboarding/pickup/pickupBack";
import { pickupJobText, subscribePickupJob } from "../../../uno2/onboarding/pickup/pickupJob";
import { CarryHalfWay } from "./CarryHalfWay";

const AGAIN_MS = 30_000;

/** The entry loads it ahead: right after the press nothing more is needed from the network. */
export const loadPickupResume = (): Promise<ComponentType> =>
  import("./PickupResume").then((module) => module.PickupResume);

const loadBackProjects = (): Promise<ComponentType> =>
  import("./BackProjects").then((module) => module.BackProjects);

/** Null until it is needed and has come. */
function useLoaded(needed: boolean, load: () => Promise<ComponentType>): ComponentType | null {
  const [Loaded, setLoaded] = useState<ComponentType | null>(null);
  const missing = needed && Loaded === null;
  useEffect(() => {
    if (!missing) return;
    let open = true;
    let timer: number | undefined;
    const tryIt = () => {
      load().then(
        (component) => {
          if (open) setLoaded(() => component);
        },
        () => {
          if (open) timer = window.setTimeout(tryIt, AGAIN_MS);
        },
      );
    };
    tryIt();
    return () => {
      open = false;
      window.clearTimeout(timer);
    };
  }, [missing, load]);
  return needed ? Loaded : null;
}

/**
 * Chats that were being handed to bots when the window was closed, or whose
 * computer was away; and the projects of such a computer, asked about apart.
 */
export function UnfinishedPickup() {
  const waiting = useSyncExternalStore(subscribePickupJob, () => pickupJobText()) !== null;
  const back = useSyncExternalStore(subscribeBackOffer, () => backOfferText()) !== null;
  const Resume = useLoaded(waiting, loadPickupResume);
  const Back = useLoaded(back, loadBackProjects);
  return (
    <>
      {Resume ? <Resume /> : null}
      {Back ? <Back /> : null}
      <CarryHalfWay />
    </>
  );
}
