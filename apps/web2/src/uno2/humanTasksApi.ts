/**
 * Thin data-access layer for Human Tasks, Recurring schedules, Onboarding and
 * Project Secrets (`BOT_API_TASKS.md`). Every UI button calls one of these
 * exact HTTP endpoints (mirroring the bot's own tools so agents can do
 * everything a person can). When talking to an older bot server without
 * `/v1/tasks` (404) or in demo mode, falls back transparently to existing
 * per-bot tasks & schedules endpoints.
 *
 * @module uno2/humanTasksApi
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useMemo } from "react";

import {
  burstProgressMetrics,
  formatQueuePositionLabel,
  rollupBotTasksAndBursts,
  taskQueuePosition,
} from "./botBursts.logic";
import {
  formatRelativeTime,
  isVisibleScheduledItem,
  scheduleWhen,
} from "./botSchedules.logic";
import {
  buildFluidBotsAuthHeaders,
  getSharedFluidBotsClient,
  isProxyBotsBaseUrl,
} from "./fluidBotsClient";
import type {
  BotOnboardingState,
  BotProfile,
  BotSchedule,
  BotSecretsResponse,
  BotTask,
  HumanTaskAction,
  HumanTaskItem,
  HumanTasksResponse,
  ProjectSecretsAccessResponse,
} from "./types";
import {
  type BotSchedulesGroup,
  uno2QueryKeys,
  useAllBotSchedules,
  useAllBotTasksMap,
  useFluidBots,
} from "./useUno2Data";

const WEEK_MS = 7 * 86_400_000;
const enc = encodeURIComponent;

function botServiceUrl(path: string): string | null {
  const base = getSharedFluidBotsClient().getBaseUrl();
  if (!base) return null;
  return `${base.replace(/\/+$/, "")}${path}`;
}

function extractHttpStatus(error: unknown): number {
  if (error && typeof error === "object" && "status" in error) {
    const code = (error as { status?: unknown }).status;
    if (typeof code === "number" && Number.isFinite(code)) return code;
  }
  const msg = error instanceof Error ? error.message : String(error);
  const match = /\bHTTP\s+(\d{3})\b/i.exec(msg);
  return match ? Number(match[1]) : 0;
}

const INTERNAL_ARTIFACT_LINK_RE = /(?:\/|%2F)(?:traces|logs)(?:\/|%2F)/i;
const RAW_ARTIFACT_URL_RE =
  /\s*\(?(?:trace|лог|артефакт)?[:\s]*(?:https?:\/\/[^\s)]*)?\/v1\/artifacts\/[^\s)]+\)?/gi;
const STEP_BUDGET_RE =
  /\bReached step budget\s*(?:\(\d+\))?(?:\s*;\s*closing task cleanly without compaction)?\.?/gi;

/** `about`: the task's own words; a person who writes in Russian gets the line in Russian. */
export function sanitizeHumanTaskText(
  raw: string | undefined,
  about = "",
): string | undefined {
  if (!raw) return undefined;
  const cleaned = raw
    .replace(RAW_ARTIFACT_URL_RE, "")
    .replace(
      STEP_BUDGET_RE,
      /[а-яё]/i.test(`${about} ${raw}`) ? "Не успел закончить" : "Stopped before finishing",
    )
    .replace(/\s{2,}/g, " ")
    .replace(/\s+([.,;!?])/g, "$1")
    .trim();
  return cleaned || undefined;
}

/**
 * A task's one-line text for a row (Home's Tasks): sanitized like
 * {@link sanitizeHumanTaskText}, and the bot's markdown markers taken out, so a
 * reply that starts with "**Resend …**" reads as "Resend …" (night QA 18.12).
 */
export function plainHumanTaskLine(raw: string | undefined): string | undefined {
  // A table in one line is a row of bars: it is read where the whole result opens.
  const clean = sanitizeHumanTaskText(raw?.replace(/^[ \t]*\|.*\|[ \t]*$/gm, ""));
  if (!clean) return undefined;
  const plain = clean
    .replace(/\[([^\]]+)\]\([^)\s]+\)/g, "$1")
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, "$1")
    // `__two words__` only: `__init__` (one identifier) is a name, not emphasis.
    .replace(/(^|[^\w])__(?=\S)([^_]*?\s[^_]*?\S)__(?!\w)/g, "$1$2")
    .replace(/(^|[\s(])\*(?=\S)([^*]*?\S)\*(?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^\s*(?:#{1,6}\s+|[-*+]\s+|>\s+)/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
  return plain || undefined;
}

export function filterHumanTaskLinks(
  links: readonly string[] | undefined,
): readonly string[] | undefined {
  if (!links || links.length === 0) return undefined;
  const clean = links.filter(
    (url) => !INTERNAL_ARTIFACT_LINK_RE.test(url) && !/^\/v1\/artifacts\//i.test(url.trim()),
  );
  return clean.length > 0 ? clean : undefined;
}

async function fetchBotJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<
  | { readonly ok: true; readonly data: T }
  | { readonly ok: false; readonly status: number; readonly error: string }
> {
  const client = getSharedFluidBotsClient();
  const base = client.getBaseUrl();
  if (!base) return { ok: false, status: 0, error: "No bot service configured" };
  if (typeof client.requestEndpoint === "function") {
    try {
      const data = await client.requestEndpoint<T>(path, init);
      return { ok: true, data };
    } catch (error) {
      return {
        ok: false,
        status: extractHttpStatus(error),
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  const url = botServiceUrl(path);
  if (!url) return { ok: false, status: 0, error: "No bot service configured" };
  try {
    const viaProxy = isProxyBotsBaseUrl(base);
    const headers = buildFluidBotsAuthHeaders({
      viaProxy,
      apiKey: client.getApiKey(),
      initial: init.headers,
    });
    if (init.body !== undefined && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json");
    }
    const res = await fetch(url, {
      ...init,
      headers,
      ...(viaProxy ? { credentials: "same-origin" as const } : {}),
    });
    if (!res.ok) {
      let message = `HTTP ${res.status}`;
      try {
        const body = (await res.json()) as { error?: string; message?: string };
        message = body.error || body.message || message;
      } catch {
        // ignore non-json error body
      }
      return { ok: false, status: res.status, error: message };
    }
    const data = (await res.json()) as T;
    return { ok: true, data };
  } catch (error) {
    return {
      ok: false,
      status: 0,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function parseIsoMs(iso: string | undefined): number {
  if (!iso) return 0;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

function isSpawnedSubtask(task: BotTask): boolean {
  return typeof task.parent_task_id === "string" && task.parent_task_id.trim().length > 0;
}

function statusTextForTask(task: BotTask): string {
  const summary = sanitizeHumanTaskText(task.summary, task.wish ?? task.title);
  const question = sanitizeHumanTaskText(task.waiting_question);
  const queuePos = taskQueuePosition(task);
  switch (task.status) {
    case "waiting_user":
      return question ? `Needs you: ${question}` : "Needs you";
    case "running":
      return queuePos ? (formatQueuePositionLabel(queuePos) ?? "Working") : "Working";
    case "queued":
      return formatQueuePositionLabel(queuePos) ?? "Up next";
    case "done":
      return summary ? `Done: ${summary}` : "Done";
    case "failed":
      return summary ? `Failed: ${summary}` : "Failed";
    default:
      return "Stopped";
  }
}

function actionsForTask(task: BotTask): readonly HumanTaskAction[] {
  switch (task.status) {
    case "waiting_user":
      return ["answer", "close"];
    case "running":
    case "queued":
      return ["not_right", "close"];
    case "done":
    case "failed":
      return ["close", "retry", "not_right"];
    default:
      return ["retry", "close"];
  }
}

function actionsForSchedule(schedule: BotSchedule): readonly HumanTaskAction[] {
  return [schedule.enabled ? "pause" : "resume", "run_now", "delete"];
}

/**
 * Pure client-side fallback that turns existing per-bot `BotTask[]` and
 * `BotSchedule[]` into the exact `HumanTasksResponse` shape when `/v1/tasks`
 * is unavailable (older bot server or local demo mode).
 */
export function synthesizeHumanTasks(input: {
  readonly bots: readonly BotProfile[];
  readonly tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined;
  readonly scheduleGroups?: readonly BotSchedulesGroup[] | undefined;
  readonly botId?: string | undefined;
  readonly days?: number | undefined;
  readonly now?: number | undefined;
}): HumanTasksResponse {
  const now = input.now ?? Date.now();
  const cutoff = now - (input.days ?? 7) * 86_400_000;
  const bots = input.botId ? input.bots.filter((bot) => bot.id === input.botId) : input.bots;

  const needsYou: HumanTaskItem[] = [];
  const inProgress: HumanTaskItem[] = [];
  const doneWeek: HumanTaskItem[] = [];

  if (input.tasksByBot) {
    for (const bot of bots) {
      const botMeta = { id: bot.id, name: bot.name, emoji: bot.emoji };
      const rawBotTasks = input.tasksByBot[bot.id] ?? [];
      const rolled = rollupBotTasksAndBursts(rawBotTasks, [], { surfaceWaitingChildren: true });

      for (const task of rolled.standaloneTasks) {
        if (isSpawnedSubtask(task)) continue;
        if (task.status === "cancelled" || task.closed_at) continue;
        if (task.schedule_id && task.silent && task.status === "done") continue;

        const cleanSummary = sanitizeHumanTaskText(task.summary, task.wish ?? task.title);
        const cleanLinks = filterHumanTaskLinks(task.artifact_urls);
        const queuePos = taskQueuePosition(task);
        const base = {
          id: task.id,
          kind: "task" as const,
          wish: sanitizeHumanTaskText(task.wish?.trim() || task.title) ?? task.title,
          bot: botMeta,
          status: task.status,
          status_text: statusTextForTask(task),
          ...(queuePos ? { queue_position: queuePos } : {}),
          ...(cleanSummary ? { result_line: cleanSummary } : {}),
          ...(cleanLinks ? { result_links: cleanLinks } : {}),
          how_it_worked: {
            bot_id: bot.id,
            task_id: task.id,
            trace_path: `/v1/bots/${enc(bot.id)}/tasks/${enc(task.id)}/trace`,
          },
          ...(task.project ? { project: task.project } : {}),
          actions: actionsForTask(task),
          created_at: task.created_at,
          updated_at: task.updated_at,
        };

        if (task.status === "waiting_user") {
          needsYou.push({
            ...base,
            group: "needs_you",
            needs_from_user: {
              question: task.waiting_question || task.summary || task.title,
              ...(task.waiting_options ? { options: task.waiting_options } : {}),
            },
          });
        } else if (task.status === "running" || task.status === "queued") {
          inProgress.push({ ...base, group: "in_progress" });
        } else if (task.status === "done" || task.status === "failed") {
          if (parseIsoMs(task.updated_at) >= cutoff) {
            doneWeek.push({ ...base, group: "done_week" });
          }
        }
      }

      for (const groupEntry of rolled.bursts) {
        const { burst, tasks: kids, updatedAt } = groupEntry;
        if (burst.status === "cancelled") continue;
        if (kids.length > 0 && kids.every((child) => Boolean(child.closed_at))) continue;
        const metrics = burstProgressMetrics(burst);
        const createdAt = kids[0]?.created_at ?? updatedAt;
        const baseItem: Omit<HumanTaskItem, "group"> = {
          id: burst.id,
          kind: "task",
          wish: burst.title,
          bot: botMeta,
          status: burst.status,
          status_text: metrics.label,
          how_it_worked: {
            bot_id: bot.id,
            ...(kids[0]?.id ? { task_id: kids[0].id } : {}),
          },
          ...(kids[0]?.project ? { project: kids[0].project } : {}),
          burst,
          actions: burst.running > 0 ? ["cancel"] : ["close"],
          created_at: createdAt,
          updated_at: updatedAt,
        };
        if (burst.running > 0) {
          inProgress.push({ ...baseItem, group: "in_progress" });
        } else if (burst.status === "partial_failed") {
          needsYou.push({ ...baseItem, group: "needs_you" });
        } else if (parseIsoMs(updatedAt) >= cutoff) {
          doneWeek.push({ ...baseItem, group: "done_week" });
        }
      }
    }
  }

  const stateRank = (s: string) => (s === "running" ? 0 : 1);
  needsYou.sort((a, b) => parseIsoMs(b.updated_at) - parseIsoMs(a.updated_at));
  inProgress.sort(
    (a, b) =>
      stateRank(a.status) - stateRank(b.status) ||
      parseIsoMs(b.updated_at) - parseIsoMs(a.updated_at),
  );
  doneWeek.sort((a, b) => parseIsoMs(b.updated_at) - parseIsoMs(a.updated_at));

  const recurring: HumanTaskItem[] = (input.scheduleGroups ?? [])
    .filter((group) => !input.botId || group.bot.id === input.botId)
    .flatMap((group) =>
      group.schedules
        .filter((schedule) => isVisibleScheduledItem(schedule, now))
        .map((schedule): HumanTaskItem => {
          const cadence = scheduleWhen(schedule, { nowMs: now });
          const lastRun = schedule.last_run_at ? formatRelativeTime(schedule.last_run_at, now) : null;
          const statusParts = [cadence].filter(Boolean);
          if (lastRun) statusParts.push(`Last ${lastRun}`);
          if (!schedule.enabled) statusParts.push("Paused");
          return {
            id: `sched:${schedule.id}`,
            kind: "schedule",
            group: "recurring",
            wish: schedule.name,
            bot: { id: group.bot.id, name: group.bot.name, emoji: group.bot.emoji },
            status: schedule.enabled ? "active" : "paused",
            status_text: statusParts.join(" · "),
            ...(schedule.last_summary ? { result_line: schedule.last_summary } : {}),
            how_it_worked: {
              bot_id: group.bot.id,
              schedule_id: schedule.id,
              ...(schedule.last_task_id ? { task_id: schedule.last_task_id } : {}),
            },
            schedule: {
              id: schedule.id,
              cron: schedule.cron,
              ...(schedule.rhythm !== undefined ? { rhythm: schedule.rhythm } : {}),
              ...(schedule.once !== undefined ? { once: schedule.once } : {}),
              ...(schedule.one_shot !== undefined ? { one_shot: schedule.one_shot } : {}),
              ...(schedule.label ? { label: schedule.label } : {}),
              ...(schedule.timezone ? { timezone: schedule.timezone } : {}),
              enabled: schedule.enabled,
              ...(schedule.quiet_when_empty !== undefined
                ? { quiet_when_empty: schedule.quiet_when_empty }
                : {}),
              ...(schedule.last_run_at ? { last_run_at: schedule.last_run_at } : {}),
              ...(schedule.last_outcome ? { last_outcome: schedule.last_outcome } : {}),
              ...(schedule.next_run_at ? { next_run_at: schedule.next_run_at } : {}),
              ...(schedule.consecutive_failures !== undefined
                ? { consecutive_failures: schedule.consecutive_failures }
                : {}),
            },
            ...(schedule.project ? { project: schedule.project } : {}),
            actions: actionsForSchedule(schedule),
            created_at: schedule.created_at,
            updated_at: schedule.updated_at,
          };
        }),
    )
    .toSorted(
      (a, b) =>
        Number(b.schedule?.enabled ?? false) - Number(a.schedule?.enabled ?? false) ||
        parseIsoMs(b.schedule?.last_run_at ?? b.updated_at) -
          parseIsoMs(a.schedule?.last_run_at ?? a.updated_at),
    );

  return {
    counts: {
      needs_you: needsYou.length,
      in_progress: inProgress.length,
      recurring: recurring.length,
      done_week: doneWeek.length,
    },
    groups: {
      needs_you: needsYou,
      in_progress: inProgress,
      recurring,
      done_week: doneWeek,
    },
    items: [...needsYou, ...inProgress, ...recurring, ...doneWeek],
  };
}

export const humanTasksQueryKeys = {
  list: (botId?: string) => ["uno2", "human-tasks", botId ?? "all"] as const,
  botSecrets: (botId: string) => ["uno2", "bot-secrets", botId] as const,
  projectSecretsAccess: (project: string) => ["uno2", "project-secrets-access", project] as const,
  onboarding: (botId: string) => ["uno2", "bot-onboarding", botId] as const,
};

/**
 * Reads `GET /v1/tasks` (or `?bot_id=`) when the bot service supports it;
 * transparently falls back to client-side synthesis from `useAllBotTasksMap`
 * and `useAllBotSchedules` when the endpoint returns 404 or is unreachable.
 */
const EMPTY_BOTS: readonly BotProfile[] = [];

export function useHumanTasks(
  options: { readonly botId?: string | undefined; readonly days?: number } = {},
) {
  const { botId, days = 7 } = options;
  const { data: botsData, isError: botsError } = useFluidBots();
  const bots = !botsError && botsData ? botsData : EMPTY_BOTS;
  const fallbackTasks = useAllBotTasksMap(bots);
  const fallbackSchedules = useAllBotSchedules(bots);

  const serverQuery = useQuery({
    queryKey: [...humanTasksQueryKeys.list(botId), days],
    queryFn: async (): Promise<HumanTasksResponse | null> => {
      const qs = new URLSearchParams();
      if (botId) qs.set("bot_id", botId);
      if (days !== 7) qs.set("days", String(days));
      const suffix = qs.size > 0 ? `?${qs.toString()}` : "";
      const res = await fetchBotJson<HumanTasksResponse>(`/v1/tasks${suffix}`, { method: "GET" });
      if (!res.ok || !res.data || !res.data.groups) return null;
      return res.data;
    },
    enabled: bots.length > 0,
    staleTime: 5_000,
    retry: false,
  });

  const synthesized = useMemo(
    () =>
      synthesizeHumanTasks({
        bots,
        tasksByBot: fallbackTasks.data,
        scheduleGroups: fallbackSchedules.data,
        botId,
        days,
      }),
    [botId, bots, days, fallbackSchedules.data, fallbackTasks.data],
  );

  const data = serverQuery.data ?? synthesized;
  return {
    data,
    bots,
    isLoading: serverQuery.isLoading && fallbackTasks.isLoading && fallbackSchedules.isLoading,
    source: serverQuery.data ? ("server" as const) : ("fallback" as const),
  };
}

/**
 * Agent-parity actions for tasks & recurring schedules (`BOT_API_TASKS.md` §1.2, §2.2).
 * Falls back cleanly to existing `steerTask` / `updateSchedule` if an older server
 * returns 404 on the new sub-routes.
 */
export function useHumanTaskActions() {
  const queryClient = useQueryClient();

  const invalidate = async (botId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: ["uno2", "human-tasks"] }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotSchedules }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botTasks(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botBursts(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botSchedules(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(botId) }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.sharedBoard }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.inbox }),
    ]);
  };

  const closeTask = useMutation({
    mutationFn: async (vars: { readonly botId: string; readonly taskId: string }) => {
      const res = await fetchBotJson<unknown>(
        `/v1/bots/${enc(vars.botId)}/tasks/${enc(vars.taskId)}/close`,
        { method: "POST", body: "{}" },
      );
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        await getSharedFluidBotsClient().steerTask(vars.botId, vars.taskId, {
          text: "Closed by you",
          cancel: true,
        });
        return { closed: true };
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  const retryTask = useMutation({
    mutationFn: async (vars: {
      readonly botId: string;
      readonly taskId: string;
      readonly wish?: string;
    }) => {
      const res = await fetchBotJson<unknown>(
        `/v1/bots/${enc(vars.botId)}/tasks/${enc(vars.taskId)}/retry`,
        { method: "POST", body: "{}" },
      );
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        await getSharedFluidBotsClient().sendMessage(vars.botId, {
          text: vars.wish ? `Run this again: ${vars.wish}` : "Run that task again.",
        });
        return { mode: "restarted" };
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  const rejectTask = useMutation({
    mutationFn: async (vars: {
      readonly botId: string;
      readonly taskId: string;
      readonly comment?: string;
      readonly wish?: string;
      readonly active?: boolean;
    }) => {
      const comment = vars.comment?.trim();
      const res = await fetchBotJson<unknown>(
        `/v1/bots/${enc(vars.botId)}/tasks/${enc(vars.taskId)}/reject`,
        { method: "POST", body: JSON.stringify(comment ? { comment } : {}) },
      );
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        const text = comment || "That wasn't right — please redo it.";
        if (vars.active) {
          await getSharedFluidBotsClient().steerTask(vars.botId, vars.taskId, { text });
        } else {
          await getSharedFluidBotsClient().sendMessage(vars.botId, {
            text: vars.wish ? `Not quite right on "${vars.wish}": ${text}` : text,
          });
        }
        return { mode: vars.active ? "steered" : "restarted" };
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  const pauseSchedule = useMutation({
    mutationFn: async (vars: { readonly botId: string; readonly scheduleId: string }) => {
      const res = await fetchBotJson<unknown>(
        `/v1/bots/${enc(vars.botId)}/schedules/${enc(vars.scheduleId)}/pause`,
        { method: "POST", body: "{}" },
      );
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        return getSharedFluidBotsClient().updateSchedule(vars.botId, vars.scheduleId, {
          enabled: false,
        });
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  const resumeSchedule = useMutation({
    mutationFn: async (vars: { readonly botId: string; readonly scheduleId: string }) => {
      const res = await fetchBotJson<unknown>(
        `/v1/bots/${enc(vars.botId)}/schedules/${enc(vars.scheduleId)}/resume`,
        { method: "POST", body: "{}" },
      );
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        return getSharedFluidBotsClient().updateSchedule(vars.botId, vars.scheduleId, {
          enabled: true,
        });
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  const runScheduleNow = useMutation({
    mutationFn: async (vars: { readonly botId: string; readonly scheduleId: string }) =>
      getSharedFluidBotsClient().runScheduleNow(vars.botId, vars.scheduleId),
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  const deleteSchedule = useMutation({
    mutationFn: async (vars: { readonly botId: string; readonly scheduleId: string }) =>
      getSharedFluidBotsClient().deleteSchedule(vars.botId, vars.scheduleId),
    onSuccess: (_data, vars) => invalidate(vars.botId),
  });

  return {
    closeTask,
    retryTask,
    rejectTask,
    pauseSchedule,
    resumeSchedule,
    runScheduleNow,
    deleteSchedule,
  };
}

// ── Onboarding API (`BOT_API_TASKS.md` §3) ───────────────────────────────────

export function useBotOnboardingActions(botId: string | null) {
  const queryClient = useQueryClient();
  const refresh = async (targetBotId: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots }),
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.botStream(targetBotId) }),
      queryClient.invalidateQueries({ queryKey: humanTasksQueryKeys.onboarding(targetBotId) }),
    ]);
  };

  const start = useMutation({
    mutationFn: async (vars?: {
      readonly botId?: string;
      readonly restart?: boolean;
      readonly lang?: "ru" | "en";
    }) => {
      const id = vars?.botId ?? botId;
      if (!id) throw new Error("No bot selected");
      const res = await fetchBotJson<{ readonly onboarding: BotOnboardingState }>(
        `/v1/bots/${enc(id)}/onboarding/start`,
        {
          method: "POST",
          body: JSON.stringify({
            ...(vars?.restart ? { restart: true } : {}),
            ...(vars?.lang ? { lang: vars.lang } : {}),
          }),
        },
      );
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        await getSharedFluidBotsClient().sendMessage(id, {
          text: vars?.restart ? "Let's start onboarding over." : "Let's get acquainted.",
        });
        return { onboarding: { status: "in_progress" as const, step: 1 } };
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => refresh(vars?.botId ?? botId ?? ""),
  });

  const confirm = useMutation({
    mutationFn: async (vars: { readonly botId?: string; readonly instruction?: string }) => {
      const id = vars.botId ?? botId;
      if (!id) throw new Error("No bot selected");
      const res = await fetchBotJson<unknown>(`/v1/bots/${enc(id)}/onboarding/confirm`, {
        method: "POST",
        body: JSON.stringify(
          vars.instruction !== undefined ? { instruction: vars.instruction } : {},
        ),
      });
      if (res.ok) return res.data;
      if (res.status === 404 || res.status === 0) {
        if (vars.instruction !== undefined) {
          await getSharedFluidBotsClient().updateBot(id, { role: vars.instruction });
        }
        return { ok: true };
      }
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => refresh(vars.botId ?? botId ?? ""),
  });

  const skip = useMutation({
    mutationFn: async (targetBotId?: string) => {
      const id = targetBotId ?? botId;
      if (!id) throw new Error("No bot selected");
      const res = await fetchBotJson<unknown>(`/v1/bots/${enc(id)}/onboarding/skip`, {
        method: "POST",
        body: "{}",
      });
      if (res.ok) return res.data;
      return { ok: true };
    },
    onSuccess: (_data, targetBotId) => refresh(targetBotId ?? botId ?? ""),
  });

  return { start, confirm, skip };
}

// ── Secrets Access API (`BOT_API_TASKS.md` §4) ───────────────────────────────

export function useBotSecrets(botId: string | null) {
  return useQuery({
    queryKey: humanTasksQueryKeys.botSecrets(botId ?? ""),
    queryFn: async (): Promise<BotSecretsResponse | null> => {
      if (!botId) return null;
      const res = await fetchBotJson<BotSecretsResponse>(`/v1/bots/${enc(botId)}/secrets`, {
        method: "GET",
      });
      return res.ok ? res.data : null;
    },
    enabled: Boolean(botId),
    staleTime: 15_000,
    retry: false,
  });
}

export function useProjectSecretsAccess(project: string | null) {
  return useQuery({
    queryKey: humanTasksQueryKeys.projectSecretsAccess(project ?? ""),
    queryFn: async (): Promise<ProjectSecretsAccessResponse | null> => {
      if (!project) return null;
      const res = await fetchBotJson<ProjectSecretsAccessResponse>(
        `/v1/projects/${enc(project)}/secrets/access`,
        { method: "GET" },
      );
      return res.ok ? res.data : null;
    },
    enabled: Boolean(project),
    staleTime: 15_000,
    retry: false,
  });
}

export function useBotSecretsMutations(botId: string | null) {
  const queryClient = useQueryClient();
  const refresh = async (targetBotId: string, project?: string) => {
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: uno2QueryKeys.bots }),
      queryClient.invalidateQueries({ queryKey: humanTasksQueryKeys.botSecrets(targetBotId) }),
      ...(project
        ? [
            queryClient.invalidateQueries({
              queryKey: humanTasksQueryKeys.projectSecretsAccess(project),
            }),
          ]
        : []),
    ]);
  };

  const grant = useMutation({
    mutationFn: async (vars: { readonly project: string; readonly names: readonly string[] }) => {
      if (!botId) throw new Error("No bot selected");
      const res = await fetchBotJson<BotSecretsResponse>(`/v1/bots/${enc(botId)}/secrets/grant`, {
        method: "POST",
        body: JSON.stringify({ project: vars.project, names: vars.names }),
      });
      if (res.ok) return res.data;
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => (botId ? refresh(botId, vars.project) : undefined),
  });

  const revoke = useMutation({
    mutationFn: async (vars: { readonly project: string; readonly names: readonly string[] }) => {
      if (!botId) throw new Error("No bot selected");
      const res = await fetchBotJson<BotSecretsResponse>(`/v1/bots/${enc(botId)}/secrets/revoke`, {
        method: "POST",
        body: JSON.stringify({ project: vars.project, names: vars.names }),
      });
      if (res.ok) return res.data;
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => (botId ? refresh(botId, vars.project) : undefined),
  });

  const setAllowedSecrets = useMutation({
    mutationFn: async (vars: {
      readonly allowed_secrets: Readonly<Record<string, readonly string[]>>;
      readonly project?: string;
    }) => {
      if (!botId) throw new Error("No bot selected");
      const res = await fetchBotJson<BotSecretsResponse>(`/v1/bots/${enc(botId)}/secrets`, {
        method: "PUT",
        body: JSON.stringify({ allowed_secrets: vars.allowed_secrets }),
      });
      if (res.ok) return res.data;
      throw new Error(res.error);
    },
    onSuccess: (_data, vars) => (botId ? refresh(botId, vars.project) : undefined),
  });

  return { grant, revoke, setAllowedSecrets };
}

export { WEEK_MS };
