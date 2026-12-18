/**
 * Settings → Network's data: this computer's daemon (`/api/manager/network`,
 * the same query the v1 shield uses, so both see one cache) and — from stage
 * 1b — the account's network in the console. One model for the screen and
 * for Home's Resources line (`networkExits.logic`).
 *
 * @module uno2/useNetworkExits
 */
import type { EnvironmentId, NetworkChangeInput, NetworkState } from "@t3tools/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import { NETWORK_KEY } from "../components/sidebar/SidebarDNetworkButton";
import { usePrimaryEnvironmentId } from "../environments/primary";
import {
  checkNetworkProxy,
  getNetwork,
  type NetworkProxyInput,
  setNetwork,
} from "../lib/networkApi";
import {
  addAccountProxy,
  checkAccountProxy,
  loadAccountNetwork,
  removeAccountProxy,
  replaceAddress,
  setComputerAddress,
  setComputerProxy,
} from "./accountNetworkClient";
import { unoCloudStateQueryOptions } from "../lib/workspaceReactQuery";
import {
  buildNetworkModel,
  type NetworkAssignment,
  type NetworkExitView,
  type NetworkModel,
  planAssignment,
  restoreAfterImport,
} from "./networkExits.logic";

export const ACCOUNT_NETWORK_KEY = ["uno-account-network"] as const;

function daemonKey(environmentId: EnvironmentId | null) {
  return [...NETWORK_KEY, environmentId ?? ""] as const;
}

/** The model only (Home's Resources line). */
export function useNetworkModel(): {
  readonly model: NetworkModel | null;
  readonly daemon: NetworkState | null;
  readonly environmentId: EnvironmentId | null;
  readonly loading: boolean;
  /** Ask the console again (after "Couldn't load your Uno addresses"). */
  readonly retryAccount: () => void;
  readonly retryingAccount: boolean;
} {
  const environmentId = usePrimaryEnvironmentId();
  const daemonQuery = useQuery({
    queryKey: daemonKey(environmentId),
    queryFn: () => getNetwork({ environmentId: environmentId! }),
    enabled: environmentId !== null,
    retry: false,
    staleTime: 2_000,
    refetchInterval: (query) => (query.state.data?.status === "connecting" ? 2_000 : 30_000),
  });
  const accountQuery = useQuery({
    queryKey: ACCOUNT_NETWORK_KEY,
    queryFn: loadAccountNetwork,
    retry: false,
    staleTime: 30_000,
  });
  const cloudBoxes = useQuery(unoCloudStateQueryOptions(environmentId)).data?.boxes;
  const visibleCloudBoxIds = useMemo(() => {
    const ids = new Set<number>();
    if (!cloudBoxes) return ids;
    for (const box of cloudBoxes) {
      const st = box.status.trim().toLowerCase();
      if (st === "archived" || st === "deleted") continue;
      if (box.workMachine === false || box.serviceHost === true) continue;
      ids.add(box.id);
    }
    return ids;
  }, [cloudBoxes]);
  const daemon = daemonQuery.data ?? null;
  const rawAccount = accountQuery.data ?? null;
  const account = useMemo(() => {
    if (!rawAccount?.exitIp || visibleCloudBoxIds.size === 0) return rawAccount;
    const keep = (id: number) => visibleCloudBoxIds.has(id);
    return {
      ...rawAccount,
      exitIp: {
        ...rawAccount.exitIp,
        computers: rawAccount.exitIp.computers.filter((c) => keep(c.id)),
        addresses: rawAccount.exitIp.addresses.map((addr) => ({
          ...addr,
          computers: addr.computers.filter((c) => keep(c.id)),
        })),
      },
    };
  }, [rawAccount, visibleCloudBoxIds]);
  const settled = daemon !== null || !daemonQuery.isPending || environmentId === null;
  const accountLoad = accountQuery.isPending ? "loading" : account !== null ? "ok" : "failed";
  const model = useMemo(
    () => (settled ? buildNetworkModel({ daemon, account, accountLoad }) : null),
    [daemon, account, accountLoad, settled],
  );
  return {
    model,
    daemon,
    environmentId,
    loading: environmentId !== null && daemonQuery.isPending,
    retryAccount: () => void accountQuery.refetch(),
    retryingAccount: accountQuery.isFetching,
  };
}

/** The model plus what the screen can do with it (stage 1a: this computer's daemon). */
export function useNetworkExits() {
  const state = useNetworkModel();
  const { environmentId } = state;
  const queryClient = useQueryClient();
  const key = daemonKey(environmentId);

  const send = async (change: NetworkChangeInput): Promise<NetworkState> => {
    const next = await setNetwork({ environmentId: environmentId!, ...change });
    queryClient.setQueryData(key, next);
    return next;
  };

  const refreshAccount = () => queryClient.invalidateQueries({ queryKey: ACCOUNT_NETWORK_KEY });

  /** Put a computer on an exit: its daemon for its own exits, the console (1b) for the rest. */
  const assign = useMutation({
    mutationFn: async (input: {
      readonly assignment: NetworkAssignment;
      readonly value: string;
    }) => {
      const steps = planAssignment(input.assignment, input.value, {
        daemon: queryClient.getQueryData<NetworkState>(key) ?? null,
        exits: state.model?.exits ?? [],
      });
      let touchedAccount = false;
      for (const step of steps) {
        if (step.kind === "daemon") {
          await send(step.change);
        } else if (step.kind === "box-address") {
          touchedAccount = true;
          await setComputerAddress(step.boxId, step.country);
        } else {
          touchedAccount = true;
          await setComputerProxy(step.boxId, step.proxyId);
        }
      }
      if (touchedAccount) await refreshAccount();
    },
  });

  /**
   * A proxy goes to the account when the console takes it (1b: SOCKS5 / HTTP,
   * every computer can use it); else — and HTTPS ones — to this computer.
   */
  const addProxy = useMutation({
    mutationFn: async (proxy: NetworkProxyInput) => {
      if (state.model?.accountOpen && proxy.scheme !== "https") {
        await addAccountProxy({
          name: `${proxy.host}:${proxy.port}`,
          kind: proxy.scheme,
          host: proxy.host,
          port: proxy.port,
          ...(proxy.username ? { username: proxy.username } : {}),
          ...(proxy.password ? { password: proxy.password } : {}),
        });
        await refreshAccount();
        return;
      }
      await send({ proxy });
    },
  });

  const addConfig = useMutation({
    mutationFn: async (input: { readonly conf: string; readonly label: string | null }) => {
      const before = queryClient.getQueryData<NetworkState>(key) ?? null;
      const added = await send({
        importConfig: {
          conf: input.conf,
          ...(input.label ? { label: input.label } : {}),
          activate: false,
        },
      });
      // Adding must not move anything. An older daemon ignores `activate: false`
      // and switches to the config on import: put it back then.
      const restore = before ? restoreAfterImport(before, added) : null;
      if (restore) await send(restore).catch(() => added);
      return added;
    },
  });

  const remove = useMutation({
    mutationFn: async (exit: NetworkExitView) => {
      if (exit.ref.source === "account-proxy") {
        await removeAccountProxy(exit.ref.proxyId);
        await refreshAccount();
        return;
      }
      if (exit.ref.source !== "daemon" || !exit.ref.local) return;
      await send(exit.kind === "own_proxy" ? { proxy: null } : { removeExitId: exit.id });
    },
  });

  const check = useMutation({
    mutationFn: async (exit: NetworkExitView) => {
      if (exit.ref.source === "account-proxy") {
        await checkAccountProxy(exit.ref.proxyId);
        await refreshAccount();
        return;
      }
      if (exit.ref.source !== "daemon") return;
      if (exit.kind === "own_proxy") {
        await checkNetworkProxy({ environmentId: environmentId! });
      } else if (exit.kind === "own_tunnel" && exit.checkable) {
        // A config or a share link, used or not: the daemon keeps what it saw.
        await checkNetworkProxy({ environmentId: environmentId!, exitId: exit.id });
      } else {
        return;
      }
      await queryClient.invalidateQueries({ queryKey: key });
    },
  });

  /** 1b: another country (or, without one, a new IP) for a Uno address. */
  const changeAddress = useMutation({
    mutationFn: async (input: { readonly exit: NetworkExitView; readonly country?: string }) => {
      if (input.exit.ref.source !== "account-address") return;
      await replaceAddress(input.exit.ref.addressId, input.country);
      await refreshAccount();
    },
  });

  return { ...state, assign, addProxy, addConfig, remove, check, changeAddress };
}
