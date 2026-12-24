/**
 * Live dependencies for `makeCloudReady` (`cloudReady.logic.ts`): reads the
 * person's cloud computers from the shared machine list, wakes the main one
 * when none is reachable, asks old ones to update after their agents finish,
 * and follows an update that is already running.
 *
 * @module components/uno2/useCloudReady
 */
import type { EnvironmentId, UnoBox, UnoCloudState } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary/context";
import { useSavedEnvironmentRegistryStore } from "../../environments/runtime";
import { useMachineRows } from "../../hooks/useMachineRows";
import { unoCloudStateQueryOptions } from "../../lib/workspaceReactQuery";
import {
  fetchSelfUpdateStatus,
  selfUpdateQueryKey,
  type SelfUpdateStatus,
} from "../../selfUpdate/selfUpdate";
import { isBoxDead } from "../../unoBoxConnect";
import type { BaseHostCandidate } from "../../uno2/baseHost.logic";
import { useInvisibleBaseHost } from "../../uno2/useCloudSession";
import { isUpdatableBox, withTimeout } from "../../updateEverything/updateEverything.logic";
import {
  followWorkUpdate,
  POLL_REQUEST_MS,
  waitForWorkUpdate,
  wakeBoxEnvironment,
} from "../../updateEverything/workUpdate";
import type { MachineRow } from "../settings/machineRows";
import {
  type CloudComputer,
  type CloudOutcome,
  type CloudReadyDeps,
  makeCloudReady,
  pickMainCloud,
} from "./cloudReady.logic";

export interface CloudReadyRowEntry {
  readonly id: string;
  readonly label: string;
  readonly environmentId: EnvironmentId | null;
  readonly boxId: number | null;
  readonly own: boolean;
  readonly archived: boolean;
  readonly online: boolean;
  readonly canWake: boolean;
  readonly main: boolean;
}

function isArchivedBox(box: Pick<UnoBox, "status"> | null): boolean {
  return box !== null && box.status.trim().toLowerCase() === "archived";
}

function latestTimestampMs(...values: ReadonlyArray<string | null | undefined>): number {
  let best = 0;
  for (const value of values) {
    const parsed = value ? Date.parse(value) : Number.NaN;
    if (Number.isFinite(parsed) && parsed > best) best = parsed;
  }
  return best;
}

/**
 * Pure mapping from the app's machine list to cloud computer snapshots.
 * Returns null when the account's cloud list isn't known here (not linked,
 * offline, or no primary environment): `makeCloudReady` then leaves the press
 * untouched.
 */
export function buildCloudReadySnapshots(input: {
  readonly primaryEnvironmentId: EnvironmentId | null;
  readonly cloud: Pick<UnoCloudState, "connected" | "error"> | null | undefined;
  readonly machines: ReadonlyArray<MachineRow>;
  readonly savedLastConnectedById: Readonly<Partial<Record<string, string | null>>>;
  readonly isBaseHost: (candidate: BaseHostCandidate) => boolean;
}): readonly CloudReadyRowEntry[] | null {
  if (
    input.primaryEnvironmentId === null ||
    !input.cloud?.connected ||
    input.cloud.error !== null
  ) {
    return null;
  }

  const raw = input.machines.flatMap((row) => {
    if (row.kind !== "uno_box") return [];
    if (row.box && isBoxDead(row.box.status)) return [];
    if (row.box?.workMachine === false) return [];
    const archived = isArchivedBox(row.box);
    const own = !input.isBaseHost({
      name: row.box?.name ?? row.label,
      serviceHost: row.box?.serviceHost,
    });
    const online = row.environmentId !== null && (row.isPrimary || row.status === "online");
    const canWake = !archived && row.box !== null && isUpdatableBox(row.box);
    const lastUsedMs = latestTimestampMs(
      row.environmentId ? input.savedLastConnectedById[row.environmentId] : null,
      row.box?.lastActiveAt,
    );
    return [
      {
        id: row.key,
        label: row.label,
        environmentId: row.environmentId,
        boxId: row.box?.id ?? null,
        own,
        archived,
        online,
        canWake,
        chosenDefault: row.isDefault,
        servesPage: row.isPrimary,
        lastUsedMs,
      },
    ];
  });

  const mainId = pickMainCloud(raw);
  return raw.map((entry) => ({
    id: entry.id,
    label: entry.label,
    environmentId: entry.environmentId,
    boxId: entry.boxId,
    own: entry.own,
    archived: entry.archived,
    online: entry.online,
    canWake: entry.canWake,
    main: entry.id === mainId,
  }));
}

export function cloudComputerFromStatus(input: {
  readonly id: string;
  readonly status: SelfUpdateStatus | null;
  readonly own: boolean;
  readonly archived: boolean;
  readonly main: boolean;
}): CloudComputer {
  const { status } = input;
  return {
    id: input.id,
    version: status?.currentVersion ?? null,
    latestVersion: status?.latestVersion ?? null,
    asleep: false,
    canUpdate: Boolean(status?.supported && status.canUpdate),
    updating: status?.state === "updating",
    archived: input.archived,
    own: input.own,
    main: input.main,
  };
}

export interface CloudReadyRuntime {
  readonly readSnapshot: () => readonly CloudReadyRowEntry[] | null;
  readonly fetchStatus: (environmentId: EnvironmentId) => Promise<SelfUpdateStatus | null>;
  readonly wakeBox: (entry: Pick<CloudReadyRowEntry, "boxId" | "label">) => Promise<EnvironmentId>;
  readonly updateWork: (environmentId: EnvironmentId) => Promise<"updated" | "waiting">;
  readonly followWork: (environmentId: EnvironmentId) => Promise<"updated">;
  readonly onStatusChanged?: ((environmentId: EnvironmentId) => void) | undefined;
  readonly onWork?: (() => void) | undefined;
}

/** Wires `CloudReadyDeps` onto the runtime calls from `workUpdate.ts`. */
export function createCloudReadyDeps(runtime: CloudReadyRuntime): CloudReadyDeps {
  const entryById = new Map<string, CloudReadyRowEntry>();
  const envById = new Map<string, EnvironmentId>();

  const readStatus = (environmentId: EnvironmentId) =>
    withTimeout(runtime.fetchStatus(environmentId), POLL_REQUEST_MS, "no answer").catch(() => null);

  return {
    list: async () => {
      const snapshot = runtime.readSnapshot();
      if (snapshot === null) return null;
      entryById.clear();
      envById.clear();
      for (const entry of snapshot) {
        entryById.set(entry.id, entry);
        if (entry.environmentId !== null) envById.set(entry.id, entry.environmentId);
      }
      return Promise.all(
        snapshot.map(async (entry): Promise<CloudComputer> => {
          if (!entry.online || entry.environmentId === null) {
            return {
              id: entry.id,
              version: null,
              latestVersion: null,
              asleep: true,
              canUpdate: entry.canWake,
              updating: false,
              archived: entry.archived,
              own: entry.own,
              main: entry.main,
            };
          }
          if (!entry.own || entry.archived) {
            return cloudComputerFromStatus({
              id: entry.id,
              status: null,
              own: entry.own,
              archived: entry.archived,
              main: entry.main,
            });
          }
          const status = await readStatus(entry.environmentId);
          return cloudComputerFromStatus({
            id: entry.id,
            status,
            own: entry.own,
            archived: entry.archived,
            main: entry.main,
          });
        }),
      );
    },
    wake: async (id) => {
      const entry = entryById.get(id);
      if (!entry || entry.boxId === null) {
        throw new Error("Couldn't reach the cloud computer.");
      }
      const environmentId = await runtime.wakeBox({ boxId: entry.boxId, label: entry.label });
      envById.set(id, environmentId);
      const status = await readStatus(environmentId);
      return cloudComputerFromStatus({
        id,
        status,
        own: true,
        archived: false,
        main: true,
      });
    },
    update: async (id) => {
      const environmentId = envById.get(id);
      if (!environmentId) throw new Error("Couldn't reach the cloud computer.");
      try {
        return await runtime.updateWork(environmentId);
      } finally {
        runtime.onStatusChanged?.(environmentId);
      }
    },
    follow: async (id) => {
      const environmentId = envById.get(id);
      if (!environmentId) throw new Error("Couldn't reach the cloud computer.");
      try {
        return await runtime.followWork(environmentId);
      } finally {
        runtime.onStatusChanged?.(environmentId);
      }
    },
    onWork: runtime.onWork,
  };
}

/**
 * Ensures the person's cloud computer runs a recent enough Uno Work before
 * telling the bot it can read the person's own computer.
 */
export function useCloudReady(): (onWork?: () => void) => Promise<CloudOutcome> {
  const queryClient = useQueryClient();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const machines = useMachineRows();
  const cloud = useQuery(unoCloudStateQueryOptions(primaryEnvironmentId)).data;
  const savedById = useSavedEnvironmentRegistryStore((state) => state.byId);
  const isBaseHost = useInvisibleBaseHost();

  return useCallback(
    (onWork?: () => void) => {
      const savedLastConnectedById: Record<string, string | null> = {};
      for (const [id, record] of Object.entries(savedById)) {
        savedLastConnectedById[id] = record.lastConnectedAt;
      }
      const deps = createCloudReadyDeps({
        readSnapshot: () =>
          buildCloudReadySnapshots({
            primaryEnvironmentId,
            cloud,
            machines,
            savedLastConnectedById,
            isBaseHost,
          }),
        fetchStatus: fetchSelfUpdateStatus,
        wakeBox: (entry) => wakeBoxEnvironment(primaryEnvironmentId, entry.boxId, entry.label),
        updateWork: (environmentId) => waitForWorkUpdate(environmentId, "after-agents"),
        followWork: followWorkUpdate,
        onStatusChanged: (environmentId) => {
          void queryClient.invalidateQueries({ queryKey: selfUpdateQueryKey(environmentId) });
        },
        onWork,
      });
      return makeCloudReady(deps);
    },
    [cloud, isBaseHost, machines, primaryEnvironmentId, queryClient, savedById],
  );
}
