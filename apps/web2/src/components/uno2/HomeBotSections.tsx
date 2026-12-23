/**
 * The bots on Home (Work 2.0, WORK_V2_SIMPLIFICATION.md §1): their waiting
 * questions inside Home's one "Needs you" queue, next to the chats' approvals
 * and questions, deploy and chat requests; their running tasks inside "In
 * progress", next to the chats being worked on.
 *
 * A waiting question is answered right on Home — an option in one click, or a
 * short reply — and the task picks up at once (`steerTask` on `waiting_user`).
 * A question with options keeps its reply box behind a quiet `Reply`, so a few
 * waiting questions stay light; one without options shows the box at once.
 * Monochrome: a bot is its letter, never an emoji or a colored stripe.
 *
 * @module components/uno2/HomeBotSections
 */
import { useNavigate } from "@tanstack/react-router";
import { ArrowUpIcon } from "lucide-react";
import { type FormEvent, useMemo, useRef, useState } from "react";

import {
  type AnswerSent,
  type BotQuestionItem,
  draftAfter,
  NO_DRAFT,
  questionOfDraft,
  useReplyDrafts,
  withReplyDrafts,
  writeDraft,
} from "../../uno2/answerDraft";
import { botErrorText } from "../../uno2/botErrorText";
import { NO_QUESTION, questionOfInboxItem, questionOver } from "../../uno2/questionNumber";
import type { BotInboxItem, BotInboxResponse, BotProfile, BotTask } from "../../uno2/types";
import {
  handLabel,
  useAllBotTasksMap,
  useBotInbox,
  useBotInboxMutations,
  useConnectedComputers,
  useFluidBots,
} from "../../uno2/useUno2Data";
import { shortAgo } from "../computer/home/homeModel";
import { toastManager } from "../ui/toast";
import { ChoiceOptions, choiceAnswer, pressedAmong } from "./BotCards";
import { TASK_STATUS_LABEL } from "./BotTaskTrace";
import { BotMonogram, TextAction } from "./uno2Layout";

/** The bot questions that wait for the person: what Needs you lists and counts. */
export function botNeedsYouItems(inbox: BotInboxResponse): readonly BotInboxItem[] {
  return inbox.items.filter((item) => item.kind === "needs_input");
}

/**
 * Waiting bot questions; a bot service that is down waits for nothing. One that
 * is over stays while the person's words to it are not sent.
 */
export function useBotNeedsYouItems(enabled: boolean): readonly BotQuestionItem[] {
  const botInbox = useBotInbox({ enabled });
  const drafts = useReplyDrafts((state) => state.drafts);
  return useMemo(
    () =>
      enabled && !botInbox.isError ? withReplyDrafts(botNeedsYouItems(botInbox.inbox), drafts) : [],
    [botInbox.inbox, botInbox.isError, drafts, enabled],
  );
}

function errorText(error: unknown): string {
  return botErrorText(error);
}

function timeOf(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? 0 : ms;
}

// ── Needs you ───────────────────────────────────────────────────────────────

export function BotNeedsYouRows(props: {
  readonly items: readonly BotQuestionItem[];
  readonly now: number;
  /** The bot's page was opened from here: the list over it closes. */
  readonly onOpened?: () => void;
}) {
  if (props.items.length === 0) return null;
  return (
    <ul className="-mx-2 flex flex-col" data-testid="home-bot-needs-you">
      {props.items.map((item) => (
        <li key={item.id}>
          <BotNeedsYouRow item={item} now={props.now} onOpened={props.onOpened} />
        </li>
      ))}
    </ul>
  );
}

function BotNeedsYouRow(props: {
  readonly item: BotQuestionItem;
  readonly now: number;
  readonly onOpened?: (() => void) | undefined;
}) {
  const { item } = props;
  const navigate = useNavigate();
  const { answer } = useBotInboxMutations();
  const [picked, setPicked] = useState<string | null>(null);
  const pressed = pressedAmong(item.options, picked);
  const draft = useReplyDrafts((state) => state.drafts[item.id]) ?? NO_DRAFT;
  const writeReply = useReplyDrafts((state) => state.write);
  const tasks = useAllBotTasksMap(useFluidBots().data ?? NO_BOTS).data?.[item.bot_id];
  // The question on screen: what typed words are for. One that is over asks nothing.
  const question = item.closed
    ? NO_QUESTION
    : questionOfInboxItem(
        item,
        tasks?.find((task) => task.id === item.task_id),
      );
  const hasOptions = !item.closed && (item.options?.length ?? 0) > 0;
  // With options the box waits behind `Reply`; asked for, it takes the focus.
  const [replyOpen, setReplyOpen] = useState(!hasOptions || draft.text !== "");
  const focusOnOpen = useRef(false);
  const busy = answer.isPending;
  const ago = shortAgo(timeOf(item.updated_at || item.created_at), props.now);

  const send = async (text: string, answered?: string): Promise<AnswerSent> => {
    if (!text.trim() || busy) return "failed";
    try {
      await answer.mutateAsync({
        botId: item.bot_id,
        taskId: item.task_id,
        text,
        question: answered,
      });
      toastManager.add({ type: "success", title: `Sent to ${item.bot_name}` });
      return "sent";
    } catch (error) {
      toastManager.add({ type: "error", title: "Answer not sent", description: errorText(error) });
      return questionOver(error) ? "refused" : "failed";
    }
  };

  const submitReply = async (event: FormEvent) => {
    event.preventDefault();
    const sent = await send(draft.text, questionOfDraft(draft, question));
    writeReply(item, draftAfter(draft, sent));
  };

  const open = () => {
    props.onOpened?.();
    void navigate({
      to: "/bots/$botId",
      params: { botId: item.bot_id },
      search: { task: item.task_id },
    });
  };

  return (
    <div
      className="flex w-full items-start gap-3 rounded-lg px-2 py-2"
      data-testid={`home-bot-question-${item.task_id}`}
    >
      <span className="mt-0.5">
        <BotMonogram name={item.bot_name} size="md" />
      </span>
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <span className="shrink-0 font-medium text-foreground">{item.bot_name}</span>
          <span aria-hidden>·</span>
          <span className="min-w-0 truncate">{item.title}</span>
          {ago ? <span className="ml-auto shrink-0 tabular-nums">{ago}</span> : null}
        </div>
        {item.summary ? (
          <p className="mt-0.5 text-sm leading-snug whitespace-pre-line text-foreground [overflow-wrap:anywhere]">
            {item.summary}
          </p>
        ) : null}
        {item.options && hasOptions ? (
          <div className="mt-2">
            <ChoiceOptions
              options={item.options}
              selected={pressed}
              busy={busy}
              testId="home-bot-choice"
              onChoose={(option) => {
                const text = choiceAnswer(option);
                setPicked(text);
                void send(text).then((sent) => {
                  if (sent === "sent") writeReply(item, NO_DRAFT);
                  else setPicked(null);
                });
              }}
            />
          </div>
        ) : null}
        {item.closed ? (
          <p className="mt-1 text-xs text-muted-foreground" data-testid="home-bot-closed">
            This question is closed. Your words are still here.
          </p>
        ) : null}
        {replyOpen ? (
          <form
            onSubmit={(event) => void submitReply(event)}
            className="mt-2 flex items-center gap-2"
          >
            <div className="flex h-8 min-w-0 flex-1 items-center rounded-lg border border-border bg-background focus-within:border-foreground/25">
              <input
                ref={(node) => {
                  if (node && focusOnOpen.current) {
                    focusOnOpen.current = false;
                    node.focus();
                  }
                }}
                value={draft.text}
                onChange={(event) =>
                  writeReply(item, writeDraft(draft, event.target.value, question))
                }
                placeholder={`Reply to ${item.bot_name}`}
                aria-label={`Reply to ${item.bot_name}`}
                disabled={busy || pressed !== null}
                data-testid="home-bot-reply"
                className="h-full min-w-0 flex-1 bg-transparent px-2.5 text-[13px] text-foreground outline-none placeholder:text-muted-foreground/70 disabled:opacity-60"
              />
              <button
                type="submit"
                aria-label="Send reply"
                disabled={busy || !draft.text.trim()}
                className="mr-1 grid size-6 shrink-0 cursor-pointer place-items-center rounded-md bg-primary text-primary-foreground transition-colors hover:bg-primary/90 disabled:cursor-default disabled:bg-foreground/15 disabled:text-background"
              >
                <ArrowUpIcon className="size-3.5" />
              </button>
            </div>
            <TextAction onClick={open} data-testid="home-bot-open">
              Open
            </TextAction>
          </form>
        ) : (
          <div className="mt-2 flex items-center gap-3">
            <TextAction
              onClick={() => {
                focusOnOpen.current = true;
                setReplyOpen(true);
              }}
              disabled={busy || pressed !== null}
              data-testid="home-bot-reply-toggle"
            >
              Reply
            </TextAction>
            <TextAction onClick={open} data-testid="home-bot-open">
              Open
            </TextAction>
          </div>
        )}
      </div>
    </div>
  );
}

// ── In progress ─────────────────────────────────────────────────────────────

export interface ActiveBotTask {
  readonly bot: BotProfile;
  readonly task: BotTask;
}

/** Running and queued tasks across every bot, newest first. */
export function activeBotTasks(
  bots: readonly BotProfile[],
  tasksByBot: Readonly<Record<string, readonly BotTask[]>> | undefined,
): readonly ActiveBotTask[] {
  if (!tasksByBot) return [];
  return bots
    .flatMap((bot) =>
      (tasksByBot[bot.id] ?? [])
        .filter((task) => task.status === "running" || task.status === "queued")
        .map((task) => ({ bot, task })),
    )
    .toSorted((a, b) => timeOf(b.task.updated_at) - timeOf(a.task.updated_at));
}

const NO_BOTS: readonly BotProfile[] = [];

export function useActiveBotTasks(enabled: boolean): readonly ActiveBotTask[] {
  const { data, isError } = useFluidBots({ enabled });
  const live = enabled && !isError && data ? data : NO_BOTS;
  const tasks = useAllBotTasksMap(live);
  return useMemo(() => activeBotTasks(live, tasks.data), [live, tasks.data]);
}

const CARD_CLASS =
  "flex min-w-0 cursor-pointer flex-col gap-1.5 rounded-2xl border border-border/70 bg-card/40 p-3.5 text-left transition-colors hover:bg-accent/40";

export function BotInProgressCards(props: {
  readonly tasks: readonly ActiveBotTask[];
  readonly now: number;
}) {
  const navigate = useNavigate();
  const computers = useConnectedComputers();
  if (props.tasks.length === 0) return null;
  return (
    <div
      className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
      data-testid="home-bot-in-progress"
    >
      {props.tasks.map(({ bot, task }) => {
        const ago = shortAgo(timeOf(task.updated_at), props.now);
        return (
          <button
            key={`${bot.id}:${task.id}`}
            type="button"
            onClick={() => void navigate({ to: "/bots/$botId", params: { botId: bot.id } })}
            className={CARD_CLASS}
            data-testid={`home-bot-task-${task.id}`}
          >
            <span className="flex min-h-4 items-center gap-1.5 text-[11px] text-muted-foreground">
              <BotMonogram name={bot.name} bot={bot} />
              <span className="truncate font-medium text-foreground/80">{bot.name}</span>
              {ago ? <span className="ml-auto shrink-0 tabular-nums">{ago}</span> : null}
            </span>
            <span className="truncate text-sm font-medium text-foreground">{task.title}</span>
            <span className="truncate text-xs text-muted-foreground">
              {TASK_STATUS_LABEL[task.status]} · {handLabel(task.target_hand, computers)}
            </span>
          </button>
        );
      })}
    </div>
  );
}
