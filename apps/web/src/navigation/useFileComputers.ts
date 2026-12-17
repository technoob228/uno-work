/**
 * The person's computers as `fileComputer.logic` needs them (status, system,
 * project folders), and the probe that asks connected computers in turn
 * whether they have a file.
 *
 * @module navigation/useFileComputers
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";

import { readEnvironmentApi } from "../environmentApi";
import { usePrimaryEnvironmentDescriptor } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useMachineRows } from "../hooks/useMachineRows";
import { selectProjectsAcrossEnvironments, useStore } from "../store";
import type { FileComputer } from "./fileComputer.logic";

const PROBE_TIMEOUT_MS = 8_000;

export function useFileComputers(): ReadonlyArray<FileComputer> {
  const rows = useMachineRows();
  const primary = usePrimaryEnvironmentDescriptor();
  const runtimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const projects = useStore(useShallow(selectProjectsAcrossEnvironments));
  return useMemo(() => {
    const rootsById = new Map<string, string[]>();
    for (const project of projects) {
      if (!project.cwd) continue;
      const roots = rootsById.get(project.environmentId) ?? [];
      roots.push(project.cwd);
      rootsById.set(project.environmentId, roots);
    }
    return rows.flatMap((row): FileComputer[] => {
      if (!row.environmentId) return [];
      const runtime = runtimeById[row.environmentId];
      const descriptor = row.isPrimary
        ? primary
        : (runtime?.descriptor ?? runtime?.serverConfig?.environment ?? null);
      const connection = runtime?.connectionState;
      return [
        {
          environmentId: row.environmentId,
          label: row.label,
          status: row.status,
          reachable: row.isPrimary || connection === "connected",
          connecting: connection === "connecting" || connection === "reconnecting",
          os: descriptor?.platform.os ?? null,
          background: row.isBackground === true,
          roots: rootsById.get(row.environmentId) ?? [],
          boxId: row.box?.id ?? null,
          savedConnection: row.isSavedConnection,
        },
      ];
    });
  }, [primary, projects, rows, runtimeById]);
}

/** The file is there, only not readable: that computer has it. */
function isPermissionError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return /eacces|eperm|permission denied/i.test(message);
}

/**
 * The first of `order` that has `path`, or null. Each computer gets a short
 * read (one byte); one that doesn't answer in time counts as not having it,
 * one that refuses to read it (permissions) as having it.
 */
export async function findComputerWithFile(
  path: string,
  order: ReadonlyArray<string>,
): Promise<EnvironmentId | null> {
  for (const environmentId of order) {
    const api = readEnvironmentApi(environmentId as EnvironmentId);
    if (!api) continue;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        api.filesystem.readFile({ path, maxBytes: 1 }),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("timed out")), PROBE_TIMEOUT_MS);
        }),
      ]);
      return environmentId as EnvironmentId;
    } catch (error) {
      if (isPermissionError(error)) return environmentId as EnvironmentId;
    } finally {
      if (timer !== undefined) clearTimeout(timer);
    }
  }
  return null;
}
