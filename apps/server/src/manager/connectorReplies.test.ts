import { describe, expect, it } from "@effect/vitest";
import {
  MessageId,
  ProjectId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
} from "@t3tools/contracts";
import { Effect, Layer, Option } from "effect";

import { ORPHANED_PROVIDER_SESSION_ERROR } from "../orchestration/orphanedSession.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  ReactorReadiness,
  ReactorReadinessLive,
} from "../orchestration/Services/ReactorReadiness.ts";
import {
  ManagerConnectorPendingReplyRepository,
  type ConnectorPendingReply,
} from "../persistence/Services/ManagerConnectorPendingReplies.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import {
  decidePendingReply,
  failedText,
  isThreadBusyForNewTurn,
  LOST_TURN_MS,
  makeConnectorReplies,
  NO_TEXT_GRACE_MS,
  EMPTY_TURN_REASON,
  readableFailure,
  replyPauseMs,
  SETTLE_QUIET_MS,
  type ReplyProbe,
  type ReplyProbeMessage,
} from "./connectorReplies.ts";

const T0 = Date.parse("2026-10-09T00:37:00.000Z");
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

const userMessage = (id: string, seconds: number): ReplyProbeMessage => ({
  id,
  role: "user",
  text: "question",
  streaming: false,
  turnId: null,
  createdAt: at(seconds),
  updatedAt: at(seconds),
});

const assistant = (
  id: string,
  turnId: string,
  seconds: number,
  text: string,
  streaming = false,
): ReplyProbeMessage => ({
  id,
  role: "assistant",
  text,
  streaming,
  turnId,
  createdAt: at(seconds),
  updatedAt: at(seconds),
});

const turn = (
  turnId: string | null,
  pendingMessageId: string | null,
  state: "pending" | "running" | "completed" | "interrupted" | "error",
  requestedSeconds: number,
  completedSeconds: number | null = null,
) => ({
  turnId: turnId === null ? null : TurnId.make(turnId),
  pendingMessageId: pendingMessageId === null ? null : MessageId.make(pendingMessageId),
  state,
  requestedAt: at(requestedSeconds),
  completedAt: completedSeconds === null ? null : at(completedSeconds),
});

const probe = (overrides: Partial<ReplyProbe>): ReplyProbe => ({
  userMessageId: "m1",
  requestedAt: at(0),
  knownTurnId: null,
  claimedTurnIds: new Set(),
  messages: [userMessage("m1", 0)],
  turns: [],
  session: { status: "ready", activeTurnId: null, updatedAt: at(0), lastError: null },
  activities: [],
  nowMs: T0 + 60_000,
  ...overrides,
});

const running = (turnId: string, seconds: number) => ({
  status: "running",
  activeTurnId: turnId,
  updatedAt: at(seconds),
  lastError: null,
});
const ready = (seconds: number) => ({
  status: "ready",
  activeTurnId: null,
  updatedAt: at(seconds),
  lastError: null,
});
const tool = (turnId: string, seconds: number) => ({
  kind: "tool.started",
  turnId,
  createdAt: at(seconds),
  payload: {},
});

describe("decidePendingReply", () => {
  it("waits while the session runs the turn, though hermes already marked it completed on a pre-tool chunk", () => {
    const messages = [userMessage("m1", 0), assistant("a1", "t1", 5, "Сейчас посмотрю…")];
    expect(
      decidePendingReply(
        probe({
          messages,
          turns: [turn("t1", "m1", "completed", 0, 5)],
          session: running("t1", 1),
          activities: [tool("t1", 6)],
        }),
      ),
    ).toEqual({ kind: "wait", turnId: "t1" });

    const done = decidePendingReply(
      probe({
        messages: [...messages, assistant("a2", "t1", 900, "Итоговый ответ")],
        turns: [turn("t1", "m1", "completed", 0, 900)],
        session: ready(900),
        activities: [tool("t1", 6)],
        nowMs: T0 + 905_000,
      }),
    );
    expect(done).toEqual({ kind: "answer", turnId: "t1", text: "Итоговый ответ", files: [] });
  });

  it("never waits on a clock: a turn running for hours is still awaited", () => {
    expect(
      decidePendingReply(
        probe({
          turns: [turn("t1", "m1", "running", 0)],
          session: running("t1", 1),
          nowMs: T0 + 5 * 3600_000,
        }),
      ),
    ).toEqual({ kind: "wait", turnId: "t1" });
  });

  it("answers each message with its own turn — the late answer of the first never goes to the second", () => {
    // 00:37 m1 → t1 (long); 00:40 m2 arrives and is queued; t1's answer lands
    // at 01:10, after m2 was requested. The old time-based matcher handed
    // that answer to m2 ("невпопад").
    const messages = [
      userMessage("m1", 0),
      userMessage("m2", 180),
      assistant("a1", "t1", 1980, "answer to the first"),
    ];
    const turns = [turn("t1", "m1", "completed", 0, 1980)];
    const second = decidePendingReply(
      probe({
        userMessageId: "m2",
        requestedAt: at(180),
        claimedTurnIds: new Set(["t1"]),
        messages,
        turns,
        session: ready(1980),
        nowMs: T0 + 1990_000,
      }),
    );
    expect(second.kind).toBe("wait");

    const first = decidePendingReply(
      probe({ messages, turns, session: ready(1980), nowMs: T0 + 1990_000 }),
    );
    expect(first).toEqual({
      kind: "answer",
      turnId: "t1",
      text: "answer to the first",
      files: [],
    });
  });

  it("finds its turn through the session when the projection lost the message link", () => {
    expect(
      decidePendingReply(
        probe({
          turns: [turn("t9", null, "running", 2)],
          session: running("t9", 2),
        }),
      ),
    ).toEqual({ kind: "wait", turnId: "t9" });
    // ...but not a turn another row already answers with.
    expect(
      decidePendingReply(
        probe({
          claimedTurnIds: new Set(["t9"]),
          turns: [turn("t9", null, "running", 2)],
          session: running("t9", 2),
        }),
      ),
    ).toEqual({ kind: "wait", turnId: null });
  });

  it("extracts [[send-file: …]] markers and keeps long answers whole", () => {
    const long = "x".repeat(9000);
    const verdict = decidePendingReply(
      probe({
        messages: [
          userMessage("m1", 0),
          assistant("a1", "t1", 30, `${long}\n\n[[send-file: /tmp/report.pdf]]`),
        ],
        turns: [turn("t1", "m1", "completed", 0, 30)],
        session: ready(30),
      }),
    );
    expect(verdict).toEqual({
      kind: "answer",
      turnId: "t1",
      text: long,
      files: ["/tmp/report.pdf"],
    });
  });

  it("wakes for a ready answer right after its quiet window, not on the next round", () => {
    expect(replyPauseMs(1)).toBe(50);
    expect(replyPauseMs(1_200)).toBe(1_225);
    expect(replyPauseMs(SETTLE_QUIET_MS)).toBe(2_000);
    expect(replyPauseMs(-500)).toBe(50);
  });

  it("holds a just-settled answer for a moment, and waits while it still streams", () => {
    const base = {
      turns: [turn("t1", "m1", "completed", 0, 30)],
      session: ready(30),
    };
    expect(
      decidePendingReply(
        probe({
          ...base,
          messages: [userMessage("m1", 0), assistant("a1", "t1", 30, "answer")],
          nowMs: T0 + 30_000 + SETTLE_QUIET_MS - 1,
        }),
      ),
    ).toEqual({ kind: "wait", turnId: "t1", readyInMs: 1 });
    expect(
      decidePendingReply(
        probe({
          ...base,
          messages: [userMessage("m1", 0), assistant("a1", "t1", 30, "answ", true)],
        }),
      ).kind,
    ).toBe("wait");
  });

  it("waits for hermes' late final text when the turn worked on after its last message", () => {
    const messages = [userMessage("m1", 0), assistant("a1", "t1", 5, "Сейчас посмотрю…")];
    const base = {
      turns: [turn("t1", "m1", "completed", 0, 5)],
      session: ready(60),
      activities: [tool("t1", 6)],
    };
    expect(decidePendingReply(probe({ ...base, messages, nowMs: T0 + 70_000 })).kind).toBe("wait");
    expect(
      decidePendingReply(
        probe({
          ...base,
          messages: [...messages, assistant("a2", "t1", 72, "Вот ответ")],
          nowMs: T0 + 80_000,
        }),
      ),
    ).toEqual({ kind: "answer", turnId: "t1", text: "Вот ответ", files: [] });
  });

  it("re-runs a turn the daemon restart cut off — never sends its pre-tool chunk as the answer", () => {
    const verdict = decidePendingReply(
      probe({
        messages: [userMessage("m1", 0), assistant("a1", "t1", 5, "Сейчас посмотрю…")],
        turns: [turn("t1", "m1", "running", 0)],
        session: {
          status: "error",
          activeTurnId: null,
          updatedAt: at(700),
          lastError: ORPHANED_PROVIDER_SESSION_ERROR,
        },
        activities: [tool("t1", 6)],
        nowMs: T0 + 701_000,
      }),
    );
    expect(verdict).toEqual({
      kind: "lost",
      turnId: "t1",
      reason: ORPHANED_PROVIDER_SESSION_ERROR,
    });
  });

  it("re-runs a turn whose harness crashed mid-work", () => {
    expect(
      decidePendingReply(
        probe({
          messages: [userMessage("m1", 0), assistant("a1", "t1", 5, "Сейчас посмотрю…")],
          turns: [turn("t1", "m1", "running", 0)],
          session: { status: "stopped", activeTurnId: null, updatedAt: at(40), lastError: null },
          activities: [tool("t1", 6)],
        }),
      ).kind,
    ).toBe("lost");
  });

  it("delivers the answer of a turn that finished before its session was stopped", () => {
    expect(
      decidePendingReply(
        probe({
          messages: [userMessage("m1", 0), assistant("a1", "t1", 20, "готово, вот итог")],
          turns: [turn("t1", "m1", "completed", 0, 20)],
          session: { status: "stopped", activeTurnId: null, updatedAt: at(600), lastError: null },
          activities: [tool("t1", 6)],
          nowMs: T0 + 601_000,
        }),
      ),
    ).toEqual({ kind: "answer", turnId: "t1", text: "готово, вот итог", files: [] });
  });

  it("delivers the answer of a completed turn whose session stopped right after it", () => {
    expect(
      decidePendingReply(
        probe({
          messages: [userMessage("m1", 0), assistant("a1", "t1", 20, "Right now: none")],
          turns: [turn("t1", "m1", "completed", 0, 20)],
          session: { status: "stopped", activeTurnId: null, updatedAt: at(22), lastError: null },
          activities: [tool("t1", 6)],
          nowMs: T0 + 30_000,
        }),
      ),
    ).toEqual({ kind: "answer", turnId: "t1", text: "Right now: none", files: [] });
  });

  it("reports a provider failure honestly instead of re-running it", () => {
    expect(
      decidePendingReply(
        probe({
          turns: [turn("t1", "m1", "running", 0)],
          session: {
            status: "error",
            activeTurnId: null,
            updatedAt: at(10),
            lastError: "AI hours are used up",
          },
        }),
      ),
    ).toEqual({ kind: "failed", turnId: "t1", reason: "AI hours are used up" });
  });

  it("keeps waiting when the dead session status predates the request (it is being restarted)", () => {
    expect(
      decidePendingReply(
        probe({
          turns: [turn(null, "m1", "pending", 0)],
          session: { status: "stopped", activeTurnId: null, updatedAt: at(-3600), lastError: null },
          nowMs: T0 + 2_000,
        }),
      ).kind,
    ).toBe("wait");
  });

  it("gives a turn with no text the grace for a late message, then answers Done", () => {
    const base = {
      turns: [turn("t1", "m1", "completed", 0, 10)],
      session: ready(10),
      activities: [tool("t1", 6)],
    };
    expect(decidePendingReply(probe({ ...base, nowMs: T0 + 12_000 })).kind).toBe("wait");
    expect(
      decidePendingReply(probe({ ...base, nowMs: T0 + 10_000 + NO_TEXT_GRACE_MS + 1 })),
    ).toEqual({ kind: "answer", turnId: "t1", text: "", files: [] });
  });

  it("re-runs a turn that ended without a word or a tool call instead of saying Done", () => {
    // Hermes that lost its session ends every prompt at once (02.11.2026).
    const base = { turns: [turn("t1", "m1", "completed", 0, 1)], session: ready(1) };
    expect(decidePendingReply(probe({ ...base, nowMs: T0 + 12_000 })).kind).toBe("wait");
    expect(
      decidePendingReply(probe({ ...base, nowMs: T0 + 1_000 + NO_TEXT_GRACE_MS + 1 })),
    ).toEqual({ kind: "lost", turnId: "t1", reason: EMPTY_TURN_REASON });
    expect(failedText("ru", EMPTY_TURN_REASON)).toBe(
      "Не получилось ответить на это сообщение.\nНапишите ещё раз — попробую снова.",
    );
  });

  it("says the turn was stopped when the person interrupted it in the app", () => {
    expect(
      decidePendingReply(
        probe({
          turns: [turn("t1", "m1", "interrupted", 0, 10)],
          session: ready(10),
          nowMs: T0 + 10_000 + NO_TEXT_GRACE_MS + 1,
        }),
      ),
    ).toEqual({ kind: "stopped", turnId: "t1", partial: null });
  });

  it("calls a turn that never started lost after a few idle minutes", () => {
    expect(decidePendingReply(probe({ nowMs: T0 + LOST_TURN_MS - 1 })).kind).toBe("wait");
    expect(decidePendingReply(probe({ nowMs: T0 + LOST_TURN_MS + 1 }))).toEqual({
      kind: "lost",
      turnId: null,
      reason: "the turn never started",
    });
  });

  it("reports a turn that failed to start", () => {
    expect(
      decidePendingReply(
        probe({
          activities: [
            {
              kind: "provider.turn.start.failed",
              turnId: null,
              createdAt: at(1),
              payload: { detail: "No AI provider is signed in." },
            },
          ],
        }),
      ),
    ).toEqual({ kind: "failed", turnId: null, reason: "No AI provider is signed in." });
  });

  it("runs a turn again when its session went away under the start", () => {
    const detail = "ProviderAdapterSessionNotFoundError: Unknown hermes adapter thread: 8914";
    expect(
      decidePendingReply(
        probe({
          activities: [
            {
              kind: "provider.turn.start.failed",
              turnId: null,
              createdAt: at(1),
              payload: { detail },
            },
          ],
        }),
      ),
    ).toEqual({ kind: "lost", turnId: null, reason: detail });
  });

  it("ignores everything from before the request", () => {
    expect(
      decidePendingReply(
        probe({
          requestedAt: at(100),
          messages: [assistant("a0", "t0", 50, "stale answer"), userMessage("m1", 100)],
          turns: [turn("t0", "m0", "completed", 0, 50)],
          session: ready(50),
          nowMs: T0 + 110_000,
        }),
      ).kind,
    ).toBe("wait");
  });
});

describe("failedText", () => {
  const stack =
    "ProviderAdapterSessionNotFoundError: Unknown hermes adapter thread: 8914 at requireSession (file:///opt/uno-work/app/dist/bin.mjs:87643:48)";

  it("never shows a stack or a class name", () => {
    expect(readableFailure(stack)).toBeNull();
    expect(failedText("ru", stack)).toBe(
      "Не получилось ответить на это сообщение.\nНапишите ещё раз — попробую снова.",
    );
    expect(failedText("en", `TypeError: x\n  at y (file:///a.mjs:1:1)`)).not.toContain("TypeError");
  });

  it("keeps a reason a person can act on", () => {
    expect(failedText("en", "No AI provider is signed in.")).toContain(
      "No AI provider is signed in.",
    );
    expect(readableFailure("Лимит исчерпан\n  at y (file:///a.mjs:1:1)")).toBe("Лимит исчерпан");
    expect(readableFailure("Error: out of credits")).toBe("Error: out of credits");
  });
});

describe("isThreadBusyForNewTurn", () => {
  const input = {
    rows: [],
    selfRowId: null,
    selfCreatedAt: null,
    session: null,
    turns: [{ turnId: null, state: "pending", requestedAt: at(0) }],
    nowMs: T0 + 10_000,
  } as const;

  it("waits for a turn that is starting", () => {
    expect(isThreadBusyForNewTurn(input).busy).toBe(true);
  });

  it("doesn't wait for one whose start failed", () => {
    const failed = { kind: "provider.turn.start.failed", createdAt: at(0) };
    expect(isThreadBusyForNewTurn({ ...input, activities: [failed] }).busy).toBe(false);
  });

  it("still waits for a turn sent after an older failure", () => {
    const failed = { kind: "provider.turn.start.failed", createdAt: at(-5) };
    expect(isThreadBusyForNewTurn({ ...input, activities: [failed] }).busy).toBe(true);
  });
});

describe("makeConnectorReplies startup reactor readiness", () => {
  const makeRow = (overrides: Partial<ConnectorPendingReply> = {}): ConnectorPendingReply => ({
    kind: "telegram",
    connectorProjectId: ProjectId.make("assistant-home"),
    replyKey: "update-1",
    chatId: "chat-1",
    replyTo: "10",
    replyThread: null,
    threadId: ThreadId.make("thread-1"),
    userMessageId: MessageId.make("msg-1"),
    turnId: TurnId.make("turn-old"),
    requestedAt: at(0),
    language: "en",
    meta: {
      dispatch: {
        text: "hello",
        attachments: [],
        runtimeMode: "full-access",
        interactionMode: "default",
      },
    },
    status: "waiting",
    progressNotes: 0,
    resumeAttempts: 0,
    deliveredParts: 0,
    error: null,
    createdAt: at(0),
    updatedAt: at(0),
    ...overrides,
  });

  const makeHarness = (initialRows: ReadonlyArray<ConnectorPendingReply>) => {
    const rows = new Map<string, ConnectorPendingReply>(
      initialRows.map((row) => [`${row.kind}:${row.connectorProjectId}:${row.replyKey}`, row]),
    );
    const dispatches: Array<{
      readonly command: OrchestrationCommand;
      readonly origin: OrchestrationCommandOrigin | undefined;
    }> = [];
    const sent: Array<string> = [];
    let session = {
      status: "error",
      activeTurnId: null as string | null,
      updatedAt: at(5),
      lastError: ORPHANED_PROVIDER_SESSION_ERROR as string | null,
    };
    const messages: Array<ReplyProbeMessage> = [userMessage("msg-1", 0)];
    const turns: Array<ReturnType<typeof turn>> = [turn("turn-old", "msg-1", "running", 0)];

    const repoLayer = Layer.mock(ManagerConnectorPendingReplyRepository)({
      insertIfAbsent: (row) =>
        Effect.sync(() => {
          const key = `${row.kind}:${row.connectorProjectId}:${row.replyKey}`;
          if (rows.has(key)) return false;
          rows.set(key, row);
          return true;
        }),
      save: (row) =>
        Effect.sync(() => {
          rows.set(`${row.kind}:${row.connectorProjectId}:${row.replyKey}`, row);
        }),
      get: (key) =>
        Effect.sync(() =>
          Option.fromNullishOr(rows.get(`${key.kind}:${key.connectorProjectId}:${key.replyKey}`)),
        ),
      listOpen: (kind) =>
        Effect.sync(() =>
          [...rows.values()].filter(
            (row) => row.kind === kind && (row.status === "queued" || row.status === "waiting"),
          ),
        ),
      listByThread: ({ threadId }) =>
        Effect.sync(() => [...rows.values()].filter((row) => row.threadId === threadId)),
      prune: () => Effect.void,
    });

    const engineLayer = Layer.mock(OrchestrationEngineService)({
      dispatch: (command, options) =>
        Effect.sync(() => {
          dispatches.push({ command, origin: options?.origin });
          if (command.type === "thread.turn.start") {
            const turnId = `turn-live-${dispatches.length}`;
            const nowIso = new Date().toISOString();
            messages.push({
              id: command.message.messageId,
              role: "user",
              text: command.message.text,
              streaming: false,
              turnId: null,
              createdAt: nowIso,
              updatedAt: nowIso,
            });
            turns.push({
              turnId: TurnId.make(turnId),
              pendingMessageId: command.message.messageId,
              state: "running",
              requestedAt: nowIso,
              completedAt: null,
            });
            session = {
              status: "running",
              activeTurnId: turnId,
              updatedAt: nowIso,
              lastError: null,
            };
          }
          return { sequence: dispatches.length };
        }),
    });

    const projectionLayer = Layer.mock(ProjectionSnapshotQuery)({
      getThreadDetailById: () =>
        Effect.sync(() =>
          Option.some({
            id: ThreadId.make("thread-1"),
            projectId: ProjectId.make("proj-1"),
            messages,
            activities: [],
            session,
          } as never),
        ),
    });

    const turnLayer = Layer.mock(ProjectionTurnRepository)({
      listByThreadId: () => Effect.sync(() => [...turns] as never),
    });

    const layer = Layer.mergeAll(
      repoLayer,
      engineLayer,
      projectionLayer,
      turnLayer,
      ReactorReadinessLive,
    );

    const transport = {
      kind: "telegram" as const,
      limit: 4000,
      fileLimitBytes: 10 * 1024 * 1024,
      typing: () => Effect.void,
      sendText: (_row: ConnectorPendingReply, text: string) =>
        Effect.sync(() => {
          sent.push(text);
          return "ok" as const;
        }),
      sendFile: () => Effect.succeed("ok" as const),
      onSettled: () => Effect.void,
      logPrefix: "telegram",
    };

    return { layer, transport, rows, dispatches, sent };
  };

  it("does not resume a cut-off turn before reactors start, then resumes once immediately after", async () => {
    const harness = makeHarness([makeRow()]);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const readiness = yield* ReactorReadiness;
          yield* makeConnectorReplies(harness.transport);

          // Give the watcher fiber time to tick if it were not gated on reactors.
          yield* Effect.sleep("50 millis");
          expect(harness.dispatches).toHaveLength(0);
          expect(harness.rows.get("telegram:assistant-home:update-1")?.resumeAttempts).toBe(0);

          // Reactors finish starting: resume must dispatch once right away with connector identity.
          yield* readiness.markReady;
          for (let attempt = 0; attempt < 50 && harness.dispatches.length === 0; attempt += 1) {
            yield* Effect.sleep("10 millis");
          }
          expect(harness.dispatches).toHaveLength(1);
          const first = harness.dispatches[0]!;
          expect(first.command.type).toBe("thread.turn.start");
          expect(first.command.commandId.startsWith("telegram:")).toBe(true);
          expect(first.origin).toMatchObject({ kind: "connector", connector: "telegram" });
          expect(harness.rows.get("telegram:assistant-home:update-1")?.resumeAttempts).toBe(1);
        }).pipe(Effect.provide(harness.layer)),
      ),
    );
  });

  it("holds newly enqueued connector messages until reactors start, then dispatches once", async () => {
    const harness = makeHarness([]);
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const readiness = yield* ReactorReadiness;
          const replies = yield* makeConnectorReplies(harness.transport);

          const outcome = yield* replies.enqueue({
            connectorProjectId: ProjectId.make("assistant-home"),
            replyKey: "update-2",
            chatId: "chat-1",
            replyTo: "11",
            replyThread: null,
            threadId: ThreadId.make("thread-1"),
            language: "en",
            dispatch: {
              text: "fresh message",
              attachments: [],
              runtimeMode: "full-access",
              interactionMode: "default",
            },
          });
          expect(outcome).toBe("queued");
          yield* Effect.sleep("50 millis");
          expect(harness.dispatches).toHaveLength(0);

          yield* readiness.markReady;
          for (let attempt = 0; attempt < 50 && harness.dispatches.length === 0; attempt += 1) {
            yield* Effect.sleep("10 millis");
          }
          expect(harness.dispatches).toHaveLength(1);
          expect(harness.dispatches[0]!.command.commandId.startsWith("telegram:")).toBe(true);
          expect(harness.dispatches[0]!.origin).toMatchObject({
            kind: "connector",
            connector: "telegram",
          });
        }).pipe(Effect.provide(harness.layer)),
      ),
    );
  });
});
