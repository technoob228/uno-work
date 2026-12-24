/**
 * What a task made opens in tabs of the right panel, one tab per thing: its
 * report, a stored file, a page. And the way back: which task made what a tab
 * shows, so the bot knows what the person writes about.
 *
 * The panel's tabs carry no fields of their own for this: the id says it.
 *
 * @module components/uno2/tasks/taskTabs
 */
import { artifactsOfTask } from "../../../uno2/taskBoard.logic";
import {
  type ArtifactTarget,
  fileNameOf,
  openableAddress,
  reportSource,
} from "../../../uno2/taskWork.logic";
import type { BotActivePanelContext, BotTask } from "../../../uno2/types";
import { detectFileKind, makeAppFile, type PreviewFile } from "../../preview/PreviewPaneContext";

export interface TaskPlace {
  readonly botId: string;
  readonly taskId: string;
}

/** Where a bot's tabs live: its own view of the panel, like a chat's. */
export function botScope(botId: string): {
  readonly projectKey: string;
  readonly threadId: string;
} {
  const id = `bot:${botId}`;
  return { projectKey: id, threadId: id };
}

/** The bot whose panel a scope is; null: a chat's, or nobody's. */
export function botOfScope(threadId: string | null): string | null {
  return threadId?.startsWith("bot:") ? threadId.slice("bot:".length) || null : null;
}

const REPORT = "task-report:";
const STORED = "task-file:";
const PAGE = "task-page:";

type Tab = Pick<PreviewFile, "id">;

/** The report a task wrote in words: it is read in its own tab. */
export function reportTab(place: TaskPlace, title: string): PreviewFile {
  const id = `${REPORT}${encodeURIComponent(place.botId)}:${encodeURIComponent(place.taskId)}`;
  return { id, name: title, kind: "md", content: "" };
}

export function reportPlaceOf(tab: Tab): TaskPlace | null {
  if (!tab.id.startsWith(REPORT)) return null;
  const [botId, taskId] = tab.id.slice(REPORT.length).split(":").map(decodeURIComponent);
  return botId && taskId ? { botId, taskId } : null;
}

/** A file the bot service keeps (`/v1/artifacts/…`). */
export function storedFileTab(url: string, title: string): PreviewFile {
  const fileName = fileNameOf(url);
  return {
    id: `${STORED}${url}`,
    name: title || fileName,
    kind: detectFileKind(fileName),
    content: "",
    url,
  };
}

export function storedFileOf(tab: Tab): { readonly url: string; readonly fileName: string } | null {
  if (!tab.id.startsWith(STORED)) return null;
  const url = tab.id.slice(STORED.length);
  return { url, fileName: fileNameOf(url) };
}

/** A page by its whole address: two pages of one site are two tabs. */
export function pageTab(url: string, title: string): PreviewFile {
  return { ...makeAppFile({ url, name: title }), id: `${PAGE}${url}` };
}

/** The panel's own bar for a computer's file says nothing about these. */
export function isTaskResultTab(tab: Tab): boolean {
  return tab.id.startsWith(REPORT) || tab.id.startsWith(STORED);
}

/** The same thing has the same key, whoever opened its tab. */
function keyOf(target: ArtifactTarget | null): string | null {
  if (!target || target.type === "report") return null;
  return target.type === "doc" ? `doc:${target.docId}` : `at:${target.url}`;
}

function keyOfTab(tab: PreviewFile): string | null {
  if (tab.botDoc) return `doc:${tab.botDoc.docId}`;
  const stored = storedFileOf(tab);
  return stored ? `at:${stored.url}` : keyOf(openableAddress(tab.url));
}

function keysOfTask(task: BotTask): ReadonlySet<string | null> {
  const report = reportSource(task);
  return new Set([
    ...artifactsOfTask(task).map(({ target }) => keyOf(target)),
    report && report.type !== "text" ? keyOf(report) : null,
  ]);
}

/** The task that made what the tab shows: the newest one, when several name it. */
export function taskOfTab(tab: PreviewFile, tasks: readonly BotTask[]): BotTask | null {
  const place = reportPlaceOf(tab);
  if (place) return tasks.find((task) => task.id === place.taskId) ?? null;
  const key = keyOfTab(tab);
  if (!key) return null;
  return (
    tasks
      .toSorted((a, b) => b.updated_at.localeCompare(a.updated_at))
      .find((task) => keysOfTask(task).has(key)) ?? null
  );
}

/** The tab shows a task's report, wherever the report is kept. */
export function isReportTab(tab: PreviewFile, tasks: readonly BotTask[]): boolean {
  if (reportPlaceOf(tab)) return true;
  const task = taskOfTab(tab, tasks);
  const report = task ? reportSource(task) : null;
  return report !== null && report.type !== "text" && keyOf(report) === keyOfTab(tab);
}

/**
 * What goes along with a message written about a task's card, its report or
 * something it made. `undefined`: the tab is something else, others know it.
 */
export function taskTabContext(
  tab: PreviewFile,
  taskId: string | undefined,
  text: string | null,
): BotActivePanelContext | undefined {
  const place = reportPlaceOf(tab);
  if (place) return { source: "task", task_id: place.taskId, title: tab.name };
  const stored = storedFileOf(tab);
  const url = stored?.url ?? (tab.id.startsWith(PAGE) ? tab.url : undefined);
  if (!url) return undefined;
  return {
    source: "url",
    url,
    title: tab.name,
    ...(taskId ? { task_id: taskId } : {}),
    ...(text ? { content_excerpt: text } : {}),
  };
}
