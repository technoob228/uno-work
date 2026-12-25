/**
 * Which tasks a bot's list shows. Every bot remembers its own choice, also after
 * the window is closed. The line under the chat never leads to a list that hides
 * what it speaks of (`showTasksOfLine`).
 *
 * @module components/uno2/tasks/taskFilter
 */
import { create } from "zustand";

import { ownStorage } from "../../../uno2/ownStorage";
import type { TasksOnScreen } from "../../../uno2/taskLine.logic";

export type TaskFilter = "active" | "all" | "done";
export const TASK_FILTERS: readonly TaskFilter[] = ["active", "all", "done"];

const KEY_PREFIX = "uno2:task-filter:";

function kept(botId: string): TaskFilter {
  try {
    const saved = ownStorage()?.getItem(KEY_PREFIX + botId);
    return TASK_FILTERS.find((filter) => filter === saved) ?? "active";
  } catch {
    return "active";
  }
}

const useChosen = create<{ readonly byBot: Readonly<Record<string, TaskFilter>> }>(() => ({
  byBot: {},
}));

const filterOf = (botId: string): TaskFilter => useChosen.getState().byBot[botId] ?? kept(botId);

export function useTaskFilter(botId: string): TaskFilter {
  const chosen = useChosen((state) => state.byBot[botId]);
  return chosen ?? kept(botId);
}

export function chooseTaskFilter(botId: string, filter: TaskFilter): void {
  useChosen.setState(({ byBot }) => ({ byBot: { ...byBot, [botId]: filter } }));
  try {
    ownStorage()?.setItem(KEY_PREFIX + botId, filter);
  } catch {
    // Private mode or a full disk: chosen for this visit only.
  }
}

/** `over`: the line tells of an answer that is among the finished ones already. */
export function showTasksOfLine(botId: string, over: boolean): void {
  if (over) chooseTaskFilter(botId, "all");
  else if (filterOf(botId) === "done") chooseTaskFilter(botId, "active");
}

/** The news a list with this filter has on screen. */
export const NEWS_IN: Readonly<Record<TaskFilter, Extract<TasksOnScreen, string>>> = {
  active: "now",
  all: "list",
  done: "done",
};

/** For tests: as if the window was opened again. */
export function forgetChosenFilters(): void {
  useChosen.setState({ byBot: {} });
}
