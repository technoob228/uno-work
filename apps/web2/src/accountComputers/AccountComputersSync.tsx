/**
 * Keeps the account's Uno Work computers connected in the desktop app without
 * a click (rules: accountComputers.logic.ts). Mounted once (root), renders
 * nothing. The browser build opens each computer in its own interface instead.
 */
import type { EnvironmentId, UnoBox, UnoCloudState } from "@t3tools/contracts";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";

import { accountRequest, accountTransport, interfaceUnoCloud } from "../account/unoAccount";
import { usePrimaryEnvironmentId } from "../environments/primary/context";
import {
  addSavedEnvironment,
  disconnectSavedEnvironment,
  getSavedEnvironmentRecord,
  getSavedEnvironmentRuntimeState,
  readEnvironmentConnection,
  removeSavedEnvironment,
  useSavedEnvironmentRegistryStore,
  waitForSavedEnvironmentRegistryHydration,
} from "../environments/runtime";
import { configureBackgroundComputers } from "../environments/runtime/backgroundComputers";
import { healSavedEnvironment } from "../environments/runtime/selfHeal";
import { adoptBackgroundComputer } from "../environments/runtime/service";
import { useMachineRows } from "../hooks/useMachineRows";
import { useReconnectEnvironment } from "../hooks/useReconnectEnvironment";
import {
  ensureClientSettingsHydrated,
  getClientSettings,
  updateClientSettings,
  useSettings,
} from "../hooks/useSettings";
import { unoCloudStateQueryOptions } from "../lib/workspaceReactQuery";
import { holdEconomyGate, releaseEconomyGate } from "../rpc/economyGate";
import { useStore } from "../store";
import { connectUnoBoxWith, isBoxRunning } from "../unoBoxConnect";
import { firstRunSince, planAccountComputers, retryDelayMs } from "./accountComputers.logic";

/** Short: a computer that isn't ready yet is tried again later, not waited for. */
const CONNECT_BUDGET_MS = 20_000;

async function readBoxRunning(boxId: number): Promise<boolean> {
  const raw = await accountRequest("GET", `/api/v1/boxes/${boxId}`);
  const body = typeof raw === "object" && raw !== null ? (raw as Record<string, unknown>) : {};
  const box = typeof body["box"] === "object" && body["box"] !== null ? body["box"] : body;
  const status = (box as Record<string, unknown>)["status"];
  return typeof status === "string" && isBoxRunning(status);
}

function connectInBackground(box: UnoBox) {
  return connectUnoBoxWith(
    {
      getState: () => interfaceUnoCloud.getState(),
      boxPower: () => Promise.reject(new Error("A computer is never woken in the background.")),
      mintConnection: async (boxId) => {
        // Asked again right before the link: the list may be half a minute old.
        if (!(await readBoxRunning(boxId))) throw new Error("The computer is not running.");
        return interfaceUnoCloud.connectBox({ boxId });
      },
      pair: (input) => addSavedEnvironment({ ...input, background: true }),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
      now: () => Date.now(),
    },
    box,
    { budgetMs: CONNECT_BUDGET_MS },
  );
}

export function AccountComputersSync() {
  return accountTransport() === "desktop" ? <Sync /> : null;
}

function Sync() {
  const primaryId = usePrimaryEnvironmentId();
  const cloud = useQuery(unoCloudStateQueryOptions(primaryId)).data;
  const rows = useMachineRows();
  const records = useSavedEnvironmentRegistryStore((state) => state.byId);
  const declined = useSettings((settings) => settings.accountComputersDeclined);
  const since = useSettings((settings) => settings.accountComputersSince);
  const [ready, setReady] = useState(false);
  const busy = useRef(false);
  const failures = useRef(new Map<number, { count: number; retryAt: number }>());
  const [pass, setPass] = useState(0);
  // Read when the account's list changes, not a reason to look again.
  const rowsRef = useRef(rows);
  rowsRef.current = rows;

  // Saved settings and computers first: before that "removed" and "known" are unknown.
  useEffect(() => {
    let disposed = false;
    configureBackgroundComputers({
      isBoxRunning: readBoxRunning,
      isDeclined: (boxId) => getClientSettings().accountComputersDeclined.includes(boxId),
    });
    void Promise.all([
      ensureClientSettingsHydrated(),
      waitForSavedEnvironmentRegistryHydration(),
    ]).then(() => {
      if (disposed) return;
      if (getClientSettings().accountComputersSince === null) {
        const saved = Object.keys(useSavedEnvironmentRegistryStore.getState().byId).length;
        updateClientSettings({ accountComputersSince: firstRunSince(saved, Date.now()) });
      }
      setReady(true);
    });
    return () => {
      disposed = true;
      configureBackgroundComputers(null);
    };
  }, []);

  useEffect(() => {
    if (!ready || since === null || cloud === undefined) return;
    const knownBoxIds = new Set(
      rowsRef.current.flatMap((row) => (row.environmentId !== null && row.box ? [row.box.id] : [])),
    );
    const plan = planAccountComputers({
      cloud: cloud as UnoCloudState,
      knownBoxIds,
      records: Object.values(records),
      declined: new Set(declined),
      since,
      retryAt: new Map([...failures.current].map(([id, entry]) => [id, entry.retryAt])),
      now: Date.now(),
    });
    for (const environmentId of plan.forget) {
      void removeSavedEnvironment(environmentId).catch(() => undefined);
    }
    for (const environmentId of plan.park) {
      // Held first: the link's own retry must find the gate shut.
      holdEconomyGate(environmentId);
      if (readEnvironmentConnection(environmentId)) {
        void disconnectSavedEnvironment(environmentId).catch(() => undefined);
      }
    }
    for (const environmentId of plan.resume) {
      releaseEconomyGate(environmentId);
      if (!readEnvironmentConnection(environmentId)) {
        void healSavedEnvironment(environmentId, "account-computer-awake");
      }
    }
    if (busy.current || plan.connect.length === 0) return;
    busy.current = true;
    void (async () => {
      // One at a time: each brings its chats along.
      for (const box of plan.connect) {
        if (getClientSettings().accountComputersDeclined.includes(box.id)) continue;
        try {
          await connectInBackground(box);
          failures.current.delete(box.id);
        } catch (error) {
          const count = (failures.current.get(box.id)?.count ?? 0) + 1;
          failures.current.set(box.id, { count, retryAt: Date.now() + retryDelayMs(count) });
          console.warn(
            `Account computer #${box.id} was not connected (attempt ${count}): ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      }
    })().finally(() => {
      busy.current = false;
      setPass((value) => value + 1);
    });
    // `pass`: what changed while connecting is looked at again.
  }, [cloud, declined, pass, ready, records, since]);

  useAdoptOpenedComputer();
  return null;
}

/** Opening a background computer, or one of its chats, makes it the person's. */
function useAdoptOpenedComputer() {
  const routeId = useParams({ strict: false }).environmentId as EnvironmentId | undefined;
  const activeId = useStore((state) => state.activeEnvironmentId);
  const { reconnect } = useReconnectEnvironment();
  useEffect(() => {
    for (const environmentId of new Set([routeId, activeId])) {
      if (!environmentId) continue;
      if (!getSavedEnvironmentRecord(environmentId)?.autoConnected) continue;
      const state = getSavedEnvironmentRuntimeState(environmentId)?.connectionState;
      if (state === "connected") adoptBackgroundComputer(environmentId);
      // Wakes it when it sleeps: this is the person's own click.
      else void reconnect(environmentId);
    }
  }, [activeId, reconnect, routeId]);
}
