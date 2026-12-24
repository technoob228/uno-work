/**
 * Words about the tab on top of the bot's panel: a file, a report, a page. The
 * bot gets them in the chat with what is open (`active_panel`), unsaved changes
 * included.
 *
 * @module components/uno2/tasks/TabComposer
 */
import { sendToBrain } from "../../../appCommands/brainBridge";
import { flushAllDocumentBuffers } from "../../../documentBuffer/documentBufferStore";
import { NO_QUESTION } from "../../../uno2/questionNumber";
import type { BotTask } from "../../../uno2/types";
import { useBotTasks, useFluidBots } from "../../../uno2/useUno2Data";
import { type PreviewFile, usePreviewPaneSelector } from "../../preview/PreviewPaneContext";
import { PanelComposer } from "./PanelComposer";
import { draftKey } from "./tasksTabStore";
import { isReportTab } from "./taskTabs";
import { usePanelContext } from "./usePanelContext";

/** The file is saved first, so the bot changes the newest one; not for longer than this. */
const SAVE_FIRST_MS = 2_500;

function nameOfThing(tab: PreviewFile, tasks: readonly BotTask[]): string {
  if (isReportTab(tab, tasks)) return "this report";
  if (tab.botDoc) return "this document";
  if (tab.kind === "app" || tab.kind === "browser" || tab.kind === "live-browser") {
    return "this page";
  }
  return tab.kind === "image" || tab.kind === "svg" ? "this picture" : "this file";
}

const NO_TASKS: readonly BotTask[] = [];

export function TabComposer(props: { readonly botId: string; readonly tab: PreviewFile }) {
  const { botId, tab } = props;
  const environmentId = usePreviewPaneSelector((state) => state.currentChatEnvironmentId);
  const context = usePanelContext({ botId, environmentId, tab, taskId: null });
  const tasks = useBotTasks(botId).data ?? NO_TASKS;
  const name = useFluidBots().data?.find((bot) => bot.id === botId)?.name ?? "the bot";
  // A tab that says nothing to the bot (the list of files, a plugin): the chat's box is enough.
  if (!context) return null;
  return (
    <PanelComposer
      about={draftKey.tab(tab.id)}
      placeholder={`Ask ${name} about ${nameOfThing(tab, tasks)}…`}
      question={NO_QUESTION}
      intoChat
      onSend={async (text) => {
        await flushAllDocumentBuffers({
          reason: "message-about-tab",
          timeoutMs: SAVE_FIRST_MS,
        }).catch(() => false);
        return (await sendToBrain(botId, { text, activePanel: context })) ? "sent" : "failed";
      }}
    />
  );
}
