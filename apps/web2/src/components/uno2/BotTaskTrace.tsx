/**
 * The task line under the bot's message box and each task's step timeline.
 *
 * - Collapsed: ONE line in plain words (`uno2/taskLine.logic`) — faint while the
 *   bot works, noticeable when it needs an answer or a task failed, gone when idle.
 * - Expanded: a list over the conversation (it never pushes the text); each task offers `Answer` (with the task's
 *   own options) while it waits for you, `Change` / `Stop` while it runs, and
 *   `Steps` everywhere.
 * - Steps: a calm chronological timeline — step, friendly label, where it ran
 *   (Cloud sandbox, uno-work, Mac), the command, exit code, duration and a
 *   short output preview. Never raw JSON.
 *
 * @module components/uno2/BotTaskTrace
 */
import { ChevronDownIcon } from "lucide-react";
import { type FormEvent, useEffect, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import {
  formatQueuePositionLabel,
  rollupBotTasksAndBursts,
  taskQueuePosition,
} from "../../uno2/botBursts.logic";
import { formatDuration, formatRelativeTime } from "../../uno2/botSchedules.logic";
import { isActiveBotTask } from "../../uno2/fluidBotsApi";
import { sanitizeHumanTaskText } from "../../uno2/humanTasksApi";
import {
  describeTaskLine,
  freshFailures,
  readSeenFailures,
  rememberSeenFailures,
} from "../../uno2/taskLine.logic";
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
  const cleanSummary = sanitizeHumanTaskText(task.summary, task.title);
  const queueLabel = formatQueuePositionLabel(taskQueuePosition(task));
  const statusLabel = queueLabel ?? TASK_STATUS_LABEL[task.status];
  const meta = [statusLabel, formatRelativeTime(task.updated_at)].filter(Boolean).join(" · ");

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
              Change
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
            Steps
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
  /** The list opens in the right panel, not above the line: a click is "seen". */
  readonly opensPanel?: boolean | undefined;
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
  const { botId, expanded, onExpandedChange } = props;
  const [seen, setSeen] = useState(() => ({ botId, ids: readSeenFailures(botId) }));
  const seenIds = seen.botId === botId ? seen.ids : readSeenFailures(botId);
  const failures = freshFailures(props.finishedTasks, seenIds, Date.now());
  const activeBursts = (props.bursts ?? []).filter((burst) => burst.status === "running");
  const line = describeTaskLine(props.activeTasks, activeBursts, failures);
  // A finished task opened from its message in the chat, for as long as the list is open.
  const focusedFinished =
    expanded && !failures.some((task) => task.id === props.focusTaskId)
      ? props.finishedTasks.find((task) => task.id === props.focusTaskId)
      : undefined;
  const visible = line !== null || focusedFinished !== undefined;

  // The last task ended with the list open: the next one starts folded again.
  const wasVisibleRef = useRef(visible);
  useEffect(() => {
    if (wasVisibleRef.current && !visible && expanded) onExpandedChange(false);
    wasVisibleRef.current = visible;
  }, [visible, expanded, onExpandedChange]);

  if (!visible) return null;

  const toggle = () => {
    // Opened in the panel, or here and closed again: the person has seen what failed.
    if ((expanded || props.opensPanel) && failures.length > 0) {
      const ids = failures.map((task) => task.id);
      setSeen({ botId, ids: rememberSeenFailures(botId, seenIds, ids) });
    }
    onExpandedChange(!expanded);
  };
  const attention = line?.tone === "attention";
  const rolled = rollupBotTasksAndBursts(props.activeTasks, activeBursts, {
    surfaceWaitingChildren: true,
  });
  const focusedInBurst = props.activeTasks.find(
    (task) => task.id === props.focusTaskId && Boolean(task.burst_id),
  );
  const extraRows = [focusedFinished, focusedInBurst, ...failures].filter(
    (task): task is BotTask => task !== undefined,
  );
  const rows = [
    ...extraRows.filter((task) => !rolled.standaloneTasks.some((row) => row.id === task.id)),
    ...rolled.standaloneTasks,
  ];

  return (
    <section
      data-testid="bot-active-tasks-shelf"
      data-tone={line?.tone ?? "quiet"}
      className="flex min-w-0 items-center"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return;
        event.stopPropagation();
        toggle();
      }}
    >
      <button
        type="button"
        onClick={toggle}
        aria-expanded={expanded}
        className={cn(
          "flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs transition-colors hover:text-foreground",
          attention ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {attention ? <StatusDot tone="attention" /> : null}
        <span className="min-w-0 truncate" data-testid="bot-task-line">
          {line?.text ?? focusedFinished?.title}
        </span>
        <ChevronDownIcon
          className={cn("size-3.5 shrink-0 transition-transform", !expanded && "rotate-180")}
        />
      </button>

      {props.expanded ? (
        // Over the conversation, never pushing it: the text being read stays put.
        <div
          className="absolute inset-x-0 bottom-full z-30 mb-2 max-h-[46vh] divide-y divide-border overflow-y-auto rounded-xl border border-border bg-popover text-sm text-foreground shadow-lg"
          data-testid="bot-tasks-list"
        >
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
          {rows.map((task) => (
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
        </div>
      ) : null}
    </section>
  );
}
