/**
 * InboxService — keeps the Inbox of this computer and pushes it to windows.
 *
 * - Listens to the orchestration events (`inboxAgentEvents.ts`): a finished
 *   turn, an approval or a question the agent waits on, a failed chat.
 * - Takes posts from apps (App API `POST /v1/notify`) and from built-in parts
 *   of Uno (Office: "Boris commented on report.docx").
 * - Persists the list in the daemon's state dir (`inbox.json`, 0600), so it
 *   survives restarts, and wakes snoozed items when their time comes.
 */
import type {
  InboxItemKind,
  InboxSnapshot,
  InboxSource,
  InboxUpdateInput,
  OrchestrationEvent,
  OrchestrationThreadShell,
  ThreadId,
} from "@t3tools/contracts";
import { Context, Duration, Effect, Layer, Option, PubSub, Ref, Schedule, Stream } from "effect";
import { randomBytes } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

import { lastAssistantAnswer } from "../appSdk/appTasks.ts";
import { ServerConfig } from "../config.ts";
import { AssistantPushService } from "../manager/Services/AssistantPush.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  INITIAL_INBOX_AGENT_STATE,
  agentItemBody,
  answerItemBody,
  callItemBody,
  inboxAnswerGroupKey,
  inboxCallGroupKey,
  inboxGroupKey,
  trackInboxAgentEvent,
  type InboxAgentAction,
  type InboxAgentTrackerState,
} from "./inboxAgentEvents.ts";
import {
  InboxInputError,
  addToInbox,
  applyInboxUpdate,
  parseStoredItems,
  prune,
  toSnapshot,
  wakeSnoozed,
  type InboxPost,
  type StoredInboxItem,
} from "./inboxModel.ts";
import { inboxPendingAction, inboxPendingGroupKey } from "./inboxPendingForYou.ts";

const WAKE_CHECK_EVERY = Duration.seconds(20);
const WRITE_DEBOUNCE_MS = 250;
const DONE_DETAIL_MAX = 160;

export class InboxUpdateError extends Error {
  readonly _tag = "InboxUpdateError";
}

export interface InboxServiceShape {
  readonly snapshot: Effect.Effect<InboxSnapshot>;
  /** Every change, as a whole new list. */
  readonly changes: Stream.Stream<InboxSnapshot>;
  readonly update: (input: InboxUpdateInput) => Effect.Effect<InboxSnapshot, InboxUpdateError>;
  /** Apps and built-in parts of Uno tell the person something. */
  readonly post: (post: InboxPost) => Effect.Effect<StoredInboxItem>;
}

export class InboxService extends Context.Service<InboxService, InboxServiceShape>()(
  "t3/inbox/InboxService",
) {}

async function readItems(filePath: string): Promise<StoredInboxItem[]> {
  try {
    return parseStoredItems(JSON.parse(await readFile(filePath, "utf8")));
  } catch {
    return [];
  }
}

async function writeItems(filePath: string, items: ReadonlyArray<StoredInboxItem>) {
  await mkdir(path.dirname(filePath), { recursive: true });
  const temp = `${filePath}.${randomBytes(6).toString("hex")}.tmp`;
  await writeFile(temp, JSON.stringify({ version: 1, items }), { mode: 0o600 });
  await rename(temp, filePath);
}

function doneDetail(text: string | null): string | null {
  if (!text) return null;
  const line = text
    .replace(/[`*_#>]+/g, "")
    .split("\n")
    .map((part) => part.trim())
    .find((part) => part.length > 0);
  if (!line) return null;
  return line.length > DONE_DETAIL_MAX ? `${line.slice(0, DONE_DETAIL_MAX - 1)}…` : line;
}

const agentSource = (threadId: ThreadId, title: string): InboxSource => ({
  kind: "agent",
  id: threadId,
  name: title,
  icon: null,
});

export const makeInboxService = (options: { readonly filePath?: string } = {}) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const engine = yield* OrchestrationEngineService;
    const projections = yield* ProjectionSnapshotQuery;
    // Optional: wirings without the manager layer (tests).
    const push = Option.getOrNull(yield* Effect.serviceOption(AssistantPushService));
    const filePath = options.filePath ?? path.join(config.stateDir, "inbox.json");

    const initial = prune(yield* Effect.promise(() => readItems(filePath)), Date.now());
    const itemsRef = yield* Ref.make<ReadonlyArray<StoredInboxItem>>(initial);
    const changes = yield* PubSub.unbounded<InboxSnapshot>();

    // Writes are coalesced: a burst of events is one write.
    let writeTimer: ReturnType<typeof setTimeout> | null = null;
    let writing: Promise<void> = Promise.resolve();
    const scheduleWrite = () => {
      if (writeTimer !== null) return;
      writeTimer = setTimeout(() => {
        writeTimer = null;
        const items = Effect.runSync(Ref.get(itemsRef));
        writing = writing.then(() => writeItems(filePath, items)).catch(() => undefined);
      }, WRITE_DEBOUNCE_MS);
    };
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        if (writeTimer !== null) {
          clearTimeout(writeTimer);
          writeTimer = null;
          await writeItems(filePath, Effect.runSync(Ref.get(itemsRef))).catch(() => undefined);
        }
        await writing;
      }),
    );

    const snapshot = Ref.get(itemsRef).pipe(Effect.map((items) => toSnapshot(items, Date.now())));

    const commit = (next: ReadonlyArray<StoredInboxItem>) =>
      Effect.gen(function* () {
        yield* Ref.set(itemsRef, next);
        scheduleWrite();
        const current = toSnapshot(next, Date.now());
        yield* PubSub.publish(changes, current);
        return current;
      });

    const post: InboxServiceShape["post"] = (input) =>
      Effect.gen(function* () {
        const items = yield* Ref.get(itemsRef);
        const added = addToInbox(items, input, new Date());
        yield* commit(added.items);
        return added.item;
      });

    const update: InboxServiceShape["update"] = (input) =>
      Effect.gen(function* () {
        const items = yield* Ref.get(itemsRef);
        const next = yield* Effect.try({
          try: () => applyInboxUpdate(items, input, new Date()),
          catch: (cause) =>
            new InboxUpdateError(
              cause instanceof InboxInputError ? cause.message : "Couldn't change the Inbox.",
            ),
        });
        return yield* commit(next);
      });

    // ── Agents ────────────────────────────────────────────────────────────
    const trackerRef = yield* Ref.make<InboxAgentTrackerState>(INITIAL_INBOX_AGENT_STATE);

    const threadShell = (threadId: ThreadId) =>
      projections.getThreadShellById(threadId).pipe(
        Effect.orElseSucceed(() => Option.none<OrchestrationThreadShell>()),
        Effect.map(Option.getOrNull),
      );

    /** Marks the unread items that match read: they are no longer news. */
    const markRead = (matches: (item: StoredInboxItem) => boolean) =>
      Effect.gen(function* () {
        const items = yield* Ref.get(itemsRef);
        const at = new Date().toISOString();
        let changed = false;
        const next = items.map((item) => {
          if (item.readAt === null && matches(item)) {
            changed = true;
            return { ...item, readAt: at };
          }
          return item;
        });
        if (changed) yield* commit(next);
      });

    /** A bot leads the chat and shows the person what it asks in its own chat. */
    const botAsksFor = (threadId: ThreadId) =>
      push?.botAsksFor === undefined ? Effect.succeed(false) : push.botAsksFor(threadId);

    /**
     * Handed to a bot: what the chat has asked so far is the bot's to show, and
     * its items stop being news. Back from the bot, or the bot can't be told:
     * what still waits is asked here again.
     */
    const followHandler = (threadId: ThreadId) =>
      Effect.gen(function* () {
        if (yield* botAsksFor(threadId)) {
          yield* markRead(
            (item) => item.open?.kind === "thread" && item.open.threadId === threadId,
          );
          return;
        }
        const shell = yield* threadShell(threadId);
        if (shell === null || shell.archivedAt !== null) return;
        // Paused by the person's own message there: they are in the chat already.
        if (shell.handler?.pausedByHuman === true) return;
        const kind = shell.hasPendingApprovals
          ? "agent.approval"
          : shell.hasPendingUserInput
            ? "agent.input"
            : null;
        if (kind !== null) yield* handleAction({ type: "post", threadId, kind, detail: null });
      });

    const handleAction = (action: InboxAgentAction): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (action.type === "resolve") {
          const kinds = new Set<InboxItemKind>(action.kinds);
          yield* markRead(
            (item) =>
              kinds.has(item.kind) &&
              item.open?.kind === "thread" &&
              item.open.threadId === action.threadId,
          );
          return;
        }
        if (action.type === "resolve-call") {
          const groupKey = inboxCallGroupKey(action.threadId);
          yield* markRead((item) => item.groupKey === groupKey);
          return;
        }
        const shell = yield* threadShell(action.threadId);
        // Archived or deleted chats don't come back through the Inbox.
        if (shell === null || shell.archivedAt !== null) return;
        if (yield* botAsksFor(action.threadId)) return;
        if (action.type === "call") {
          // A question-like item: "Needs you", a banner even in front, the badge.
          yield* post({
            kind: "agent.input",
            source: agentSource(action.threadId, shell.title),
            title: shell.title,
            body: callItemBody(action.reason),
            open: { kind: "thread", threadId: action.threadId },
            groupKey: inboxCallGroupKey(action.threadId),
          });
          return;
        }
        // A chat an assistant handed work to: the assistant checks the result
        // and reports it (its conversation's own item is the news), so this
        // chat's raw "Finished" / "Stopped with an error" would only double it.
        if (
          (action.type === "answer" ||
            action.kind === "agent.done" ||
            action.kind === "agent.error") &&
          push !== null &&
          (yield* push.reportsOutcomeOf(action.threadId))
        ) {
          return;
        }
        const answerStart = Effect.gen(function* () {
          const thread = yield* projections
            .getThreadDetailById(action.threadId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          return Option.isSome(thread) ? doneDetail(lastAssistantAnswer(thread.value)) : null;
        });
        if (action.type === "answer") {
          // Quiet like "Finished" (agent.done), but its own item: the turns
          // agents take after it neither replace nor read it.
          yield* post({
            kind: "agent.done",
            source: agentSource(action.threadId, shell.title),
            title: shell.title,
            body: answerItemBody(yield* answerStart),
            open: { kind: "thread", threadId: action.threadId },
            groupKey: inboxAnswerGroupKey(action.threadId),
          });
          return;
        }
        const detail = action.kind === "agent.done" ? yield* answerStart : action.detail;
        yield* post({
          kind: action.kind,
          source: agentSource(action.threadId, shell.title),
          title: shell.title,
          body: agentItemBody(action.kind, detail),
          open: { kind: "thread", threadId: action.threadId },
          groupKey: inboxGroupKey(action.threadId, action.kind),
        });
      });

    // ── Waiting for you (T52): one item per chat, following its list ─────
    const startedAt = new Date().toISOString();
    const pendingSeen = new Map<ThreadId, { everSeen: Set<string>; lastIds: string[] }>();
    const PENDING_EVENTS = new Set<string>([
      "thread.message-sent",
      "thread.activity-appended",
      "thread.pending-for-you-updated",
      "thread.reverted",
      "thread.archived",
      "thread.deleted",
    ]);
    const syncPending = (event: OrchestrationEvent) =>
      Effect.gen(function* () {
        if (!PENDING_EVENTS.has(event.type)) return;
        if (event.type === "thread.message-sent" && event.payload.streaming) return;
        if (event.aggregateKind !== "thread") return;
        const threadId = event.aggregateId as ThreadId;
        const shell = yield* threadShell(threadId);
        const gone = shell === null || shell.archivedAt !== null;
        const pending = gone ? null : (shell.pendingForYou ?? null);
        const seen = pendingSeen.get(threadId);
        const action = inboxPendingAction({
          everSeen: seen?.everSeen ?? new Set(),
          lastIds: seen?.lastIds,
          pending,
          startedAt,
        });
        const ids = (pending?.items ?? []).map((item) => item.id);
        const everSeen = seen?.everSeen ?? new Set<string>();
        for (const id of ids) everSeen.add(id);
        pendingSeen.set(threadId, { everSeen, lastIds: ids });
        if (action === null) return;
        // The bot reads the chat's list itself, with its last answer.
        if (action.type !== "resolve" && (yield* botAsksFor(threadId))) return;
        const groupKey = inboxPendingGroupKey(threadId);
        if (action.type === "resolve") {
          yield* markRead((item) => item.groupKey === groupKey);
          return;
        }
        if (action.type === "update") {
          const items = yield* Ref.get(itemsRef);
          const unread = items.find((item) => item.groupKey === groupKey && item.readAt === null);
          if (unread === undefined || unread.body === action.body) return;
          yield* commit(
            items.map((item) => (item === unread ? { ...item, body: action.body } : item)),
          );
          return;
        }
        if (shell === null) return;
        yield* post({
          kind: "agent.input",
          source: agentSource(threadId, shell.title),
          title: shell.title,
          body: action.body,
          open: { kind: "thread", threadId },
          groupKey,
        });
      });

    yield* Effect.forkScoped(
      engine.streamDomainEvents.pipe(
        Stream.runForEach((event) =>
          Effect.gen(function* () {
            const actions = yield* Ref.modify(trackerRef, (state) => {
              const next = trackInboxAgentEvent(state, event);
              return [next.actions, next.state] as const;
            });
            for (const action of actions) yield* handleAction(action);
            yield* syncPending(event);
            if (event.type === "thread.handler-changed") {
              const bots = [event.payload.handler, event.payload.previousHandler];
              if (bots.some((handler) => handler?.kind === "bot")) {
                yield* followHandler(event.payload.threadId);
              }
            }
          }).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("inbox: failed on an orchestration event", {
                eventType: event.type,
                cause,
              }),
            ),
          ),
        ),
      ),
    );

    if (push?.botUnreached !== undefined) {
      yield* Effect.forkScoped(push.botUnreached.pipe(Stream.runForEach(followHandler)));
    }

    // ── Snoozes ───────────────────────────────────────────────────────────
    yield* Effect.forkScoped(
      Effect.gen(function* () {
        const items = yield* Ref.get(itemsRef);
        const woke = wakeSnoozed(items, Date.now());
        if (woke.woke.length > 0) yield* commit(woke.items);
      }).pipe(Effect.repeat(Schedule.spaced(WAKE_CHECK_EVERY))),
    );

    return {
      snapshot,
      get changes() {
        return Stream.fromPubSub(changes);
      },
      update,
      post,
    } satisfies InboxServiceShape;
  });

export const InboxServiceLive = Layer.effect(InboxService, makeInboxService());
