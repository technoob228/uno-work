/**
 * The same functions for the whole life of a component, each calling the newest
 * version of itself: rows of a long chat that get them are not drawn again
 * every time the person types a letter or an answer grows by a word.
 *
 * @module components/uno2/useStableActions
 */
import { useInsertionEffect, useRef, useState } from "react";

/** Any functions: `T` keeps the type of each. */
type Actions = Readonly<Record<string, (...args: any[]) => unknown>>;

/** The set of names must not change; call them from events, never while drawing. */
export function useStableActions<T extends Actions>(actions: T): T {
  const latest = useRef(actions);
  // Before any effect of this commit, so an effect that calls one gets the newest.
  useInsertionEffect(() => {
    latest.current = actions;
  });
  const [stable] = useState(
    () =>
      Object.fromEntries(
        Object.keys(actions).map((name) => [
          name,
          (...args: unknown[]) => latest.current[name]!(...args),
        ]),
      ) as T,
  );
  return stable;
}
