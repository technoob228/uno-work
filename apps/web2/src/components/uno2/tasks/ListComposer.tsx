/**
 * The box under the list of a bot's tasks: something new for it to do, or a note,
 * without leaving the panel. The words go to the chat, and the bot knows that
 * they were written over the list (`active_panel`).
 *
 * @module components/uno2/tasks/ListComposer
 */
import { sendToBrain } from "../../../appCommands/brainBridge";
import { NO_QUESTION } from "../../../uno2/questionNumber";
import type { BotActivePanelContext } from "../../../uno2/types";
import { useFluidBots } from "../../../uno2/useUno2Data";
import { PanelComposer } from "./PanelComposer";
import { draftKey } from "./tasksTabStore";

const LIST_CONTEXT: BotActivePanelContext = { source: "task", kind: "list", title: "Tasks" };

export function ListComposer(props: { readonly botId: string }) {
  const { botId } = props;
  const name = useFluidBots().data?.find((bot) => bot.id === botId)?.name ?? "the bot";
  return (
    <PanelComposer
      about={draftKey.list(botId)}
      placeholder={`Give ${name} a task or a note…`}
      question={NO_QUESTION}
      onSend={async (text) =>
        (await sendToBrain(botId, { text, activePanel: LIST_CONTEXT })) ? "sent" : "failed"
      }
    />
  );
}
