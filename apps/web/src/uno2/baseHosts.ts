/**
 * The person's own machines, for every 2.0 list and picker: the account's
 * service machine (token VM) is left out by the one rule in
 * `baseHost.logic.ts`, on both ways of signing AI plans in.
 *
 * @module uno2/baseHosts
 */
import { useMemo } from "react";

import { type BaseHostCandidate, withoutBaseHosts } from "./baseHost.logic";
import type { ConnectedComputer } from "./types";
import { useInvisibleBaseHost } from "./useCloudSession";
import { type ConnectedComputersSummary, useConnectedComputersSummary } from "./useUno2Computers";

/** Any list of machines (account boxes, rows) without the service machine. */
export function useVisibleBoxes<Row extends BaseHostCandidate>(
  rows: readonly Row[],
): readonly Row[] {
  const isBaseHost = useInvisibleBaseHost();
  return useMemo(() => withoutBaseHosts(rows, isBaseHost), [rows, isBaseHost]);
}

/** `useConnectedComputersSummary` without the service machine. */
export function useVisibleComputersSummary(): ConnectedComputersSummary {
  const summary = useConnectedComputersSummary();
  const computers = useVisibleBoxes(summary.computers);
  return useMemo(
    () => (computers === summary.computers ? summary : { ...summary, computers }),
    [computers, summary],
  );
}

/** The person's computers, for lists and pickers. */
export function useVisibleComputers(): readonly ConnectedComputer[] {
  return useVisibleComputersSummary().computers;
}
