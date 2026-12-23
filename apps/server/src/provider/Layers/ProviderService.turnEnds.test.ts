/**
 * What a chat can rely on, whatever its agent does: a turn that started ends,
 * a message goes to an agent once or fails out loud, Stop stops.
 */
import {
  EventId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderTurnStartResult,
} from "@t3tools/contracts";
import { it } from "@effect/vitest";
import { Duration, Effect, Layer, PubSub, Stream } from "effect";
import { describe, expect } from "vitest";

import { ProviderSessionRuntimeRepositoryLive } from "../../persistence/Layers/ProviderSessionRuntime.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { AnalyticsService } from "../../telemetry/Services/AnalyticsService.ts";
import {
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  type ProviderAdapterError,
} from "../Errors.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import { ProviderAdapterRegistry } from "../Services/ProviderAdapterRegistry.ts";
import { ProviderService } from "../Services/ProviderService.ts";
import { makeAdapterRegistryMock } from "../testUtils/providerAdapterRegistryMock.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "./ProviderEventLoggers.ts";
import { makeProviderServiceLive } from "./ProviderService.ts";
import { ProviderSessionDirectoryLive } from "./ProviderSessionDirectory.ts";

const CODEX = ProviderDriverKind.make("codex");
const chat = ThreadId.make("chat");
const turnId = TurnId.make("turn");

type Send = () => Effect.Effect<ProviderTurnStartResult, ProviderAdapterError>;

/** One agent whose every answer the test decides. */
const makeAgent = () => {
  const events = Effect.runSync(PubSub.unbounded<ProviderRuntimeEvent>());
  const sessions = new Map<ThreadId, ProviderSession>();
  const calls: string[] = [];
  let count = 0;
  const emit = (type: string, payload: unknown = {}, extra: Record<string, unknown> = {}) => {
    Effect.runSync(
      PubSub.publish(events, {
        eventId: EventId.make(`event-${(count += 1)}`),
        provider: CODEX,
        threadId: chat,
        createdAt: new Date().toISOString(),
        ...(type.startsWith("turn.") ? { turnId } : {}),
        type,
        payload,
        ...extra,
      } as unknown as ProviderRuntimeEvent),
    );
  };
  const script: {
    sends: Send[];
    interrupt: Effect.Effect<void, ProviderAdapterError>;
    startTakes: Duration.Input;
  } = {
    sends: [],
    interrupt: Effect.void,
    startTakes: 0,
  };
  const answer: Send = () =>
    Effect.sync(() => {
      emit("turn.started");
      return { threadId: chat, turnId };
    });
  const adapter: ProviderAdapterShape<ProviderAdapterError> = {
    provider: CODEX,
    capabilities: { sessionModelSwitch: "in-session" },
    startSession: (input) =>
      Effect.gen(function* () {
        calls.push("start");
        yield* Effect.sleep(script.startTakes);
        const now = new Date().toISOString();
        const session: ProviderSession = {
          provider: CODEX,
          status: "ready",
          runtimeMode: input.runtimeMode,
          threadId: input.threadId,
          resumeCursor: { opaque: "resume" },
          cwd: "/tmp",
          createdAt: now,
          updatedAt: now,
        };
        sessions.set(input.threadId, session);
        return session;
      }),
    sendTurn: () =>
      Effect.suspend(() => {
        calls.push("send");
        return (script.sends.shift() ?? answer)();
      }),
    interruptTurn: () =>
      Effect.suspend(() => {
        calls.push("interrupt");
        return script.interrupt;
      }),
    respondToRequest: () => Effect.void,
    respondToUserInput: () => Effect.void,
    stopSession: (threadId) =>
      Effect.sync(() => {
        calls.push("stop");
        sessions.delete(threadId);
        emit("session.exited", { exitKind: "graceful" });
      }),
    listSessions: () => Effect.sync(() => [...sessions.values()]),
    hasSession: (threadId) => Effect.sync(() => sessions.has(threadId)),
    readThread: (threadId) => Effect.succeed({ threadId, turns: [] }),
    rollbackThread: (threadId) => Effect.succeed({ threadId, turns: [] }),
    stopAll: () => Effect.sync(() => sessions.clear()),
    get streamEvents() {
      return Stream.fromPubSub(events);
    },
  };
  /** The session is gone and nobody said so: the reaper, the live cap, a crash. */
  const lose = () => sessions.delete(chat);
  return { adapter, emit, script, calls, lose };
};

const startInput = {
  provider: CODEX,
  providerInstanceId: ProviderInstanceId.make("codex"),
  threadId: chat,
  cwd: "/tmp",
  runtimeMode: "full-access",
} as const;

const withService = <A, E>(
  run: (input: {
    readonly provider: ProviderService["Service"];
    readonly agent: ReturnType<typeof makeAgent>;
    /** Types and turn states of what readers got, in order. */
    readonly told: ReadonlyArray<string>;
  }) => Effect.Effect<A, E>,
) =>
  Effect.suspend(() => {
    const agent = makeAgent();
    const directory = ProviderSessionDirectoryLive.pipe(
      Layer.provide(
        ProviderSessionRuntimeRepositoryLive.pipe(Layer.provide(SqlitePersistenceMemory)),
      ),
    );
    const layer = makeProviderServiceLive({ stopGraceMs: 500, takeLimitMs: 500 }).pipe(
      Layer.provide(
        Layer.succeed(ProviderAdapterRegistry, makeAdapterRegistryMock({ [CODEX]: agent.adapter })),
      ),
      Layer.provide(directory),
      Layer.provide(ServerSettingsService.layerTest()),
      Layer.provide(AnalyticsService.layerTest),
      Layer.provide(Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers)),
    );
    return Effect.gen(function* () {
      const provider = yield* ProviderService;
      const told: string[] = [];
      yield* Stream.runForEach(provider.streamEvents, (event) =>
        Effect.sync(() => {
          told.push(
            event.type === "turn.completed"
              ? `${event.type}:${event.payload.state}:${event.payload.errorMessage ?? ""}`
              : event.type,
          );
        }),
      ).pipe(Effect.forkScoped);
      yield* provider.startSession(chat, startInput);
      yield* Effect.sleep("20 millis");
      agent.calls.length = 0;
      return yield* run({ provider, agent, told });
    }).pipe(Effect.provide(layer), Effect.scoped);
  });

const message = { threadId: chat, input: "hello", attachments: [] };

describe("ProviderService: turns end, messages arrive, Stop stops", () => {
  it.live("an agent that dies in a turn ends it, with the reason, before its exit", () =>
    withService(({ provider, agent, told }) =>
      Effect.gen(function* () {
        yield* provider.sendTurn(message);
        agent.emit("session.exited", { exitKind: "error", reason: "exited with code 137" });
        yield* Effect.sleep("50 millis");
        expect(told).toEqual([
          "turn.started",
          "turn.completed:failed:exited with code 137",
          "session.exited",
        ]);
      }),
    ),
  );

  it.live("one event it can't read doesn't silence the agent for every chat", () =>
    withService(({ agent, told }) =>
      Effect.gen(function* () {
        agent.emit("turn.started", {}, { provider: ProviderDriverKind.make("claudeAgent") });
        agent.emit("turn.started");
        yield* Effect.sleep("50 millis");
        expect(told).toEqual(["turn.started"]);
      }),
    ),
  );

  it.live("hands the message to a new session when the old one closed on the way", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.script.sends.push(() => {
          agent.lose();
          return Effect.fail(
            new ProviderAdapterSessionClosedError({ provider: CODEX, threadId: chat }),
          );
        });
        const turn = yield* provider.sendTurn(message);
        expect(turn.turnId).toBe(turnId);
        expect(agent.calls).toEqual(["send", "start", "send"]);
      }),
    ),
  );

  it.live("says so when the session closes twice under the message", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        const gone: Send = () => {
          agent.lose();
          return Effect.fail(
            new ProviderAdapterSessionNotFoundError({ provider: CODEX, threadId: chat }),
          );
        };
        agent.script.sends.push(gone, gone);
        const error = yield* provider.sendTurn(message).pipe(Effect.flip);
        expect(error.message).toContain("Send the message again");
        expect(agent.calls).toEqual(["send", "start", "send"]);
      }),
    ),
  );

  it.live("does not repeat a message the agent may have taken", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.script.sends.push(() => {
          agent.lose();
          return Effect.fail(
            new ProviderAdapterSessionClosedError({
              provider: CODEX,
              threadId: chat,
              cause: new Error("died while answering"),
            }),
          );
        });
        yield* provider.sendTurn(message).pipe(Effect.flip);
        expect(agent.calls).toEqual(["send"]);
      }),
    ),
  );

  it.live("Stop does not start an agent only to stop it", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.lose();
        yield* provider.interruptTurn({ threadId: chat });
        expect(agent.calls).toEqual([]);
      }),
    ),
  );

  it.live("Stop ends an agent that doesn't react to it, and frees the chat", () =>
    withService(({ provider, agent, told }) =>
      Effect.gen(function* () {
        yield* provider.sendTurn(message);
        yield* provider.interruptTurn({ threadId: chat });
        yield* Effect.sleep("900 millis");
        expect(agent.calls).toEqual(["send", "interrupt", "stop"]);
        expect(told).toEqual(["turn.started", "turn.completed:interrupted:", "session.exited"]);
        // The next message gets a new session.
        yield* provider.sendTurn(message);
        expect(agent.calls.slice(3)).toEqual(["start", "send"]);
      }),
    ),
  );

  it.live("Stop returns when the agent hangs on the interrupt itself", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.script.interrupt = Effect.never;
        yield* provider.sendTurn(message);
        yield* provider.interruptTurn({ threadId: chat }).pipe(Effect.timeout("3 seconds"));
        expect(agent.calls).toEqual(["send", "interrupt", "stop"]);
      }),
    ),
  );

  it.live("Stop leaves an agent that obeyed alone", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.script.interrupt = Effect.sync(() =>
          agent.emit("turn.completed", { state: "interrupted" }),
        );
        yield* provider.sendTurn(message);
        yield* provider.interruptTurn({ threadId: chat });
        yield* Effect.sleep("800 millis");
        expect(agent.calls).toEqual(["send", "interrupt"]);
      }),
    ),
  );

  it.live("a chat stopped for good doesn't hand its last message to a new session", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.script.sends.push(() =>
          provider
            .stopSession({ threadId: chat, callOffMessages: true })
            .pipe(
              Effect.orDie,
              Effect.andThen(
                Effect.fail(
                  new ProviderAdapterSessionClosedError({ provider: CODEX, threadId: chat }),
                ),
              ),
            ),
        );
        const error = yield* provider.sendTurn(message).pipe(Effect.flip);
        expect(error).not.toBeInstanceOf(ProviderAdapterRequestError);
        expect(agent.calls).toEqual(["send", "stop"]);
      }),
    ),
  );

  it.live("one chat starts one agent, however many messages find it gone", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.lose();
        agent.script.startTakes = "100 millis";
        // The first message reopens the session while the chat's queue, already
        // at the second one, sees no agent and starts it too.
        const [, second] = yield* Effect.all(
          [provider.sendTurn(message), provider.startSession(chat, startInput)],
          { concurrency: "unbounded" },
        );
        expect(second.status).toBe("ready");
        yield* provider.sendTurn(message);
        expect(agent.calls).toEqual(["start", "send", "send"]);
      }),
    ),
  );

  it.live("a start that was asked for on purpose still replaces the agent", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        yield* provider.startSession(chat, { ...startInput, runtimeMode: "approval-required" });
        expect(agent.calls).toEqual(["start"]);
      }),
    ),
  );

  it.live("an agent that never takes the message is ended, and the chat hears why", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        agent.script.sends.push(() => Effect.never);
        const error = yield* provider
          .sendTurn(message)
          .pipe(Effect.timeout("3 seconds"), Effect.flip);
        expect(error.message).toContain("didn't take your message");
        expect(agent.calls).toEqual(["send", "stop"]);
        // The next one gets a new agent.
        yield* provider.sendTurn(message);
        expect(agent.calls.slice(2)).toEqual(["start", "send"]);
      }),
    ),
  );

  it.live("a message that waits for the turn before it may take its time", () =>
    withService(({ provider, agent }) =>
      Effect.gen(function* () {
        yield* provider.sendTurn(message);
        agent.script.sends.push(() =>
          Effect.sleep("900 millis").pipe(Effect.as({ threadId: chat, turnId })),
        );
        yield* provider.sendTurn(message);
        expect(agent.calls).toEqual(["send", "send"]);
      }),
    ),
  );
});
