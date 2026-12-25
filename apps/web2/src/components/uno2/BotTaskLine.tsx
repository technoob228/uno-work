/**
 * The one line about a bot's tasks under its message box. It never opens
 * anything over the conversation: a click shows the tasks in the right panel,
 * the very task when the line names one. A failure and a result are news until
 * their row or their page has been on screen, however the panel was opened.
 *
 * What the line says is worked out in `useTaskLine`: the bot's face on top of
 * the chat shows the same (`workFaceState`).
 *
 * @module components/uno2/BotTaskLine
 */
import { CheckIcon, ChevronRightIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { cn } from "../../lib/utils";
import type { TaskAppGroup } from "../../uno2/taskApp.logic";
import {
  BOT_TELLS_MS,
  describeTaskLine,
  freshFailures,
  freshResults,
  newsOnScreen,
  readSeen,
  rememberSeen,
  type TaskEnd,
  type TaskLine,
  type TaskNews,
  type TasksOnScreen,
  untoldResults,
} from "../../uno2/taskLine.logic";
import { StatusDot } from "./uno2Layout";

/** Which news of this bot the person has already looked at, kept on this device. */
function useSeen(news: TaskNews, botId: string) {
  const [seen, setSeen] = useState(() => ({ botId, ids: readSeen(news, botId) }));
  const remember = (looked: readonly string[], again: readonly string[]) =>
    setSeen(({ ids }) => ({
      botId,
      ids: rememberSeen(news, botId, new Set([...readSeen(news, botId), ...ids]), looked, again),
    }));
  return [seen.botId === botId ? seen.ids : readSeen(news, botId), remember] as const;
}

const NO_ENDS: readonly TaskEnd[] = [];

/** What there is to say of the bot's tasks now; null when nothing. */
export function useTaskLine(props: {
  readonly botId: string;
  /** The bot's tasks in Now: the same rows its list shows. */
  readonly now: readonly TaskAppGroup[];
  /** Finished tasks the chat has no words about (`endsWithoutWords`). */
  readonly ends?: readonly TaskEnd[];
  readonly shown: TasksOnScreen;
}): TaskLine | null {
  const { botId, now, shown, ends = NO_ENDS } = props;
  const [seenFailed, rememberFailed] = useSeen("failed", botId);
  const [seenReady, rememberReady] = useSeen("ready", botId);
  const nowMs = Date.now();
  const failures = freshFailures(now, seenFailed, nowMs);
  const untold = untoldResults(ends, seenReady, nowMs);
  const results = [...freshResults(now, seenReady), ...untold];

  const failedKey = newsOnScreen(failures, shown).join();
  const readyKey = newsOnScreen(results, shown).join();
  // Asked for a correction, it runs once more: its next result is news again.
  const againKey = now
    .filter(({ task, outcome }) => outcome.state === "working" && seenReady.has(task.id))
    .map(({ task }) => task.id)
    .join();
  useEffect(() => {
    if (failedKey) rememberFailed(failedKey.split(","), []);
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only what came on screen matters
  }, [botId, failedKey]);
  useEffect(() => {
    if (readyKey || againKey) {
      rememberReady(readyKey ? readyKey.split(",") : [], againKey ? againKey.split(",") : []);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- only what came on screen matters
  }, [botId, readyKey, againKey]);

  // The bot usually tells of a finished task itself in a few seconds: look again after that.
  const [, lookAgain] = useState(0);
  const nextAt = Math.min(
    ...ends.map(({ atMs }) => atMs + BOT_TELLS_MS).filter((tellsBy) => tellsBy > nowMs),
  );
  useEffect(() => {
    if (!Number.isFinite(nextAt)) return;
    const timer = window.setTimeout(() => lookAgain((turn) => turn + 1), nextAt - Date.now() + 50);
    return () => window.clearTimeout(timer);
  }, [nextAt]);

  const line = describeTaskLine(now, failures, results);
  return line && untold.length > 0 ? { ...line, tellsOver: true } : line;
}

export function BotTaskLine(props: {
  readonly line: TaskLine | null;
  readonly onOpen: () => void;
  /** Opens the one task the line names; without it the list opens. */
  readonly onOpenTask?: (taskId: string) => void;
}) {
  const { line } = props;
  if (!line) return null;
  const { taskId } = line;
  const more = line.more.join(" · ");
  return (
    <button
      type="button"
      onClick={() => (taskId && props.onOpenTask ? props.onOpenTask(taskId) : props.onOpen())}
      title={more ? `${line.text} · ${more}` : line.text}
      data-testid="bot-task-line"
      data-tone={line.tone}
      // ui-primitives-ok: a line of text that opens the panel
      className={cn(
        "flex h-6 min-w-0 cursor-pointer items-center gap-1.5 rounded-md px-1 text-left text-xs transition-colors hover:text-foreground",
        line.tone === "quiet" ? "text-muted-foreground" : "text-foreground",
        line.tone === "attention" && "font-medium",
      )}
    >
      {line.tone === "attention" ? <StatusDot tone="attention" /> : null}
      {line.tone === "ready" ? (
        <CheckIcon aria-hidden className="size-3.5 shrink-0 text-success" />
      ) : null}
      <span className="min-w-0 truncate">{line.text}</span>
      {more ? (
        <span
          className={cn(
            "font-normal text-muted-foreground max-sm:hidden",
            // Words of the service (why it is paused) may be long, a count never is.
            more.length > 24 ? "min-w-0 truncate" : "shrink-0",
          )}
        >
          · {more}
        </span>
      ) : null}
      <ChevronRightIcon className="size-3.5 shrink-0" />
    </button>
  );
}
