/**
 * The bot shows something on the right by itself: it comes to the front, or
 * waits beside when the person is writing or reading there (`panelOpenStep`).
 * With the panel closed it waits until the person's words are sent.
 *
 * @module components/uno2/tasks/useOpenForBot
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useEffectEvent, useState } from "react";

import { useDocumentBufferStore } from "../../../documentBuffer/documentBufferStore";
import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { type PanelOpenStep, panelOpenStep } from "../../../uno2/panelOpen.logic";
import { tabOnTop, TASKS_ON_TOP } from "../../../uno2/tasksTab.logic";
import type { BotPanelAction, BotTask } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import {
  type PreviewFile,
  type PreviewPaneState,
  useOptionalPreviewPane,
} from "../../preview/PreviewPaneContext";
import { chatScopeKey } from "../../preview/previewTabScopes";
import { shownByBot } from "./openForBot";
import { isWriting, lastPanelTouch, panelAttention } from "./panelAttention";
import { rememberCard, tellPanelNews } from "./tasksTabStore";
import { botScope } from "./taskTabs";
import { useOpenBotDoc } from "./useOpenBotDoc";
import { bufferKeyOf } from "./usePanelContext";

export const cardKey = (taskId: string) => `card:${taskId}`;

/** When the person last wrote to this bot, from whichever box: the requests themselves know. */
export function lastAskedMs(cache: QueryClient, botId: string): number | null {
  let last: number | null = null;
  for (const { state } of cache.getMutationCache().getAll()) {
    const sent = state.variables as { botId?: unknown; input?: { text?: unknown } } | undefined;
    if (sent?.botId !== botId || typeof sent.input?.text !== "string") continue;
    last = Math.max(last ?? 0, state.submittedAt);
  }
  return last;
}

function stepFor(input: {
  readonly pane: PreviewPaneState;
  readonly cache: QueryClient;
  readonly environmentId: EnvironmentId | null;
  readonly botId: string;
  readonly wanted: string;
}): PanelOpenStep {
  const { pane, botId } = input;
  const nowMs = Date.now();
  const tabId = tabOnTop(
    pane.files.map((file) => file.id),
    pane.activeFileId,
  );
  const { open, task } = useBotReviewPanelStore.getState();
  const card = open && task?.botId === botId ? cardKey(task.taskId) : null;
  const bufferKey = bufferKeyOf(
    pane.files.find((file) => file.id === tabId) ?? null,
    input.environmentId,
  );
  const buffer = bufferKey ? useDocumentBufferStore.getState().entries[bufferKey] : undefined;
  return panelOpenStep({
    nowMs,
    panelOpen: pane.open,
    onTop: tabId ?? card,
    wanted: input.wanted,
    unsaved: Boolean(buffer?.dirty || buffer?.hasPendingSnapshot),
    writing: isWriting(),
    keyMs: panelAttention.keyMs,
    touchMs: lastPanelTouch(nowMs),
    askedMs: lastAskedMs(input.cache, botId),
  });
}

type OpenForBot = (botId: string, action: BotPanelAction) => void;

/** How often to look whether the words are sent. */
const HELD_LOOK_MS = 500;

export function useOpenForBot(environmentId: EnvironmentId | null): OpenForBot {
  /** What came while the person was writing with the panel closed, in its order. */
  const [held, setHeld] = useState<readonly (readonly [string, BotPanelAction])[]>([]);
  const hold = useCallback<OpenForBot>((...open) => setHeld((others) => [...others, open]), []);
  const openNow = useOpenNow(environmentId, hold);
  const lookAgain = useEffectEvent(() => {
    const left = held.filter((open) => !openNow(...open));
    if (left.length < held.length) setHeld(left);
  });
  const waits = held.length > 0;
  useEffect(() => {
    if (!waits) return;
    const timer = setInterval(lookAgain, HELD_LOOK_MS);
    return () => clearInterval(timer);
  }, [waits]);
  return useCallback(
    (...open) => {
      if (!openNow(...open)) hold(...open);
    },
    [hold, openNow],
  );
}

/**
 * False: not now, the panel would open under the hands of the person who writes.
 * `hold`: the same found out later, once a slow document is there.
 */
function useOpenNow(
  environmentId: EnvironmentId | null,
  hold: OpenForBot,
): (botId: string, action: BotPanelAction) => boolean {
  const pane = useOptionalPreviewPane();
  const cache = useQueryClient();
  const openDoc = useOpenBotDoc();

  return useCallback(
    (botId, action) => {
      const scope = botScope(botId);
      if (!pane || pane.currentChatThreadId !== scope.threadId) return true;
      const tasks = cache.getQueryData<readonly BotTask[]>(uno2QueryKeys.botTasks(botId)) ?? [];
      const task = tasks.find(({ id }) => id === action.task_id);
      const shown = shownByBot(action, botId, task);
      if (!shown) return true;
      const step = (wanted: string) => stepFor({ pane, cache, environmentId, botId, wanted });
      // A panel closed by the person, or a phone's, stays closed whatever comes into it.
      const staysClosed = () =>
        !pane.open &&
        (pane.panelIsSheet ||
          pane.statesByScopeKey[chatScopeKey(scope.threadId)]?.dismissed === true);
      const mustWait = () => !pane.open && !staysClosed() && step("") === "later";
      if (mustWait()) return false;

      if (shown.type === "card") {
        const key = cardKey(shown.taskId);
        if (step(key) === "beside") {
          // Only the word about it leads there: Tasks comes back as the person left it.
          tellPanelNews(botId, { title: shown.title, show: shown });
          return true;
        }
        if (staysClosed()) {
          rememberCard(botId, shown.taskId);
          return true;
        }
        panelAttention.byBot = key;
        if (!pane.open) pane.setOpen(true);
        useBotReviewPanelStore.getState().openTask({ botId, taskId: shown.taskId });
        return true;
      }

      const place = (tab: PreviewFile) => {
        // The person went on to another chat while it loaded: it is there when they come back.
        if (pane.currentChatThreadId !== scope.threadId) {
          return pane.openFileForTarget(scope, "chat", tab, "agent");
        }
        if (mustWait()) return hold(botId, action);
        const beside = step(tab.id) === "beside";
        const before = tabOnTop(
          pane.files.map((file) => file.id),
          pane.activeFileId,
        );
        // Into a closed panel it only goes: what the person finds on opening it is theirs to read.
        if (!beside && !staysClosed()) panelAttention.byBot = tab.id;
        pane.openFileForTarget(scope, "chat", tab, "agent");
        if (!beside) return;
        // Both in one go: the tab that was on top never leaves the screen.
        pane.setActiveFile(before ?? TASKS_ON_TOP);
        tellPanelNews(botId, { title: tab.name, show: { type: "tab", id: tab.id } });
      };
      if (shown.type === "tab") place(shown.tab);
      else void openDoc?.(botId, shown.docId, "agent", place);
      return true;
    },
    [cache, environmentId, hold, openDoc, pane],
  );
}
