/**
 * What the person has open on the right, for the bot to read with the next
 * message (`active_panel`): a tab with its text (unsaved edits too) or a task's
 * card, and the task that made what is open. The chat's composer and the box in
 * the panel send the same.
 *
 * @module components/uno2/tasks/usePanelContext
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { type QueryKey, useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";

import {
  getLiveDocumentContent,
  useDocumentBufferStore,
} from "../../../documentBuffer/documentBufferStore";
import { botDocId, fsDocId } from "../../../documentBuffer/draftJournal";
import { taskTitle } from "../../../uno2/taskApp.logic";
import type { BotActivePanelContext, BotTask } from "../../../uno2/types";
import { useBotTasks } from "../../../uno2/useUno2Data";
import type { PreviewFile } from "../../preview/PreviewPaneContext";
import { buildActivePanelContext, capPanelExcerpt } from "../botPanelContext";
import { storedFileOf, taskOfTab, taskTabContext } from "./taskTabs";

/** The key of a stored file's text, shared with the tab that shows it. */
export const storedTextKey = (url: string) => ["uno2", "bot-file-text", url] as const;

/** Where the changes of a tab are kept until they are saved; null: it isn't edited here. */
export function bufferKeyOf(
  tab: PreviewFile | null,
  environmentId: EnvironmentId | null,
): string | null {
  if (!tab) return null;
  if (tab.botDoc) return botDocId(tab.botDoc.botId, tab.botDoc.docId);
  const place = tab.environmentId ?? environmentId;
  return tab.path && place ? fsDocId(place, tab.path) : null;
}

/** A task's card is open. */
export function cardContext(task: BotTask): BotActivePanelContext {
  return { source: "task", task_id: task.id, title: taskTitle(task) };
}

const NO_TASKS: readonly BotTask[] = [];

/** What somebody else has loaded under this key; it is never asked for from here. */
function useLoaded<T>(key: QueryKey): T | undefined {
  const cache = useQueryClient();
  const subscribe = useCallback(
    (onChange: () => void) => cache.getQueryCache().subscribe(onChange),
    [cache],
  );
  return useSyncExternalStore(
    subscribe,
    () => cache.getQueryData<T>(key),
    () => undefined,
  );
}

export function usePanelContext(input: {
  readonly botId: string | null;
  readonly environmentId: EnvironmentId | null;
  /** The tab on top; null: Tasks, or the panel is closed. */
  readonly tab: PreviewFile | null;
  /** The card open in Tasks. */
  readonly taskId: string | null;
}): BotActivePanelContext | null {
  const { botId, environmentId, tab, taskId } = input;
  const tasks = useBotTasks(botId).data ?? NO_TASKS;

  // The live draft: what goes along is what is on screen, saved or not.
  const bufferKey = bufferKeyOf(tab, environmentId);
  const buffer = useDocumentBufferStore((state) =>
    bufferKey ? state.entries[bufferKey] : undefined,
  );
  const file = useLoaded<{ readonly content?: string; readonly encoding?: string }>([
    "previewReadFile",
    tab?.environmentId ?? environmentId,
    tab?.path,
  ]);
  const cachedText = file?.encoding === "utf8" ? file.content : undefined;
  const storedText = useLoaded<string>(storedTextKey((tab && storedFileOf(tab)?.url) ?? ""));

  return useMemo(() => {
    if (!tab) {
      const card = taskId ? tasks.find((task) => task.id === taskId) : undefined;
      return card ? cardContext(card) : null;
    }
    const madeBy = taskOfTab(tab, tasks)?.id;
    const own = taskTabContext(tab, madeBy, capPanelExcerpt(storedText) ?? null);
    if (own) return own;
    const live = bufferKey
      ? buffer?.hasPendingSnapshot
        ? getLiveDocumentContent(bufferKey)
        : (buffer?.draftContent ?? null)
      : null;
    const context =
      tab.botDoc && live !== null && live !== tab.content
        ? buildActivePanelContext({ ...tab, content: live }, cachedText)
        : buildActivePanelContext(tab, live ?? cachedText);
    return context && madeBy ? { ...context, task_id: madeBy } : context;
  }, [buffer, bufferKey, cachedText, storedText, tab, taskId, tasks]);
}
