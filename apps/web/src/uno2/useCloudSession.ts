/**
 * Work 2.0's side of the personal cloud session for AI plans
 * (`cloudSession.logic.ts`): which way the account works (asked once and
 * shared), and the short-lived connection the plan's sign-in opens through.
 *
 * The sign-in connection is never one of the person's computers: it is made
 * only while the Connect dialog signs a plan in, kept out of every 2.0 list
 * (`useHiddenCloudSessionEnvironmentIds`), and dropped when the dialog is
 * done — the plan itself lives on in the console, not in this app.
 *
 * @module uno2/useCloudSession
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";

import { accountRequest, accountTransport } from "../account/unoAccount";
import { addSavedEnvironment, removeSavedEnvironment } from "../environments/runtime";
import {
  type CloudSessionPath,
  type CloudSessionRequest,
  LEGACY_CLOUD_SESSION_PATH,
  probeCloudSessionPath,
  requestCloudSessionSignInLink,
} from "./cloudSession.logic";
import { useCloudSessionSignInsStore } from "./cloudSessionSignIns";
import { isInvisibleBaseHost } from "./useUno2Computers";

export const cloudSessionQueryKey = ["uno2", "cloud-session"] as const;

export const accountCloudSessionRequest: CloudSessionRequest = (method, path, body) =>
  accountRequest(method, path, body);

/**
 * Which way this account's AI plans sign in to Uno cloud. `path` is null
 * while the first answer is on its way; signed out or in a local preview it
 * is the old way at once. Polls while the session is starting.
 */
export function useCloudSessionPath(): {
  readonly path: CloudSessionPath | null;
  readonly refresh: () => Promise<unknown>;
} {
  const live = accountTransport() !== "none";
  const query = useQuery({
    queryKey: cloudSessionQueryKey,
    queryFn: () => probeCloudSessionPath(accountCloudSessionRequest),
    enabled: live,
    staleTime: 60_000,
    retry: false,
    refetchInterval: (current) => {
      const data = current.state.data;
      return data?.kind === "session" && data.session?.state === "starting" ? 3_000 : false;
    },
  });
  const { refetch } = query;
  const refresh = useCallback(() => refetch(), [refetch]);
  return { path: live ? (query.data ?? null) : LEGACY_CLOUD_SESSION_PATH, refresh };
}

/** The new way is on for this account (false while unknown: nothing changes until it is known). */
export function useCloudSessionOn(): boolean {
  return useCloudSessionPath().path?.kind === "session";
}

/**
 * "Not one of the person's computers": on the old way, a machine that only
 * keeps AI sign-ins (by its name, as before); on the new way such a machine
 * never reaches the lists, so nothing is hidden by name.
 */
export function useInvisibleBaseHost(): (computer: {
  readonly name: string;
  readonly isHarnessHost?: boolean | undefined;
}) => boolean {
  const on = useCloudSessionOn();
  return useCallback(
    (computer) => (on ? computer.isHarnessHost === true : isInvisibleBaseHost(computer)),
    [on],
  );
}

// ── The sign-in connection ───────────────────────────────────────────────────

export const CLOUD_SESSION_CONNECTION_LABEL = "Personal cloud session";

/**
 * Opens the plan's sign-in: a one-time link from the console, traded at once
 * for a connection this app can show the real sign-in through. The link is
 * not kept anywhere.
 */
export async function openCloudSessionSignIn(signal?: AbortSignal): Promise<EnvironmentId> {
  const record = await addSavedEnvironment({
    label: CLOUD_SESSION_CONNECTION_LABEL,
    pairingUrl: await requestCloudSessionSignInLink(
      accountCloudSessionRequest,
      signal ? { signal } : {},
    ),
  });
  useCloudSessionSignInsStore.getState().add(record.environmentId);
  return record.environmentId;
}

/** Drops a sign-in connection (the plan stays signed in at the session). */
export async function closeCloudSessionSignIn(environmentId: string): Promise<void> {
  try {
    await removeSavedEnvironment(environmentId as EnvironmentId);
  } finally {
    useCloudSessionSignInsStore.getState().remove(environmentId);
  }
}

/** Sign-in connections left over (a reload mid sign-in), except the one in use. */
export async function closeLeftoverCloudSessionSignIns(keep: string | null = null): Promise<void> {
  const leftovers = useCloudSessionSignInsStore.getState().ids.filter((id) => id !== keep);
  await Promise.all(leftovers.map((id) => closeCloudSessionSignIn(id).catch(() => undefined)));
}
