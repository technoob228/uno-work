/**
 * React Query hooks & local thin-connected hands registry for Uno Work 2.0.
 *
 * Bridges:
 * - Fluid Bots client (`/v1/bots/*`)
 * - AI Sources client (`/api/v1/ai/sources*`)
 * - Unified Computers list (existing `useMachineRows` + `useMyComputers` + thin
 *   `uno-connect` hands registered via 1-command dialog)
 *
 * @module uno2/useUno2Data
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo } from "react";
import { create } from "zustand";

import { accountTransport } from "../account/unoAccount";
import { usePrimaryEnvironmentDescriptor } from "../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../environments/runtime";
import { useMachineRows } from "../hooks/useMachineRows";
import { useMyComputers } from "../localComputer/useMyComputers";
import { useMyComputersHostId } from "../computersLifecycle/useComputers";
import { getSharedAISourcesClient } from "./aiSourcesClient";
import {
  clearFluidBotsApiKey,
  getSharedFluidBotsClient,
  isFluidBotsAuthRequiredError,
  saveFluidBotsApiKey,
} from "./fluidBotsClient";
import { HAND_PROTOCOL_V1, normalizeComputerHandStatus } from "./handProtocol";
import type {
  BotProfile,
  BotTask,
  ConnectedComputer,
  CreateAISourceInput,
  CreateBotInput,
  ImportHermesInput,
  ReportQuotaInput,
  RoutingPolicy,
  SendBotMessageInput,
  SteerTaskInput,
  UpdateAISourceInput,
  UpdateBotInput,
} from "./types";

// ── Query keys ────────────────────────────────────────────────────────────────

export const uno2QueryKeys = {
  bots: ["uno2", "bots"] as const,
  botStream: (botId: string) => ["uno2", "bots", botId, "stream"] as const,
  botTasks: (botId: string) => ["uno2", "bots", botId, "tasks"] as const,
  botMemory: (botId: string) => ["uno2", "bots", botId, "memory"] as const,
  allBotTasks: ["uno2", "bots", "all-tasks"] as const,
  aiSources: ["uno2", "ai-sources"] as const,
};

// ── Fluid Bots hooks ──────────────────────────────────────────────────────────

/** A refused key is not a hiccup: show the key card at once, no retries. */
function retryUnlessAuth(failureCount: number, error: unknown): boolean {
  return !isFluidBotsAuthRequiredError(error) && failureCount < 2;
}

// Every queryFn asks for the shared client at call time, so a freshly entered
// access key is used by the very next fetch.

export function useFluidBots() {
  const query = useQuery({
    queryKey: uno2QueryKeys.bots,
    queryFn: () => getSharedFluidBotsClient().listBots(),
    staleTime: 15_000,
    retry: retryUnlessAuth,
  });
  const client = getSharedFluidBotsClient();
  const authError = isFluidBotsAuthRequiredError(query.error) ? query.error : null;
  return {
    ...query,
    bots: query.data ?? [],
    mode: client.getMode(),
    baseUrl: client.getBaseUrl(),
    hasApiKey: client.getApiKey() !== null,
    authRequired: authError !== null,
    keyRejected: authError?.keyRejected ?? false,
  };
}

/** Save or forget the bot access key, then reload every bot query. */
export function useFluidBotsAccessKey() {
  const queryClient = useQueryClient();
  const reload = useCallback(
    () => queryClient.resetQueries({ queryKey: uno2QueryKeys.bots }),
    [queryClient],
  );
  const saveKey = useCallback(
    async (key: string, remember: boolean) => {
      saveFluidBotsApiKey(key, { remember });
      await reload();
    },
    [reload],
  );
  const forgetKey = useCallback(async () => {
    clearFluidBotsApiKey();
    await reload();
  }, [reload]);
  return { saveKey, forgetKey, reload };
}

export function useAllBotTasksMap(bots: readonly BotProfile[]) {
  const botIdsKey = bots.map((bot) => bot.id).join(",");
  return useQuery({
    queryKey: [...uno2QueryKeys.allBotTasks, botIdsKey],
    queryFn: async (): Promise<Record<string, readonly BotTask[]>> => {
      const client = getSharedFluidBotsClient();
      const pairs = await Promise.all(
        bots.map(async (bot) => {
          const tasks = await client.listTasks(bot.id).catch(() => []);
          return [bot.id, tasks] as const;
        }),
      );
      return Object.fromEntries(pairs);
    },
    enabled: bots.length > 0,
    staleTime: 5_000,
  });
}

export function useBotStream(botId: string | null) {
  return useQuery({
    queryKey: uno2QueryKeys.botStream(botId ?? ""),
    queryFn: () => getSharedFluidBotsClient().getStream(botId!, { limit: 50 }),
    enabled: Boolean(botId),
    staleTime: 3_000,
    retry: retryUnlessAuth,
  });
}

export function useBotTasks(botId: string | null) {
  return useQuery({
    queryKey: uno2QueryKeys.botTasks(botId ?? ""),
    queryFn: () => getSharedFluidBotsClient().listTasks(botId!),
    enabled: Boolean(botId),
    staleTime: 3_000,
    retry: retryUnlessAuth,
  });
}

export function useBotMemory(botId: string | null) {
  return useQuery({
    queryKey: uno2QueryKeys.botMemory(botId ?? ""),
    queryFn: () => getSharedFluidBotsClient().getMemory(botId!),
    enabled: Boolean(botId),
    staleTime: 10_000,
    retry: retryUnlessAuth,
  });
}

export function useBotMutations() {
  const queryClient = useQueryClient();
  const client = {
    createBot: (input: CreateBotInput) => getSharedFluidBotsClient().createBot(input),
    updateBot: (botId: string, patch: UpdateBotInput) =>
      getSharedFluidBotsClient().updateBot(botId, patch),
    deleteBot: (botId: string) => getSharedFluidBotsClient().deleteBot(botId),
    importHermes: (input: ImportHermesInput) => getSharedFluidBotsClient().importHermes(input),
    sendMessage: (botId: string, input: SendBotMessageInput) =>
      getSharedFluidBotsClient().sendMessage(botId, input),
    steerTask: (botId: string, taskId: string, input: SteerTaskInput) =>
      getSharedFluidBotsClient().steerTask(botId, taskId, input),
  };

  const invalidateBot = async (botId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botMemory(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
    ]);
  };

  const createBot = useMutation({
    mutationFn: (input: CreateBotInput) => client.createBot(input),
    onSuccess: async (bot) => {
      await invalidateBot(bot.id);
    },
  });

  const updateBot = useMutation({
    mutationFn: ({ botId, patch }: { readonly botId: string; readonly patch: UpdateBotInput }) =>
      client.updateBot(botId, patch),
    onSuccess: async (bot) => {
      await invalidateBot(bot.id);
    },
  });

  const deleteBot = useMutation({
    mutationFn: (botId: string) => client.deleteBot(botId),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots }),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      ]);
    },
  });

  const importHermes = useMutation({
    mutationFn: (input: ImportHermesInput) => client.importHermes(input),
    onSuccess: async (bot) => {
      await invalidateBot(bot.id);
    },
  });

  const sendMessage = useMutation({
    mutationFn: ({
      botId,
      input,
    }: {
      readonly botId: string;
      readonly input: SendBotMessageInput;
    }) => client.sendMessage(botId, input),
    onSuccess: async (_res, vars) => {
      await invalidateBot(vars.botId);
    },
  });

  const steerTask = useMutation({
    mutationFn: ({
      botId,
      taskId,
      input,
    }: {
      readonly botId: string;
      readonly taskId: string;
      readonly input: SteerTaskInput;
    }) => client.steerTask(botId, taskId, input),
    onSuccess: async (_res, vars) => {
      await invalidateBot(vars.botId);
    },
  });

  return { createBot, updateBot, deleteBot, importHermes, sendMessage, steerTask };
}

// ── AI Sources hooks ──────────────────────────────────────────────────────────

export function useAISources() {
  const client = getSharedAISourcesClient();
  const query = useQuery({
    queryKey: uno2QueryKeys.aiSources,
    queryFn: () => client.getSnapshot(),
    staleTime: 10_000,
    retry: 1,
  });
  return {
    ...query,
    sources: query.data?.sources ?? [],
    policy: query.data?.policy ?? null,
    mode: client.getMode(),
  };
}

export function useAISourcesMutations() {
  const client = getSharedAISourcesClient();
  const queryClient = useQueryClient();

  const refresh = () => queryClient.invalidateQueries({ queryKey: uno2QueryKeys.aiSources });

  const createSource = useMutation({
    mutationFn: (input: CreateAISourceInput) => client.createSource(input),
    onSuccess: refresh,
  });

  const updateSource = useMutation({
    mutationFn: ({ id, patch }: { readonly id: string; readonly patch: UpdateAISourceInput }) =>
      client.updateSource(id, patch),
    onSuccess: refresh,
  });

  const deleteSource = useMutation({
    mutationFn: (id: string) => client.deleteSource(id),
    onSuccess: refresh,
  });

  const updatePolicy = useMutation({
    mutationFn: (policy: RoutingPolicy) => client.updatePolicy(policy),
    onSuccess: refresh,
  });

  const reportQuota = useMutation({
    mutationFn: ({ id, input }: { readonly id: string; readonly input: ReportQuotaInput }) =>
      client.reportQuota(id, input),
    onSuccess: refresh,
  });

  return { createSource, updateSource, deleteSource, updatePolicy, reportQuota };
}

// ── Thin-connected hands registry (client-side preview + real daemon merge) ──

interface ThinHandsState {
  readonly hands: readonly ConnectedComputer[];
  readonly addHand: (hand: ConnectedComputer) => void;
  readonly removeHand: (id: string) => void;
}

const SAMPLE_COMPUTERS: readonly ConnectedComputer[] = [
  {
    id: "macbook-pro",
    name: "MacBook Pro",
    kind: "mac",
    status: "online",
    protocol: HAND_PROTOCOL_V1,
    serverVersion: "uno-connect 1.0.0",
    detail: "This Mac",
    capabilities: ["exec", "files", "local-gpu"],
    source: "thin-connect",
    lastSeenAt: "2026-12-10T14:00:00Z",
  },
  {
    id: "harness-box",
    name: "harness-box",
    kind: "cloud_vm",
    status: "online",
    protocol: HAND_PROTOCOL_V1,
    serverVersion: "uno-connect 1.0.0",
    detail: "Always on · AI host",
    capabilities: ["harness-host"],
    isHarnessHost: true,
    boxId: 101,
    source: "thin-connect",
    lastSeenAt: "2026-12-10T14:00:00Z",
  },
  {
    id: "contabo-eu",
    name: "contabo-eu",
    kind: "vps",
    status: "idle",
    protocol: HAND_PROTOCOL_V1,
    serverVersion: "0.0.198",
    detail: "Outside server",
    capabilities: ["exec", "files"],
    source: "thin-connect",
    lastSeenAt: "2026-12-10T13:48:00Z",
  },
];

/**
 * Sample computers appear only in a local preview with no Uno account and no
 * real machines — never next to someone's real computers.
 */
export function shouldShowSampleComputers(input: {
  readonly liveComputerCount: number;
  readonly accountConnected: boolean;
}): boolean {
  return input.liveComputerCount === 0 && !input.accountConnected;
}

export const useThinHandsStore = create<ThinHandsState>((set) => ({
  hands: [],
  addHand: (hand) =>
    set((state) => ({
      hands: [hand, ...state.hands.filter((item) => item.id !== hand.id)],
    })),
  removeHand: (id) =>
    set((state) => ({
      hands: state.hands.filter((item) => item.id !== id),
    })),
}));

/**
 * Unified list of connected hands for the Computers entity: merges live Uno
 * Work machines (`useMachineRows`), local computer connectors
 * (`useMyComputers`), and thin `uno-connect` hands (`hand_protocol_v1`).
 */
export function useConnectedComputers(): readonly ConnectedComputer[] {
  const machineRows = useMachineRows();
  const primaryDescriptor = usePrimaryEnvironmentDescriptor();
  const runtimeById = useSavedEnvironmentRuntimeStore((state) => state.byId);
  const myComputersHostId = useMyComputersHostId();
  const myComputers = useMyComputers(myComputersHostId);
  const thinHands = useThinHandsStore((state) => state.hands);

  return useMemo(() => {
    const out: ConnectedComputer[] = [];
    const seenIds = new Set<string>();

    for (const row of machineRows) {
      const envId = row.environmentId;
      const descriptor =
        envId && primaryDescriptor?.environmentId === envId
          ? primaryDescriptor
          : envId
            ? (runtimeById[envId]?.descriptor ?? runtimeById[envId]?.serverConfig?.environment)
            : null;
      const id = envId ?? row.key;
      seenIds.add(id);
      out.push({
        id,
        name: row.label,
        kind: row.kind === "uno_box" ? "cloud_vm" : row.kind === "computer" ? "mac" : "vps",
        status: normalizeComputerHandStatus(row.status),
        protocol: descriptor?.handProtocol ?? HAND_PROTOCOL_V1,
        serverVersion: descriptor?.serverVersion ?? null,
        detail: row.detail,
        capabilities: ["exec", "files"],
        environmentId: envId,
        boxId: row.box?.id ?? null,
        source: "daemon",
      });
    }

    for (const local of myComputers.computers) {
      if (seenIds.has(local.id)) continue;
      seenIds.add(local.id);
      out.push({
        id: local.id,
        name: local.name,
        kind: "mac",
        status: local.online ? "online" : "offline",
        protocol: HAND_PROTOCOL_V1,
        serverVersion: null,
        detail: local.online ? "Connected" : "Offline",
        capabilities: ["exec", "files", "local-gpu"],
        source: "local-helper",
      });
    }

    for (const hand of thinHands) {
      if (seenIds.has(hand.id)) continue;
      seenIds.add(hand.id);
      out.push(hand);
    }

    if (
      shouldShowSampleComputers({
        liveComputerCount: out.length,
        accountConnected: accountTransport() !== "none",
      })
    ) {
      return [...SAMPLE_COMPUTERS];
    }

    return out;
  }, [machineRows, myComputers.computers, primaryDescriptor, runtimeById, thinHands]);
}
