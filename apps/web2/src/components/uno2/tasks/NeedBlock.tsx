/**
 * One thing the bots can't go on without: what it is, everything the press
 * allows, and the press itself. The same in the list, where it stands for all the
 * tasks that wait for it, and on a task's own card.
 *
 * @module components/uno2/tasks/NeedBlock
 */
import { ArrowUpRightIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, ClockIcon, MessageSquareIcon } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useState, useSyncExternalStore } from "react";

import { allowsAction, showsOfQuestion } from "../../../uno2/actionShown";
import { useBotReviewPanelStore } from "../../../uno2/botReviewPanelStore";
import { knownAs, singleGroup, type TaskAppGroup } from "../../../uno2/taskApp.logic";
import type { NeedRow } from "../../../uno2/taskBoard.logic";
import { questionOfOptions } from "../../../uno2/questionNumber";
import { directionOf, type Need, type NeedStep } from "../../../uno2/taskWork.logic";
import type { BotActionShown, BotStreamResponse } from "../../../uno2/types";
import { uno2QueryKeys } from "../../../uno2/useUno2Data";
import { ActionShown } from "../ActionShown";
import { ChoiceOptions, choiceAnswer, pressedAmong } from "../BotCards";
import { BotMonogram, PrimaryButton, QuietButton, TextAction } from "../uno2Layout";
import { useTaskPageActions } from "../useTaskApp";
import { TAKEN_BACK_MS, useNeedPress } from "./needPress";
import { WordsBox } from "./PanelComposer";
import { useShowCard } from "./showCard";
import { draftKey, draftOf, useTasksTabStore } from "./tasksTabStore";

function PressStep(props: {
  readonly botId: string;
  readonly need: Need;
  readonly step: Extract<NeedStep, { type: "press" }>;
  readonly primary: boolean;
}) {
  const { step, primary } = props;
  const { pressed, press } = useNeedPress(props.botId, props.need.id, step.cardId);
  if (pressed !== null) {
    return (
      <QuietButton disabled data-testid="need-pressed">
        <CheckIcon />
        {pressed === step.decline?.value ? step.decline.label : step.label}
      </QuietButton>
    );
  }
  const ConfirmBtn = primary ? PrimaryButton : QuietButton;
  return (
    <>
      <ConfirmBtn onClick={() => press(step.value)} data-testid="need-press">
        {step.label}
      </ConfirmBtn>
      {step.decline ? (
        <QuietButton onClick={() => press(step.decline!.value)} data-testid="need-decline">
          {step.decline.label}
        </QuietButton>
      ) : null}
    </>
  );
}

function ShowStep(props: {
  readonly botId: string;
  readonly step: Extract<NeedStep, { type: "show" }>;
}) {
  const show = useShowCard();
  return (
    <QuietButton
      onClick={() => void show(props.botId, props.step.cardId)}
      data-testid="need-show-card"
    >
      <MessageSquareIcon />
      {props.step.label}
    </QuietButton>
  );
}

function AnswerStep(props: {
  readonly group: TaskAppGroup;
  readonly step: Extract<NeedStep, { type: "answer" }>;
  /** The question in words: an older service has no number for it. */
  readonly asked: string;
  /** The box for words. A task's card has one of its own, at the bottom. */
  readonly box: "none" | "open" | "asked";
}) {
  const { group, step, box } = props;
  const actions = useTaskPageActions(group);
  const [picked, setPicked] = useState<{ readonly to: string; readonly answer: string } | null>(
    null,
  );
  const asked = `${step.questionId ?? ""} ${props.asked}`;
  const { options } = step;
  // A numbered button names its question itself.
  const question = questionOfOptions(options) ? undefined : step.questionId;
  return (
    <div className="flex w-full min-w-0 flex-col items-start gap-2">
      {options.length > 0 ? (
        <ChoiceOptions
          options={options}
          selected={pressedAmong(options, picked?.to === asked ? picked.answer : null)}
          busy={actions.busy}
          noAdvice={allowsAction(options)}
          testId={`need-options-${group.task.id}`}
          onChoose={(option) => {
            const answer = choiceAnswer(option);
            const mine = { to: asked, answer };
            const free = () => setPicked((now) => (now === mine ? null : now));
            setPicked(mine);
            void actions.tell(answer, question).then((sent) => {
              // Taken, and the question is still there long after: the buttons come back.
              if (sent === "sent") setTimeout(free, TAKEN_BACK_MS);
              else free();
            });
          }}
        />
      ) : null}
      {box === "none" ? null : (
        // The same words wait in the box of its card.
        <WordsBox
          about={draftKey.task(group.bot.id, group.task.id)}
          placeholder="Your answer…"
          busy={actions.busy}
          autoFocus={box === "asked"}
          question={step.questionId}
          onSend={actions.tell}
        />
      )}
    </div>
  );
}

/** The tasks one press sets free, by name. */
function WaitingTasks(props: {
  readonly tasks: NeedRow["tasks"];
  readonly onOpenTask: (taskId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  const tasks = props.tasks.map(({ group, task }) => ({
    ...knownAs(group, task),
    key: task.id,
    direction: directionOf(group.task),
  }));
  if (tasks.length === 1) {
    const { id, title } = tasks[0]!;
    return (
      <TextAction
        onClick={() => props.onOpenTask(id)}
        data-testid="need-task"
        className="max-w-full min-w-0 shrink font-normal"
      >
        <span className="truncate">{title}</span>
        <ChevronRightIcon className="shrink-0" />
      </TextAction>
    );
  }
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <TextAction
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="need-tasks-toggle"
        className="self-start font-normal"
      >
        <Chevron />
        {tasks.length} tasks wait for this
      </TextAction>
      {open ? (
        <ul className="flex flex-col" data-testid="need-tasks">
          {tasks.map(({ key, id, title, direction }) => (
            <li key={key} className="min-w-0">
              <button
                type="button"
                onClick={() => props.onOpenTask(id)}
                // ui-primitives-ok: a list row
                className="flex w-full min-w-0 cursor-pointer items-baseline gap-2 rounded-md px-1.5 py-1 text-left text-xs transition-colors hover:bg-muted"
              >
                <span className="min-w-0 flex-1 truncate text-foreground">{title}</span>
                {direction ? (
                  <span className="max-w-[45%] shrink-0 truncate text-muted-foreground">
                    {direction}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/**
 * What a service will do on Allow, in parts: from the question's card in the
 * bot's chat, already read (no fetch of its own). Null: it is told in words.
 */
function useActionShows(botId: string, need: Need): BotActionShown | null {
  const cache = useQueryClient();
  // Looked at past `useQuery`: a reader that can't fetch would stop the chat's own refresh.
  const messages = useSyncExternalStore(
    useCallback((changed) => cache.getQueryCache().subscribe(changed), [cache]),
    () => cache.getQueryData<BotStreamResponse>(uno2QueryKeys.botStream(botId))?.messages,
    () => undefined,
  );
  const { allows, step } = need;
  if (!allows || !messages || step.type !== "answer" || !step.questionId) return null;
  return showsOfQuestion(messages, step.questionId, allows.question);
}

export function NeedBlock(props: {
  readonly row: NeedRow;
  /** Where it stands: `list` names its tasks, `card` is one of them. */
  readonly place: "list" | "card";
  /** On a card: the box at its bottom takes the words for this one. */
  readonly answeredBelow?: boolean;
  /** Several bots around: whose it is. */
  readonly showBot?: boolean;
  /** Solid primary CTA only on the single top card so the queue stays calm. */
  readonly isFirstPrimary?: boolean;
  /** Whether clicking a team origin opens Talks in this panel. */
  readonly canOpenTalks?: boolean;
  /** Quiet "Later" escape hatch so non-urgent questions can be deferred without deleting. */
  readonly onSkip?: ((group: TaskAppGroup) => void) | undefined;
  readonly onOpenTask: (taskId: string) => void;
}) {
  const { bot, need, tasks } = props.row;
  const { step } = need;
  const inCard = props.place === "card";
  const shows = useActionShows(bot.id, need);
  const detail = shows ? need.allows?.about : need.detail;
  const choice = step.type === "answer" && step.options.length > 0;
  const { group, task } = tasks[0]!;
  const origin = task.origin ?? group.task.origin;
  const primary = props.isFirstPrimary ?? true;
  // Words begun before are in sight again with their box; the cursor goes there only when asked.
  const [ownWords, setOwnWords] = useState<"none" | "open" | "asked">(() =>
    draftOf(useTasksTabStore.getState(), draftKey.task(bot.id, task.id)).text ? "open" : "none",
  );
  // A part of a job or a helper asks: the answer is for that one.
  const asking = task === group.task ? group : singleGroup(bot, task);
  // On the card of a job, which of its parts it is.
  const part = inCard && group.parts.length > 0 && tasks.length === 1;
  const box = props.answeredBelow ? "none" : choice ? ownWords : "open";
  const offerWords = choice && !props.answeredBelow && ownWords === "none";
  const canSkip = !inCard && Boolean(props.onSkip);
  return (
    <div
      className="flex min-w-0 items-start gap-2.5 px-3.5 py-3"
      data-testid={`need-${need.id}`}
      data-kind={need.kind}
    >
      {props.showBot ? <BotMonogram name={bot.name} bot={bot} className="mt-px" /> : null}
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <div className="min-w-0">
          {!inCard && (props.showBot || origin) ? (
            <div className="mb-1 flex min-w-0 items-center gap-1.5 text-2xs text-muted-foreground">
              {props.showBot ? (
                <span className="truncate font-medium text-foreground/80">{bot.name}</span>
              ) : null}
              {props.showBot ? <span aria-hidden>·</span> : null}
              {origin ? (
                props.canOpenTalks ? (
                  <button
                    type="button"
                    onClick={() =>
                      useBotReviewPanelStore.getState().showTalks({
                        botId: bot.id,
                        talkId: origin.talk_id,
                        seq: origin.seq,
                      })
                    }
                    data-testid={`need-origin-talk-${task.id}`}
                    // ui-primitives-ok: inline team origin link to Talks
                    className="inline-flex min-w-0 cursor-pointer items-center gap-0.5 truncate text-2xs text-muted-foreground transition-colors hover:text-foreground"
                  >
                    <span className="truncate">from {origin.who}</span>
                    <ArrowUpRightIcon className="size-3 shrink-0" />
                  </button>
                ) : (
                  <span className="truncate">from {origin.who}</span>
                )
              ) : (
                <span className="truncate">from you</span>
              )}
            </div>
          ) : null}
          <p className="text-[0.8125rem] leading-snug font-medium break-words text-foreground">
            {need.text}
          </p>
          {detail ? (
            <p
              className="mt-1 text-xs leading-relaxed break-words whitespace-pre-line text-muted-foreground"
              data-testid="need-detail"
            >
              {detail}
            </p>
          ) : null}
          {shows ? <ActionShown shows={shows} tight /> : null}
        </div>
        {step.type === "none" ? null : (
          <div className="flex flex-wrap items-center gap-2">
            {step.type === "press" ? (
              <PressStep botId={bot.id} need={need} step={step} primary={primary} />
            ) : step.type === "show" ? (
              <ShowStep botId={bot.id} step={step} />
            ) : (
              <AnswerStep group={asking} step={step} asked={need.text} box={box} />
            )}
          </div>
        )}
        {inCard && tasks.length > 1 ? (
          <p className="text-xs text-muted-foreground" data-testid="need-others">
            {tasks.length - 1} more {tasks.length === 2 ? "task goes" : "tasks go"} on with it.
          </p>
        ) : null}
        {!inCard || part || offerWords || canSkip ? (
          <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
            {!inCard || part ? <WaitingTasks tasks={tasks} onOpenTask={props.onOpenTask} /> : null}
            <div className="ms-auto flex items-center gap-3">
              {offerWords ? (
                <TextAction
                  onClick={() => setOwnWords("asked")}
                  data-testid="need-own-words"
                  className="font-normal"
                >
                  Answer in words
                </TextAction>
              ) : null}
              {canSkip ? (
                <TextAction
                  onClick={() => props.onSkip?.(group)}
                  data-testid={`need-skip-${task.id}`}
                  title="Move to Later without deleting"
                  className="font-normal"
                >
                  <ClockIcon />
                  Later
                </TextAction>
              ) : null}
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
