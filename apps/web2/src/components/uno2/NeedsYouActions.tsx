/**
 * The buttons of one need, the same in the list and on the task's page. A press
 * goes once, however many times it is clicked and wherever; the need stays on
 * screen until the bot has it, and comes back with its buttons when it didn't.
 *
 * @module components/uno2/NeedsYouActions
 */
import { useQueryClient } from "@tanstack/react-query";
import { CheckIcon, MessageSquareIcon } from "lucide-react";

import { useBotWorkPanelStore } from "../../uno2/botWorkPanelStore";
import { questionOfOptions } from "../../uno2/questionNumber";
import { singleGroup } from "../../uno2/taskApp.logic";
import type { BotProfile, BotStreamResponse, BotTask, TaskNeedsYou } from "../../uno2/types";
import { uno2QueryKeys, useBotMutations } from "../../uno2/useUno2Data";
import { useOptionalPreviewPane } from "../preview/PreviewPaneContext";
import { toastManager } from "../ui/toast";
import { ACCESS_CARD } from "./accessCard.logic";
import { choiceAnswer } from "./BotCards";
import { PrimaryButton, QuietButton } from "./uno2Layout";
import { attempt, useTaskPageActions } from "./useTaskApp";

/** Taken by the bot and still there this long after: the buttons are free again. */
const STILL_THERE_MS = 20_000;
const HIGHLIGHT = ["ring-2", "ring-primary/50"];

/** Brings the chat's own card into view; says so when the chat doesn't have it. */
function useShowChatCard() {
  const queryClient = useQueryClient();
  const pane = useOptionalPreviewPane();
  return (bot: BotProfile, cardId: string) => {
    const stream = queryClient.getQueryData<BotStreamResponse>(uno2QueryKeys.botStream(bot.id));
    const message = stream?.messages.findLast((item) =>
      item.cards?.some((card) => card.id === cardId),
    );
    const find = () =>
      document.querySelector<HTMLElement>(`[data-testid="bot-choice-card-${CSS.escape(cardId)}"]`) ??
      (message
        ? document.querySelector<HTMLElement>(
            `[data-testid="bot-message-${CSS.escape(message.id)}"]`,
          )
        : null);
    if (!find()) {
      toastManager.add({
        type: "info",
        title: "This card isn't in the chat on screen",
        description: `Ask ${bot.name} to show it again.`,
      });
      return;
    }
    // On a narrow screen the panel lies over the chat.
    if (pane?.panelIsSheet) pane.setOpen(false);
    window.requestAnimationFrame(() => {
      const card = find();
      if (!card) return;
      card.scrollIntoView({ behavior: "smooth", block: "center" });
      card.classList.add(...HIGHLIGHT);
      window.setTimeout(() => card.classList.remove(...HIGHLIGHT), 1800);
    });
  };
}

export function NeedsYouActions(props: {
  readonly bot: BotProfile;
  /** The task that asked: an answer goes to it. */
  readonly task: BotTask;
  readonly need: TaskNeedsYou;
  /** The list: a question without buttons is answered on the task's page. */
  readonly onOpen?: (() => void) | undefined;
}) {
  const { bot, task, need } = props;
  const { action } = need;
  const queryClient = useQueryClient();
  const { sendMessage } = useBotMutations();
  const actions = useTaskPageActions(singleGroup(bot, task));
  const showChatCard = useShowChatCard();
  const key = `${bot.id}:${need.id}:${need.since}`;
  const pressed = useBotWorkPanelStore((s) => s.pressedNeeds[key]);
  const pressNeed = useBotWorkPanelStore((s) => s.pressNeed);
  const settleNeed = useBotWorkPanelStore((s) => s.settleNeed);
  const markResolved = useBotWorkPanelStore((s) => s.markNeedsYouResolved);

  const press = async (send: () => Promise<boolean>, resolves: boolean) => {
    if (!pressNeed(key)) return;
    const taken = await send().catch(() => false);
    settleNeed(key, taken);
    if (!taken) return;
    if (resolves) markResolved(`${bot.id}:${need.id}`, true);
    void queryClient.invalidateQueries({ queryKey: uno2QueryKeys.allBotTasks });
    window.setTimeout(() => settleNeed(key, false), STILL_THERE_MS);
  };
  const pressCard = (cardId: string, value: string, allow: boolean) =>
    press(
      () =>
        attempt("Couldn't send your answer", () =>
          sendMessage.mutateAsync({
            botId: bot.id,
            input: { text: value, card_id: cardId, ui_can: [ACCESS_CARD] },
          }),
        ),
      allow,
    );

  if (pressed === "sent") {
    return (
      <p
        data-testid={`needs-you-sent-${need.id}`}
        className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"
      >
        <CheckIcon className="size-3.5 text-success" />
        Sent to {bot.name}
      </p>
    );
  }
  const busy = pressed === "sending";

  if (action?.type === "press_card") {
    const { decline } = action;
    return (
      <div className="flex flex-wrap items-center gap-2">
        <PrimaryButton
          disabled={busy}
          data-testid={`needs-you-allow-${need.id}`}
          onClick={() => void pressCard(action.card_id, action.value, true)}
          className="h-7 px-3 text-xs"
        >
          {busy ? "Sending…" : action.label}
        </PrimaryButton>
        {decline ? (
          <QuietButton
            disabled={busy}
            data-testid={`needs-you-decline-${need.id}`}
            onClick={() => void pressCard(action.card_id, decline.value, false)}
            className="h-7 px-2.5 text-xs"
          >
            {decline.label}
          </QuietButton>
        ) : null}
      </div>
    );
  }
  if (action?.type === "show_card") {
    return (
      <PrimaryButton
        data-testid={`needs-you-show-${need.id}`}
        onClick={() => showChatCard(bot, action.card_id)}
        className="h-7 px-3 text-xs"
      >
        <MessageSquareIcon className="size-3" />
        {action.label}
      </PrimaryButton>
    );
  }
  const options = action?.type === "answer" ? (action.options ?? []) : [];
  if (action?.type === "answer" && options.length > 0) {
    // A numbered button names its question itself (`questionNumber`).
    const question = questionOfOptions(options)
      ? undefined
      : (action.question_id ?? task.question_id);
    return (
      <div className="flex flex-wrap items-center gap-1.5" data-testid="task-options">
        {options.map((option) => (
          <QuietButton
            key={option.label}
            disabled={busy}
            title={option.description}
            data-testid={`needs-you-option-${need.id}`}
            onClick={() =>
              void press(
                async () => (await actions.tell(choiceAnswer(option), question)) === "sent",
                true,
              )
            }
            className={
              option.recommended
                ? "h-auto min-h-7 border-foreground/30 bg-muted/60 px-2.5 py-1 text-left text-xs whitespace-normal"
                : "h-auto min-h-7 px-2.5 py-1 text-left text-xs whitespace-normal"
            }
          >
            {option.label}
          </QuietButton>
        ))}
      </div>
    );
  }
  return props.onOpen ? (
    <QuietButton
      onClick={props.onOpen}
      data-testid={`needs-you-open-${need.id}`}
      className="h-7 px-2.5 text-xs"
    >
      {action?.type === "answer" ? "Answer" : "Open"}
    </QuietButton>
  ) : null;
}
