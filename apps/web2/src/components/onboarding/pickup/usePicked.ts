/**
 * What the person ticks on a list of chats: everything at first, but not what
 * never became work (`keptOf`).
 *
 * @module components/onboarding/pickup/usePicked
 */
import { useCallback, useMemo, useState } from "react";

import type { PickupPlan } from "../../../uno2/onboarding/pickup/pickupPlan";
import { keptOf } from "../../../uno2/onboarding/pickup/pickupScreen";

const NOTHING: ReadonlySet<string> = new Set();

export interface Picked {
  /** `LiveChat.key` of those that stay with the person. */
  readonly kept: ReadonlySet<string>;
  readonly keepChat: (key: string, keep: boolean) => void;
  /** The same for a plan read anew: what has come up in it since is not ticked by itself. */
  readonly keptIn: (plan: PickupPlan) => ReadonlySet<string>;
  /** As at an earlier press. */
  readonly set: (kept: Iterable<string>, ticked: Iterable<string>) => void;
}

export function usePicked(plan: PickupPlan | null): Picked {
  const [out, setOut] = useState(NOTHING);
  const [ticked, setTicked] = useState(NOTHING);
  const keptIn = useCallback((one: PickupPlan) => keptOf(one, out, ticked), [out, ticked]);
  const kept = useMemo(() => (plan ? keptIn(plan) : out), [keptIn, out, plan]);
  const keepChat = useCallback((key: string, keep: boolean) => {
    const put = (is: boolean) => (was: ReadonlySet<string>) => {
      const next = new Set(was);
      if (is) next.add(key);
      else next.delete(key);
      return next;
    };
    setOut(put(keep));
    setTicked(put(!keep));
  }, []);
  const set = useCallback((keep: Iterable<string>, tick: Iterable<string>) => {
    setOut(new Set(keep));
    setTicked(new Set(tick));
  }, []);
  return { kept, keepChat, keptIn, set };
}
