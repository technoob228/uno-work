/**
 * Tasks as the first tab of a bot's panel: keeps the row of tabs, what the chat
 * asks for (`botReviewPanelStore`) and the plus menu together, by the rules of
 * `tasksTab.logic`. The panel itself only asks what to draw and what a press on
 * the tab does.
 *
 * @module components/uno2/tasks/useTasksTab
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from "react";

import { type TaskLocation, useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import {
  backToTasks,
  nextTasksStep,
  type PanelLeft,
  tabOnTop,
  TASKS_ON_TOP,
  type TasksTabMoment,
} from "../../../uno2/tasksTab.logic";
import { usePreviewPaneActions, usePreviewPaneSelector } from "../../preview/PreviewPaneContext";
import { listenToKeys, notePanelTouch, panelAttention } from "./panelAttention";
import { forgetPanelNews, rememberCard, useTasksTabStore } from "./tasksTabStore";
import { botOfScope } from "./taskTabs";
import { cardKey } from "./useOpenForBot";

export interface TasksTab {
  /** The bot whose panel it is; null: another chat's, there is no Tasks tab. */
  readonly botId: string | null;
  /** The tab on top; null: Tasks is. Of use only for a bot. */
  readonly tab: string | null;
  /** The card Tasks shows, or comes back to; null: the list. */
  readonly card: TaskLocation | null;
  /** Its button: Tasks comes on top; pressed on a card, the list does. */
  readonly press: () => void;
}

interface Place extends PanelLeft {
  readonly threadId: string;
  /** What is on top stays there in other chats too. */
  readonly tabKept: boolean;
}

export function useTasksTab(launcher: {
  readonly open: boolean;
  readonly close: () => void;
}): TasksTab {
  const { setActiveFile, setOpen } = usePreviewPaneActions();
  const threadId = usePreviewPaneSelector((state) => state.currentChatThreadId);
  const paneOpen = usePreviewPaneSelector((state) => state.open);
  const files = usePreviewPaneSelector((state) => state.files);
  const activeFileId = usePreviewPaneSelector((state) => state.activeFileId);
  const scopes = usePreviewPaneSelector((state) => state.tabScopeById);
  const asked = useBotReviewPanelStore((state) => state.open);
  const task = useBotReviewPanelStore((state) => state.task);

  const botId = botOfScope(threadId);
  const fileIds = useMemo(() => files.map(({ id }) => id), [files]);
  const onTop = tabOnTop(fileIds, activeFileId);
  // Any other chat shows its first tab when none was picked.
  const tab = botId === null ? (onTop ?? fileIds[0] ?? null) : onTop;
  const tabKept = tab !== null && (scopes[tab] ?? "chat") !== "chat";
  const remembered = useTasksTabStore((state) => (botId ? state.cards[botId] : undefined));

  const before = useRef<TasksTabMoment | null>(null);
  const last = useRef<Place | null>(null);
  const left = useRef(new Map<string, PanelLeft>());
  const lastTab = useRef(new Map<string, string>());
  const closeLauncher = useRef(launcher.close);
  useLayoutEffect(() => {
    closeLauncher.current = launcher.close;
  });

  useLayoutEffect(() => {
    const from = last.current;
    if (threadId !== null) last.current = { threadId, open: paneOpen, tab, tabKept };
    if (
      botId !== null &&
      from !== null &&
      from.threadId !== threadId &&
      backToTasks({
        left: left.current.get(botId) ?? null,
        from,
        now: { open: paneOpen, tab, tabKept },
      })
    ) {
      setOpen(true);
      setActiveFile(TASKS_ON_TOP);
      // The rest is decided when the panel stands as it was left.
      return;
    }
    if (botId !== null) {
      left.current.set(botId, { open: paneOpen, tab });
      if (paneOpen && tab !== null) lastTab.current.set(botId, tab);
    }

    const now: TasksTabMoment = { botId, paneOpen, fileIds, tab, launcher: launcher.open, asked };
    const step = nextTasksStep(before.current, now);
    before.current = now;
    const tasks = useBotReviewPanelStore.getState();
    switch (step) {
      case "show":
        closeLauncher.current();
        setActiveFile(TASKS_ON_TOP);
        return;
      case "hide": {
        const back = lastTab.current.get(botId ?? "");
        if (back !== undefined && fileIds.includes(back)) setActiveFile(back);
        else setOpen(false);
        return;
      }
      case "say_shown": {
        const card = useTasksTabStore.getState().cards[botId ?? ""];
        const how = { openedPane: fileIds.length === 0 };
        if (tasks.talks && tasks.talks.botId === botId)
          tasks.openReview({ ...how, keepTalks: true });
        else if (botId && card) tasks.openTask({ botId, taskId: card }, how);
        else tasks.openReview(how);
        return;
      }
      case "say_hidden":
        tasks.closeReview();
        return;
      case "none":
    }
  }, [
    asked,
    botId,
    fileIds,
    launcher.open,
    paneOpen,
    setActiveFile,
    setOpen,
    tab,
    tabKept,
    threadId,
  ]);

  const onScreen = botId !== null && paneOpen && tab === null && !launcher.open;
  const card = asked ? task : botId && remembered ? { botId, taskId: remembered } : null;
  const cardId = card?.botId === botId ? (card?.taskId ?? null) : null;

  // Another tab over it, or another bot: Tasks comes back on the same card.
  useEffect(() => {
    if (botId && onScreen && asked) rememberCard(botId, cardId);
  }, [asked, botId, cardId, onScreen]);

  // What the bot put beside is no news once it is seen, or closed.
  const news = useTasksTabStore((state) => (botId ? state.news[botId] : undefined));
  useEffect(() => {
    if (!botId || !news || !paneOpen) return;
    const seen =
      news.show.type === "card"
        ? onScreen && cardId === news.show.taskId
        : tab === news.show.id || !fileIds.includes(news.show.id);
    if (seen) forgetPanelNews(botId);
  }, [botId, cardId, fileIds, news, onScreen, paneOpen, tab]);

  // Opening something is a touch of the person's, unless the bot did it.
  const shown = !paneOpen ? null : (tab ?? (cardId ? cardKey(cardId) : "tasks"));
  useEffect(() => {
    if (shown === null) return;
    const bots = panelAttention.byBot === shown;
    panelAttention.byBot = null;
    if (!bots) notePanelTouch();
  }, [shown]);
  useEffect(listenToKeys, []);

  const press = () => {
    if (launcher.open) launcher.close();
    if (tab !== null) setActiveFile(TASKS_ON_TOP);
    else if (!launcher.open && card) useBotReviewPanelStore.getState().showTask(null);
  };
  return { botId, tab, card, press };
}
