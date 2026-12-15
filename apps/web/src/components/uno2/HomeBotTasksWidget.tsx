/**
 * Home's "Tasks" (Misha 15.12: "добавь виджет по дефолту, который будет
 * показывать таски"): what the bots do now and what waits for the person —
 * each task's words, whose bot, its state; "needs you" first. Nothing going
 * on: one calm line. Read from the tasks the client already has (the same
 * list as In progress), nothing new from the server.
 *
 * @module components/uno2/HomeBotTasksWidget
 */
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";

import { cn } from "../../lib/utils";
import type { BotProfile, BotTask } from "../../uno2/types";
import { useAllBotTasksMap, useFluidBots } from "../../uno2/useUno2Data";
import { BotMonogram } from "./uno2Layout";

export interface HomeTaskRow {
  readonly bot: BotProfile;
  readonly task: BotTask;
}

const STATE_ORDER: Readonly<Partial<Record<BotTask["status"], number>>> = {
  waiting_user: 0,
  running: 1,
  queued: 2,
};

/** The words for a task's state on Home. */
export const HOME_TASK_STATE: Readonly<Partial<Record<BotTask["status"], string>>> = {
  waiting_user: "Needs you",
  running: "Working",
  queued: "Up next",
};

/** Tasks still going, across bots: "needs you" first, then working, then up next; newest first within. */
export function homeTaskRows(
  bots: readonly BotProfile[],
  tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined,
  limit = 6,
): readonly HomeTaskRow[] {
  if (!tasksByBot) return [];
  const at = (iso: string) => {
    const ms = Date.parse(iso);
    return Number.isFinite(ms) ? ms : 0;
  };
  return bots
    .flatMap((bot) =>
      (tasksByBot[bot.id] ?? [])
        .filter((task) => STATE_ORDER[task.status] !== undefined)
        .map((task) => ({ bot, task })),
    )
    .toSorted(
      (a, b) =>
        STATE_ORDER[a.task.status]! - STATE_ORDER[b.task.status]! ||
        at(b.task.updated_at) - at(a.task.updated_at),
    )
    .slice(0, limit);
}

const NO_BOTS: readonly BotProfile[] = [];

export function HomeBotTasksWidget() {
  const navigate = useNavigate();
  const { data, isError } = useFluidBots();
  const bots = !isError && data ? data : NO_BOTS;
  const tasks = useAllBotTasksMap(bots);
  const rows = useMemo(() => homeTaskRows(bots, tasks.data), [bots, tasks.data]);
  if (rows.length === 0) {
    return (
      <p className="py-1 text-sm text-muted-foreground" data-testid="home-tasks-empty">
        Nothing running right now
      </p>
    );
  }
  return (
    <ul className="-mx-1.5 flex flex-col" data-testid="home-tasks">
      {rows.map(({ bot, task }) => {
        const needsYou = task.status === "waiting_user";
        return (
          <li key={`${bot.id}:${task.id}`}>
            <button
              type="button"
              onClick={() => void navigate({ to: "/bots/$botId", params: { botId: bot.id } })}
              className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-1.5 py-1.5 text-left transition-colors hover:bg-muted/60"
              data-testid={`home-task-${task.id}`}
            >
              <BotMonogram name={bot.name} bot={bot} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-sm text-foreground">{task.title}</span>
                <span className="block truncate text-xs text-muted-foreground">{bot.name}</span>
              </span>
              <span
                className={cn(
                  "shrink-0 text-xs",
                  needsYou ? "font-medium text-foreground" : "text-muted-foreground",
                )}
              >
                {HOME_TASK_STATE[task.status]}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
