/**
 * Tasks as the first tab of a bot's panel. It is there from the start and can't
 * be closed: with nothing else open the panel shows it, and closing a tab leads
 * back to it. The panel keeps which tab is on top per bot, so Tasks is simply
 * "no file is": `activeFileId` then names none of the tabs.
 *
 * The chat has its own word for the same thing (`botReviewPanelStore`: the line
 * in the header, a task pressed in the conversation). `nextTasksStep` keeps the
 * two together: whichever changed last is right.
 *
 * @module uno2/tasksTab.logic
 */

/** `activeFileId` while Tasks is on top; no tab ever has this id. */
export const TASKS_ON_TOP = "bot-tasks";

/** The tab on top, or null for Tasks. */
export function tabOnTop(fileIds: readonly string[], activeFileId: string | null): string | null {
  return activeFileId !== null && fileIds.includes(activeFileId) ? activeFileId : null;
}

export interface TasksTabMoment {
  /** The bot whose panel it is; null: not a bot's. */
  readonly botId: string | null;
  readonly paneOpen: boolean;
  readonly fileIds: readonly string[];
  /** Null: Tasks. */
  readonly tab: string | null;
  /** "Open in the panel" (the plus) lies over whatever is on top. */
  readonly launcher: boolean;
  /** The chat's word: Tasks is asked for, or known to be on screen. */
  readonly asked: boolean;
}

export type TasksTabStep =
  | "none"
  /** Put Tasks on top. */
  | "show"
  /** Put it away: the tab under it, or the whole panel when there is none. */
  | "hide"
  /** Let the chat know that Tasks is on screen, or that it isn't. */
  | "say_shown"
  | "say_hidden";

export function nextTasksStep(before: TasksTabMoment | null, now: TasksTabMoment): TasksTabStep {
  if (now.botId === null) {
    // Out of the bot's window: over. Asked for on Home, a moment before the window opens: it waits.
    return now.asked && before !== null && before.botId !== null ? "say_hidden" : "none";
  }
  const same = before !== null && before.botId === now.botId;
  if (!now.paneOpen) {
    // Asked for a moment before the chat opens the panel: leave it. Closed with it: over.
    return now.asked && same && before.paneOpen ? "say_hidden" : "none";
  }
  const justAsked = now.asked && !(same && before.asked && before.paneOpen);
  if (justAsked) return now.tab !== null || now.launcher ? "show" : "none";
  // The tab that was read is closed: back to where it was opened from.
  if (same && before.paneOpen && before.tab !== null && !now.fileIds.includes(before.tab)) {
    if (now.tab !== null) return "show";
  }
  const onScreen = now.tab === null && !now.launcher;
  if (now.asked) return onScreen ? "none" : "say_hidden";
  if (!onScreen) return "none";
  const putAway =
    same && before.asked && before.paneOpen && before.tab === null && !before.launcher;
  return putAway ? "hide" : "say_shown";
}

/** How a bot's panel stood when the person last saw it. */
export interface PanelLeft {
  readonly open: boolean;
  /** Null: Tasks. */
  readonly tab: string | null;
}

/**
 * Coming back to a bot. The panel's own rule for a chat without tabs is to close
 * it, or to put a tab kept everywhere on top: a panel that was left on Tasks has
 * none, and must be found as it was left. A tab that came along with the person
 * from the last chat, and one the bot opened meanwhile, stay on top.
 */
export function backToTasks(input: {
  readonly left: PanelLeft | null;
  /** The panel of the place the person comes from. */
  readonly from: PanelLeft & { readonly tabKept: boolean };
  readonly now: PanelLeft & { readonly tabKept: boolean };
}): boolean {
  const { left, from, now } = input;
  if (!left?.open || left.tab !== null) return false;
  // Closed over there with a tab kept across chats in it: closed here as well.
  if (!now.open) return !(from.tabKept && !from.open);
  return now.tab !== null && now.tabKept && now.tab !== from.tab;
}
