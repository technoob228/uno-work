/**
 * A task's step timeline: calm and chronological. Step, friendly label, where
 * it ran (Cloud sandbox, uno-work, Mac), the command, exit code, duration and a
 * short output preview. Never raw JSON.
 *
 * @module components/uno2/BotTaskTrace
 */
import { useState } from "react";

import { cn } from "../../lib/utils";
import { formatDuration } from "../../uno2/botSchedules.logic";
import { sanitizeHumanTaskText } from "../../uno2/humanTasksApi";
import type { BotTask, ConnectedComputer, TaskTraceEntry } from "../../uno2/types";
import { handLabel, useTaskTrace } from "../../uno2/useUno2Data";
import { withContentKeys } from "./BotMessageContent";
import { StatusDot } from "./uno2Layout";

export const TASK_STATUS_LABEL: Readonly<Record<BotTask["status"], string>> = {
  // Waiting for room in Uno cloud (up to 10 minutes): a calm line, not a problem.
  queued: "Waiting in line",
  running: "Running",
  waiting_user: "Needs input",
  done: "Done",
  failed: "Didn't finish",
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
  /** Its place in the list: `entry.step` is the engine's turn, several rows share one. */
  readonly place: number;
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
        {props.place}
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
      {keyed.map(({ key, item: entry }, index) => (
        <TraceStepRow key={key} entry={entry} place={index + 1} computers={props.computers} />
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
