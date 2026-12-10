/**
 * Live task bar above the bot composer and each task's step timeline.
 *
 * - Collapsed: ONE quiet line — `1 active · Check Resend DKIM` or
 *   `1 needs input · Choose rollout`.
 * - Expanded: a `divide-y` list; each task offers `Answer` (with the task's
 *   own options) while it waits for you, `Steer` / `Stop` while it runs, and
 *   `Trace` everywhere.
 * - Trace: a calm chronological timeline — step, friendly label, where it ran
 *   (Cloud sandbox, uno-work, Mac), the command, exit code, duration and a
 *   short output preview. Never raw JSON.
 *
 * @module components/uno2/BotTaskTrace
 */
import { ChevronDownIcon, ChevronUpIcon } from "lucide-react";
import { type FormEvent, useState } from "react";

import { cn } from "../../lib/utils";
import { formatDuration, formatRelativeTime } from "../../uno2/botSchedules.logic";
import { isActiveBotTask } from "../../uno2/fluidBotsApi";
import type { BotChoiceOption, BotTask, ConnectedComputer, TaskTraceEntry } from "../../uno2/types";
import { handLabel, useTaskTrace } from "../../uno2/useUno2Data";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { StatusDot, TextAction } from "./uno2Layout";

export const TASK_STATUS_LABEL: Readonly<Record<BotTask["status"], string>> = {
  queued: "Queued",
  running: "Running",
  waiting_user: "Needs input",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  gemini: "Gemini",
  anthropic: "Claude",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  uno: "Uno AI",
};

/** `gemini` → Gemini, `anthropic` → Claude; unknown names capitalised. */
export function providerLabel(provider: string): string {
  return PROVIDER_NAMES[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** The collapsed bar's two parts: `1 needs input` and the titles that matter most. */
export function summarizeTaskBar(tasks: readonly BotTask[]): {
  readonly lead: string;
  readonly titles: string;
  readonly needsInput: boolean;
} {
  const waiting = tasks.filter((task) => task.status === "waiting_user");
  const running = tasks.filter((task) => task.status !== "waiting_user");
  const parts: string[] = [];
  if (waiting.length > 0) parts.push(`${waiting.length} needs input`);
  if (running.length > 0) parts.push(`${running.length} active`);
  return {
    lead: parts.join(", "),
    titles: [...waiting, ...running].map((task) => task.title).join(", "),
    needsInput: waiting.length > 0,
  };
}

const KIND_TITLES: Readonly<Record<TaskTraceEntry["kind"], string>> = {
  think: "Thinking",
  exec: "Ran a command",
  ask: "Asked you",
  note: "Note",
  result: "Finished",
  error: "Failed",
};

/** `Thinking · Gemini`, `Read the DKIM record` — one friendly line per step. */
export function traceStepTitle(entry: TaskTraceEntry): string {
  const base = entry.label ?? KIND_TITLES[entry.kind];
  if (!entry.label && entry.kind === "think" && entry.provider) {
    return `${base} · ${providerLabel(entry.provider)}`;
  }
  return base;
}

/** `uno-work · 420 ms` — where and how long, in plain words. */
export function traceStepMeta(
  entry: TaskTraceEntry,
  computers: readonly ConnectedComputer[] = [],
): string {
  const parts: string[] = [];
  if (entry.label && entry.provider) parts.push(providerLabel(entry.provider));
  if (entry.hand) parts.push(entry.hand_label ?? handLabel(entry.hand, computers));
  const duration = formatDuration(entry.duration_ms);
  if (duration) parts.push(duration);
  return parts.join(" · ");
}

/** Pure step list — rendered by the live timeline and by tests. */
export function TraceSteps(props: {
  readonly entries: readonly TaskTraceEntry[];
  readonly computers?: readonly ConnectedComputer[];
}) {
  if (props.entries.length === 0) {
    return <p className="text-xs text-muted-foreground">No steps yet.</p>;
  }
  return (
    <ol className="flex flex-col gap-3" data-testid="bot-task-trace">
      {props.entries.map((entry) => {
        const meta = traceStepMeta(entry, props.computers);
        const failed = entry.kind === "error" || (entry.exit_code ?? 0) !== 0;
        return (
          <li key={`${entry.step}-${entry.at ?? ""}`} className="flex gap-3">
            <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full border border-border text-[10px] tabular-nums text-muted-foreground">
              {entry.step}
            </span>
            <div className="min-w-0 flex-1">
              <p className="text-[13px] font-medium text-foreground">{traceStepTitle(entry)}</p>
              {meta || entry.exit_code !== undefined ? (
                <p className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  {meta}
                  {entry.exit_code !== undefined ? (
                    <>
                      {meta ? <span aria-hidden>·</span> : null}
                      {failed ? <StatusDot tone="attention" /> : null}
                      <span className="tabular-nums">exit {entry.exit_code}</span>
                    </>
                  ) : null}
                </p>
              ) : null}
              {entry.command ? (
                <code className="mt-1.5 block truncate rounded-md bg-muted/50 px-2 py-1 font-mono text-[11.5px] text-foreground/85">
                  {entry.command}
                </code>
              ) : null}
              {entry.output ? (
                <p className="mt-1 line-clamp-3 whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]">
                  {entry.output}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function TaskTraceTimeline(props: {
  readonly botId: string;
  readonly taskId: string;
  readonly computers: readonly ConnectedComputer[];
}) {
  const trace = useTaskTrace(props.botId, props.taskId, true);
  if (trace.isLoading) return <p className="text-xs text-muted-foreground">Loading steps…</p>;
  if (trace.isError)
    return <p className="text-xs text-muted-foreground">Couldn't load the steps.</p>;
  return <TraceSteps entries={trace.data?.entries ?? []} computers={props.computers} />;
}

function InlineReply(props: {
  readonly placeholder: string;
  readonly busy: boolean;
  readonly onSend: (text: string) => Promise<void>;
  readonly autoFocus?: boolean;
}) {
  const [text, setText] = useState("");
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value) return;
    await props.onSend(value);
    setText("");
  };
  return (
    <form className="flex items-center gap-2" onSubmit={(event) => void submit(event)}>
      <input
        autoFocus={props.autoFocus}
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder={props.placeholder}
        className="h-8 min-w-0 flex-1 rounded-lg border border-border bg-background px-3 text-[13px] outline-none placeholder:text-muted-foreground/70 focus:border-foreground/25"
      />
      <button
        type="submit"
        disabled={props.busy || !text.trim()}
        className="h-8 shrink-0 cursor-pointer rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted/50 disabled:cursor-default disabled:opacity-50"
      >
        Send
      </button>
    </form>
  );
}

type Panel = "answer" | "steer" | "trace" | null;

function TaskRow(props: {
  readonly botId: string;
  readonly task: BotTask;
  readonly computers: readonly ConnectedComputer[];
  readonly initialPanel: Panel;
  readonly busy: boolean;
  readonly onSteer: (text: string) => Promise<void>;
  readonly onStop: () => Promise<void>;
}) {
  const { task } = props;
  const waiting = task.status === "waiting_user";
  const [panel, setPanel] = useState<Panel>(props.initialPanel ?? (waiting ? "answer" : null));
  const toggle = (next: Exclude<Panel, null>) => setPanel((prev) => (prev === next ? null : next));
  const active = isActiveBotTask(task);
  const meta = [
    TASK_STATUS_LABEL[task.status],
    task.target_hand ? handLabel(task.target_hand, props.computers) : null,
    formatRelativeTime(task.updated_at),
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <div className="px-4 py-3" data-testid={`bot-task-card-${task.id}`}>
      <div className="flex items-start gap-4">
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13px] font-medium text-foreground">{task.title}</p>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">
            {meta}
            {task.summary && !waiting ? ` · ${task.summary}` : ""}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-3 pt-0.5">
          {waiting ? (
            <TextAction onClick={() => toggle("answer")} data-testid={`answer-toggle-${task.id}`}>
              Answer
            </TextAction>
          ) : active ? (
            <TextAction
              disabled={props.busy}
              onClick={() => toggle("steer")}
              data-testid={`steer-toggle-${task.id}`}
            >
              Steer
            </TextAction>
          ) : null}
          {active ? (
            <TextAction
              disabled={props.busy}
              onClick={() => void props.onStop()}
              data-testid={`cancel-task-${task.id}`}
            >
              Stop
            </TextAction>
          ) : null}
          <TextAction
            onClick={() => toggle("trace")}
            aria-expanded={panel === "trace"}
            data-testid={`trace-toggle-${task.id}`}
            className={cn(panel === "trace" && "text-foreground")}
          >
            Trace
          </TextAction>
        </div>
      </div>

      {panel === "answer" && waiting ? (
        <div className="mt-3 flex flex-col gap-2.5" data-testid={`task-answer-${task.id}`}>
          {task.waiting_question ? (
            <p className="text-[13px] text-foreground">{task.waiting_question}</p>
          ) : null}
          {task.waiting_options && task.waiting_options.length > 0 ? (
            <ChoiceOptions
              options={task.waiting_options}
              selected={null}
              busy={props.busy}
              onChoose={(option: BotChoiceOption) => void props.onSteer(choiceAnswer(option))}
            />
          ) : null}
          <InlineReply
            placeholder="Or write your own answer"
            busy={props.busy}
            onSend={props.onSteer}
          />
        </div>
      ) : null}

      {panel === "steer" && !waiting ? (
        <div className="mt-2.5">
          <InlineReply
            autoFocus
            placeholder="Tell the task what to change"
            busy={props.busy}
            onSend={async (text) => {
              await props.onSteer(text);
              setPanel(null);
            }}
          />
        </div>
      ) : null}

      {panel === "trace" ? (
        <div className="mt-3">
          {(task.steering_queue ?? []).length > 0 ? (
            <div className="mb-3 space-y-1 text-xs text-muted-foreground">
              {(task.steering_queue ?? []).map((item) => (
                <p key={item}>You: {item}</p>
              ))}
            </div>
          ) : null}
          <TaskTraceTimeline botId={props.botId} taskId={task.id} computers={props.computers} />
        </div>
      ) : null}
    </div>
  );
}

export function ActiveTasksBar(props: {
  readonly botId: string;
  readonly activeTasks: readonly BotTask[];
  readonly finishedTasks: readonly BotTask[];
  readonly computers: readonly ConnectedComputer[];
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly focusTaskId: string | null;
  readonly busy: boolean;
  readonly onSteer: (task: BotTask, text: string) => Promise<void>;
  readonly onStop: (task: BotTask) => Promise<void>;
}) {
  const [showFinished, setShowFinished] = useState(false);
  const focusedFinished =
    props.focusTaskId !== null && props.finishedTasks.some((task) => task.id === props.focusTaskId);
  if (props.activeTasks.length === 0 && !focusedFinished) return null;

  const summary = summarizeTaskBar(props.activeTasks);
  const finishedShown = showFinished || focusedFinished;
  const visible = finishedShown
    ? [...props.activeTasks, ...props.finishedTasks]
    : props.activeTasks;

  return (
    <section
      data-testid="bot-active-tasks-shelf"
      className="mb-2 overflow-hidden rounded-xl border border-border bg-card"
    >
      <button
        type="button"
        onClick={() => props.onExpandedChange(!props.expanded)}
        aria-expanded={props.expanded}
        className="flex h-10 w-full cursor-pointer items-center gap-2.5 px-4 text-left text-[13px] transition-colors hover:bg-muted/30"
      >
        <StatusDot tone={summary.needsInput ? "attention" : "ok"} />
        <span className="shrink-0 font-medium text-foreground">
          {summary.lead || "Recent tasks"}
        </span>
        <span className="min-w-0 flex-1 truncate text-muted-foreground">{summary.titles}</span>
        {props.expanded ? (
          <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
        ) : (
          <ChevronUpIcon className="size-4 shrink-0 text-muted-foreground" />
        )}
      </button>

      {props.expanded ? (
        <div className="max-h-[46vh] divide-y divide-border overflow-y-auto border-t border-border">
          {visible.map((task) => (
            <TaskRow
              // Remount when a message focuses this task, so its trace opens.
              key={props.focusTaskId === task.id ? `${task.id}:focus` : task.id}
              botId={props.botId}
              task={task}
              computers={props.computers}
              initialPanel={props.focusTaskId === task.id ? "trace" : null}
              busy={props.busy}
              onSteer={(text) => props.onSteer(task, text)}
              onStop={() => props.onStop(task)}
            />
          ))}
          {props.finishedTasks.length > 0 && !focusedFinished ? (
            <div className="px-4 py-2">
              <TextAction onClick={() => setShowFinished((prev) => !prev)}>
                {showFinished ? "Hide finished" : `Show finished (${props.finishedTasks.length})`}
              </TextAction>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
