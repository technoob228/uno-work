/**
 * What a bot's Tasks tab keeps while it isn't on top: the card it was left on,
 * what the bot put beside, and words the person hasn't sent yet.
 *
 * @module components/uno2/tasks/tasksTabStore
 */
import { create } from "zustand";

import { type AnswerDraft, NO_DRAFT } from "../../../uno2/answerDraft";

/** Something the bot opened beside what the person was busy with. */
export interface PanelNews {
  readonly title: string;
  readonly show:
    | { readonly type: "tab"; readonly id: string }
    | { readonly type: "card"; readonly taskId: string };
}

interface TasksTabState {
  /** By bot: the task whose card Tasks shows when it comes back; none: the list. */
  readonly cards: Readonly<Record<string, string>>;
  readonly news: Readonly<Record<string, PanelNews>>;
  /** By what they are about (`draftKey`). */
  readonly drafts: Readonly<Record<string, AnswerDraft>>;
}

export const useTasksTabStore = create<TasksTabState>(() => ({ cards: {}, news: {}, drafts: {} }));

function without<T>(all: Readonly<Record<string, T>>, key: string): Readonly<Record<string, T>> {
  if (!(key in all)) return all;
  const { [key]: _gone, ...rest } = all;
  return rest;
}

export function rememberCard(botId: string, taskId: string | null): void {
  useTasksTabStore.setState(({ cards }) => {
    if ((cards[botId] ?? null) === taskId) return {};
    return { cards: taskId === null ? without(cards, botId) : { ...cards, [botId]: taskId } };
  });
}

export function tellPanelNews(botId: string, news: PanelNews): void {
  useTasksTabStore.setState((state) => ({ news: { ...state.news, [botId]: news } }));
}

export function forgetPanelNews(botId: string): void {
  useTasksTabStore.setState(({ news }) => ({ news: without(news, botId) }));
}

/** Words stay with the thing they were written about, whatever is on top meanwhile. */
export const draftKey = {
  /** The same page may be open beside two bots. */
  tab: (botId: string, id: string) => `tab ${botId} ${id}`,
  task: (botId: string, taskId: string) => `task ${botId} ${taskId}`,
  list: (botId: string) => `list ${botId}`,
};

export function draftOf(state: TasksTabState, key: string): AnswerDraft {
  return state.drafts[key] ?? NO_DRAFT;
}

export function changeDraft(key: string, change: (draft: AnswerDraft) => AnswerDraft): void {
  useTasksTabStore.setState((state) => {
    const draft = change(draftOf(state, key));
    return {
      drafts: draft.text ? { ...state.drafts, [key]: draft } : without(state.drafts, key),
    };
  });
}
