/**
 * One click on something a task made opens it in its own tab of the panel. A
 * file that can't be read here is saved, a page that lives only in its own
 * browser tab (a pull request) opens there.
 *
 * @module components/uno2/tasks/useOpenArtifact
 */
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { isElectron } from "../../../env";
import { openInNewTab } from "../../../navigation/useOpenApp";
import { saveBotArtifactFile } from "../../../uno2/botArtifactImage";
import {
  type ArtifactTarget,
  isPullRequest,
  type ReportSource,
  reportSource,
  type TaskArtifact,
} from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import { opensInOwnTab } from "../../apps/ownTabApps";
import { detectFileKind, useOptionalPreviewPaneActions } from "../../preview/PreviewPaneContext";
import { toastManager } from "../../ui/toast";
import { fullTaskQuery } from "./fullTask";
import { botScope, pageTab, reportTab, storedFileTab } from "./taskTabs";
import { useOpenBotDoc } from "./useOpenBotDoc";

/** Text, tables, pictures and video are shown here; the rest (a PDF, a spreadsheet) is saved. */
const SHOWN = new Set(["md", "csv", "json", "text", "html", "svg", "image"]);
const VIDEO = /\.(?:mp4|webm|mov|m4v)$/i;

export function showsHere(fileName: string): boolean {
  return SHOWN.has(detectFileKind(fileName)) || VIDEO.test(fileName);
}

/** A page that refuses to be shown inside another one. The desktop app shows any. */
function onlyInBrowser(url: string): boolean {
  return !isElectron && (isPullRequest(url) || opensInOwnTab(url));
}

export type ArtifactWay = "panel" | "browser" | "save";

/** Where a click leads, to say it before the click. */
export function wayOf(target: ArtifactTarget): ArtifactWay {
  if (target.type === "page") return onlyInBrowser(target.url) ? "browser" : "panel";
  if (target.type === "file") return showsHere(target.fileName) ? "panel" : "save";
  return "panel";
}

export function saveArtifact(url: string, fileName: string): void {
  saveBotArtifactFile(url, fileName).catch(() =>
    toastManager.add({ type: "error", title: "Couldn't get this file. Try again." }),
  );
}

export type OpenArtifact = (
  task: Pick<BotTask, "id" | "bot_id">,
  artifact: Pick<TaskArtifact, "title" | "target">,
) => void;

/** Null outside the panel (isolated views): the page of the task shows it itself. */
export function useOpenArtifact(): OpenArtifact | null {
  const pane = useOptionalPreviewPaneActions();
  const cache = useQueryClient();
  const openDoc = useOpenBotDoc();

  const open = useCallback<OpenArtifact>(
    (task, { title, target }) => {
      if (!pane || !target) return;
      const { bot_id: botId, id: taskId } = task;
      const show = (at: Exclude<ReportSource, { type: "text" }>) => {
        if (at.type === "doc") return void openDoc?.(botId, at.docId, "person");
        if (at.type === "page" && onlyInBrowser(at.url)) return openInNewTab(at.url);
        if (at.type === "file" && !showsHere(at.fileName)) return saveArtifact(at.url, at.fileName);
        const tab = at.type === "page" ? pageTab(at.url, title) : storedFileTab(at.url, title);
        pane.openFileForTarget(botScope(botId), "chat", tab, "person");
      };
      if (target.type !== "report") return show(target);
      // Wherever the report is kept. In words it is read in a tab of its own.
      const listed = cache
        .getQueryData<readonly BotTask[]>(uno2QueryKeys.botTasks(botId))
        ?.find(({ id }) => id === taskId);
      const whole = cache.getQueryData(fullTaskQuery(botId, taskId, listed).queryKey);
      const source = [listed, whole].flatMap((item) => (item ? (reportSource(item) ?? []) : []))[0];
      if (source && source.type !== "text") return show(source);
      pane.openFileForTarget(
        botScope(botId),
        "chat",
        reportTab({ botId, taskId }, title),
        "person",
      );
    },
    [cache, openDoc, pane],
  );
  return pane ? open : null;
}
