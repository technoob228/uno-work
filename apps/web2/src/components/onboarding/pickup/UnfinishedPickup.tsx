/**
 * Brings in `PickupResume` when there is a "Hand over" to finish. It works
 * behind whatever page is open, so it is never in the way: a connection that
 * is down means "in a while", not an error over the page.
 *
 * @module components/onboarding/pickup/UnfinishedPickup
 */
import { type ComponentType, useEffect, useState, useSyncExternalStore } from "react";

import { pickupJobText, subscribePickupJob } from "../../../uno2/onboarding/pickup/pickupJob";

const AGAIN_MS = 30_000;

/** The entry loads it ahead: right after the press nothing more is needed from the network. */
export const loadPickupResume = (): Promise<ComponentType> =>
  import("./PickupResume").then((module) => module.PickupResume);

/** Chats that were being handed to bots when the window was closed, or whose computer was away. */
export function UnfinishedPickup() {
  const waiting = useSyncExternalStore(subscribePickupJob, () => pickupJobText()) !== null;
  const [Resume, setResume] = useState<ComponentType | null>(null);
  const missing = waiting && Resume === null;
  useEffect(() => {
    if (!missing) return;
    let open = true;
    let timer: number | undefined;
    const load = () => {
      loadPickupResume().then(
        (component) => {
          if (open) setResume(() => component);
        },
        () => {
          if (open) timer = window.setTimeout(load, AGAIN_MS);
        },
      );
    };
    load();
    return () => {
      open = false;
      window.clearTimeout(timer);
    };
  }, [missing]);
  return waiting && Resume ? <Resume /> : null;
}
