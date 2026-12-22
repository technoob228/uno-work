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
import {
  burstProgressMetrics,
  formatQueuePositionLabel,
  rollupBotTasksAndBursts,
  taskQueuePosition,
} from "../../uno2/botBursts.logic";
import { formatDuration, formatRelativeTime } from "../../uno2/botSchedules.logic";
import { isActiveBotTask } from "../../uno2/fluidBotsApi";
import { sanitizeHumanTaskText } from "../../uno2/humanTasksApi";
import type {
  BotBurst,
  BotChoiceOption,
  BotTask,
  ConnectedComputer,
  TaskTraceEntry,
} from "../../uno2/types";
import { handLabel, useTaskTrace } from "../../uno2/useUno2Data";
import { BotBurstRowCard } from "./BotBurstCard";
import { ChoiceOptions, choiceAnswer } from "./BotCards";
import { withContentKeys } from "./BotMessageContent";
import { StatusDot, TextAction } from "./uno2Layout";

export const TASK_STATUS_LABEL: Readonly<Record<BotTask["status"], string>> = {
  // Waiting for room in Uno cloud (up to 10 minutes): a calm line, not a problem.
  queued: "Waiting in line",
  running: "Running",
  waiting_user: "Needs input",
  done: "Done",
  failed: "Failed",
  cancelled: "Stopped",
};

const PROVIDER_NAMES: Readonly<Record<string, string>> = {
  gemini: "Antigravity",
  antigravity: "Antigravity",
  anthropic: "Claude",
  openai: "OpenAI",
  openrouter: "OpenRouter",
  uno: "Uno AI",
  "uno-spark-ai": "Uno AI",
  "uno-ai-sources": "Uno AI",
};

/** Clean human label for a model id (e.g. `anthropic/claude-opus-5.5` → `Opus 5.5`). */
export function friendlyModelLabel(model?: string): string | null {
  const raw = model?.trim() ?? "";
  if (!raw) return null;
  const m = raw.toLowerCase();
  const opus = m.match(/opus[-_ ]?(\d+)[.-](\d+)/);
  if (opus) return `Opus ${opus[1]}.${opus[2]}`;
  if (m.includes("opus")) return "Opus";
  const fable = m.match(/fable[-_ ]?(\d+)[.-](\d+)/);
  if (fable) return `Fable ${fable[1]}.${fable[2]}`;
  if (m.includes("fable")) return "Fable";
  const neon = m.match(/neon[-_ ]?(\d+)[.-](\d+)/);
  if (neon) return `Neon ${neon[1]}.${neon[2]}`;
  if (m.includes("neon")) return "Neon";
  if (m.includes("carbon")) return "Carbon";
  if (m.includes("hydrogen")) return "Hydrogen";
  if (m.includes("orchestrator")) return "Orchestrator";
  if (m.includes("claude")) return "Claude";
  if (m.includes("gemini")) return "Gemini";
  const gpt = m.match(/gpt[-_ ]?(\d+(?:\.\d+)?(?:[-_ ][a-z]+)?)/);
  if (gpt) {
    const tail = (gpt[1] ?? "")
      .replace(/[-_]/g, " ")
      .replace(/\b([a-z])/g, (ch) => ch.toUpperCase());
    return `GPT-${tail}`;
  }
  if (m.startsWith("openai/")) return "OpenAI";
  if (m.includes("grok")) return "Grok";
  return null;
}

/** `gemini` → Gemini, `anthropic/claude-opus-5.5` → Opus 5.5; prefers the real model over generic gateway names. */
export function providerLabel(provider: string, model?: string): string {
  const friendly = friendlyModelLabel(model);
  if (friendly) return friendly;
  return PROVIDER_NAMES[provider] ?? provider.charAt(0).toUpperCase() + provider.slice(1);
}

/** The collapsed bar's two parts: `1 needs input` / `Залп: 2/6 готово` and titles that matter most. */
export function summarizeTaskBar(
  tasks: readonly BotTask[],
  bursts: readonly BotBurst[] = [],
): {
  readonly lead: string;
  readonly titles: string;
  readonly needsInput: boolean;
} {
  const rolled = rollupBotTasksAndBursts(tasks, bursts, { surfaceWaitingChildren: true });
  const runningBursts = rolled.bursts.filter((entry) => entry.burst.running > 0);
  const waiting = rolled.standaloneTasks.filter((task) => task.status === "waiting_user");
  const runningStandalone = rolled.standaloneTasks.filter((task) => task.status !== "waiting_user");
  const parts: string[] = [];
  if (waiting.length > 0) parts.push(`${waiting.length} needs input`);
  if (runningBursts.length === 1 && runningStandalone.length === 0) {
    parts.push(burstProgressMetrics(runningBursts[0]!.burst).label);
  } else {
    const activeCount = runningStandalone.length + runningBursts.length;
    if (activeCount > 0) parts.push(`${activeCount} active`);
  }
  const titleParts = [
    ...waiting.map((task) => task.title),
    ...runningBursts.map((entry) => entry.burst.title),
    ...runningStandalone.map((task) => task.title),
  ];
  return {
    lead: parts.join(", "),
    titles: titleParts.join(", "),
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

function humanizeTraceText(text: string, computers: readonly ConnectedComputer[] = []): string {
  const sanitized = sanitizeHumanTaskText(text) ?? text;
  return sanitized.replace(/\bcomputer:(\d+)\b/g, (match) => handLabel(match, computers));
}

function TraceStepRow(props: {
  readonly entry: TaskTraceEntry;
  readonly computers?: readonly ConnectedComputer[] | undefined;
}) {
  const { entry } = props;
  const [commandExpanded, setCommandExpanded] = useState(false);
  const [outputExpanded, setOutputExpanded] = useState(false);
  const meta = traceStepMeta(entry, props.computers);
  const failed = entry.kind === "error" || (entry.exit_code ?? 0) !== 0;
  const longCommand = Boolean(
    entry.command && (entry.command.length > 80 || entry.command.includes("\n")),
  );
  const longOutput = Boolean(
    entry.output && (entry.output.length > 180 || entry.output.split("\n").length > 3),
  );
  return (
    <li className="flex gap-3">
      <span className="mt-px grid size-5 shrink-0 place-items-center rounded-full border border-border text-[10px] tabular-nums text-muted-foreground">
        {entry.step}
      </span>
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-foreground">
          {humanizeTraceText(traceStepTitle(entry), props.computers)}
        </p>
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
          <div className="mt-1.5">
            <code
              className={cn(
                "block rounded-md bg-muted px-2 py-1 font-mono text-[11.5px] text-foreground/85",
                commandExpanded ? "whitespace-pre-wrap [overflow-wrap:anywhere]" : "truncate",
              )}
            >
              {entry.command}
            </code>
            {longCommand ? (
              <button
                type="button"
                onClick={() => setCommandExpanded((prev) => !prev)}
                className="mt-1 cursor-pointer text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              >
                {commandExpanded ? "Collapse command" : "Show full command"}
              </button>
            ) : null}
          </div>
        ) : null}
        {entry.output ? (
          <div className="mt-1">
            <p
              className={cn(
                "whitespace-pre-wrap font-mono text-[11.5px] leading-relaxed text-muted-foreground [overflow-wrap:anywhere]",
                !outputExpanded && "line-clamp-3",
              )}
            >
              {humanizeTraceText(entry.output, props.computers)}
            </p>
            {longOutput ? (
              <button
                type="button"
                onClick={() => setOutputExpanded((prev) => !prev)}
                className="mt-1 cursor-pointer text-[11px] text-muted-foreground transition-colors hover:text-foreground"
              >
                {outputExpanded ? "Show less" : "Show full output"}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** Pure step list — rendered by the live timeline and by tests. */
export function TraceSteps(props: {
  readonly entries: readonly TaskTraceEntry[];
  readonly computers?: readonly ConnectedComputer[];
}) {
  if (props.entries.length === 0) {
    return <p className="text-xs text-muted-foreground">No steps yet.</p>;
  }
  const keyed = withContentKeys(
    props.entries,
    (entry) => `${entry.step}-${entry.kind}-${entry.at ?? ""}-${entry.label ?? ""}`,
  );
  return (
    <ol className="flex flex-col gap-3" data-testid="bot-task-trace">
      {keyed.map(({ key, item: entry }) => (
        <TraceStepRow key={key} entry={entry} computers={props.computers} />
      ))}
    </ol>
  );
}

export function TaskTraceTimeline(props: {
  readonly botId: string;
  readonly taskId: string;
  readonly active: boolean;
  readonly computers: readonly ConnectedComputer[];
}) {
  const trace = useTaskTrace(props.botId, props.taskId, true, { active: props.active });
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
    try {
      await props.onSend(value);
      setText("");
    } catch {
      // Keep the draft in the input when sending fails.
    }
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
        className="h-8 shrink-0 cursor-pointer rounded-lg border border-border bg-background px-3 text-xs font-medium text-foreground transition-colors hover:bg-muted disabled:cursor-default disabled:opacity-50"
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
  readonly suppressAutoAnswer: boolean;
  readonly busy: boolean;
  readonly onSteer: (text: string) => Promise<void>;
  readonly onStop: () => Promise<void>;
}) {
  const { task } = props;
  const waiting = task.status === "waiting_user";
  const [panel, setPanel] = useState<Panel>(
    props.initialPanel ?? (waiting && !props.suppressAutoAnswer ? "answer" : null),
  );
  const toggle = (next: Exclude<Panel, null>) => setPanel((prev) => (prev === next ? null : next));
  const active = isActiveBotTask(task);
  const steeringQueue = withContentKeys(task.steering_queue ?? [], (item) => item);
  const cleanSummary = sanitizeHumanTaskText(task.summary);
  const queueLabel = formatQueuePositionLabel(taskQueuePosition(task));
  const statusLabel = queueLabel ?? TASK_STATUS_LABEL[task.status];
  const meta = [
    statusLabel,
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
            {cleanSummary && !waiting
              ? ` · ${humanizeTraceText(cleanSummary, props.computers)}`
              : ""}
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
          {steeringQueue.length > 0 ? (
            <div className="mb-3 space-y-1 text-xs text-muted-foreground">
              {steeringQueue.map(({ key, item }) => (
                <p key={key}>You: {item}</p>
              ))}
            </div>
          ) : null}
          <TaskTraceTimeline
            botId={props.botId}
            taskId={task.id}
            active={active}
            computers={props.computers}
          />
        </div>
      ) : null}
    </div>
  );
}

export function ActiveTasksBar(props: {
  readonly botId: string;
  readonly botName?: string;
  readonly botEmoji?: string;
  readonly activeTasks: readonly BotTask[];
  readonly finishedTasks: readonly BotTask[];
  readonly bursts?: readonly BotBurst[] | undefined;
  readonly computers: readonly ConnectedComputer[];
  readonly expanded: boolean;
  readonly onExpandedChange: (expanded: boolean) => void;
  readonly focusTaskId: string | null;
  readonly focusNonce?: number | undefined;
  /** Tasks whose unanswered choice card is already shown in the latest chat message. */
  readonly inlineChoiceTaskIds?: ReadonlySet<string> | undefined;
  readonly busy: boolean;
  readonly onSteer: (task: BotTask, text: string) => Promise<void>;
  readonly onStop: (task: BotTask) => Promise<void>;
  readonly onCloseOrCancelBurst?:
    | ((burstId: string, mode: "close" | "cancel", fallbackTaskIds: readonly string[]) => void)
    | undefined;
}) {
  const [showFinished, setShowFinished] = useState(false);
  const activeBursts = (props.bursts ?? []).filter((burst) => burst.status === "running");
  const focusedFinished =
    props.focusTaskId !== null && props.finishedTasks.some((task) => task.id === props.focusTaskId);
  if (props.activeTasks.length === 0 && activeBursts.length === 0 && !focusedFinished) return null;

  const summary = summarizeTaskBar(props.activeTasks, activeBursts);
  const focusedFinishedTask = focusedFinished
    ? props.finishedTasks.find((task) => task.id === props.focusTaskId)
    : undefined;
  const barDotTone: "ok" | "attention" | "off" =
    props.activeTasks.length > 0 || activeBursts.length > 0
      ? summary.needsInput
        ? "attention"
        : "ok"
      : focusedFinishedTask?.status === "failed"
        ? "attention"
        : focusedFinishedTask?.status === "cancelled"
          ? "off"
          : "ok";
  const finishedShown = showFinished || focusedFinished;
  const visibleTasks = finishedShown
    ? [...props.activeTasks, ...props.finishedTasks]
    : props.activeTasks;
  const visibleBursts = finishedShown ? (props.bursts ?? []) : activeBursts;
  const rolled = rollupBotTasksAndBursts(visibleTasks, visibleBursts, {
    surfaceWaitingChildren: true,
  });
  const focusedTaskInBurst = props.focusTaskId
    ? visibleTasks.find((task) => task.id === props.focusTaskId && Boolean(task.burst_id))
    : undefined;
  const standaloneRows = focusedTaskInBurst
    ? rolled.standaloneTasks.some((task) => task.id === focusedTaskInBurst.id)
      ? rolled.standaloneTasks
      : [focusedTaskInBurst, ...rolled.standaloneTasks]
    : rolled.standaloneTasks;

  return (
    <section
      data-testid="bot-active-tasks-shelf"
      className="mb-2 overflow-hidden rounded-xl border border-border bg-card"
    >
      <button
        type="button"
        onClick={() => props.onExpandedChange(!props.expanded)}
        aria-expanded={props.expanded}
        className="flex h-10 w-full cursor-pointer items-center gap-2.5 px-4 text-left text-[13px] transition-colors hover:bg-muted"
      >
        <StatusDot tone={barDotTone} />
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
          {rolled.bursts.map((group) => (
            <BotBurstRowCard
              key={`burst:${group.burst.id}`}
              botId={props.botId}
              botName={props.botName ?? props.botId}
              botEmoji={props.botEmoji ?? ""}
              burst={group.burst}
              compact
              initialSlices={group.tasks.length > 0 ? group.tasks : undefined}
              busy={props.busy}
              onCloseOrCancel={
                props.onCloseOrCancelBurst
                  ? (mode) =>
                      props.onCloseOrCancelBurst?.(
                        group.burst.id,
                        mode,
                        group.tasks.map((task) => task.id),
                      )
                  : undefined
              }
            />
          ))}
          {standaloneRows.map((task) => (
            <TaskRow
              // Remount when a message focuses this task (including re-clicks), so its trace opens.
              key={
                props.focusTaskId === task.id
                  ? `${task.id}:focus:${props.focusNonce ?? 0}`
                  : task.id
              }
              botId={props.botId}
              task={task}
              computers={props.computers}
              initialPanel={props.focusTaskId === task.id ? "trace" : null}
              suppressAutoAnswer={props.inlineChoiceTaskIds?.has(task.id) ?? false}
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
