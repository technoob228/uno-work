/**
 * One task in the Tasks mini-app. What was done comes first, in one sentence,
 * then the result itself (a picture, a video, a page or a file that opens right
 * here), then what a person can do about it, always in sight at the bottom.
 * The person's own words, earlier attempts and the steps stay folded in Details.
 *
 * @module components/uno2/TaskPage
 */
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FileIcon,
  GlobeIcon,
  MessageSquareIcon,
  RotateCwIcon,
  SquareIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { saveBotArtifactFile, useBotArtifactImageSrc } from "../../uno2/botArtifactImage";
import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import { NO_QUESTION } from "../../uno2/questionNumber";
import {
  acceptLine,
  canAccept,
  fileLabel,
  groupLabel,
  hasProof,
  linkLabel,
  outcomeLabel,
  outcomeTone,
  resultLead,
  type TaskAppGroup,
  type TaskOutcome,
  taskOutcome,
  taskTitle,
  textStart,
  tryingAgain,
} from "../../uno2/taskApp.logic";
import type { BotTask } from "../../uno2/types";
import { useConnectedComputers } from "../../uno2/useUno2Computers";
import { toastManager } from "../ui/toast";
import { BotInlineArtifactImage } from "./BotArtifactImage";
import { choiceAnswer } from "./BotCards";
import { BotMessageContent } from "./BotMessageContent";
import { TaskTraceTimeline } from "./BotTaskTrace";
import { BotProjectsContext } from "./botProjectsContext";
import { FeedbackBox } from "./FeedbackBox";
import { canReadHere, type TaskResultItem, TaskResultView } from "./TaskResultView";
import { BotMonogram, PrimaryButton, QuietButton, StatusDot, TextAction } from "./uno2Layout";
import { openExternal } from "./usePanelOpener";
import { useTaskPageActions } from "./useTaskApp";

const PROOF_REQUEST =
  "Show me the result: a screenshot, a link, or two sentences on what changed and how you checked it.";

/** Next to something the bot made the words are a note; else they are the result, shown whole. */
const NOTE_CHARS = 280;
/** More links than this are folded: they are what the answer rests on, not the answer. */
const LINKS_SHOWN = 3;

function Quiet(props: { readonly children: ReactNode }) {
  return <p className="text-[0.8125rem] text-muted-foreground">{props.children}</p>;
}

function Words(props: { readonly text: string; readonly chars: number }) {
  const [all, setAll] = useState(false);
  const start = textStart(props.text, props.chars);
  return (
    <div>
      <BotMessageContent
        text={all ? props.text : (start ?? props.text)}
        className="text-sm leading-6 break-words"
      />
      {start ? (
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
  waiting: "The bot can't go on without you.",
};

/** One thing to open: a page or a file. */
function ProofRow(props: {
  readonly icon: ReactNode;
  readonly label: string;
  /** Where it is, when the label is its name. */
  readonly note?: string | undefined;
  readonly action: string;
  readonly testId: string;
  readonly onClick: () => void;
}) {
  return (
    <button
      type="button"
      data-testid={props.testId}
      title={props.note ?? props.label}
      onClick={props.onClick}
      // ui-primitives-ok: a whole-row link card, not a button with its own look
      className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg bg-muted/50 px-3 py-2.5 text-left transition-colors hover:bg-muted [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    >
      {props.icon}
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[0.8125rem] font-medium text-foreground">
          {props.label}
        </span>
        {props.note ? (
          <span className="block truncate text-xs text-muted-foreground">{props.note}</span>
        ) : null}
      </span>
      <span className="shrink-0 text-xs font-medium text-foreground">{props.action}</span>
    </button>
  );
}

function download(url: string) {
  saveBotArtifactFile(url, fileLabel(url)).catch(() =>
    toastManager.add({ type: "error", title: "Couldn't get this file. Try again." }),
  );
}

function ResultVideo(props: { readonly url: string }) {
  const { src, error } = useBotArtifactImageSrc(props.url);
  if (error) return <Quiet>The video didn't load: {fileLabel(props.url)}</Quiet>;
  return (
    <video
      src={src ?? undefined}
      controls
      playsInline
      preload="metadata"
      aria-label={`Video: ${fileLabel(props.url)}`}
      data-testid="task-proof-video"
      className="aspect-video w-full rounded-xl border border-border bg-muted"
    />
  );
}

/** Before there is a result: what it is doing, and why it is going again. */
function WorkingNote(props: { readonly group: TaskAppGroup }) {
  const { group } = props;
  const again = tryingAgain(group);
  return (
    <>
      {again?.fell ? (
        <p className="text-sm leading-6 text-foreground" data-testid="task-trying-again">
          The last try didn't finish, so it's trying again.{" "}
          <span className="text-muted-foreground">{again.reason}</span>
        </p>
      ) : null}
      {group.outcome.text ? <Words text={group.outcome.text} chars={NOTE_CHARS} /> : null}
      <Quiet>No result yet. It will show up here, nothing for you to do.</Quiet>
    </>
  );
}

/** Below the words: pages the bot made, or the sources of its answer. */
function ResultLinks(props: {
  readonly outcome: TaskOutcome;
  readonly onOpenItem: (item: TaskResultItem) => void;
}) {
  const { links, names, state } = props.outcome;
  const [open, setOpen] = useState(false);
  // Pages the person is asked to accept stay in sight, however many.
  const folds = links.length > LINKS_SHOWN && state !== "ready";
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <>
      {folds ? (
        <div>
          <TextAction
            aria-expanded={open}
            onClick={() => setOpen((value) => !value)}
            data-testid="task-sources-toggle"
          >
            <Chevron />
            Sources · {links.length}
          </TextAction>
        </div>
      ) : null}
      {(folds && !open ? [] : links).map((url) => {
        const name = names[url];
        return (
          <ProofRow
            key={url}
            icon={<GlobeIcon />}
            label={name ?? linkLabel(url)}
            note={name ? linkLabel(url) : undefined}
            action="Open"
            testId="task-proof-link"
            onClick={() =>
              props.onOpenItem({ kind: "page", url, name: name ?? linkLabel(url), fileName: "" })
            }
          />
        );
      })}
    </>
  );
}

function OutcomeBlock(props: {
  readonly group: TaskAppGroup;
  readonly onOpenItem: (item: TaskResultItem) => void;
}) {
  const { group } = props;
  const { outcome, task } = group;
  const made = hasProof({ ...outcome, links: [] });
  const { lead, rest } = resultLead(outcome.text ?? "");
  const fallback = outcome.text ? undefined : NO_TEXT[outcome.state];
  return (
    <section
      aria-label="Result"
      data-testid="task-outcome"
      className="flex flex-col gap-3 rounded-xl border border-border bg-card px-4 py-3.5"
    >
      {task.feedback ? (
        <p className="text-[0.8125rem] break-words text-muted-foreground" data-testid="task-note">
          Your note: “{task.feedback}”
        </p>
      ) : null}
      {outcome.state === "working" ? (
        <WorkingNote group={group} />
      ) : (
        <>
          {lead ? (
            <div data-testid="task-lead">
              <BotMessageContent
                text={lead}
                className="text-[0.9375rem] leading-6 font-medium break-words"
              />
            </div>
          ) : null}
          {fallback ? <Quiet>{fallback}</Quiet> : null}
        </>
      )}
      {outcome.images.map((src) => (
        <div key={src} data-testid="task-proof-image" className="-my-2">
          <BotInlineArtifactImage src={src} alt="Result of the task" />
        </div>
      ))}
      {outcome.videos.map((url) => (
        <ResultVideo key={url} url={url} />
      ))}
      {outcome.files.map((url) => {
        const fileName = fileLabel(url);
        const name = outcome.names[url];
        const here = canReadHere(fileName);
        return (
          <ProofRow
            key={url}
            icon={<FileIcon />}
            label={name ?? fileName}
            note={name ? fileName : undefined}
            action={here ? "Open" : "Download"}
            testId="task-proof-file"
            onClick={() =>
              here
                ? props.onOpenItem({ kind: "file", url, name: name ?? fileName, fileName })
                : download(url)
            }
          />
        );
      })}
      {outcome.state !== "working" && rest ? (
        <Words text={rest} chars={made ? NOTE_CHARS : Number.POSITIVE_INFINITY} />
      ) : null}
      <ResultLinks outcome={outcome} onOpenItem={props.onOpenItem} />
      {outcome.state === "failed" ? (
        <Quiet>There is no result to accept. Try again, or say what to do differently.</Quiet>
      ) : null}
    </section>
  );
}

function DetailsPart(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div>
      <h4 className="mb-1 text-xs font-medium text-muted-foreground">{props.title}</h4>
      {props.children}
    </div>
  );
}

function Details(props: { readonly group: TaskAppGroup }) {
  const { task, bot, attempts, parts, outcome } = props.group;
  const [open, setOpen] = useState(false);
  const computers = useConnectedComputers();
  const asked = task.wish?.trim() || task.goal?.trim() || "";
  const raw = outcome.state === "failed" ? [task.error, task.summary] : [];
  const said = raw
    .map((text) => text?.trim() ?? "")
    .filter((text) => text && text !== outcome.text);
  const log = [...new Set(said)].join("\n");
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
            <DetailsPart title="What you asked">
              <p className="text-[0.8125rem] whitespace-pre-wrap break-words text-foreground">
                {asked}
              </p>
            </DetailsPart>
          ) : null}
          {attempts.length > 0 ? (
            <DetailsPart title="Earlier attempts">
              <ul className="flex flex-col gap-1.5" data-testid="task-attempts">
                {attempts.map((earlier) => {
                  const before = taskOutcome(earlier);
                  return (
                    <li key={earlier.id} className="text-[0.8125rem] break-words text-foreground">
                      <span className="text-muted-foreground">
                        {outcomeLabel(before, true)} · {formatRelativeTime(earlier.updated_at)}
                      </span>
                      {before.text ? (
                        <span className="line-clamp-3 whitespace-pre-line">{before.text}</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            </DetailsPart>
          ) : null}
          {log ? (
            <DetailsPart title="What it reported">
              <p className="font-mono text-xs whitespace-pre-wrap break-words text-muted-foreground">
                {log}
              </p>
            </DetailsPart>
          ) : null}
          {parts.length === 0 ? (
            <DetailsPart title="Steps it took">
              <TaskTraceTimeline
                botId={bot.id}
                taskId={task.id}
                active={task.status === "running" || task.status === "queued"}
                computers={computers}
              />
            </DetailsPart>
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
              className="flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60"
            >
              <span className="mt-1.5">
                <StatusDot tone={outcomeTone(outcome)} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.8125rem] text-foreground">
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
  answered: "What should change?",
  no_proof: "What should change?",
  failed: "What should it do differently?",
  stopped: "Start again, and say what to change…",
} as const;

type LaterMark = "parked" | "old" | null;

/** What can be done with the task, the same whether the result is open or not. */
function TaskDecision(props: {
  readonly group: TaskAppGroup;
  readonly later: LaterMark;
  readonly onBack: () => void;
  readonly onPark: (parked: boolean) => Promise<boolean>;
  /** The task went for another round: its new page starts closed. */
  readonly onSent: () => void;
}) {
  const { group, later } = props;
  const { task, outcome } = group;
  const { state } = outcome;
  const actions = useTaskPageActions(group);
  const [fixing, setFixing] = useState(false);
  // The task may finish while an answer is being written: the box stays with the words.
  const [typing, setTyping] = useState(false);
  const closed = Boolean(task.closed_at);
  const single = group.parts.length === 0;
  const acceptable = canAccept(group);
  const options = state === "waiting" ? (task.waiting_options ?? []) : [];
  const back = async (done: Promise<boolean>) => {
    if (await done) props.onBack();
  };

  return (
    <div
      className="flex shrink-0 flex-col gap-2.5 border-t border-border/70 px-4 py-3"
      data-testid="task-decision"
    >
      {options.length > 0 ? (
        <div className="flex flex-col gap-1.5" data-testid="task-options">
          {options.map((option) => (
            <QuietButton
              key={option.label}
              disabled={actions.busy}
              title={option.description}
              onClick={() => void actions.tell(choiceAnswer(option))}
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
      {acceptable ? (
        <p className="text-xs text-muted-foreground" data-testid="task-accept-line">
          {acceptLine(outcome)}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2 empty:hidden" data-testid="task-actions">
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
            aria-expanded={fixing}
            onClick={() => setFixing((value) => !value)}
            data-testid="task-fix"
          >
            Ask to fix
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
        later !== "old" &&
        (state === "ready" || state === "failed" || state === "waiting") ? (
          <QuietButton
            disabled={actions.busy}
            onClick={() => void back(props.onPark(later === null))}
            data-testid="task-later"
          >
            <ClockIcon />
            {later === "parked" ? "Back to Now" : "Later"}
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
      {single && (!acceptable || fixing || typing) ? (
        <FeedbackBox
          placeholder={FEEDBACK_PLACEHOLDER[state]}
          busy={actions.busy}
          autoFocus={fixing}
          question={task.status === "waiting_user" ? task.question_id : NO_QUESTION}
          onTyping={setTyping}
          onSend={async (text, question) => {
            const sent = await actions.tell(text, question);
            if (sent === "sent") {
              setFixing(false);
              props.onSent();
            }
            return sent;
          }}
        />
      ) : null}
    </div>
  );
}

export function TaskPage(props: {
  readonly group: TaskAppGroup;
  readonly backLabel: string;
  /** `parked`: put aside by the person; `old`: in Later because nobody looked for days. */
  readonly later: LaterMark;
  readonly onBack: () => void;
  readonly onOpenPart: (taskId: string) => void;
  readonly onOpenChat: (botId: string) => void;
  /** Puts the task aside, or takes it back into Now. */
  readonly onPark: (parked: boolean) => Promise<boolean>;
}) {
  const { group } = props;
  const { task, bot, outcome, title } = group;
  const [viewing, setViewing] = useState<TaskResultItem | null>(null);
  // A file the result names opens from here, as it does in the chat: the task's own project first.
  const projects = useMemo(
    () => [...new Set([task.project ?? "", ...bot.projects])].filter(Boolean),
    [task.project, bot.projects],
  );

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="task-page">
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-border/70 px-4 py-2.5">
        {viewing ? (
          <>
            <TextAction
              onClick={() => setViewing(null)}
              data-testid="task-result-back"
              className="min-w-0 shrink"
            >
              <ArrowLeftIcon className="shrink-0" />
              <span className="truncate">{title}</span>
            </TextAction>
            {viewing.kind === "page" ? (
              <TextAction onClick={() => openExternal(viewing.url)}>
                <ExternalLinkIcon />
                New tab
              </TextAction>
            ) : (
              <TextAction onClick={() => download(viewing.url)}>
                <DownloadIcon />
                Download
              </TextAction>
            )}
          </>
        ) : (
          <>
            <TextAction onClick={props.onBack} data-testid="task-back">
              <ArrowLeftIcon />
              {props.backLabel}
            </TextAction>
            <TextAction onClick={() => props.onOpenChat(bot.id)} data-testid="task-open-chat">
              <MessageSquareIcon />
              {bot.name}'s chat
            </TextAction>
          </>
        )}
      </div>

      {viewing ? (
        <TaskResultView item={viewing} />
      ) : (
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-4">
          <div className="mx-auto flex max-w-2xl flex-col gap-4">
            <header className="flex items-start gap-2.5">
              <BotMonogram name={bot.name} bot={bot} />
              <div className="min-w-0 flex-1">
                <h3 className="text-base leading-snug font-semibold break-words text-foreground">
                  {title}
                </h3>
                <p className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                  <StatusDot tone={outcomeTone(outcome)} />
                  <span data-testid="task-status">
                    {groupLabel(group, Boolean(task.closed_at))}
                  </span>
                  <span>· {formatRelativeTime(task.updated_at)}</span>
                  {group.attempts.length > 0 ? (
                    <span>· {group.attempts.length + 1} attempts</span>
                  ) : null}
                </p>
              </div>
            </header>

            <BotProjectsContext.Provider value={projects}>
              <OutcomeBlock group={group} onOpenItem={setViewing} />

              {group.parts.length > 0 ? (
                <PartsList parts={group.parts} onOpenPart={props.onOpenPart} />
              ) : null}

              <Details group={group} />
            </BotProjectsContext.Provider>
          </div>
        </div>
      )}

      <TaskDecision
        group={group}
        later={props.later}
        onBack={props.onBack}
        onPark={props.onPark}
        onSent={() => setViewing(null)}
      />
    </div>
  );
}
