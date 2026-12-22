/**
 * One task in the Tasks mini-app. The outcome and its proof come first (the
 * picture, the link, the answer in words, or why it didn't finish); then what
 * a person can do about it; the steps it ran stay folded in Details.
 *
 * @module components/uno2/TaskPage
 */
import {
  ArrowLeftIcon,
  ArrowUpIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  FileIcon,
  GlobeIcon,
  MessageSquareIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react";
import { type ReactNode, useState } from "react";

import { cn } from "../../lib/utils";
import { saveBotArtifactFile } from "../../uno2/botArtifactImage";
import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import {
  acceptLine,
  canAccept,
  fileLabel,
  linkLabel,
  outcomeLabel,
  outcomeTone,
  resultLead,
  type TaskAppGroup,
  taskOutcome,
  taskTitle,
} from "../../uno2/taskApp.logic";
import type { BotTask } from "../../uno2/types";
import { useConnectedComputers } from "../../uno2/useUno2Computers";
import { Textarea } from "../ui/textarea";
import { BotInlineArtifactImage } from "./BotArtifactImage";
import { BotMessageContent } from "./BotMessageContent";
import { TaskTraceTimeline } from "./BotTaskTrace";
import { BotMonogram, PrimaryButton, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { toastManager } from "../ui/toast";
import { usePanelOpener } from "./usePanelOpener";
import { useTaskPageActions } from "./useTaskApp";

const PROOF_REQUEST =
  "Show me the result: a screenshot, a link, or two sentences on what changed and how you checked it.";

const LONG_TITLE = 140;

function Quiet(props: { readonly children: ReactNode }) {
  return <p className="text-[0.8125rem] text-muted-foreground">{props.children}</p>;
}

function ResultText(props: { readonly text: string }) {
  const [all, setAll] = useState(false);
  const { lead, more } = resultLead(props.text);
  return (
    <div>
      <BotMessageContent
        text={all ? props.text : lead}
        className="text-sm leading-6 break-words"
      />
      {more ? (
        <TextAction onClick={() => setAll((value) => !value)} className="mt-1">
          {all ? "Less" : "Read all"}
        </TextAction>
      ) : null}
    </div>
  );
}

const NO_TEXT: Readonly<Partial<Record<TaskAppGroup["outcome"]["state"], string>>> = {
  no_proof: "The bot says it's finished, but there is no result to look at.",
  failed: "It stopped without a result and didn't say why.",
  stopped: "You stopped this task, so there is no result.",
  working: "The result will show up here.",
  waiting: "The bot can't go on without you.",
};

/** One thing to open: a page or a file. */
function ProofRow(props: {
  readonly icon: ReactNode;
  readonly label: string;
  readonly action: string;
  readonly testId: string;
  readonly title?: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      title={props.title}
      onClick={props.onClick}
      // ui-primitives-ok: a whole-row link card, not a button with its own look
      className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg bg-muted/50 px-3 py-2.5 text-left transition-colors hover:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    >
      {props.icon}
      <span className="min-w-0 flex-1 truncate text-[0.8125rem] font-medium text-foreground">
        {props.label}
      </span>
      <span className="shrink-0 text-xs text-muted-foreground">{props.action}</span>
    </button>
  );
}

function OutcomeBlock(props: { readonly group: TaskAppGroup }) {
  const { outcome } = props.group;
  const openInPanel = usePanelOpener();
  const closeTasks = useBotReviewPanelStore((state) => state.closeReview);
  const fallback = outcome.text ? undefined : NO_TEXT[outcome.state];
  return (
    <section
      aria-label="Result"
      data-testid="task-outcome"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      {outcome.state === "failed" && outcome.text ? <Quiet>No result. Why:</Quiet> : null}
      {outcome.text ? <ResultText text={outcome.text} /> : null}
      {fallback ? <Quiet>{fallback}</Quiet> : null}
      {outcome.images.map((src) => (
        <div key={src} data-testid="task-proof-image" className="-my-2">
          <BotInlineArtifactImage src={src} alt="Result of the task" />
        </div>
      ))}
      {outcome.links.map((url) => (
        <ProofRow
          key={url}
          icon={<GlobeIcon />}
          label={linkLabel(url)}
          action="Open"
          testId="task-proof-link"
          title={url}
          onClick={() => {
            openInPanel({ url, name: props.group.title.slice(0, 60) });
            // The page opens in this same panel: let it be seen.
            closeTasks();
          }}
        />
      ))}
      {outcome.files.map((url) => (
        <ProofRow
          key={url}
          icon={<FileIcon />}
          label={fileLabel(url)}
          action="Download"
          testId="task-proof-file"
          onClick={() => {
            saveBotArtifactFile(url, fileLabel(url)).catch(() =>
              toastManager.add({ type: "error", title: "Couldn't get this file. Try again." }),
            );
          }}
        />
      ))}
    </section>
  );
}

export function FeedbackBox(props: {
  readonly placeholder: string;
  readonly busy: boolean;
  readonly autoFocus?: boolean;
  readonly onSend: (text: string) => Promise<boolean>;
}) {
  const [text, setText] = useState("");
  const submit = async () => {
    const value = text.trim();
    if (!value || props.busy) return;
    if (await props.onSend(value)) setText("");
  };
  return (
    <form
      className="flex items-end gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        size="sm"
        autoFocus={props.autoFocus}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            void submit();
          }
        }}
        placeholder={props.placeholder}
        aria-label={props.placeholder}
        data-testid="task-feedback"
      />
      <QuietButton
        type="submit"
        aria-label="Send"
        disabled={props.busy || !text.trim()}
        data-testid="task-feedback-send"
        className="px-2"
      >
        <ArrowUpIcon />
      </QuietButton>
    </form>
  );
}

function Details(props: { readonly group: TaskAppGroup }) {
  const { task, bot, attempts, parts } = props.group;
  const [open, setOpen] = useState(false);
  const computers = useConnectedComputers();
  const asked = task.wish?.trim() || task.goal?.trim() || "";
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <section className="border-t border-border/60 pt-3">
      <TextAction
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid="task-details-toggle"
      >
        <Chevron />
        Details
      </TextAction>
      {open ? (
        <div className="mt-3 flex flex-col gap-4" data-testid="task-details">
          {asked ? (
            <div>
              <h4 className="mb-1 text-xs font-medium text-muted-foreground">What you asked</h4>
              <p className="text-[0.8125rem] whitespace-pre-wrap break-words text-foreground">
                {asked}
              </p>
            </div>
          ) : null}
          {attempts.length > 0 ? (
            <div data-testid="task-attempts">
              <h4 className="mb-1 text-xs font-medium text-muted-foreground">Earlier attempts</h4>
              <ul className="flex flex-col gap-1.5">
                {attempts.map((earlier) => {
                  const outcome = taskOutcome(earlier);
                  return (
                    <li key={earlier.id} className="text-[0.8125rem] break-words text-foreground">
                      <span className="text-muted-foreground">
                        {outcomeLabel(outcome, true)} · {formatRelativeTime(earlier.updated_at)}
                      </span>
                      {outcome.text ? <span className="block">{outcome.text}</span> : null}
                    </li>
                  );
                })}
              </ul>
            </div>
          ) : null}
          {parts.length === 0 ? (
            <div>
              <h4 className="mb-2 text-xs font-medium text-muted-foreground">Steps it took</h4>
              <TaskTraceTimeline
                botId={bot.id}
                taskId={task.id}
                active={task.status === "running" || task.status === "queued"}
                computers={computers}
              />
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}

function PartsList(props: {
  readonly parts: readonly BotTask[];
  readonly onOpenPart: (taskId: string) => void;
}) {
  return (
    <ul className="flex flex-col" data-testid="task-parts">
      {props.parts.map((part) => {
        const outcome = taskOutcome(part);
        return (
          <li key={part.id}>
            <button
              type="button"
              onClick={() => props.onOpenPart(part.id)}
              // ui-primitives-ok: a list row
              className="flex w-full cursor-pointer items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60"
            >
              <span className="mt-1.5">
                <StatusDot tone={outcomeTone(outcome)} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 text-[0.8125rem] text-foreground">
                  {taskTitle(part)}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {outcomeLabel(outcome, Boolean(part.closed_at))}
                </span>
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

const FEEDBACK_PLACEHOLDER = {
  waiting: "Your answer…",
  working: "Add or correct something…",
  ready: "What should change?",
  no_proof: "What should change?",
  failed: "What should it do differently?",
  stopped: "Start again, and say what to change…",
} as const;

export function TaskPage(props: {
  readonly group: TaskAppGroup;
  readonly backLabel: string;
  /** `parked`: put aside by the person; `old`: in Later because nobody looked for days. */
  readonly later: "parked" | "old" | null;
  readonly onBack: () => void;
  readonly onOpenPart: (taskId: string) => void;
  readonly onOpenChat: (botId: string) => void;
  /** Puts the task aside, or takes it back into Now. */
  readonly onPark: (parked: boolean) => Promise<boolean>;
}) {
  const { group } = props;
  const { task, bot, outcome, title } = group;
  const actions = useTaskPageActions(group);
  const [fullTitle, setFullTitle] = useState(false);
  const [notRight, setNotRight] = useState(false);
  const closed = Boolean(task.closed_at);
  const { state } = outcome;
  const single = group.parts.length === 0;
  const acceptable = canAccept(group);
  const options = state === "waiting" ? (task.waiting_options ?? []) : [];
  const back = async (done: Promise<boolean>) => {
    if (await done) props.onBack();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="task-page">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 px-4 py-2.5">
        <TextAction onClick={props.onBack} data-testid="task-back">
          <ArrowLeftIcon />
          {props.backLabel}
        </TextAction>
        <TextAction onClick={() => props.onOpenChat(bot.id)} data-testid="task-open-chat">
          <MessageSquareIcon />
          {bot.name}'s chat
        </TextAction>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-4">
        <div className="mx-auto flex max-w-2xl flex-col gap-4">
          <header>
            <p className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <StatusDot tone={outcomeTone(outcome)} />
              <span data-testid="task-status">{outcomeLabel(outcome, closed)}</span>
              <span>· {formatRelativeTime(task.updated_at)}</span>
              {group.attempts.length > 0 ? (
                <span>· {group.attempts.length + 1} attempts</span>
              ) : null}
            </p>
            <div className="mt-1.5 flex items-start gap-2">
              <BotMonogram name={bot.name} bot={bot} />
              <div className="min-w-0 flex-1">
                <h3
                  className={cn(
                    "text-[0.9375rem] leading-snug font-semibold break-words text-foreground",
                    !fullTitle && "line-clamp-3",
                  )}
                >
                  {title}
                </h3>
                {title.length > LONG_TITLE ? (
                  <TextAction onClick={() => setFullTitle((value) => !value)} className="mt-1">
                    {fullTitle ? "Less" : "Show all"}
                  </TextAction>
                ) : null}
              </div>
            </div>
          </header>

          <OutcomeBlock group={group} />

          {options.length > 0 ? (
            <div className="flex flex-col gap-1.5" data-testid="task-options">
              {options.map((option) => (
                <QuietButton
                  key={option.label}
                  disabled={actions.busy}
                  title={option.description}
                  onClick={() => void actions.tell(option.label)}
                  className="h-auto min-h-8 justify-start py-1.5 text-left whitespace-normal"
                >
                  {option.label}
                  {option.recommended ? (
                    <span className="text-xs font-normal text-muted-foreground">Recommended</span>
                  ) : null}
                </QuietButton>
              ))}
            </div>
          ) : null}

          {group.parts.length > 0 ? (
            <PartsList parts={group.parts} onOpenPart={props.onOpenPart} />
          ) : null}

          <div className="flex flex-col gap-2.5">
            {acceptable ? (
              <p className="text-[0.8125rem] text-muted-foreground" data-testid="task-accept-line">
                {acceptLine(outcome)}
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2" data-testid="task-actions">
              {acceptable ? (
                <PrimaryButton
                  disabled={actions.busy}
                  onClick={() => void back(actions.close())}
                  data-testid="task-accept"
                >
                  <CheckIcon />
                  Accept
                </PrimaryButton>
              ) : null}
              {acceptable && single ? (
                <QuietButton
                  aria-expanded={notRight}
                  onClick={() => setNotRight((value) => !value)}
                  data-testid="task-not-right"
                >
                  Not right
                </QuietButton>
              ) : null}
              {single && !closed && (state === "failed" || state === "no_proof") ? (
                <PrimaryButton
                  disabled={actions.busy}
                  onClick={() => void actions.retry()}
                  data-testid="task-retry"
                >
                  <RotateCwIcon />
                  Try again
                </PrimaryButton>
              ) : null}
              {single && state === "no_proof" ? (
                <QuietButton
                  disabled={actions.busy}
                  onClick={() => void actions.tell(PROOF_REQUEST)}
                  data-testid="task-ask-proof"
                >
                  Ask for the result
                </QuietButton>
              ) : null}
              {state === "working" ? (
                <QuietButton
                  disabled={actions.busy}
                  onClick={() => void back(actions.stop())}
                  data-testid="task-stop"
                >
                  <SquareIcon />
                  Stop
                </QuietButton>
              ) : null}
              {!closed &&
              props.later !== "old" &&
              (state === "ready" || state === "failed" || state === "waiting") ? (
                <QuietButton
                  disabled={actions.busy}
                  onClick={() => void back(props.onPark(props.later === null))}
                  data-testid="task-later"
                >
                  <ClockIcon />
                  {props.later === "parked" ? "Back to Now" : "Later"}
                </QuietButton>
              ) : null}
              {!closed && (state === "failed" || state === "waiting" || state === "no_proof") ? (
                <TextAction
                  disabled={actions.busy}
                  onClick={() => void back(actions.close())}
                  data-testid="task-drop"
                  className="px-1.5 text-[0.8125rem]"
                >
                  Not needed
                </TextAction>
              ) : null}
            </div>
          </div>

          {single && (!acceptable || notRight) ? (
            <FeedbackBox
              placeholder={FEEDBACK_PLACEHOLDER[state]}
              busy={actions.busy}
              autoFocus={notRight}
              onSend={async (text) => {
                const sent = await actions.tell(text);
                if (sent) setNotRight(false);
                return sent;
              }}
            />
          ) : null}

          <Details group={group} />
        </div>
      </div>
    </div>
  );
}
