/**
 * While the app is open, asks every online own cloud computer below 0.0.236
 * with a newer release on offer to update, in a quiet moment and at most once
 * a day per computer and version. Mounted once in the app root; renders nothing.
 *
 * @module selfUpdate/CloudAutoUpdateSync
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useMemo, useRef } from "react";

import { lastPersonInputAt } from "../components/economy/EconomyPresence";
import { useMachineRows } from "../hooks/useMachineRows";
import { selectEnvironmentState, selectSidebarThreadsForEnvironment, useStore } from "../store";
import { isBoxDead } from "../unoBoxConnect";
import { useInvisibleBaseHost } from "../uno2/useCloudSession";
import {
  type AutoUpdateCloudCandidate,
  autoUpdateAttemptKey,
  isChatBusy,
  isPersonQuiet,
  pickCloudsToAutoUpdate,
  readAutoUpdateAttempts,
  recordAutoUpdateAttempt,
} from "./cloudAutoUpdate.logic";
import { requestSelfUpdate, selfUpdateQueryKey, selfUpdateQueryOptions } from "./selfUpdate";

const LOOK_EVERY_MS = 60_000;

interface OnlineOwnCloudRow {
  readonly id: string;
  readonly environmentId: EnvironmentId;
}

function isCloudBusy(environmentId: EnvironmentId): boolean {
  const state = useStore.getState();
  if (!selectEnvironmentState(state, environmentId).bootstrapComplete) return true;
  return selectSidebarThreadsForEnvironment(state, environmentId).some(isChatBusy);
}

export function useCloudAutoUpdate(): void {
  const queryClient = useQueryClient();
  const machines = useMachineRows();
  const isBaseHost = useInvisibleBaseHost();
  const askedInSession = useRef(new Set<string>());

  const onlineOwnClouds = useMemo<readonly OnlineOwnCloudRow[]>(() => {
    const out: OnlineOwnCloudRow[] = [];
    for (const row of machines) {
      if (row.kind !== "uno_box") continue;
      if (row.box && isBoxDead(row.box.status)) continue;
      if (row.box?.workMachine === false) continue;
      if (row.box && row.box.status.trim().toLowerCase() === "archived") continue;
      if (row.environmentId === null || (!row.isPrimary && row.status !== "online")) continue;
      if (
        isBaseHost({
          name: row.box?.name ?? row.label,
          serviceHost: row.box?.serviceHost,
        })
      ) {
        continue;
      }
      out.push({
        id: row.box ? `box:${row.box.id}` : row.environmentId,
        environmentId: row.environmentId,
      });
    }
    return out;
  }, [isBaseHost, machines]);

  const statusQueries = useQueries({
    queries: onlineOwnClouds.map((cloud) => selfUpdateQueryOptions(cloud.environmentId)),
  });

  const look = useEffectEvent((openedAt: number) => {
    const now = Date.now();
    if (!isPersonQuiet({ now, openedAt, lastInputAt: lastPersonInputAt() })) return;
    const candidates: AutoUpdateCloudCandidate[] = onlineOwnClouds.map((cloud, index) => ({
      id: cloud.id,
      environmentId: cloud.environmentId,
      own: true,
      archived: false,
      online: true,
      busy: isCloudBusy(cloud.environmentId),
      status: statusQueries[index]?.data,
    }));
    for (const pick of pickCloudsToAutoUpdate(candidates, {
      now,
      attempts: readAutoUpdateAttempts(),
    })) {
      const attemptKey = autoUpdateAttemptKey(pick.id, pick.targetVersion);
      if (askedInSession.current.has(attemptKey)) continue;
      askedInSession.current.add(attemptKey);
      recordAutoUpdateAttempt(pick.id, pick.targetVersion, now);
      void requestSelfUpdate(pick.environmentId, "after-agents")
        .then((nextStatus) => {
          queryClient.setQueryData(selfUpdateQueryKey(pick.environmentId), nextStatus);
        })
        .catch(() => {
          // Best-effort: the Update button stays available.
        });
    }
  });

  useEffect(() => {
    const openedAt = Date.now();
    const timer = setInterval(() => look(openedAt), LOOK_EVERY_MS);
    return () => clearInterval(timer);
  }, []);
}

export function CloudAutoUpdateSync() {
  useCloudAutoUpdate();
  return null;
}
