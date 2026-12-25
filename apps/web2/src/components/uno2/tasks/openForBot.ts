/**
 * What the bot wants to show on the right (`panel_action`), worked out into the
 * thing that opens: a doc, a tab, a task's card.
 *
 * @module components/uno2/tasks/openForBot
 */
import { isComputerLocalUrl } from "@t3tools/shared/portPreview";

import {
  oneLine,
  type OpenableAddress,
  openableAddress,
  reportSource,
  reportTitle,
} from "../../../uno2/taskWork.logic";
import type { BotPanelAction, BotTask } from "../../../uno2/types";
import type { PreviewFile } from "../../preview/PreviewPaneContext";
import { pageTab, reportTab, storedFileTab } from "./taskTabs";

export type BotShows =
  | { readonly type: "doc"; readonly docId: string; readonly title: string }
  | { readonly type: "tab"; readonly tab: PreviewFile }
  | { readonly type: "card"; readonly taskId: string; readonly title: string };

/** A page of the bot's own computer (`http://localhost:3000`) is served by Uno: it may open too. */
function addressOf(url: unknown): OpenableAddress | null {
  const address = openableAddress(url);
  if (address) return address;
  return typeof url === "string" && isComputerLocalUrl(url.trim())
    ? { type: "page", url: url.trim() }
    : null;
}

const tabOf = (address: OpenableAddress, title: string) =>
  address.type === "page" ? pageTab(address.url, title) : storedFileTab(address.url, title);

const idOf = (value: unknown) => (typeof value === "string" ? value.trim() : "");

/**
 * `task`: the task the action names, as the list has it. Null: it points nowhere,
 * or at something that must not open.
 */
export function shownByBot(
  action: BotPanelAction | undefined,
  botId: string,
  task?: BotTask,
): BotShows | null {
  if (action?.action !== "open") return null;
  const title = oneLine(action.title, 160);
  const taskId = idOf(action.task_id);
  if (action.kind === "task" && taskId) {
    return { type: "card", taskId, title: title || oneLine(task?.title, 160) || "Task" };
  }
  const docId = idOf(action.doc_id);
  if (docId) return { type: "doc", docId, title: title || "Document" };
  const address = addressOf(action.url);
  if (address) {
    const name = title || (address.type === "file" ? address.fileName : address.url);
    return { type: "tab", tab: tabOf(address, name) };
  }
  if (action.kind !== "report" || !taskId) return null;
  const name = title || (task ? reportTitle(task) : "Report");
  const source = task ? reportSource(task) : null;
  if (source?.type === "doc") return { type: "doc", docId: source.docId, title: name };
  if (source && source.type !== "text") return { type: "tab", tab: tabOf(source, name) };
  // Its words come with the whole task: the tab asks for them.
  return { type: "tab", tab: reportTab({ botId, taskId }, name) };
}
