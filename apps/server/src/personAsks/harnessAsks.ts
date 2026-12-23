/**
 * What the chats' harnesses ask the person — "run this command?", "change
 * this file?", a question with answers — filed with the account like a
 * tool's Allow (personApproval.ts), and closed when the chat goes on.
 *
 * The harness waits for its answer inside the daemon, so unlike a tool's
 * request it doesn't survive a restart: what is left from before one is taken
 * back (the chat itself shows that its turn was cut off). An assistant's
 * question card (`ask_user`) does survive: its answer is the next message.
 *
 * @module personAsks/harnessAsks
 */
import {
  ApprovalRequestId,
  CommandId,
  ThreadId,
  type OrchestrationEvent,
  type ProviderApprovalDecision,
} from "@t3tools/contracts";
import { Effect, Layer, Option, Stream } from "effect";

import { isAskCardRequest } from "../assistants/askCards.ts";
import { BrowserBridge } from "../browserBridge.ts";
import { trackDomainEvent, INITIAL_NOTIFY_TRACKER_STATE } from "../manager/connectorNotify.ts";
import { ConnectorNotifyService } from "../manager/Services/ConnectorNotify.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ANSWER_HERE_FIRST_MS, APPROVAL_HOLD_MS } from "../personApproval.ts";
import type { AskFinalStatus } from "./consoleClient.ts";
import { PersonAsks } from "./PersonAsks.ts";

/** Many requests answer themselves at once (a rule of the chat): not worth a call. */
const SETTLES_ITSELF_MS = 1_000;

export interface HarnessAsk {
  readonly requestId: string;
  readonly threadId: string;
  readonly kind: "approval" | "question";
  readonly title: string;
  readonly detail: string;
}

export type HarnessAskChange =
  | { readonly type: "ask"; readonly ask: HarnessAsk }
  | { readonly type: "close"; readonly requestId: string; readonly status: AskFinalStatus }
  /** The chat's turn is over (`cards` — question cards too): nothing of it waits any more. */
  | { readonly type: "close-thread"; readonly threadId: string; readonly cards: boolean }
  /** Stop: a tool call that still holds the turn goes with it. */
  | { readonly type: "stopped"; readonly threadId: string }
  | { readonly type: "thread-gone"; readonly threadId: string };

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const APPROVAL_TITLES = {
  command: "Run a command",
  "file-read": "Read a file",
  "file-change": "Change files",
} as const;

export function statusOfDecision(decision: unknown): AskFinalStatus {
  switch (decision as ProviderApprovalDecision) {
    case "accept":
    case "acceptForSession":
      return "allowed";
    case "decline":
    case "cancel":
      return "declined";
    default:
      return "withdrawn";
  }
}

/** A question's card as a title and the offered answers. */
function questionAsk(requestId: string, threadId: string, payload: unknown): HarnessAsk {
  const questions = record(payload)["questions"];
  const list = (Array.isArray(questions) ? questions : []).map((entry) =>
    typeof entry === "string" ? { question: entry } : record(entry),
  );
  const asked = list.map((entry) => text(entry["question"]) || text(entry["header"]));
  const first: Record<string, unknown> = list[0] ?? {};
  const options = Array.isArray(first["options"])
    ? first["options"].map((option) => text(record(option)["label"])).filter(Boolean)
    : [];
  return {
    requestId,
    threadId,
    kind: "question",
    title: asked.find((line) => line.length > 0) ?? "A question for you",
    detail: [asked.slice(1).filter(Boolean).join("\n"), options.join(" / ")]
      .filter((part) => part.length > 0)
      .join("\n"),
  };
}

/** What one orchestration event means for the requests of its chat. */
export function harnessAskChange(event: OrchestrationEvent): HarnessAskChange | null {
  switch (event.type) {
    case "thread.activity-appended": {
      const { threadId, activity } = event.payload;
      const payload = record(activity.payload);
      const requestId = text(payload["requestId"]);
      if (requestId.length === 0) return null;
      switch (activity.kind) {
        case "approval.requested": {
          const { notification } = trackDomainEvent(INITIAL_NOTIFY_TRACKER_STATE, event);
          if (notification?.kind !== "approval.requested") return null;
          return {
            type: "ask",
            ask: {
              requestId,
              threadId,
              kind: "approval",
              title:
                notification.requestKind === null
                  ? notification.summary
                  : APPROVAL_TITLES[notification.requestKind],
              detail: text(payload["detail"]),
            },
          };
        }
        case "user-input.requested":
          return { type: "ask", ask: questionAsk(requestId, threadId, payload) };
        case "approval.resolved":
          return { type: "close", requestId, status: statusOfDecision(payload["decision"]) };
        case "user-input.resolved":
          return { type: "close", requestId, status: "withdrawn" };
        default:
          return null;
      }
    }
    case "thread.approval-response-requested":
      return {
        type: "close",
        requestId: event.payload.requestId,
        status: statusOfDecision(event.payload.decision),
      };
    case "thread.user-input-response-requested":
      return { type: "close", requestId: event.payload.requestId, status: "withdrawn" };
    case "thread.session-set": {
      const { status } = event.payload.session;
      return status === "running" || status === "starting"
        ? null
        : { type: "close-thread", threadId: event.payload.threadId, cards: false };
    }
    case "thread.turn-interrupt-requested":
    case "thread.session-stop-requested":
      return { type: "stopped", threadId: event.payload.threadId };
    case "thread.archived":
      return { type: "close-thread", threadId: event.payload.threadId, cards: true };
    case "thread.deleted":
      return { type: "thread-gone", threadId: event.payload.threadId };
    default:
      return null;
  }
}

export const makeHarnessAsks = (options?: {
  /** Tests: the waits before a request is filed. */
  readonly settlesItselfMs?: number;
  readonly answerHereFirstMs?: number;
}) =>
  Effect.gen(function* () {
    const asks = Option.getOrNull(yield* Effect.serviceOption(PersonAsks));
    if (asks === null) return;
    const engine = yield* OrchestrationEngineService;
    const projections = yield* ProjectionSnapshotQuery;
    const bridge = yield* BrowserBridge;
    const notify = Option.getOrNull(yield* Effect.serviceOption(ConnectorNotifyService));

    /** Requests seen in this run and not answered yet, by chat. */
    const open = new Map<string, string>();

    /** The console's answer goes to the harness the same way a button's does. */
    yield* asks.onHarnessDecision((ask, status) =>
      status === "expired" || !open.has(ask.key)
        ? Effect.void
        : engine
            .dispatch(
              {
                type: "thread.approval.respond",
                commandId: CommandId.make(`person-ask:${crypto.randomUUID()}`),
                threadId: ThreadId.make(ask.threadId),
                requestId: ApprovalRequestId.make(ask.key),
                decision: status === "allowed" ? "accept" : "decline",
                createdAt: new Date().toISOString(),
              },
              { origin: systemCommandOrigin("person-asks", "answered on another device") },
            )
            .pipe(Effect.asVoid, Effect.ignoreCause({ log: true })),
    );

    /** This computer already sent its own buttons to the chats bound to the thread. */
    const sentToBoundChats = (threadId: string, projectId: string | null) =>
      notify === null
        ? Effect.succeed(false)
        : notify
            .resolveChats({
              threadId: ThreadId.make(threadId),
              projectId: projectId as never,
              includeAssistantFallback: false,
            })
            .pipe(Effect.map((chats) => chats.some((chat) => chat.kind === "telegram")));

    const file = (ask: HarnessAsk) =>
      Effect.gen(function* () {
        if ((yield* asks.availability) === "off") return;
        const shell = Option.getOrNull(
          yield* projections
            .getThreadShellById(ThreadId.make(ask.threadId))
            .pipe(Effect.orElseSucceed(() => Option.none())),
        );
        // Another chat or a bot runs this one and answers its questions.
        if (ask.kind === "question" && shell?.handler != null) return;
        const personIsHere =
          (yield* bridge.hasSubscribers) && (yield* asks.startedFrom(ask.threadId)) === null;
        yield* Effect.sleep(
          personIsHere
            ? (options?.answerHereFirstMs ?? ANSWER_HERE_FIRST_MS)
            : (options?.settlesItselfMs ?? SETTLES_ITSELF_MS),
        );
        if (!open.has(ask.requestId)) return;
        yield* asks.remember({
          key: ask.requestId,
          source: "harness",
          kind: ask.kind,
          threadId: ask.threadId,
          title: ask.title,
          detail: ask.detail,
          holdMs: APPROVAL_HOLD_MS,
        });
        const sentByOwnBot =
          ask.kind === "approval" &&
          (yield* sentToBoundChats(ask.threadId, shell?.projectId ?? null));
        yield* asks.send(ask.requestId, { sentByOwnBot });
        // Answered while it was on its way to the disk.
        if (!open.has(ask.requestId)) yield* asks.close(ask.requestId, "withdrawn");
      }).pipe(Effect.ignoreCause({ log: true }));

    const close = (requestId: string, status: AskFinalStatus) =>
      Effect.suspend(() => {
        open.delete(requestId);
        return asks.get(requestId)?.source === "harness"
          ? asks.close(requestId, status).pipe(Effect.asVoid)
          : Effect.void;
      });

    const closeThread = (threadId: string, cards: boolean) =>
      Effect.forEach(
        [...open].filter(
          ([requestId, chat]) => chat === threadId && (cards || !isAskCardRequest(requestId)),
        ),
        ([requestId]) => close(requestId, "withdrawn"),
        { discard: true, concurrency: "unbounded" },
      );

    /** `holding` — only calls the turn still waits in; a queued one stands on its own. */
    const takeBackTools = (threadId: string, which: "holding" | "all") =>
      Effect.forEach(
        asks
          .list()
          .filter(
            (ask) =>
              ask.source === "tool" &&
              ask.threadId === threadId &&
              (which === "all" || ask.call?.queued !== true),
          ),
        // Withdrawn first: an Allow on its way must not run it any more.
        (ask) =>
          Effect.andThen(
            asks.close(ask.key, "withdrawn"),
            bridge.expireToolApproval({ requestId: ask.key }),
          ),
        { discard: true, concurrency: "unbounded" },
      ).pipe(Effect.ignoreCause({ log: true }));

    const handle = (event: OrchestrationEvent) =>
      Effect.gen(function* () {
        const change = harnessAskChange(event);
        switch (change?.type) {
          case "ask":
            open.set(change.ask.requestId, change.ask.threadId);
            yield* Effect.forkDetach(file(change.ask));
            return;
          case "close":
            if (open.has(change.requestId)) {
              yield* Effect.forkDetach(close(change.requestId, change.status));
            }
            return;
          case "close-thread":
            yield* Effect.forkDetach(closeThread(change.threadId, change.cards));
            return;
          case "stopped":
            // Not every harness drops the call's connection on Stop.
            yield* Effect.forkDetach(takeBackTools(change.threadId, "holding"));
            return;
          case "thread-gone":
            yield* Effect.forkDetach(closeThread(change.threadId, true));
            // Its tools' requests too: nobody is left to run them for.
            yield* Effect.forkDetach(takeBackTools(change.threadId, "all"));
            return;
          default:
        }
      }).pipe(Effect.ignoreCause({ log: true }));

    // Before the daemon stopped: the harness that asked is gone.
    const afterRestart = Effect.gen(function* () {
      for (const ask of yield* asks.leftovers) {
        if (ask.source !== "harness") continue;
        const shell = Option.getOrNull(
          yield* projections
            .getThreadShellById(ThreadId.make(ask.threadId))
            .pipe(Effect.orElseSucceed(() => Option.none())),
        );
        const cardWaits =
          isAskCardRequest(ask.key) &&
          shell !== null &&
          shell.archivedAt === null &&
          shell.hasPendingUserInput;
        if (cardWaits && ask.expiresAtMs > Date.now()) {
          open.set(ask.key, ask.threadId);
          yield* asks.adopt(ask.key);
        } else {
          yield* asks.close(ask.key, "withdrawn");
        }
      }
    }).pipe(Effect.ignoreCause({ log: true }));

    yield* Effect.forkScoped(engine.streamDomainEvents.pipe(Stream.runForEach(handle)));
    yield* Effect.forkScoped(afterRestart);
  });

export const HarnessAsksLive = Layer.effectDiscard(makeHarnessAsks());
