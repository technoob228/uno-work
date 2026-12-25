/**
 * Folded on a task's card: who worked on it and where, what it took, what was
 * asked, how the earlier tries ended. Every single step is one level deeper.
 *
 * @module components/uno2/tasks/TaskDetails
 */
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { type ReactNode, useState } from "react";

import { formatRelativeTime } from "../../../uno2/botSchedules.logic";
import {
  outcomeLabel,
  type TaskAppGroup,
  taskOutcome,
  taskTitle,
} from "../../../uno2/taskApp.logic";
import { firstOf, namedRuns, sameWords, type WorkMark } from "../../../uno2/taskBoard.logic";
import {
  type Crew,
  crewsOf,
  headlineOf,
  type RunLine,
  runsOf,
  spendOf,
  spendOfAll,
  spendText,
  tokensText,
  tookText,
  workersLine,
} from "../../../uno2/taskWork.logic";
import type { BotTask } from "../../../uno2/types";
import { useConnectedComputers } from "../../../uno2/useUno2Computers";
import { TaskTraceTimeline } from "../BotTaskTrace";
import { TextAction } from "../uno2Layout";
import { ModelMark } from "./ModelMark";

function Part(props: { readonly title: string; readonly children: ReactNode }) {
  return (
    <div className="min-w-0">
      <h4 className="mb-1.5 text-xs font-medium text-muted-foreground">{props.title}</h4>
      {props.children}
    </div>
  );
}

const RUN_MARK: Readonly<Record<RunLine["state"], WorkMark>> = {
  running: "working",
  waiting: "paused",
  done: "ready",
  failed: "failed",
  stopped: "off",
  unknown: "off",
};

/** What the dot says, for those who can't see it. */
const RUN_STATE: Readonly<Record<RunLine["state"], string | null>> = {
  running: "Working now",
  waiting: "Waits",
  done: null,
  failed: "Didn't finish",
  stopped: "Stopped",
  unknown: null,
};

/** One go: the part of the work, whose model on which plan, on what computer, how much. */
function RunRow(props: { readonly run: RunLine }) {
  const { run } = props;
  const place = run.computer ? `${run.computer}${run.temporary ? " (temporary)" : ""}` : null;
  const who = [run.model, run.plan, place].filter(Boolean).join(" · ");
  const tokens = (run.tokensIn ?? 0) + (run.tokensOut ?? 0);
  const state = RUN_STATE[run.state];
  const spent = [
    run.tookMs !== null ? tookText(run.tookMs) : null,
    tokens > 0 ? `${tokensText(tokens)} tokens` : null,
  ].filter(Boolean);
  return (
    <li className="flex min-w-0 items-start gap-2.5 py-2" data-testid="task-run">
      <ModelMark makers={[run.maker]} mark={RUN_MARK[run.state]} />
      <div className="min-w-0 flex-1">
        <p className="text-[0.8125rem] leading-snug break-words text-foreground">
          {run.part ?? run.model ?? "Work"}
        </p>
        {run.part || run.plan || place ? (
          <p className="mt-0.5 text-xs leading-snug break-words text-muted-foreground">
            {run.part ? who : [run.plan, place].filter(Boolean).join(" · ")}
          </p>
        ) : null}
        {run.note ? (
          <p className="mt-0.5 text-xs leading-snug break-words text-muted-foreground">
            {run.note}
          </p>
        ) : null}
      </div>
      <p className="shrink-0 text-right text-xs leading-snug text-muted-foreground tabular-nums">
        {state ? <span className="block">{state}</span> : null}
        {spent.map((text) => (
          <span key={text} className="block">
            {text}
          </span>
        ))}
      </p>
    </li>
  );
}

function RunList(props: { readonly runs: readonly RunLine[] }) {
  return (
    <ul className="-my-1 [&>*+*]:border-t [&>*+*]:border-border/60">
      {props.runs.map((run) => (
        <RunRow key={run.id} run={run} />
      ))}
    </ul>
  );
}

/** Many goes of one model: how many, how they stand, on how many computers, how much. */
function CrewRow(props: { readonly crew: Crew }) {
  const { crew } = props;
  // What goes on is said first, then what came out.
  const state = (["running", "waiting", "done", "failed"] as const).find((one) => crew.states[one]);
  const stand = [
    [crew.states.running, "working"],
    [crew.states.waiting, "waiting"],
    [crew.states.failed, "didn't finish"],
  ].flatMap(([count, word]) => (count ? `${count} ${word}` : []));
  const where = [crew.plan, crew.computers].filter(Boolean).join(" · ");
  return (
    <li className="flex min-w-0 items-start gap-2.5 py-2" data-testid="task-crew">
      <ModelMark makers={[crew.maker]} mark={state ? RUN_MARK[state] : "off"} />
      <div className="min-w-0 flex-1 text-xs leading-snug break-words text-muted-foreground">
        <p className="text-[0.8125rem] text-foreground">{crew.model ?? "Work"}</p>
        {where ? <p className="mt-0.5">{where}</p> : null}
        {stand.length > 0 ? <p className="mt-0.5">{stand.join(", ")}</p> : null}
      </div>
      <p className="shrink-0 text-right text-xs leading-snug text-muted-foreground tabular-nums">
        <span className="block">
          {crew.goes} {crew.goes === 1 ? "part" : "parts"}
        </span>
        {crew.tokens > 0 ? <span className="block">{tokensText(crew.tokens)} tokens</span> : null}
      </p>
    </li>
  );
}

/** Who worked on it: go by go while they can be read, else by model, with every go folded. */
function Workers(props: { readonly runs: readonly RunLine[] }) {
  const { runs } = props;
  if (firstOf(runs) === runs) return <RunList runs={runs} />;
  return (
    <>
      <ul className="-my-1 [&>*+*]:border-t [&>*+*]:border-border/60">
        {crewsOf(runs).map((crew) => (
          <CrewRow key={crew.id} crew={crew} />
        ))}
      </ul>
      <div className="mt-2">
        <Fold label={`Every part · ${runs.length}`} testId="task-runs-toggle">
          {() => (
            <div className="mt-2 ps-4">
              <RunList runs={runs} />
            </div>
          )}
        </Fold>
      </div>
    </>
  );
}

function EarlierTry(props: { readonly task: BotTask }) {
  const before = taskOutcome(props.task);
  return (
    <li className="text-[0.8125rem] leading-snug break-words text-foreground">
      <span className="text-muted-foreground">
        {outcomeLabel(before, true)}, {formatRelativeTime(props.task.updated_at)}
      </span>
      {before.text ? <span className="line-clamp-3 whitespace-pre-line">{before.text}</span> : null}
    </li>
  );
}

function Fold(props: {
  readonly label: string;
  readonly testId: string;
  /** Beside the folded label, in one quiet line. */
  readonly aside?: string;
  readonly children: () => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div className="min-w-0">
      <TextAction
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        data-testid={props.testId}
        className="w-full min-w-0 py-0.5"
      >
        <Chevron className="shrink-0" />
        {props.label}
        {props.aside && !open ? (
          <span className="min-w-0 flex-1 truncate text-right font-normal">{props.aside}</span>
        ) : null}
      </TextAction>
      {open ? props.children() : null}
    </div>
  );
}

/** `whole`: the task with every go at it; until it loads, as the list has it. */
export function TaskDetails(props: {
  readonly group: TaskAppGroup;
  readonly whole: BotTask;
  /** The rest of it didn't come: what is here may be not all. */
  readonly partly: { readonly again: () => void } | null;
}) {
  const { group, whole } = props;
  const { bot, task, parts, attempts, outcome } = group;
  const computers = useConnectedComputers();
  const runs =
    parts.length > 0
      ? namedRuns(parts.map((part) => ({ title: taskTitle(part), runs: runsOf(part) })))
      : runsOf(whole);
  const spend = parts.length > 0 ? spendOfAll(parts) : spendOf(whole, runs);
  const missing = Math.max(0, (whole.runs_total ?? 0) - runs.length);
  const asked = task.wish?.trim() || task.goal?.trim() || "";
  // Why it stopped, in the words it came with, when the card says it in others.
  const told = [outcome.text ?? "", headlineOf(task) ?? ""];
  const said =
    outcome.state === "failed"
      ? [...new Set([task.error, task.summary].map((text) => text?.trim() ?? ""))]
          .filter((text) => text && !told.some((words) => sameWords(words, text)))
          .join("\n")
      : "";
  return (
    <section className="border-t border-border/60 pt-3">
      <Fold label="Details" testId="task-details-toggle" aside={workersLine(runs)}>
        {() => (
          <div className="mt-3 flex flex-col gap-4 ps-4" data-testid="task-details">
            {runs.length > 0 ? (
              <Part title="Who worked on it">
                <Workers runs={runs} />
              </Part>
            ) : null}
            {props.partly && missing > 0 ? (
              <p className="text-xs text-muted-foreground">
                {missing} earlier {missing === 1 ? "part" : "parts"} didn't load.{" "}
                <TextAction onClick={props.partly.again} className="text-foreground">
                  Try again
                </TextAction>
              </p>
            ) : null}
            {spend ? (
              <Part title="What it took">
                <p className="text-[0.8125rem] text-foreground" data-testid="task-spend">
                  {spendText(spend)}
                </p>
              </Part>
            ) : null}
            {asked ? (
              <Part title="What you asked">
                <p className="text-[0.8125rem] break-words whitespace-pre-wrap text-foreground">
                  {asked}
                </p>
              </Part>
            ) : null}
            {attempts.length > 0 ? (
              <Part title="Earlier tries">
                <ul className="flex flex-col gap-1.5" data-testid="task-attempts">
                  {attempts.map((earlier) => (
                    <EarlierTry key={earlier.id} task={earlier} />
                  ))}
                </ul>
              </Part>
            ) : null}
            {said ? (
              <Part title="What it reported">
                <p className="font-mono text-xs break-words whitespace-pre-wrap text-muted-foreground">
                  {said}
                </p>
              </Part>
            ) : null}
            {parts.length === 0 ? (
              <Fold label="Every step" testId="task-steps-toggle">
                {() => (
                  <div className="mt-3">
                    <TaskTraceTimeline
                      botId={bot.id}
                      taskId={task.id}
                      active={task.status === "running" || task.status === "queued"}
                      computers={computers}
                    />
                  </div>
                )}
              </Fold>
            ) : null}
          </div>
        )}
      </Fold>
    </section>
  );
}
