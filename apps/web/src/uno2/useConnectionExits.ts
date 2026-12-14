/**
 * The AI connections of one computer and the exit each goes out through,
 * with a setter (`ServerSettings.providerInstances[id].networkExitId`, Uno
 * Work 0.0.207+). The daemon's exits come from the same query the Network
 * screen uses, so both read one cache.
 *
 * @module uno2/useConnectionExits
 */
import type { EnvironmentId, NetworkState, ProviderInstanceId } from "@t3tools/contracts";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { NETWORK_KEY } from "../components/sidebar/SidebarDNetworkButton";
import {
  updateEnvironmentSettings,
  useEnvironmentProviders,
  useEnvironmentSettings,
} from "../environments/settings/serverSettings";
import { getNetwork } from "../lib/networkApi";
import {
  aiConnectionRows,
  type ConnectionExitOption,
  type ConnectionExitRow,
  connectionExitKept,
  connectionExitOptions,
  connectionExitPatch,
} from "./connectionExits.logic";

export const CONNECTION_EXIT_NEEDS_UPDATE =
  "Uno Work on this computer needs an update to pick an exit for AI.";

export interface ConnectionExits {
  /** The computer's settings arrived (it's connected). */
  readonly reachable: boolean;
  readonly rows: ReadonlyArray<ConnectionExitRow>;
  readonly options: ReadonlyArray<ConnectionExitOption>;
  readonly network: NetworkState | null;
  readonly canChange: boolean;
  readonly pending: boolean;
  readonly setExit: (
    row: Pick<ConnectionExitRow, "instanceId" | "driver">,
    value: string,
  ) => Promise<void>;
}

export function useConnectionExits(environmentId: EnvironmentId | null): ConnectionExits {
  const settings = useEnvironmentSettings(environmentId);
  const providers = useEnvironmentProviders(environmentId);
  const networkQuery = useQuery({
    queryKey: [...NETWORK_KEY, environmentId ?? ""],
    queryFn: () => getNetwork({ environmentId: environmentId! }),
    enabled: environmentId !== null && settings !== null,
    retry: false,
    staleTime: 2_000,
    refetchInterval: 30_000,
  });
  const network = networkQuery.data ?? null;

  const mutation = useMutation({
    mutationFn: async (input: {
      readonly instanceId: ProviderInstanceId;
      readonly driver: ConnectionExitRow["driver"];
      readonly value: string;
    }) => {
      if (environmentId === null || settings === null) {
        throw new Error("This computer isn't connected right now. Nothing was changed.");
      }
      const saved = await updateEnvironmentSettings(
        environmentId,
        connectionExitPatch({ settings, ...input }),
      );
      if (!connectionExitKept(saved, input.instanceId, input.value)) {
        throw new Error(`${CONNECTION_EXIT_NEEDS_UPDATE} Nothing was changed.`);
      }
    },
  });

  const rows = useMemo(
    () => aiConnectionRows({ providers, settings, network }),
    [providers, settings, network],
  );
  const options = useMemo(() => connectionExitOptions(network), [network]);

  return {
    reachable: settings !== null,
    rows,
    options,
    network,
    // A view-only or dropped connection refuses the write itself; the toast says why.
    canChange: settings !== null,
    pending: mutation.isPending,
    setExit: async (row, value) => {
      await mutation.mutateAsync({ instanceId: row.instanceId, driver: row.driver, value });
    },
  };
}
