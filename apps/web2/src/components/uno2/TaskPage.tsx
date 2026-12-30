/**
 * One task: what came out of it in one phrase, the things it made (each opens
 * with one press in a tab of its own), and what it needs from the person, if
 * anything. The box at the bottom talks to the bot about this task. Who worked,
 * where and how much it took are folded in Details; the rare things to do with
 * the task are behind the dots.
 *
 * @module components/uno2/TaskPage
 */
import {
  ArrowLeftIcon,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  EyeIcon,
  MessageSquareIcon,
  RotateCwIcon,
  SquareIcon,
  XIcon,
} from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";

import { sendToBrain } from "../../appCommands/brainBridge";
import { useBotArtifactImageSrc } from "../../uno2/botArtifactImage";
import { formatRelativeTime } from "../../uno2/botSchedules.logic";
import { NO_QUESTION } from "../../uno2/questionNumber";
import {
  canAccept,
  groupLabel,
  linkLabel,
  singleGroup,
  type TaskAppGroup,
  textStart,
} from "../../uno2/taskApp.logic";
import {
  artifactsOf,
  cardWords,
  makerOf,
  needRows,
  type NeedRow,
  rowLine,
  rowMakers,
  rowModel,
  rowsInSight,
  workMark,
} from "../../uno2/taskBoard.logic";
import {
  directionOf,
  handedOver,
  headlineOf,
  knowsTaskOnScreen,
  type TaskArtifact,
} from "../../uno2/taskWork.logic";
import type { BotTask } from "../../uno2/types";
import { useBotTasks } from "../../uno2/useUno2Data";
import { Menu, MenuItem, MenuPopup, MenuSeparator } from "../ui/menu";
import { BotInlineArtifactImage } from "./BotArtifactImage";
import { BotMessageContent } from "./BotMessageContent";
import { BotProjectsContext } from "./botProjectsContext";
import { OriginCard } from "./talks/TaskOrigin";
import { ArtifactList } from "./tasks/ArtifactList";
import { useFullTask } from "./tasks/fullTask";
import { ModelMark, WorkDot } from "./tasks/ModelMark";
import { MoreRows, useFirstRows } from "./tasks/MoreRows";
import { NeedList } from "./tasks/NeedList";
import { PanelComposer } from "./tasks/PanelComposer";
import { TaskDetails } from "./tasks/TaskDetails";
import { draftKey } from "./tasks/tasksTabStore";
import { useOpenArtifact } from "./tasks/useOpenArtifact";
import { cardContext } from "./tasks/usePanelContext";
import { TaskResultView } from "./TaskResultView";
import { MoreMenuTrigger, PrimaryButton, QuietButton, TextAction } from "./uno2Layout";
import { useTaskPageActions } from "./useTaskApp";

const PROOF_REQUEST =
  "Show me the result: a screenshot, a link, or two sentences on what changed and how you checked it.";

/** Next to something the bot made the words are a note; else they are the result, shown whole. */
const NOTE_CHARS = 280;
/** More links than this are folded: they are what the answer rests on, not the answer. */
const LINKS_SHOWN = 3;
/** The first pictures are seen at once, the others wait in the list. */
const PICTURES_SHOWN = 2;

function Quiet(props: { readonly children: ReactNode }) {
  return <p className="text-[0.8125rem] leading-relaxed text-muted-foreground">{props.children}</p>;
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

const NO_WORDS: Readonly<Partial<Record<TaskAppGroup["outcome"]["state"], string>>> = {
  no_proof: "The bot says it's finished, but there is no result to look at.",
  failed: "It stopped without a result and didn't say why.",
  stopped: "You stopped this task, so there is no result.",
  waiting: "The bot can't go on without you.",
  working: "The result will show up here.",
};

interface ResultMediaProps {
  readonly artifact: TaskArtifact;
  readonly url: string;
  readonly onOpen: (artifact: TaskArtifact) => void;
}

/** One that didn't load is still a thing to open: in its own tab it can be tried again. */
function ResultPicture(props: ResultMediaProps) {
  const { artifact, url, onOpen } = props;
  const { error } = useBotArtifactImageSrc(url);
  if (error) return <ArtifactList artifacts={[artifact]} onOpen={onOpen} />;
  return (
    <div data-testid="task-proof-image" className="-my-2">
      <BotInlineArtifactImage src={url} alt={artifact.title} />
    </div>
  );
}

function ResultVideo(props: ResultMediaProps) {
  const { artifact, url, onOpen } = props;
  const { src, error } = useBotArtifactImageSrc(url);
  if (error) return <ArtifactList artifacts={[artifact]} onOpen={onOpen} />;
  return (
    <video
      src={src ?? undefined}
      controls
      playsInline
      preload="metadata"
      aria-label={`Video: ${artifact.title}`}
      data-testid="task-proof-video"
      className="aspect-video w-full rounded-xl border border-border bg-muted"
    />
  );
}

/** Where a page is, under the name somebody gave it. */
const addressNote = ({ kind, target, title }: TaskArtifact) => {
  if (kind !== "site" || target?.type !== "page") return undefined;
  const address = linkLabel(target.url);
  return address === title ? undefined : address;
};

/** Pages an answer rests on: many of them wait folded. */
function Sources(props: {
  readonly links: readonly TaskArtifact[];
  readonly onOpen: (artifact: TaskArtifact) => void;
}) {
  const { links } = props;
  const [open, setOpen] = useState(false);
  const folds = links.length > LINKS_SHOWN;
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
      {folds && !open ? null : (
        <ArtifactList artifacts={links} noteOf={addressNote} onOpen={props.onOpen} />
      )}
    </>
  );
}

/** What came out of the task, or what is going on with it, and the things it made. */
function Outcome(props: {
  readonly group: TaskAppGroup;
  /** What it needs is said above, with the way to give it. */
  readonly asks: boolean;
  readonly onOpen: (artifact: TaskArtifact) => void;
}) {
  const { group, onOpen } = props;
  const { outcome, task, parts } = group;
  const { state } = outcome;
  const over = state !== "waiting" && state !== "working";
  const { lead, leadIsPlain, rest } = over
    ? cardWords(group)
    : { lead: null, leadIsPlain: true, rest: state === "working" ? outcome.text : null };
  const artifacts = artifactsOf(group);
  // An older answer in words: its links are what it rests on.
  const answer = state === "answered" && parts.length === 0 && handedOver(task) === null;
  const inSight = (artifact: TaskArtifact) =>
    artifact.target?.type === "file" && (artifact.kind === "image" || artifact.kind === "video");
  const pictures = artifacts.filter(inSight).slice(0, PICTURES_SHOWN);
  const things = artifacts.filter((artifact) => !pictures.includes(artifact));
  const made = artifacts.length > 0 && !answer;
  const nothing = !lead && !rest && artifacts.length === 0;
  const words = rest ? (
    over ? (
      <Words text={rest} chars={made ? NOTE_CHARS : Number.POSITIVE_INFINITY} />
    ) : (
      <Quiet>{rest}</Quiet>
    )
  ) : null;
  return (
    <section
      aria-label="Result"
      data-testid="task-outcome"
      className="flex min-w-0 flex-col gap-3 empty:hidden"
    >
      {lead ? (
        <div data-testid="task-lead">
          {leadIsPlain ? (
            <p className="text-[0.9375rem] leading-6 font-medium break-words text-foreground">
              {lead}
            </p>
          ) : (
            <BotMessageContent
              text={lead}
              className="text-[0.9375rem] leading-6 font-medium break-words"
            />
          )}
        </div>
      ) : null}
      {nothing && !props.asks && NO_WORDS[state] ? <Quiet>{NO_WORDS[state]}</Quiet> : null}
      {made && over ? null : words}
      {answer ? (
        <Sources links={things} onOpen={onOpen} />
      ) : (
        <ArtifactList artifacts={things} noteOf={addressNote} onOpen={onOpen} />
      )}
      {pictures.map((artifact) => {
        if (artifact.target?.type !== "file") return null;
        const Media = artifact.kind === "video" ? ResultVideo : ResultPicture;
        return (
          <Media key={artifact.id} artifact={artifact} url={artifact.target.url} onOpen={onOpen} />
        );
      })}
      {made && over ? words : null}
    </section>
  );
}

function PartsList(props: {
  readonly group: TaskAppGroup;
  readonly onOpenPart: (taskId: string) => void;
}) {
  const { bot, parts } = props.group;
  const { seen, ...more } = useFirstRows(
    parts.map((part) => singleGroup(bot, part)),
    rowsInSight,
  );
  return (
    <div className="flex min-w-0 flex-col">
      <ul className="-mx-2 flex flex-col" data-testid="task-parts">
        {seen.map((own) => (
          <li key={own.task.id} className="min-w-0">
            <button
              type="button"
              onClick={() => props.onOpenPart(own.task.id)}
              // ui-primitives-ok: a list row
              className="flex w-full min-w-0 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors hover:bg-muted/60"
            >
              <ModelMark makers={rowMakers(own)} mark={workMark(own)} />
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[0.8125rem] font-medium text-foreground">
                  {own.title}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {rowLine(own) ?? groupLabel(own, Boolean(own.task.closed_at))}
                </span>
              </span>
              <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground/70" />
            </button>
          </li>
        ))}
      </ul>
      {/* Under the words of the rows, past their marks. */}
      <MoreRows {...more} className="ms-9.5" />
    </div>
  );
}

export type LaterMark = "parked" | "old" | null;

/** What is seldom needed. Nothing to do: no dots. */
function TaskMenu(props: {
  readonly group: TaskAppGroup;
  readonly later: LaterMark;
  readonly actions: ReturnType<typeof useTaskPageActions>;
  readonly onBack: () => void;
  readonly onPark: (parked: boolean) => Promise<boolean>;
  readonly onOpenChat?: ((botId: string) => void) | undefined;
}) {
  const { group, later, actions, onOpenChat } = props;
  const { state } = group.outcome;
  const open = !group.task.closed_at;
  const single = group.parts.length === 0;
  const back = async (done: Promise<boolean>) => {
    if (await done) props.onBack();
  };
  const again = single && open && (state === "failed" || state === "no_proof");
  const aside =
    open && later !== "old" && (state === "ready" || state === "failed" || state === "waiting");
  const drop = open && (state === "failed" || state === "waiting" || state === "no_proof");
  const stop = open && state === "working";
  if (!again && !aside && !drop && !stop && !onOpenChat) return null;
  return (
    <Menu>
      <MoreMenuTrigger label="More for this task" testId="task-menu" />
      <MenuPopup align="end" className="w-48">
        {again ? (
          <MenuItem
            disabled={actions.busy}
            onClick={() => void actions.retry()}
            data-testid="task-retry"
          >
            <RotateCwIcon />
            Try again
          </MenuItem>
        ) : null}
        {single && open && state === "no_proof" ? (
          <MenuItem
            disabled={actions.busy}
            onClick={() => void actions.tell(PROOF_REQUEST)}
            data-testid="task-ask-proof"
          >
            <EyeIcon />
            Ask for the result
          </MenuItem>
        ) : null}
        {aside ? (
          <MenuItem
            disabled={actions.busy}
            onClick={() => void back(props.onPark(later === null))}
            data-testid="task-later"
          >
            <ClockIcon />
            {later === "parked" ? "Back to the list" : "Later"}
          </MenuItem>
        ) : null}
        {onOpenChat ? (
          <MenuItem onClick={() => onOpenChat(group.bot.id)} data-testid="task-open-chat">
            <MessageSquareIcon />
            {group.bot.name}'s chat
          </MenuItem>
        ) : null}
        {(stop || drop) && (again || aside || onOpenChat) ? <MenuSeparator /> : null}
        {stop ? (
          <MenuItem
            disabled={actions.busy}
            onClick={() => void back(actions.stop())}
            data-testid="task-stop"
          >
            <SquareIcon />
            Stop
          </MenuItem>
        ) : null}
        {drop ? (
          <MenuItem
            disabled={actions.busy}
            onClick={() => void back(actions.close())}
            data-testid="task-drop"
          >
            <XIcon />
            Not needed
          </MenuItem>
        ) : null}
      </MenuPopup>
    </Menu>
  );
}

const PLACEHOLDER: Readonly<Record<TaskAppGroup["outcome"]["state"], string>> = {
  waiting: "Write about this task…",
  working: "Add or correct something…",
  ready: "Ask for a change…",
  answered: "Ask for a change…",
  no_proof: "Ask for a change…",
  failed: "Say what to do differently…",
  stopped: "Say how to go on…",
};

/** The need of this task, with the others that go on after the same press. */
function ownNeeds(group: TaskAppGroup, all: readonly NeedRow[]): readonly NeedRow[] {
  return needRows([group]).map((own) => {
    const others = all.find(({ key }) => key === own.key)?.tasks ?? [];
    const here = new Set(own.tasks.map(({ task }) => task.id));
    return { ...own, tasks: [...own.tasks, ...others.filter(({ task }) => !here.has(task.id))] };
  });
}

const NO_NEEDS: readonly NeedRow[] = [];
const NO_TASKS: readonly BotTask[] = [];

export function TaskPage(props: {
  readonly group: TaskAppGroup;
  readonly backLabel: string;
  /** `parked`: put aside by the person; `old`: in Later because nobody looked for days. */
  readonly later: LaterMark;
  readonly onBack: () => void;
  readonly onOpenPart: (taskId: string) => void;
  /** This panel is of the same bot: the talk the task came out of opens in it. */
  readonly talkHere?: boolean;
  /** To the bot's chat; absent where that chat is right beside. */
  readonly onOpenChat?: ((botId: string) => void) | undefined;
  /** Puts the task aside, or takes it back into the list. */
  readonly onPark: (parked: boolean) => Promise<boolean>;
  /** Everything the bot needs, to say what else goes on after the same press. */
  readonly needs?: readonly NeedRow[];
  /** False: another box for messages is right there. */
  readonly composer?: boolean;
  /** A passing word over the lower edge, above the box. */
  readonly news?: ReactNode;
}) {
  const { group } = props;
  const { task, bot, outcome, title, parts } = group;
  const { state } = outcome;
  const actions = useTaskPageActions(group);
  const openArtifact = useOpenArtifact();
  // Without the panel there are no tabs: the thing opens in the place of the page.
  const [viewing, setViewing] = useState<{ task: BotTask; artifact: TaskArtifact } | null>(null);
  const [notQuiteOpen, setNotQuiteOpen] = useState(false);
  const [notQuiteNote, setNotQuiteNote] = useState("");
  const place = useMemo(() => ({ botId: bot.id, taskId: task.id }), [bot.id, task.id]);
  const full = useFullTask(place, task, parts.length === 0);
  const tasks = useBotTasks(bot.id).data ?? NO_TASKS;
  // A file the result names opens from here, as it does in the chat: the task's own project first.
  const projects = useMemo(
    () => [...new Set([task.project ?? "", ...bot.projects])].filter(Boolean),
    [task.project, bot.projects],
  );

  const needs = ownNeeds(group, props.needs ?? NO_NEEDS);
  const single = parts.length === 0;
  // The person talks to the bot about the task; only an older service has to be told in the task.
  const intoChat = knowsTaskOnScreen(tasks) || knowsTaskOnScreen([task]);
  const hasBox = props.composer !== false && (single || intoChat);
  // The box at the bottom is about the whole card: it answers the task's own question. What a
  // part of a job or a helper asks has a box of its own, and its words go to that one.
  const asked = single
    ? needs.find(({ need, tasks: [first] }) => need.step.type === "answer" && first?.task === task)
    : undefined;
  const question = hasBox ? asked?.need : undefined;
  const direction = directionOf(task);
  const model = rowModel(group);
  const headline = asked ? headlineOf(task) : null;

  const open = (artifact: TaskArtifact) => {
    const maker = makerOf(group, artifact);
    if (openArtifact) openArtifact(maker, artifact);
    else setViewing({ task: maker, artifact });
  };

  const send = async (text: string, answers?: string) => {
    if (answers !== NO_QUESTION || !intoChat) return actions.tell(text, answers);
    return (await sendToBrain(bot.id, { text, activePanel: cardContext(task) }))
      ? "sent"
      : "failed";
  };

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col" data-testid="task-page">
      <div className="flex h-10 shrink-0 items-center justify-between gap-3 px-3">
        <TextAction
          onClick={viewing ? () => setViewing(null) : props.onBack}
          data-testid={viewing ? "task-result-back" : "task-back"}
          className="min-w-0 shrink py-1"
        >
          <ArrowLeftIcon className="shrink-0" />
          <span className="truncate">{viewing ? title : props.backLabel}</span>
        </TextAction>
        {viewing ? null : (
          <TaskMenu
            group={group}
            later={props.later}
            actions={actions}
            onBack={props.onBack}
            onPark={props.onPark}
            onOpenChat={props.onOpenChat}
          />
        )}
      </div>

      {viewing ? (
        <TaskResultView task={viewing.task} artifact={viewing.artifact} />
      ) : (
        <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 pt-1 pb-5">
          <div className="mx-auto flex max-w-2xl flex-col gap-4">
            <header className="min-w-0">
              {direction ? (
                <p className="mb-0.5 truncate text-xs text-muted-foreground">{direction}</p>
              ) : null}
              <h3 className="text-base leading-snug font-semibold break-words text-foreground">
                {title}
              </h3>
              <p className="mt-1 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <WorkDot mark={workMark(group)} />
                <span className="min-w-0 truncate">
                  <span data-testid="task-status">
                    {groupLabel(group, Boolean(task.closed_at))}
                  </span>
                  {model?.now ? <span data-testid="task-model"> · {model.name}</span> : null}
                  {state === "working" || state === "waiting"
                    ? null
                    : ` · ${formatRelativeTime(task.updated_at)}`}
                </span>
              </p>
            </header>

            <OriginCard botId={group.bot.id} origin={task.origin} here={props.talkHere ?? false} />

            {task.feedback ? (
              <p
                className="text-[0.8125rem] break-words text-muted-foreground"
                data-testid="task-note"
              >
                Your note: “{task.feedback}”
              </p>
            ) : null}

            {headline ? <p className="text-sm leading-6 text-foreground">{headline}</p> : null}
            <NeedList
              rows={needs}
              place="card"
              answeredBelow={hasBox ? asked : undefined}
              onOpenTask={({ taskId }) => props.onOpenPart(taskId)}
            />

            <BotProjectsContext.Provider value={projects}>
              <Outcome group={group} asks={needs.length > 0} onOpen={open} />

              {canAccept(group) ? (
                <div className="flex flex-col gap-2.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <PrimaryButton
                      disabled={actions.busy}
                      title="Moves the task to Done"
                      onClick={() =>
                        void actions.close().then((closed) => {
                          if (closed) props.onBack();
                        })
                      }
                      data-testid="task-accept"
                    >
                      <CheckIcon />
                      Accept
                    </PrimaryButton>
                    <QuietButton
                      disabled={actions.busy}
                      aria-expanded={notQuiteOpen}
                      onClick={() => setNotQuiteOpen((prev) => !prev)}
                      data-testid="task-not-quite"
                    >
                      Not quite
                    </QuietButton>
                  </div>
                  {notQuiteOpen ? (
                    <div
                      className="flex flex-col gap-2 rounded-xl border border-border bg-card p-3"
                      data-testid="task-not-quite-box"
                    >
                      <textarea
                        rows={2}
                        value={notQuiteNote}
                        onChange={(event) => setNotQuiteNote(event.target.value)}
                        placeholder="Say what to change, or re-do from scratch…"
                        data-testid="task-not-quite-input"
                        className="w-full resize-none rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-ring focus:outline-none"
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <PrimaryButton
                          disabled={actions.busy || notQuiteNote.trim().length === 0}
                          onClick={() => {
                            const note = notQuiteNote.trim();
                            if (!note) return;
                            void actions.tell(note).then((sent) => {
                              if (sent === "sent") {
                                setNotQuiteNote("");
                                setNotQuiteOpen(false);
                              }
                            });
                          }}
                          data-testid="task-fix-this"
                          className="h-7 px-2.5 text-xs"
                        >
                          Fix this
                        </PrimaryButton>
                        <QuietButton
                          disabled={actions.busy}
                          onClick={() =>
                            void actions.retry().then((ok) => {
                              if (ok) {
                                setNotQuiteNote("");
                                setNotQuiteOpen(false);
                              }
                            })
                          }
                          data-testid="task-redo"
                          className="h-7 px-2.5 text-xs"
                        >
                          <RotateCwIcon />
                          Re-do
                        </QuietButton>
                        <TextAction
                          onClick={() => setNotQuiteOpen(false)}
                          className="ms-auto px-1.5 py-1 text-xs"
                        >
                          Cancel
                        </TextAction>
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {parts.length > 0 ? <PartsList group={group} onOpenPart={props.onOpenPart} /> : null}

              <TaskDetails
                group={group}
                whole={full.task ?? task}
                partly={full.failed ? { again: full.again } : null}
              />
            </BotProjectsContext.Provider>
          </div>
        </div>
      )}

      <div className="relative shrink-0">
        {props.news}
        {hasBox ? (
          <PanelComposer
            about={draftKey.task(bot.id, task.id)}
            placeholder={question ? "Your answer…" : PLACEHOLDER[state]}
            busy={actions.busy}
            question={question?.step.type === "answer" ? question.step.questionId : NO_QUESTION}
            onSend={send}
          />
        ) : null}
      </div>
    </div>
  );
}
