/**
 * Automatic Project Threads ("Project chats") for a bot's workspace:
 * shows live and recent Mac & cloud chats automatically linked to the bot's
 * projects — zero manual thread dragging required.
 *
 * Combines three sources gracefully:
 *   1. `GET /v1/bots/{id}/project-chats` (Track 2 exact contract, with `?refresh=1`)
 *   2. `board.project_chats` / `board.project_chats_computers` on `AccountSharedBoard`
 *   3. Connected Mac & cloud threads already live in Uno Work's store matched
 *      against `bot.projects` and `bot.workspace_paths`
 *
 * Older bot services that don't expose `/project-chats` fall back silently with
 * zero error banners or retry loops.
 *
 * @module uno2/projectChats
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useState } from "react";

import { accountTransport } from "../account/unoAccount";
import { useSidebarEnvironmentLabelResolver } from "../components/sidebar/useSidebarMachineIdentities";
import { usePrimaryEnvironmentId } from "../environments/primary";
import { type EnvironmentState, useStore } from "../store";
import type { SidebarThreadSummary } from "../types";
import { getSharedFluidBotsClient, isFluidBotsAuthRequiredError } from "./fluidBotsClient";
import {
  botProjectTokens,
  emptyProjectChatsResponse,
  hasWildcardProjectBot,
  inferComputerKind,
  mergeProjectChatComputers,
  mergeProjectChats,
  pathBasename,
  projectMatchesBotTokens,
} from "./projectChats.logic";
import { useAccountSharedBoard } from "./sharedBoardApi";
import type {
  BotProfile,
  BotProjectChat,
  BotProjectChatComputerStatus,
  BotProjectChatsResponse,
} from "./types";
import { uno2QueryKeys } from "./useUno2Data";

export {
  botProjectTokens,
  buildLocalMacSyncPayload,
  computeProjectChatCounts,
  emptyProjectChatsResponse,
  hasWildcardProjectBot,
  inferComputerKind,
  isLocalCwdAllowedForBotSync,
  isOwnComputerAllowedForBot,
  mergeProjectChatComputers,
  mergeProjectChats,
  normalizeProjectChat,
  normalizeProjectChatComputerStatus,
  normalizeProjectChatsResponse,
  projectFromCwd,
  projectMatchesBotTokens,
  sanitizeProjectChatSnippet,
} from "./projectChats.logic";

const EMPTY_CHATS: readonly BotProjectChat[] = [];
const EMPTY_COMPUTERS: readonly BotProjectChatComputerStatus[] = [];
const EMPTY_RESPONSES: readonly BotProjectChatsResponse[] = [];

function threadSummaryStatus(summary: SidebarThreadSummary): BotProjectChat["status"] {
  if (summary.hasPendingApprovals || summary.hasPendingUserInput || summary.personCalledAt) {
    return "waiting_user";
  }
  const sessionStatus = summary.session?.status;
  if (sessionStatus === "running" || sessionStatus === "connecting") return "running";
  if (sessionStatus === "error") return "error";
  if (summary.backgroundWork || summary.childWork?.working) return "running";
  if (summary.settledOverride === "settled") return "done";
  return "idle";
}

function threadSummaryLine(summary: SidebarThreadSummary): string | undefined {
  if (summary.hasPendingApprovals) return "Waiting for approval";
  if (summary.hasPendingUserInput) return "Waiting for your answer";
  if (summary.personCallReason?.trim()) return summary.personCallReason.trim();
  if (summary.branch?.trim()) return `Branch ${summary.branch.trim()}`;
  return undefined;
}

/** Extract live & recent threads from connected Mac & cloud environments matching `bots`. */
export function extractStoreProjectChats(input: {
  readonly bots: readonly BotProfile[];
  readonly environmentStateById: Readonly<Record<string, EnvironmentState>>;
  readonly resolveEnvironmentLabel: (envId: EnvironmentId) => string | null;
  readonly localDesktopEnvironmentId?: EnvironmentId | null | undefined;
}): readonly BotProjectChat[] {
  const tokens = botProjectTokens(input.bots);
  const wildcard = hasWildcardProjectBot(input.bots);
  if (tokens.size === 0 && !wildcard) return EMPTY_CHATS;
  const out: BotProjectChat[] = [];
  for (const [envId, envState] of Object.entries(input.environmentStateById)) {
    const isOwnEnv =
      input.localDesktopEnvironmentId !== undefined &&
      input.localDesktopEnvironmentId !== null &&
      envId === input.localDesktopEnvironmentId;
    const computerName =
      input.resolveEnvironmentLabel(envId as EnvironmentId)?.trim() ||
      (isOwnEnv ? "Mac" : "Cloud");
    const computerKind = inferComputerKind(computerName, undefined, isOwnEnv ? true : undefined);
    const isOwnComputer = isOwnEnv ? true : computerKind === "mac";
    for (const threadId of envState.threadIds) {
      const summary = envState.sidebarThreadSummaryById[threadId];
      const shell = envState.threadShellById[threadId];
      if (!summary && !shell) continue;
      const archivedAt = summary?.archivedAt ?? shell?.archivedAt;
      if (archivedAt) continue;
      // Skip internal assistant threads and "Keep other agents out" threads.
      const assistantRole = summary?.assistantRole ?? shell?.assistantRole;
      if (assistantRole === "chat" || assistantRole === "spawned") continue;
      if (summary?.spawnKind === "subagent") continue;
      if (shell?.agentsClosedAt) continue;
      const projectId = summary?.projectId ?? shell?.projectId;
      const project = projectId ? envState.projectById[projectId] : undefined;
      if (!project) continue;
      if (!wildcard && !projectMatchesBotTokens(project, tokens)) continue;
      const title = (summary?.title ?? shell?.title ?? "").trim() || "Untitled chat";
      const updatedAt =
        summary?.updatedAt ??
        shell?.updatedAt ??
        summary?.latestUserMessageAt ??
        summary?.createdAt ??
        shell?.createdAt ??
        "";
      const status: BotProjectChat["status"] = summary
        ? threadSummaryStatus(summary)
        : envState.threadSessionById[threadId]?.status === "running"
          ? "running"
          : "idle";
      const lastSummary = summary ? threadSummaryLine(summary) : undefined;
      out.push({
        thread_id: threadId,
        project: project.name || pathBasename(project.cwd),
        title,
        computer: computerName,
        computer_name: computerName,
        is_own_computer: isOwnComputer,
        computer_kind: computerKind,
        environment_id: envId,
        app: "Uno Work",
        status,
        updated_at: updatedAt,
        ...(lastSummary ? { last_summary: lastSummary, ended_note: lastSummary } : {}),
      });
    }
  }
  return out;
}

async function fetchScopedProjectChats(
  scopedBots: readonly BotProfile[],
  options?: {
    readonly refresh?: boolean;
    readonly previousByBotId?: ReadonlyMap<string, BotProjectChatsResponse>;
  },
): Promise<readonly BotProjectChatsResponse[]> {
  const client = getSharedFluidBotsClient();
  const settled = await Promise.allSettled(
    scopedBots.map(async (bot): Promise<BotProjectChatsResponse> => {
      if (typeof client.getProjectChats === "function") {
        return await client.getProjectChats(
          bot.id,
          options?.refresh ? { refresh: true } : undefined,
        );
      }
      if (typeof client.listProjectChats === "function") {
        const chats = await client.listProjectChats(bot.id);
        return {
          ...emptyProjectChatsResponse(bot.id),
          projects: [...bot.projects],
          chats,
        };
      }
      return emptyProjectChatsResponse(bot.id);
    }),
  );
  let anySucceeded = false;
  let firstError: unknown = null;
  const out: BotProjectChatsResponse[] = [];
  for (let i = 0; i < settled.length; i += 1) {
    const res = settled[i]!;
    const bot = scopedBots[i]!;
    if (res.status === "fulfilled") {
      anySucceeded = true;
      out.push(res.value);
    } else {
      if (isFluidBotsAuthRequiredError(res.reason)) throw res.reason;
      if (firstError === null) firstError = res.reason;
      const prev = options?.previousByBotId?.get(bot.id);
      if (prev) {
        out.push({ ...prev, stale: true });
      }
    }
  }
  if (!anySucceeded && firstError !== null) {
    throw firstError;
  }
  return out;
}

export function useBotProjectChats(input: {
  readonly bots: readonly BotProfile[];
  readonly activeBotId: string | null;
  readonly scope: "bot" | "all";
  readonly enabled?: boolean;
}): {
  readonly chats: readonly BotProjectChat[];
  readonly computers: readonly BotProjectChatComputerStatus[];
  readonly stale: boolean;
  readonly syncedAt: string;
  readonly isLoading: boolean;
  readonly isRefreshing: boolean;
  readonly refresh: () => Promise<void>;
} {
  const enabled = input.enabled ?? true;
  const queryClient = useQueryClient();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const scopedBots = useMemo(
    () =>
      input.scope === "all"
        ? input.bots
        : input.bots.filter((bot) => bot.id === input.activeBotId),
    [input.activeBotId, input.bots, input.scope],
  );
  const queryBotId = input.scope === "bot" ? input.activeBotId : (input.bots[0]?.id ?? null);
  const queryKey = useMemo(
    () =>
      [
        ...uno2QueryKeys.botProjectChats(input.scope === "all" ? "__all__" : (queryBotId ?? "")),
        scopedBots.map((b) => b.id).join(","),
      ] as const,
    [input.scope, queryBotId, scopedBots],
  );

  const endpointQuery = useQuery({
    queryKey,
    queryFn: () => {
      const previous = queryClient.getQueryData<readonly BotProjectChatsResponse[]>(queryKey);
      const previousByBotId = previous
        ? new Map(previous.map((res) => [res.bot_id, res] as const))
        : undefined;
      return fetchScopedProjectChats(
        scopedBots,
        previousByBotId ? { previousByBotId } : undefined,
      );
    },
    enabled: enabled && scopedBots.length > 0,
    staleTime: 15_000,
    retry: false,
  });

  const { board } = useAccountSharedBoard({ enabled: enabled && scopedBots.length > 0 });
  const environmentStateById = useStore((state) => state.environmentStateById);
  const resolveEnvironmentLabel = useSidebarEnvironmentLabelResolver();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const localDesktopEnvironmentId =
    accountTransport() === "desktop" ? primaryEnvironmentId : null;

  const responses = endpointQuery.data ?? EMPTY_RESPONSES;

  const chats = useMemo(() => {
    const tokens = botProjectTokens(scopedBots);
    const wildcard = hasWildcardProjectBot(scopedBots);
    const storeChats = extractStoreProjectChats({
      bots: scopedBots,
      environmentStateById,
      resolveEnvironmentLabel,
      localDesktopEnvironmentId,
    });
    const endpointChats = responses.flatMap((res) => res.chats);
    const boardChats = Array.isArray(board.project_chats) ? board.project_chats : EMPTY_CHATS;
    return mergeProjectChats(
      [endpointChats, boardChats, storeChats],
      !wildcard && tokens.size > 0 ? tokens : undefined,
    );
  }, [
    board.project_chats,
    environmentStateById,
    localDesktopEnvironmentId,
    resolveEnvironmentLabel,
    responses,
    scopedBots,
  ]);

  const computers = useMemo(() => {
    const endpointComputers = responses.flatMap((res) => res.computers);
    const boardComputers = Array.isArray(board.project_chats_computers)
      ? board.project_chats_computers
      : EMPTY_COMPUTERS;
    return mergeProjectChatComputers([endpointComputers, boardComputers]);
  }, [board.project_chats_computers, responses]);

  const stale = useMemo(
    () => endpointQuery.isError || responses.some((res) => res.stale),
    [endpointQuery.isError, responses],
  );
  const syncedAt = useMemo(() => {
    let latest = board.project_chats_synced_at ?? "";
    for (const res of responses) {
      if (res.synced_at && (!latest || Date.parse(res.synced_at) > Date.parse(latest))) {
        latest = res.synced_at;
      }
    }
    return latest;
  }, [board.project_chats_synced_at, responses]);

  const refresh = useCallback(async () => {
    if (scopedBots.length === 0 || isRefreshing) return;
    setIsRefreshing(true);
    try {
      const previous = queryClient.getQueryData<readonly BotProjectChatsResponse[]>(queryKey);
      const previousByBotId = previous
        ? new Map(previous.map((res) => [res.bot_id, res] as const))
        : undefined;
      const fresh = await fetchScopedProjectChats(scopedBots, {
        refresh: true,
        ...(previousByBotId ? { previousByBotId } : {}),
      });
      queryClient.setQueryData(queryKey, fresh);
      const client = getSharedFluidBotsClient();
      if (typeof client.getSharedBoard === "function") {
        void client
          .getSharedBoard({ include_project_chats: true, refresh_project_chats: true })
          .then((boardFresh) => {
            if (boardFresh) queryClient.setQueryData(uno2QueryKeys.sharedBoard, boardFresh);
          })
          .catch(() => {
            void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard });
          });
      } else {
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard });
      }
    } catch {
      // Keep the previously cached chats visible on transient failure.
    } finally {
      setIsRefreshing(false);
    }
  }, [isRefreshing, queryClient, queryKey, scopedBots]);

  return {
    chats,
    computers,
    stale,
    syncedAt,
    isLoading: endpointQuery.isLoading && chats.length === 0,
    isRefreshing,
    refresh,
  };
}
