/**
 * React Query hooks for Uno Work 2.0.
 *
 * Bridges:
 * - Fluid Bots client (`/v1/bots/*`, `/v1/inbox`): bots, stream, tasks and
 *   traces, memory, schedules, inbox, cloud docs
 * - The account's workspace UI store (`workspaceUiStore`), refreshed when a
 *   bot's reply changed it
 * - AI Sources client (`/api/v1/ai/sources*`)
 * - Account connectors (`/api/v1/work/connectors` via the Uno account)
 * - Unified Computers list (re-exported from `useUno2Computers`)
 *
 * @module uno2/useUno2Data
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useRef, useSyncExternalStore } from "react";

import { accountRequest, accountTransport } from "../account/unoAccount";
import { getSharedAISourcesClient } from "./aiSourcesClient";
import { activePolledLiveReply, maxBotMessageSeq, patchBotStreamCache } from "./botStreamState";
import {
  clearFluidBotsApiKey,
  getSharedFluidBotsClient,
  isDesktopAccountBotsBaseUrl,
  isFluidBotsAuthRequiredError,
  isFluidBotsConnectingError,
  saveFluidBotsApiKey,
} from "./fluidBotsClient";
import type {
  BotDocSummary,
  BotInboxResponse,
  BotProfile,
  BotSchedule,
  BotStreamResponse,
  BotTask,
  CreateAISourceInput,
  CreateBotDocInput,
  CreateBotInput,
  CreateBotScheduleInput,
  CreateMemoryFactInput,
  ReportQuotaInput,
  RoutingPolicy,
  SendBotMessageInput,
  SteerTaskInput,
  UpdateAISourceInput,
  UpdateBotDocInput,
  UpdateBotInput,
  UpdateBotScheduleInput,
  VoiceInterimUpdate,
} from "./types";
import { questionOver } from "./questionNumber";
import { refreshWorkspaceUI } from "./workspaceUiStore";
import { ownStorage } from "./ownStorage";

export {
  BUILTIN_HANDS,
  handIdForComputer,
  handLabel,
  partitionAccountComputers,
  shouldShowSampleComputers,
  useConnectedComputers,
  useConnectedComputersSummary,
  useThinHandsStore,
} from "./useUno2Computers";

// ── Query keys ────────────────────────────────────────────────────────────────

export const uno2QueryKeys = {
  bots: ["uno2", "bots"] as const,
  botStream: (botId: string) => ["uno2", "bots", botId, "stream"] as const,
  botTasks: (botId: string) => ["uno2", "bots", botId, "tasks"] as const,
  botTalks: (botId: string) => ["uno2", "bots", botId, "talks"] as const,
  botBursts: (botId: string) => ["uno2", "bots", botId, "bursts"] as const,
  botBurst: (botId: string, burstId: string) => ["uno2", "bots", botId, "bursts", burstId] as const,
  botProjectChats: (botId: string) => ["uno2", "bots", botId, "project-chats"] as const,
  sharedBoard: ["uno2", "shared-board"] as const,
  botMemory: (botId: string) => ["uno2", "bots", botId, "memory"] as const,
  allBotTasks: ["uno2", "bots", "all-tasks"] as const,
  botSchedules: (botId: string) => ["uno2", "bots", botId, "schedules"] as const,
  botDocs: (botId: string) => ["uno2", "bots", botId, "docs"] as const,
  botDoc: (botId: string, docId: string) => ["uno2", "bots", botId, "docs", docId] as const,
  allBotDocs: ["uno2", "bots", "all-docs"] as const,
  allBotSchedules: ["uno2", "bots", "all-schedules"] as const,
  taskTrace: (botId: string, taskId: string) =>
    ["uno2", "bots", botId, "tasks", taskId, "trace"] as const,
  inbox: ["uno2", "inbox"] as const,
  knowledgeProjects: ["uno2", "knowledge-projects"] as const,
  workConnectors: ["uno2", "work-connectors"] as const,
  aiSources: ["uno2", "ai-sources"] as const,
};

// ── Last opened bot ───────────────────────────────────────────────────────────

export const LAST_BOT_STORAGE_KEY = "uno2:last-bot-id";
export const DEFAULT_BOT_ID = "cooper";

/** The bot `/` reopens: the last one the person had open, else Cooper. */
export function readLastBotId(): string {
  try {
    return ownStorage()?.getItem(LAST_BOT_STORAGE_KEY)?.trim() || DEFAULT_BOT_ID;
  } catch {
    return DEFAULT_BOT_ID;
  }
}

export function writeLastBotId(botId: string): void {
  if (typeof window === "undefined" || !botId) return;
  try {
    ownStorage()?.setItem(LAST_BOT_STORAGE_KEY, botId);
  } catch {
    // ignore storage errors
  }
}

// ── Fluid Bots hooks ──────────────────────────────────────────────────────────

/** A refused key or rollout-connecting state should not spam immediate retries. */
function retryUnlessAuth(failureCount: number, error: unknown): boolean {
  return (
    !isFluidBotsAuthRequiredError(error) && !isFluidBotsConnectingError(error) && failureCount < 2
  );
}

// Every queryFn asks for the shared client at call time, so a freshly entered
// access key is used by the very next fetch.

/** `enabled: false` — nothing is read (a v1 screen that also renders with Work 2.0 off). */
/**
 * How many times in a row the console refused the bot list with 401 (nobody
 * signed in to Uno). Any other answer starts the count over, so an old blip at
 * start-up plus one new refusal is not "sign in" (review 18.12).
 */
let signInRefusalsInARow = 0;

async function listBotsCountingRefusals() {
  try {
    const bots = await getSharedFluidBotsClient().listBots();
    signInRefusalsInARow = 0;
    return bots;
  } catch (error) {
    signInRefusalsInARow =
      isFluidBotsConnectingError(error) && error.status === 401 ? signInRefusalsInARow + 1 : 0;
    throw error;
  }
}

export function useFluidBots(options: { readonly enabled?: boolean } = {}) {
  const query = useQuery({
    queryKey: uno2QueryKeys.bots,
    queryFn: listBotsCountingRefusals,
    staleTime: 15_000,
    retry: retryUnlessAuth,
    // An address with no way to the account won't grow one: nothing to ask again.
    refetchInterval: (q) =>
      isFluidBotsConnectingError(q.state.error) && getSharedFluidBotsClient().getBaseUrl() !== null
        ? 5_000
        : false,
    enabled: options.enabled ?? true,
  });
  const client = getSharedFluidBotsClient();
  const baseUrl = client.getBaseUrl();
  const desktopAccountProxy = isDesktopAccountBotsBaseUrl(baseUrl);
  const connecting = isFluidBotsConnectingError(query.error);
  // The console keeps answering 401: nobody is signed in to Uno here (never
  // signed in, or the sign-in ran out). Not "connecting" — that would spin
  // forever (night QA 18.12). Two refusals in a row, so a start-up blip isn't it;
  // an address with no way to the account needs no second try.
  const signInNeeded =
    isFluidBotsConnectingError(query.error) &&
    query.error.status === 401 &&
    (baseUrl === null || signInRefusalsInARow >= 2);
  const authError =
    !desktopAccountProxy && isFluidBotsAuthRequiredError(query.error) ? query.error : null;
  return {
    ...query,
    bots: query.data ?? [],
    mode: client.getMode(),
    baseUrl,
    hasApiKey: client.getApiKey() !== null,
    connecting: connecting && !signInNeeded,
    signInNeeded,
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
    // Home's In progress follows the tasks on its own: faster while one runs.
    refetchInterval: (query) =>
      Object.values(query.state.data ?? {}).some((tasks) =>
        tasks.some((task) => task.status === "running" || task.status === "queued"),
      )
        ? 10_000
        : 60_000,
  });
}

/** The bot looks at finished work and may add a word of its own: the talk stays live this long after its last line. */
const JUST_SAID_MS = 2 * 60_000;
/** With work going on the next line often follows at once: a chat just taken over asks for an Allow. */
const FOLLOWS_MS = 20_000;
/** Smooth word-by-word refresh cadence while `live_reply` is streaming from a background turn. */
export const LIVE_REPLY_POLL_MS = 500;
/** Brisk refresh while awaiting a reply, interim status, or right after a task completes. */
export const FAST_STREAM_POLL_MS = 1_000;
/** Active polling while a background task/burst is running so wake-up `live_reply` is caught on its first words. */
export const ACTIVE_TASK_POLL_MS = 1_500;
/** Window after a running task finishes during which we keep brisk polling to catch the wake-up reply. */
export const TASK_JUST_FINISHED_WINDOW_MS = 25_000;

export interface StreamPollContext {
  /** Timestamp (ms) when a previously running task or burst disappeared/finished, or null. */
  readonly taskFinishedAtMs?: number | null;
  /** Whether the browser tab/view is currently visible (default: true). */
  readonly visible?: boolean;
}

/** True when at least one background task or burst is actively executing (`running` / `queued`). */
export function hasWorkingTask(data: BotStreamResponse | undefined): boolean {
  if (!data) return false;
  return (
    data.active_tasks.some((task) => task.status === "running" || task.status === "queued") ||
    (data.bursts?.some((burst) => burst.status === "running") ?? false)
  );
}

/** True when any task or burst that was actively working in `before` is no longer working in `after`. */
export function didWorkingTaskFinish(
  before: BotStreamResponse | undefined,
  after: BotStreamResponse,
): boolean {
  if (!before) return false;
  const workingAfter = new Set(
    after.active_tasks
      .filter((task) => task.status === "running" || task.status === "queued")
      .map((task) => task.id),
  );
  if (
    before.active_tasks.some(
      (task) =>
        (task.status === "running" || task.status === "queued") && !workingAfter.has(task.id),
    )
  ) {
    return true;
  }
  const runningBurstsAfter = new Set(
    (after.bursts ?? []).filter((burst) => burst.status === "running").map((burst) => burst.id),
  );
  return (before.bursts ?? []).some(
    (burst) => burst.status === "running" && !runningBurstsAfter.has(burst.id),
  );
}

/**
 * Adaptive stream polling cadence:
 * - Paused (`false`) whenever the tab/view is hidden (zero background CPU burn).
 * - 500ms while a background wake-up `live_reply` is actively streaming words.
 * - 1,000ms while awaiting a reply, showing `live_interim`, or within 25s of a task finishing.
 * - 1,500ms while a background task or burst is actively running/queued.
 * - 5,000ms when only waiting on user input or within 2 min of the last line.
 * - 30,000ms when idle.
 */
export function streamRefetchMs(
  data: BotStreamResponse | undefined,
  fastPoll: boolean,
  now = Date.now(),
  context?: StreamPollContext,
): number | false {
  if (context?.visible === false) return false;
  if (activePolledLiveReply(data?.live_reply, now)) return LIVE_REPLY_POLL_MS;
  if (fastPoll || data?.live_interim) return FAST_STREAM_POLL_MS;
  const finishedAt = context?.taskFinishedAtMs ?? null;
  if (finishedAt !== null && now - finishedAt >= 0 && now - finishedAt < TASK_JUST_FINISHED_WINDOW_MS) {
    return FAST_STREAM_POLL_MS;
  }
  if (!data) return 30_000;
  const said = Date.parse(data.messages.at(-1)?.created_at ?? "");
  const working = hasWorkingTask(data);
  if (working) {
    return Math.abs(now - said) < FOLLOWS_MS ? FAST_STREAM_POLL_MS : ACTIVE_TASK_POLL_MS;
  }
  if (data.active_tasks.length > 0 && Math.abs(now - said) < FOLLOWS_MS) return 2_000;
  const live = data.active_tasks.length > 0 || now - said < JUST_SAID_MS;
  return live ? 5_000 : 30_000;
}

function subscribeDocumentVisibility(listener: () => void): () => void {
  if (typeof document === "undefined") return () => undefined;
  document.addEventListener("visibilitychange", listener);
  return () => document.removeEventListener("visibilitychange", listener);
}

function getDocumentVisible(): boolean {
  if (typeof document === "undefined") return true;
  return document.visibilityState !== "hidden";
}

function useDocumentVisible(): boolean {
  return useSyncExternalStore(subscribeDocumentVisibility, getDocumentVisible, () => true);
}

/** What the lists show of a task, its question too: a change here is worth asking for all of them again. */
const taskStates = (tasks: readonly BotTask[] | undefined) =>
  (tasks ?? [])
    .map((task) =>
      [task.id, task.status, task.closed_at, task.question_id ?? task.waiting_question].join(":"),
    )
    .join();

/**
 * A line of the talk comes before the list of the tasks it speaks of: until that is read again,
 * they are as the talk has them. Else a new question would stand closed for a moment.
 */
export function asTalkHasThem(
  tasks: readonly BotTask[],
  active: readonly BotTask[],
): readonly BotTask[] {
  const now = new Map(active.map((task) => [task.id, task]));
  return tasks.map((task) => now.get(task.id) ?? task);
}

export function useBotStream(botId: string | null, options?: { readonly fastPoll?: boolean }) {
  const fastPoll = options?.fastPoll === true;
  const queryClient = useQueryClient();
  const visible = useDocumentVisible();
  const taskFinishedRef = useRef<{ botId: string; atMs: number } | null>(null);
  return useQuery({
    queryKey: uno2QueryKeys.botStream(botId ?? ""),
    queryFn: async () => {
      const before = queryClient.getQueryData<BotStreamResponse>(uno2QueryKeys.botStream(botId!));
      const stream = await getSharedFluidBotsClient().getStream(botId!, { limit: 50 });
      if (didWorkingTaskFinish(before, stream)) {
        taskFinishedRef.current = { botId: botId!, atMs: Date.now() };
      } else if (
        before &&
        taskFinishedRef.current?.botId === botId &&
        !stream.live_reply &&
        !hasWorkingTask(stream) &&
        maxBotMessageSeq(stream.messages) > maxBotMessageSeq(before.messages)
      ) {
        taskFinishedRef.current = null;
      }
      // The chat is asked more often: a task open beside it must not show the question before.
      if (before && taskStates(before.active_tasks) !== taskStates(stream.active_tasks)) {
        queryClient.setQueryData<readonly BotTask[]>(
          uno2QueryKeys.botTasks(botId!),
          (tasks) => tasks && asTalkHasThem(tasks, stream.active_tasks),
        );
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId!) });
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks });
      }
      return stream;
    },
    enabled: Boolean(botId),
    staleTime: fastPoll ? 0 : 3_000,
    retry: retryUnlessAuth,
    refetchIntervalInBackground: false,
    refetchInterval: (query) => {
      const taskFinishedAtMs =
        taskFinishedRef.current && taskFinishedRef.current.botId === botId
          ? taskFinishedRef.current.atMs
          : null;
      return streamRefetchMs(query.state.data, fastPoll, Date.now(), {
        taskFinishedAtMs,
        visible,
      });
    },
  });
}

export function useBotTasks(botId: string | null) {
  const queryClient = useQueryClient();
  return useQuery({
    queryKey: uno2QueryKeys.botTasks(botId ?? ""),
    queryFn: async () => {
      const before = queryClient.getQueryData<readonly BotTask[]>(uno2QueryKeys.botTasks(botId!));
      const tasks = await getSharedFluidBotsClient().listTasks(botId!);
      // The panel, the counters and Home read every bot's tasks: they learn of it at once.
      if (before && taskStates(before) !== taskStates(tasks)) {
        void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks });
      }
      return tasks;
    },
    enabled: Boolean(botId),
    staleTime: 3_000,
    retry: retryUnlessAuth,
    refetchInterval: (query) =>
      (query.state.data ?? []).some((task) => task.status === "running" || task.status === "queued")
        ? 5_000
        : 30_000,
  });
}

/** Step-by-step log of one task; fetched only while its timeline is open (polls every 4s while active). */
export function useTaskTrace(
  botId: string | null,
  taskId: string | null,
  enabled: boolean,
  options?: { readonly active?: boolean },
) {
  const active = options?.active === true;
  return useQuery({
    queryKey: uno2QueryKeys.taskTrace(botId ?? "", taskId ?? ""),
    queryFn: () => getSharedFluidBotsClient().getTaskTrace(botId!, taskId!),
    enabled: enabled && Boolean(botId) && Boolean(taskId),
    staleTime: active ? 2_000 : 4_000,
    retry: retryUnlessAuth,
    refetchInterval: active ? 4_000 : false,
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
    sendMessage: (
      botId: string,
      input: SendBotMessageInput,
      options?: {
        readonly onDelta?: ((step: number, delta: string) => void) | undefined;
        readonly onInterim?: ((interim: VoiceInterimUpdate) => void) | undefined;
      },
    ) =>
      getSharedFluidBotsClient().sendMessage(
        botId,
        input,
        options?.onDelta || options?.onInterim
          ? {
              ...(options.onDelta ? { onDelta: options.onDelta } : {}),
              ...(options.onInterim ? { onInterim: options.onInterim } : {}),
            }
          : undefined,
      ),
    steerTask: (botId: string, taskId: string, input: SteerTaskInput) =>
      getSharedFluidBotsClient().steerTask(botId, taskId, input),
  };

  const invalidateBot = async (botId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botMemory(botId) }),
      // A reply may have created or changed a doc: the saved docs list stays fresh.
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotDocs }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBursts(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox }),
    ]);
  };

  const refreshTask = async (botId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBursts(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox }),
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

  const sendMessage = useMutation({
    mutationFn: ({
      botId,
      input,
      onDelta,
      onInterim,
    }: {
      readonly botId: string;
      readonly input: SendBotMessageInput;
      /** The reply by words, as the bot writes it. */
      readonly onDelta?: (step: number, delta: string) => void;
      /** Jarvis 2-second interim progress & ETA updates while slow tools run. */
      readonly onInterim?: (interim: VoiceInterimUpdate) => void;
    }) => client.sendMessage(botId, input, { onDelta, onInterim }),
    onSuccess: (res, vars) => {
      // Patch stream cache immediately so user_message + reply show with 0ms flash.
      queryClient.setQueryData<BotStreamResponse>(uno2QueryKeys.botStream(vars.botId), (prev) =>
        patchBotStreamCache(prev, {
          userMessage: res.user_message,
          reply: res.reply,
          spawnedTasks: res.spawned_tasks,
          bursts: res.bursts,
          answeredCardId: vars.input.card_id,
          answeredText: vars.input.text,
        }),
      );
      // The bot changed the sidebar / Home / look: morph right away, not on the next poll.
      if (res.reply?.blocks?.some((block) => block.kind === "workspace_change")) {
        void refreshWorkspaceUI();
      }
      // Narrow invalidation: don't storm-refetch allBotDocs / allBotTasks / bots across every bot.
      const invalidations: Array<Promise<void>> = [
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(vars.botId) }),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(vars.botId) }),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botSchedules(vars.botId) }),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotSchedules }),
      ];
      if (res.memory_updates && res.memory_updates.length > 0) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botMemory(vars.botId) }),
        );
      }
      if (res.reply?.blocks?.some((block) => block.kind === "artifact")) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(vars.botId) }),
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotDocs }),
        );
      }
      if (
        (res.spawned_tasks?.length ?? 0) > 0 ||
        (res.steered_tasks?.length ?? 0) > 0 ||
        (res.bursts?.length ?? 0) > 0
      ) {
        invalidations.push(
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBursts(vars.botId) }),
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard }),
          queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox }),
        );
      }
      // Not awaited: the reply is already in the cache, and the conversation
      // must not keep "Thinking" under it until the refetch comes back.
      void Promise.all(invalidations);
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
    onSuccess: (_res, vars) => refreshTask(vars.botId),
    // The question on screen is over: show what the task asks now.
    onError: (error, vars) => {
      if (questionOver(error)) void refreshTask(vars.botId);
    },
  });

  return { createBot, updateBot, deleteBot, sendMessage, steerTask };
}

// ── Inbox ─────────────────────────────────────────────────────────────────────

const EMPTY_INBOX: BotInboxResponse = { items: [], waiting_count: 0, unread_count: 0 };

/** `enabled: false` — nothing is read (Work 2.0 off: Home's Needs you has no bots). */
export function useBotInbox(options: { readonly enabled?: boolean } = {}) {
  const query = useQuery({
    queryKey: uno2QueryKeys.inbox,
    queryFn: () => getSharedFluidBotsClient().getInbox(),
    staleTime: 5_000,
    refetchInterval: 20_000,
    retry: retryUnlessAuth,
    enabled: options.enabled ?? true,
  });
  return { ...query, inbox: query.data ?? EMPTY_INBOX };
}

export function useBotInboxMutations() {
  const queryClient = useQueryClient();
  const refresh = async (botId?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      ...(botId
        ? [
            queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
            queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId) }),
            queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBursts(botId) }),
          ]
        : []),
    ]);
  };

  const dismiss = useMutation({
    mutationFn: (itemId: string) => getSharedFluidBotsClient().dismissInboxItem(itemId),
    onSuccess: () => refresh(),
  });

  /** Answering a waiting task resumes it right away (steer on `waiting_user`). */
  const answer = useMutation({
    mutationFn: (vars: {
      readonly botId: string;
      readonly taskId: string;
      readonly text: string;
      /** The question the words are for, when the service named it. */
      readonly question?: string | undefined;
    }) =>
      getSharedFluidBotsClient().steerTask(vars.botId, vars.taskId, {
        text: vars.text,
        ...(vars.question === undefined ? {} : { question_id: vars.question }),
      }),
    onSuccess: (_task, vars) => refresh(vars.botId),
    onError: (error, vars) => {
      if (questionOver(error)) void refresh(vars.botId);
    },
  });

  return { dismiss, answer };
}

// ── Schedules ─────────────────────────────────────────────────────────────────

// ── Cloud docs ────────────────────────────────────────────────────────────────

/** The bot's saved cloud docs (summaries; the full doc is fetched on open). */
export function useBotDocs(botId: string | null) {
  return useQuery({
    queryKey: uno2QueryKeys.botDocs(botId ?? ""),
    queryFn: () => getSharedFluidBotsClient().listDocs(botId!),
    enabled: Boolean(botId),
    staleTime: 10_000,
    retry: retryUnlessAuth,
  });
}

/** One full doc — for a `bot-doc` block pinned to the sidebar or Home. */
export function useBotDoc(botId: string | null, docId: string | null, enabled = true) {
  return useQuery({
    queryKey: uno2QueryKeys.botDoc(botId ?? "", docId ?? ""),
    queryFn: () => getSharedFluidBotsClient().getDoc(botId!, docId!),
    enabled: enabled && Boolean(botId) && Boolean(docId),
    staleTime: 15_000,
    retry: retryUnlessAuth,
  });
}

export interface BotDocsGroup {
  readonly bot: BotProfile;
  readonly docs: readonly BotDocSummary[];
}

/** Every bot's saved docs, in bot order — what can be pinned to the sidebar or Home. */
export function useAllBotDocs(bots: readonly BotProfile[]) {
  const botIdsKey = bots.map((bot) => bot.id).join(",");
  return useQuery({
    queryKey: [...uno2QueryKeys.allBotDocs, botIdsKey],
    queryFn: async (): Promise<readonly BotDocsGroup[]> => {
      const client = getSharedFluidBotsClient();
      return Promise.all(
        bots.map(async (bot) => ({
          bot,
          docs: await client.listDocs(bot.id).catch(() => []),
        })),
      );
    },
    enabled: bots.length > 0,
    staleTime: 15_000,
  });
}

export function useBotDocMutations(botId: string | null) {
  const queryClient = useQueryClient();
  const requireBotId = () => {
    if (!botId) throw new Error("No bot selected.");
    return botId;
  };
  const refresh = (targetBotId: string) =>
    Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botDocs(targetBotId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotDocs }),
    ]);

  const create = useMutation({
    mutationFn: (input: CreateBotDocInput) =>
      getSharedFluidBotsClient().createDoc(requireBotId(), input),
    onSuccess: (doc) => refresh(doc.bot_id || requireBotId()),
  });

  const update = useMutation({
    mutationFn: (vars: { readonly docId: string; readonly patch: UpdateBotDocInput }) =>
      getSharedFluidBotsClient().updateDoc(requireBotId(), vars.docId, vars.patch),
    onSuccess: (doc) => {
      queryClient.setQueryData(uno2QueryKeys.botDoc(doc.bot_id, doc.id), doc);
      return refresh(doc.bot_id || requireBotId());
    },
  });

  const remove = useMutation({
    mutationFn: (docId: string) => getSharedFluidBotsClient().deleteDoc(requireBotId(), docId),
    onSuccess: () => refresh(requireBotId()),
  });

  return { create, update, remove };
}

export function useBotSchedules(botId: string | null) {
  return useQuery({
    queryKey: uno2QueryKeys.botSchedules(botId ?? ""),
    queryFn: () => getSharedFluidBotsClient().listSchedules(botId!),
    enabled: Boolean(botId),
    staleTime: 10_000,
    retry: retryUnlessAuth,
  });
}

export interface BotSchedulesGroup {
  readonly bot: BotProfile;
  readonly schedules: readonly BotSchedule[];
}

/** Every bot's schedules, in bot order — for the one Schedules overview. */
export function useAllBotSchedules(bots: readonly BotProfile[]) {
  const botIdsKey = bots.map((bot) => bot.id).join(",");
  return useQuery({
    queryKey: [...uno2QueryKeys.allBotSchedules, botIdsKey],
    queryFn: async (): Promise<readonly BotSchedulesGroup[]> => {
      const client = getSharedFluidBotsClient();
      return Promise.all(
        bots.map(async (bot) => ({
          bot,
          schedules: await client.listSchedules(bot.id).catch(() => []),
        })),
      );
    },
    enabled: bots.length > 0,
    staleTime: 10_000,
  });
}

export function useBotScheduleMutations(botId: string | null) {
  const queryClient = useQueryClient();
  const refresh = async (targetBotId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botSchedules(targetBotId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotSchedules }),
      queryClient.invalidateQueries({ queryKey: ["uno2", "human-tasks"] }),
    ]);
  };
  const requireBotId = (override?: string) => {
    const id = override ?? botId;
    if (!id) throw new Error("No bot selected.");
    return id;
  };

  const create = useMutation({
    mutationFn: (input: CreateBotScheduleInput) =>
      getSharedFluidBotsClient().createSchedule(requireBotId(), input),
    onSuccess: (schedule) => refresh(schedule.bot_id || requireBotId()),
  });

  const update = useMutation({
    mutationFn: (vars: {
      readonly scheduleId: string;
      readonly patch: UpdateBotScheduleInput;
      readonly botId?: string;
    }) =>
      getSharedFluidBotsClient().updateSchedule(
        requireBotId(vars.botId),
        vars.scheduleId,
        vars.patch,
      ),
    onSuccess: (_schedule, vars) => refresh(requireBotId(vars.botId)),
  });

  const remove = useMutation({
    mutationFn: (vars: { readonly scheduleId: string; readonly botId?: string }) =>
      getSharedFluidBotsClient().deleteSchedule(requireBotId(vars.botId), vars.scheduleId),
    onSuccess: (_res, vars) => refresh(requireBotId(vars.botId)),
  });

  const runNow = useMutation({
    mutationFn: (vars: { readonly scheduleId: string; readonly botId?: string }) =>
      getSharedFluidBotsClient().runScheduleNow(requireBotId(vars.botId), vars.scheduleId),
    onSuccess: async (_res, vars) => {
      const id = requireBotId(vars.botId);
      await Promise.all([
        refresh(id),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(id) }),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(id) }),
        queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      ]);
    },
  });

  return { create, update, remove, runNow };
}

// ── Memory ────────────────────────────────────────────────────────────────────

export function useBotMemoryMutations(botId: string | null) {
  const queryClient = useQueryClient();
  const refresh = () =>
    queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botMemory(botId ?? "") });
  const requireBotId = () => {
    if (!botId) throw new Error("No bot selected.");
    return botId;
  };

  const add = useMutation({
    mutationFn: (input: CreateMemoryFactInput) =>
      getSharedFluidBotsClient().addMemoryFact(requireBotId(), input),
    onSuccess: refresh,
  });

  const remove = useMutation({
    mutationFn: (vars: { readonly factId: string; readonly scope: string }) =>
      getSharedFluidBotsClient().deleteMemoryFact(requireBotId(), vars.factId, vars.scope),
    onSuccess: refresh,
  });

  const confirm = useMutation({
    mutationFn: (vars: { readonly factId: string; readonly scope: string }) =>
      getSharedFluidBotsClient().confirmMemoryFact(requireBotId(), vars.factId, vars.scope),
    onSuccess: refresh,
  });

  const distill = useMutation({
    mutationFn: () => getSharedFluidBotsClient().distillMemory(requireBotId()),
    onSuccess: refresh,
  });

  return { add, remove, confirm, distill };
}

// ── Account connectors ────────────────────────────────────────────────────────

export interface WorkConnector {
  readonly id?: number | string | null;
  readonly provider: string;
  readonly name: string;
  readonly connected: boolean;
  readonly available?: boolean;
  readonly account: string | null;
  readonly accountKey?: string | null;
  readonly label?: string | null;
  readonly isDefault?: boolean;
  readonly connectedAt?: string;
  readonly needsReconnect?: boolean;
}

const CONNECTOR_NAMES: Readonly<Record<string, string>> = {
  gmail: "Gmail & Calendar",
  "google-drive": "Google Drive",
  notion: "Notion",
  github: "GitHub",
  microsoft: "Outlook & Teams",
};

/** The connectors a bot can be given, in this order, even before the account answers. */
export const KNOWN_CONNECTORS: readonly string[] = ["gmail", "google-drive", "notion"];

export function connectorName(providerOrKey: string): string {
  const clean = providerOrKey.trim();
  if (clean.startsWith("mcp:")) return clean.slice(4) || clean;
  const colon = clean.indexOf(":");
  if (colon > 0) {
    const provider = clean.slice(0, colon);
    const account = clean.slice(colon + 1);
    const base = CONNECTOR_NAMES[provider] ?? provider;
    return account ? `${base} (${account})` : base;
  }
  return CONNECTOR_NAMES[clean] ?? clean;
}

/** Accepts `{ connectors: [...] }` or a bare array; gracefully supports both single-account and multi-account rows. */
export function parseWorkConnectors(body: unknown): readonly WorkConnector[] {
  const list = Array.isArray(body)
    ? body
    : body &&
        typeof body === "object" &&
        Array.isArray((body as { connectors?: unknown }).connectors)
      ? (body as { connectors: unknown[] }).connectors
      : [];
  return list.flatMap((raw): WorkConnector[] => {
    if (!raw || typeof raw !== "object") return [];
    const item = raw as Record<string, unknown>;
    const provider = typeof item["provider"] === "string" ? item["provider"] : null;
    if (!provider) return [];
    const rawId = item["id"] ?? item["connector_id"];
    const id =
      typeof rawId === "number" || (typeof rawId === "string" && rawId.trim() !== "")
        ? rawId
        : undefined;
    const account =
      typeof item["account"] === "string"
        ? item["account"]
        : typeof item["account_label"] === "string"
          ? item["account_label"]
          : null;
    const accountKey =
      typeof item["account_key"] === "string"
        ? item["account_key"]
        : typeof item["accountKey"] === "string"
          ? item["accountKey"]
          : undefined;
    const label =
      typeof item["display_label"] === "string" && item["display_label"].trim()
        ? item["display_label"].trim()
        : typeof item["label"] === "string" && item["label"].trim()
          ? item["label"].trim()
          : undefined;
    const isDefault =
      typeof item["is_default"] === "boolean"
        ? item["is_default"]
        : typeof item["isDefault"] === "boolean"
          ? item["isDefault"]
          : undefined;
    const connectedAt = item["connected_at"] ?? item["connectedAt"];
    const needsReconnect = item["needs_reconnect"] === true || item["needsReconnect"] === true;
    return [
      {
        ...(id !== undefined ? { id } : {}),
        provider,
        name: typeof item["name"] === "string" ? item["name"] : connectorName(provider),
        connected: item["connected"] === true,
        ...(item["available"] === false ? { available: false } : {}),
        account,
        ...(accountKey !== undefined ? { accountKey } : {}),
        ...(label !== undefined ? { label } : {}),
        ...(isDefault !== undefined ? { isDefault } : {}),
        ...(typeof connectedAt === "string" ? { connectedAt } : {}),
        ...(needsReconnect ? { needsReconnect } : {}),
      },
    ];
  });
}

/** Throws when the account doesn't answer, so the list on screen stays as it was. */
export async function fetchWorkConnectors(): Promise<readonly WorkConnector[]> {
  if (accountTransport() === "none") return [];
  return parseWorkConnectors(await accountRequest("GET", "/api/v1/work/connectors"));
}

/** The account's connectors (Gmail, Drive, Notion, GitHub); empty when the account isn't reachable. */
export function useWorkConnectors() {
  const query = useQuery({
    queryKey: uno2QueryKeys.workConnectors,
    queryFn: fetchWorkConnectors,
    staleTime: 60_000,
    retry: false,
  });
  return { ...query, connectors: query.data ?? [] };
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

/** Auto-indexed projects discovered from Claude/Codex/Gemini chats & git history. */
export function useKnowledgeProjects(enabled = true) {
  return useQuery({
    queryKey: uno2QueryKeys.knowledgeProjects,
    queryFn: () => getSharedFluidBotsClient().getKnowledgeProjects(),
    enabled,
    staleTime: 60_000,
    retry: retryUnlessAuth,
  });
}
