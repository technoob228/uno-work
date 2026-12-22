/**
 * `watchConnectorSignIn` for components: one watch per provider, stopped with
 * the component.
 *
 * @module uno2/useConnectorSignInWatch
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";

import { type ConnectorSignInWatchInput, watchConnectorSignIn } from "./connectorSignInWatch";
import { fetchWorkConnectors, uno2QueryKeys } from "./useUno2Data";

export function useConnectorSignInWatches() {
  const watches = useRef(new Map<string, () => void>());
  useEffect(() => {
    const running = watches.current;
    return () => {
      for (const stop of running.values()) stop();
      running.clear();
    };
  }, []);
  const stop = useCallback((provider: string) => {
    watches.current.get(provider)?.();
    watches.current.delete(provider);
  }, []);
  const start = useCallback(
    (input: ConnectorSignInWatchInput) => {
      stop(input.provider);
      watches.current.set(input.provider, watchConnectorSignIn(input));
    },
    [stop],
  );
  return { start, stop };
}

/** The same over `useWorkConnectors()`: its rows update by themselves. */
export function useWorkConnectorSignInWatch() {
  const queryClient = useQueryClient();
  const { start, stop } = useConnectorSignInWatches();
  const watch = useCallback(
    (provider: string) =>
      start({
        provider,
        read: () =>
          queryClient.fetchQuery({
            queryKey: uno2QueryKeys.workConnectors,
            queryFn: fetchWorkConnectors,
            staleTime: 0,
            retry: false,
          }),
      }),
    [queryClient, start],
  );
  return { watch, stop };
}
