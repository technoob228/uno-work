/**
 * What a chat's agent left running after its turn: background agents,
 * commands, monitors ("In the background", T71, Misha 24.11: "it told me Ready
 * though it hasn't finished the work").
 *
 * All of it ends with the agent's process. The agent had said "I'll tell you
 * when it's done", and then nobody told either the person or the agent that it
 * won't be: the chat read as Ready and stayed silent (23.12). So whenever a
 * process goes, the chat says what went with it, and the agent hears of it
 * with its next message ({@link backgroundStoppedNote}).
 */
import {
  CommandId,
  EventId,
  type ProviderRuntimeEvent,
  type ThreadBackgroundWork,
  type ThreadId,
} from "@t3tools/contracts";
import { UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import {
  BACKGROUND_STOPPED_ACTIVITY_KIND,
  BACKGROUND_STOPPED_NOTE,
} from "@t3tools/shared/turnErrorRetry";
import { Cause, Effect, Option } from "effect";
import * as crypto from "node:crypto";

import {
  endBackgroundTasks,
  getSessionActivity,
  takeBackgroundLostWithHarness,
} from "../provider/sessionActivity.ts";
import { systemCommandOrigin } from "./commandOrigin.ts";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "./Services/ProjectionSnapshotQuery.ts";

export const BACKGROUND_ENDED_WITH_AGENT_SUMMARY =
  "The agent's process ended, and what it had left running in the background ended with it.";
export const BACKGROUND_ENDED_BY_REPLACING_SUMMARY =
  "The agent was restarted, and what it had left running in the background was stopped.";
export const BACKGROUND_ENDED_WITH_SERVER_SUMMARY =
  "Uno Work restarted, and what the agent had left running in the background was stopped.";

/** Runtime events after which the background work of a chat may have changed. */
const BACKGROUND_WORK_EVENT_TYPES: ReadonlySet<string> = new Set([
  "turn.started",
  "turn.completed",
  "task.started",
  "task.completed",
  // A replaced agent starts with nothing left running (backgroundEndsWithReplacedAgent).
  "session.started",
  "session.exited",
]);

/** From the harness's task events; null: nothing. */
export function backgroundWorkOf(activity: {
  readonly backgroundTaskCount: number;
  readonly oldestBackgroundTaskMs?: number | undefined;
}): ThreadBackgroundWork | null {
  if (activity.backgroundTaskCount <= 0 || activity.oldestBackgroundTaskMs === undefined) {
    return null;
  }
  return {
    count: activity.backgroundTaskCount,
    since: new Date(activity.oldestBackgroundTaskMs).toISOString(),
  };
}

// ── What the agent does not know yet ────────────────────────────────────

/** Chats whose agent still believes its background work runs. In memory: a hint, not a promise. */
const unaware = new Set<string>();

export const backgroundStopped = (threadId: string): void => {
  unaware.add(threadId);
};

/** For the agent alone, once, at the end of the next message to it; "" when there is nothing to say. */
export const backgroundStoppedNote = (threadId: string): string =>
  unaware.delete(threadId) ? `\n\n${UNO_WORK_NOTE_PREFIX}${BACKGROUND_STOPPED_NOTE}` : "";

/**
 * A new mode, model or folder takes a new process. For the chat to show what
 * goes with the old one; undefined when nothing does. The mark goes with the
 * new agent's first event.
 */
export const backgroundEndsWithReplacedAgent = (threadId: ThreadId) => {
  if (!endBackgroundTasks(threadId)) return undefined;
  backgroundStopped(threadId);
  return backgroundStoppedLine(threadId, BACKGROUND_ENDED_BY_REPLACING_SUMMARY);
};

// ── On the chat ─────────────────────────────────────────────────────────

/** A line in the chat that its background work is gone. */
export const backgroundStoppedLine = (threadId: ThreadId, summary: string) => {
  const createdAt = new Date().toISOString();
  return {
    type: "thread.activity.append" as const,
    commandId: CommandId.make(`background-work-stopped:${crypto.randomUUID()}`),
    threadId,
    activity: {
      id: EventId.make(crypto.randomUUID()),
      tone: "info" as const,
      kind: BACKGROUND_STOPPED_ACTIVITY_KIND,
      summary,
      payload: {},
      turnId: null,
      createdAt,
    },
    createdAt,
  };
};

/**
 * Written on the chat when it changes, so the sidebar shows it under Working,
 * not Ready, and a message still goes in at once (the turn is over). The last
 * value written per chat is kept here: a chat's first event after a start reads
 * what is on it.
 */
export const makeBackgroundWorkOnChats = (deps: {
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly query: Pick<ProjectionSnapshotQueryShape, "getShellSnapshot" | "getThreadShellById">;
  readonly commandId: (event: ProviderRuntimeEvent) => CommandId;
}) => {
  const { engine, query } = deps;
  const written = new Map<string, string>();
  const keyOf = (work: ThreadBackgroundWork | null) =>
    work === null ? "none" : `${work.count}|${work.since}`;

  const sync = (event: ProviderRuntimeEvent) =>
    Effect.gen(function* () {
      if (!BACKGROUND_WORK_EVENT_TYPES.has(event.type)) return;
      if (event.type === "session.exited" && takeBackgroundLostWithHarness(event.threadId)) {
        backgroundStopped(event.threadId);
        yield* engine.dispatch(
          backgroundStoppedLine(event.threadId, BACKGROUND_ENDED_WITH_AGENT_SUMMARY),
        );
      }
      const backgroundWork = backgroundWorkOf(getSessionActivity(event.threadId));
      const key = keyOf(backgroundWork);
      let before = written.get(event.threadId);
      if (before === undefined) {
        const thread = Option.getOrNull(yield* query.getThreadShellById(event.threadId));
        if (thread === null) return;
        before = keyOf(thread.backgroundWork ?? null);
      }
      if (before === key) return;
      written.set(event.threadId, key);
      yield* engine.dispatch(
        {
          type: "thread.background-work.set",
          commandId: deps.commandId(event),
          threadId: event.threadId,
          backgroundWork,
          createdAt: new Date().toISOString(),
        },
        { origin: systemCommandOrigin("provider-runtime-ingestion", "background work") },
      );
    });

  /**
   * No harness outlives the daemon, and its background work goes with it: a
   * mark still on a chat at start is left over (T71). Who had one was read
   * before this (undeliveredMessages.ts), and is told or goes on.
   */
  const clearLeftOver = query.getShellSnapshot().pipe(
    Effect.flatMap((shell) =>
      Effect.forEach(
        shell.threads.filter((thread) => thread.backgroundWork != null),
        (thread) =>
          engine
            .dispatch(
              {
                type: "thread.background-work.set",
                commandId: CommandId.make(`background-work-cleared:${crypto.randomUUID()}`),
                threadId: thread.id,
                backgroundWork: null,
                createdAt: new Date().toISOString(),
              },
              { origin: systemCommandOrigin("provider-runtime-ingestion", "daemon start") },
            )
            .pipe(Effect.ignore),
        { discard: true },
      ),
    ),
    Effect.catchCause((cause) =>
      Effect.logWarning("provider runtime ingestion: couldn't clear leftover background work", {
        cause: Cause.pretty(cause),
      }),
    ),
  );

  return { sync, clearLeftOver };
};
