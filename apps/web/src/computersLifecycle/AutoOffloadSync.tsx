/**
 * Mounted once in `__root.tsx`: when the user explicitly opts into
 * "Auto-offload chats to the cloud on sleep" (OFF by default), listens for
 * Electron's `powerMonitor` suspend event and:
 *   1. Moves active brain-in-the-cloud chats executing on this computer into
 *      the cloud computer (`computers.continueInCloud`) before the connection
 *      drops so fresh project files are carried over.
 *   2. Hands off active purely-local desktop chats to the cloud harness host
 *      via `runContinueOnMachine` (files + history, no GitHub required).
 */
import type { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { useEffect, useRef } from "react";

import {
  descriptorCarriesPages,
  descriptorSupportsDirectContinue,
  resolveContinueTargetProject,
  runContinueOnMachine,
  type ContinueOnMachineDeps,
} from "../continueOnMachine";
import { ensureEnvironmentApi } from "../environmentApi";
import { readPrimaryEnvironmentDescriptor, usePrimaryEnvironmentId } from "../environments/primary";
import {
  ensureEnvironmentConnectionBootstrapped,
  useSavedEnvironmentRuntimeStore,
} from "../environments/runtime";
import { selectProjectsAcrossEnvironments, useStore } from "../store";
import { useThisMacComputerId } from "../components/computersLifecycle/WhereAgentsRun";
import {
  selectCloudWorkspaceThreadsForComputer,
  selectThreadsForAutoOffload,
  type OffloadCandidateThread,
} from "./autoOffload.logic";
import { useLifecycle } from "./store";
import { useCloudHarnessHosts, useComputersHostId } from "./useComputers";

function toCandidateThreads(environmentId: EnvironmentId): {
  readonly threads: ReadonlyArray<OffloadCandidateThread>;
  readonly projectsById: Readonly<
    Record<string, { readonly id: ProjectId; readonly computerComputerId?: string | null }>
  >;
} {
  const envState = useStore.getState().environmentStateById[environmentId];
  if (!envState) return { threads: [], projectsById: {} };
  const threads: OffloadCandidateThread[] = [];
  for (const threadId of envState.threadIds) {
    const shell = envState.threadShellById[threadId];
    if (!shell) continue;
    const session = envState.threadSessionById[threadId];
    const turnState = envState.threadTurnStateById[threadId];
    const isRunning =
      session?.status === "running" ||
      session?.status === "connecting" ||
      turnState?.latestTurn?.state === "running";
    threads.push({
      id: shell.id,
      projectId: shell.projectId,
      archivedAt: shell.archivedAt,
      updatedAt: shell.updatedAt ?? shell.createdAt,
      isRunning,
    });
  }
  const projectsById: Record<
    string,
    { readonly id: ProjectId; readonly computerComputerId?: string | null }
  > = {};
  for (const projectId of envState.projectIds) {
    const project = envState.projectById[projectId];
    if (project) {
      projectsById[projectId] = {
        id: project.id,
        computerComputerId: project.computer?.computerId ?? null,
      };
    }
  }
  return { threads, projectsById };
}

export function AutoOffloadSync() {
  const autoOffloadToCloud = useLifecycle((state) => state.autoOffloadToCloud);
  const hostId = useComputersHostId();
  const cloudHosts = useCloudHarnessHosts();
  const primaryId = usePrimaryEnvironmentId();
  const thisMacId = useThisMacComputerId();
  const offloadedRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    if (!autoOffloadToCloud || hostId === null) return;
    const onSuspend = window.desktopBridge?.onSystemSuspend;
    if (typeof onSuspend !== "function") return;

    const targetHostLabel =
      cloudHosts.find((row) => row.environmentId === hostId)?.label ?? "Cloud computer";

    const handleSuspend = () => {
      const state = useLifecycle.getState();
      if (!state.autoOffloadToCloud) return;

      // 1. Continue active cloud-hosted threads that are executing on this computer.
      if (thisMacId !== null) {
        const { threads, projectsById } = toCandidateThreads(hostId);
        const candidates = selectCloudWorkspaceThreadsForComputer({
          threads,
          projectsById,
          localComputerId: thisMacId,
          alreadyOffloaded: offloadedRef.current,
        });
        for (const candidate of candidates) {
          offloadedRef.current.add(candidate.id);
          void ensureEnvironmentApi(hostId)
            .computers.continueInCloud({ threadId: candidate.id })
            .catch(() => {
              offloadedRef.current.delete(candidate.id);
            });
        }
      }

      // 2. Hand off active purely-local desktop threads to the cloud harness host.
      if (primaryId !== null && primaryId !== hostId) {
        const sourceDesc = readPrimaryEnvironmentDescriptor();
        const targetDesc =
          useSavedEnvironmentRuntimeStore.getState().byId[hostId]?.descriptor ?? null;
        if (
          !descriptorSupportsDirectContinue(sourceDesc) ||
          !descriptorSupportsDirectContinue(targetDesc)
        ) {
          return;
        }
        const { threads } = toCandidateThreads(primaryId);
        const localCandidates = selectThreadsForAutoOffload({
          threads,
          alreadyOffloaded: offloadedRef.current,
        });
        const allProjects = selectProjectsAcrossEnvironments(useStore.getState());
        const sourceProjectsById =
          useStore.getState().environmentStateById[primaryId]?.projectById ?? {};

        for (const candidate of localCandidates) {
          const sourceProject = sourceProjectsById[candidate.projectId];
          if (!sourceProject) continue;
          const targetProject = resolveContinueTargetProject({
            sourceProject,
            targetEnvironmentId: hostId,
            projects: allProjects,
            targetBaseDirectory: "~/projects",
          });
          offloadedRef.current.add(candidate.id);
          const deps: ContinueOnMachineDeps = {
            ensureTargetConnected: async () => {
              await ensureEnvironmentConnectionBootstrapped(hostId);
            },
            assertMachinesSupported: () => undefined,
            targetCarriesPages: () => descriptorCarriesPages(targetDesc),
            inspect: (input) => ensureEnvironmentApi(hostId).threadContinue.inspect(input),
            snapshot: (input) => ensureEnvironmentApi(primaryId).threadContinue.snapshot(input),
            readChunk: (input) => ensureEnvironmentApi(primaryId).threadContinue.readChunk(input),
            writeChunk: (input) => ensureEnvironmentApi(hostId).threadContinue.writeChunk(input),
            land: (input) => ensureEnvironmentApi(hostId).threadContinue.land(input),
            discardSource: (input) => ensureEnvironmentApi(primaryId).threadContinue.discard(input),
            complete: (input) => ensureEnvironmentApi(primaryId).threadContinue.complete(input),
            openThread: async (_input: { readonly threadId: ThreadId }) => undefined,
          };
          void runContinueOnMachine(deps, {
            sourceThreadId: candidate.id,
            targetMachineLabel: targetHostLabel,
            targetProject,
            copyEnv: false,
            archiveSource: false,
            moveProject: false,
          }).catch(() => {
            offloadedRef.current.delete(candidate.id);
          });
        }
      }
    };

    return onSuspend(handleSuspend);
  }, [autoOffloadToCloud, cloudHosts, hostId, primaryId, thisMacId]);

  return null;
}
