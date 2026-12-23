import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationEvent,
} from "@t3tools/contracts";
import { PLAN_RESUME_NOTE_BODY } from "@t3tools/shared/planLimitRules";
import { AUTOMATION_PROMPT_PREFIX, UNO_WORK_NOTE_PREFIX } from "@t3tools/shared/secretRequestCopy";
import { RESTART_NOTE_BODY, turnAutoRetryNoteBody } from "@t3tools/shared/turnErrorRetry";
import { messagesNotSent } from "@t3tools/shared/unsentMessage";
import { Effect, Layer, ManagedRuntime, Stream } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { describe, expect, it } from "vitest";

import { ServerConfig } from "../config.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../project/Layers/RepositoryIdentityResolver.ts";
import { SELF_UPDATE_CONTINUE_COMMAND_PREFIX } from "../selfUpdateTurns.ts";
import { SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT } from "../selfUpdateTurnsRuntime.ts";
import { systemCommandOrigin } from "./commandOrigin.ts";
import { OrchestrationEngineLive } from "./Layers/OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./Layers/ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./Layers/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineService } from "./Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "./Services/ProjectionSnapshotQuery.ts";
import {
  markCutOff,
  markHanding,
  readMessagesLeftUnsent,
  sendMessagesLeftUnsent,
  workedOn,
} from "./unsentMessages.ts";

/** Asked for in this order: "note" is Uno Work's own, "tg-…" comes from Telegram. */
const cut = (
  asked: ReadonlyArray<string | { readonly name: string; readonly text?: string }>,
  waiting: ReadonlyArray<string> = [],
) =>
  workedOn(
    asked
      .map((entry, index) => {
        const name = typeof entry === "string" ? entry : entry.name;
        const text = typeof entry === "string" ? undefined : entry.text;
        return {
          sequence: index + 1,
          messageId: MessageId.make(name),
          commandId: CommandId.make(
            name.startsWith("note")
              ? `self-update-continue:${name}`
              : name.startsWith("tg-")
                ? `telegram:${name}`
                : name,
          ),
          ...(text === undefined ? {} : { text }),
        };
      })
      .toReversed(),
    new Set(waiting),
  )?.messageId;

describe("the message a cut-off turn worked on", () => {
  it("is the last one that no longer waits", () => {
    expect(cut(["a"])).toBe("a");
    expect(cut(["a", "b", "c"], ["b", "c"])).toBe("a");
    expect(cut(["a"], ["a"])).toBeUndefined();
  });

  it("is the person's own when the turn went on by a note, once or again", () => {
    expect(cut(["a", "b", "note", "b"], ["b"])).toBe("a");
    expect(cut(["a", "note", "note 2"])).toBe("a");
  });

  it("is never a connector's, which runs again by itself", () => {
    expect(cut(["a", "tg-1"])).toBeUndefined();
    expect(cut(["a", "tg-1", "d"], ["d"])).toBeUndefined();
  });

  it("is found behind a connector's that waited for the same turn", () => {
    expect(cut(["a", "tg-1", "d", "note", "d"], ["d"])).toBe("a");
    expect(cut(["a", "tg-1", "note", "tg-2", "d"], ["tg-2", "d"])).toBe("a");
  });

  it("follows any continuation note back to the person's message, and skips non-continuation notes", () => {
    const autoRetry = `${UNO_WORK_NOTE_PREFIX}${turnAutoRetryNoteBody({ kind: "busy", attempt: 1, maxAttempts: 2 })}`;
    const planResume = `${UNO_WORK_NOTE_PREFIX}${PLAN_RESUME_NOTE_BODY}`;
    const automation = `${AUTOMATION_PROMPT_PREFIX}Daily check. Trigger: daily.]\n\nCheck status`;
    expect(cut(["a", { name: "retry-1", text: autoRetry }])).toBe("a");
    expect(cut(["a", { name: "plan-1", text: planResume }])).toBe("a");
    expect(cut(["a", { name: "auto-1", text: automation }])).toBeUndefined();
    expect(cut(["a", { name: "auto-1", text: automation }, "note"])).toBeUndefined();
  });
});

async function makeStore() {
  const layer = Layer.mergeAll(
    OrchestrationEngineLive.pipe(
      Layer.provide(OrchestrationProjectionSnapshotQueryLive),
      Layer.provide(OrchestrationProjectionPipelineLive),
    ),
    OrchestrationProjectionSnapshotQueryLive,
  ).pipe(
    Layer.provide(OrchestrationEventStoreLive),
    Layer.provide(OrchestrationCommandReceiptRepositoryLive),
    Layer.provide(RepositoryIdentityResolverLive),
    Layer.provideMerge(SqlitePersistenceMemory),
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "unsent-messages-test-" })),
    Layer.provideMerge(NodeServices.layer),
  );
  const runtime = ManagedRuntime.make(layer);
  const engine = await runtime.runPromise(Effect.service(OrchestrationEngineService));
  const snapshotQuery = await runtime.runPromise(Effect.service(ProjectionSnapshotQuery));
  const sql = await runtime.runPromise(Effect.service(SqlClient.SqlClient));
  const projectId = ProjectId.make("project-1");
  const threadId = ThreadId.make("thread-1");
  const now = () => new Date().toISOString();
  let cmdSeq = 0;
  const nextCmd = (prefix: string) => CommandId.make(`${prefix}-${++cmdSeq}`);

  await runtime.runPromise(
    engine.dispatch({
      type: "project.create",
      commandId: nextCmd("project"),
      projectId,
      title: "Project",
      workspaceRoot: process.cwd(),
      createdAt: now(),
    }),
  );
  await runtime.runPromise(
    engine.dispatch({
      type: "thread.create",
      commandId: nextCmd("thread"),
      threadId,
      projectId,
      title: "Chat",
      modelSelection: {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      },
      interactionMode: "default",
      runtimeMode: "full-access",
      branch: null,
      worktreePath: null,
      createdAt: now(),
    }),
  );

  const sendMessage = async (
    messageId: string,
    text: string,
    options?: {
      readonly commandId?: string;
      readonly origin?: ReturnType<typeof systemCommandOrigin>;
    },
  ) => {
    const { sequence } = await runtime.runPromise(
      engine.dispatch(
        {
          type: "thread.turn.start",
          commandId: CommandId.make(options?.commandId ?? `send-${++cmdSeq}`),
          threadId,
          message: {
            messageId: MessageId.make(messageId),
            role: "user",
            text,
            attachments: [],
          },
          interactionMode: "default",
          runtimeMode: "full-access",
          createdAt: now(),
        },
        options?.origin ? { origin: options.origin } : undefined,
      ),
    );
    return sequence;
  };

  const startTurn = async (sequence: number, turnId: string) => {
    await runtime.runPromise(markHanding(sql, sequence));
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.session.set",
        commandId: nextCmd("session-start"),
        threadId,
        session: {
          threadId,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: TurnId.make(turnId),
          lastError: null,
          updatedAt: now(),
        },
        createdAt: now(),
      }),
    );
  };

  const endTurn = async (status: "ready" | "error" = "ready") => {
    await runtime.runPromise(
      engine.dispatch({
        type: "thread.session.set",
        commandId: nextCmd("session-end"),
        threadId,
        session: {
          threadId,
          status,
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: null,
          lastError:
            status === "error" ? "Provider session did not survive a server restart." : null,
          updatedAt: now(),
        },
        createdAt: now(),
      }),
    );
  };

  const turnRequestAt = async (sequence: number) => {
    const events = await runtime.runPromise(
      Stream.runCollect(engine.readEvents(sequence - 1)).pipe(
        Effect.map((chunk) => Array.from(chunk)),
      ),
    );
    const event = events.find(
      (entry): entry is Extract<OrchestrationEvent, { type: "thread.turn-start-requested" }> =>
        entry.sequence === sequence && entry.type === "thread.turn-start-requested",
    );
    if (!event) throw new Error(`No turn-start-requested at sequence ${sequence}`);
    return event;
  };

  const marks = async () => {
    const snapshot = await runtime.runPromise(snapshotQuery.getSnapshot());
    const thread = snapshot.threads.find((entry) => entry.id === threadId)!;
    return new Map(
      [...messagesNotSent(thread.activities)].map(([id, { cutOff }]) => [String(id), cutOff]),
    );
  };

  const latestSequenceFor = async (messageId: string) => {
    const rows = await runtime.runPromise(sql<{ readonly sequence: number }>`
      SELECT sequence FROM orchestration_events
      WHERE aggregate_kind = 'thread'
        AND stream_id = ${threadId}
        AND event_type = 'thread.turn-start-requested'
        AND json_extract(payload_json, '$.messageId') = ${messageId}
      ORDER BY sequence DESC
      LIMIT 1
    `);
    return rows[0]!.sequence;
  };

  return {
    runtime,
    sql,
    threadId,
    sendMessage,
    startTurn,
    endTurn,
    turnRequestAt,
    marks,
    latestSequenceFor,
    dispose: () => runtime.dispose(),
  };
}

describe("cut-off marks across restarts and continuation notes", () => {
  it("marks the person's message when a continuation note was resent before being cut off", async () => {
    const store = await makeStore();
    try {
      const m1Seq = await store.sendMessage("m1", "Build the feature");
      await store.startTurn(m1Seq, "turn-1");
      await store.sendMessage("m2", "Follow-up question");

      // Restart 1: session reconciled, continuation C1 sent, M2 resent; agent still starting.
      await store.endTurn("error");
      const left1 = await store.runtime.runPromise(readMessagesLeftUnsent);
      await store.sendMessage("c1", `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`, {
        commandId: `${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}1`,
        origin: systemCommandOrigin(SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT),
      });
      await store.runtime.runPromise(sendMessagesLeftUnsent(left1));

      // Restart 2 while C1 and M2 are still waiting: C1 is resent with commandId `resend:<seq>`.
      const left2 = await store.runtime.runPromise(readMessagesLeftUnsent);
      await store.runtime.runPromise(sendMessagesLeftUnsent(left2));

      // Agent starts the resent C1; M2 still waits.
      const c1ResentSeq = await store.latestSequenceFor("c1");
      await store.startTurn(c1ResentSeq, "turn-c1");

      // Restart 3 (crash) cuts off C1 while M2 still waits.
      const left3 = await store.runtime.runPromise(readMessagesLeftUnsent);
      await store.endTurn("error");
      await store.runtime.runPromise(sendMessagesLeftUnsent(left3));

      expect([...(await store.marks())]).toEqual([["m1", true]]);
    } finally {
      await store.dispose();
    }
  });

  it("marks the person's message when a continuation note cannot be resent after handing over", async () => {
    const store = await makeStore();
    try {
      const m1Seq = await store.sendMessage("m1", "Build the feature");
      await store.startTurn(m1Seq, "turn-1");
      await store.sendMessage("m2", "Follow-up question");

      // Restart 1: reconciled, C1 dispatched, M2 resent.
      await store.endTurn("error");
      const left1 = await store.runtime.runPromise(readMessagesLeftUnsent);
      const c1Seq = await store.sendMessage("c1", `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`, {
        commandId: `${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}1`,
        origin: systemCommandOrigin(SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT),
      });
      await store.runtime.runPromise(sendMessagesLeftUnsent(left1));

      // C1 was being handed to the agent when Restart 2 crashed (activeTurnId is still null).
      await store.runtime.runPromise(markHanding(store.sql, c1Seq));

      const left2 = await store.runtime.runPromise(readMessagesLeftUnsent);
      await store.runtime.runPromise(sendMessagesLeftUnsent(left2));

      // M1 is marked cut off; invisible C1 gets no "Not sent" mark; M2 is resent.
      expect([...(await store.marks())]).toEqual([["m1", true]]);
      const m2Events = await store.runtime.runPromise(store.sql<{ readonly count: number }>`
        SELECT COUNT(*) AS count FROM orchestration_events
        WHERE aggregate_kind = 'thread'
          AND stream_id = ${store.threadId}
          AND event_type = 'thread.turn-start-requested'
          AND json_extract(payload_json, '$.messageId') = 'm2'
      `);
      expect(m2Events[0]!.count).toBe(3);
    } finally {
      await store.dispose();
    }
  });

  it("marks the person's message when a non-restart continuation note (auto-retry / plan resume) is cut off", async () => {
    const store = await makeStore();
    try {
      const m1Seq = await store.sendMessage("m1", "Build the feature");
      await store.startTurn(m1Seq, "turn-1");
      await store.endTurn("error");

      const retrySeq = await store.sendMessage(
        "retry-1",
        `${UNO_WORK_NOTE_PREFIX}${turnAutoRetryNoteBody({ kind: "busy", attempt: 1, maxAttempts: 2 })}`,
      );
      await store.startTurn(retrySeq, "turn-retry");
      await store.endTurn("ready");

      const retryEvent = await store.turnRequestAt(retrySeq);
      await store.runtime.runPromise(markCutOff(retryEvent));

      expect([...(await store.marks())]).toEqual([["m1", true]]);
    } finally {
      await store.dispose();
    }
  });

  it("does not mark an answered follow-up M2 when M2 already started before markCutOff(C1) runs", async () => {
    const store = await makeStore();
    try {
      const m1Seq = await store.sendMessage("m1", "First request");
      await store.startTurn(m1Seq, "turn-1");
      await store.sendMessage("m2", "Second request");

      // Clean restart: C1 continues M1, M2 is resent and waits behind C1.
      await store.endTurn("error");
      const left1 = await store.runtime.runPromise(readMessagesLeftUnsent);
      const c1Seq = await store.sendMessage("c1", `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`, {
        commandId: `${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}1`,
        origin: systemCommandOrigin(SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT),
      });
      await store.runtime.runPromise(sendMessagesLeftUnsent(left1));

      await store.startTurn(c1Seq, "turn-c1");
      await store.endTurn("ready");

      // M2 starts on the new agent and finishes before C1's markCutOff runs.
      const m2ResentSeq = await store.latestSequenceFor("m2");
      await store.startTurn(m2ResentSeq, "turn-2");
      await store.endTurn("ready");

      const c1Event = await store.turnRequestAt(c1Seq);
      await store.runtime.runPromise(markCutOff(c1Event));

      expect([...(await store.marks())]).toEqual([["m1", true]]);
    } finally {
      await store.dispose();
    }
  });

  it("does not overwrite a not-sent M2 with cut-off when C1 is later cut off", async () => {
    const store = await makeStore();
    try {
      const m1Seq = await store.sendMessage("m1", "First request");
      await store.startTurn(m1Seq, "turn-1");
      await store.sendMessage("m2", "Second request");

      // M2 exhausted resend attempts before the clean restart.
      await store.runtime.runPromise(store.sql`
        UPDATE unsent_messages SET resends = 3 WHERE message_id = 'm2'
      `);

      await store.endTurn("error");
      const left1 = await store.runtime.runPromise(readMessagesLeftUnsent);
      const c1Seq = await store.sendMessage("c1", `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`, {
        commandId: `${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}1`,
        origin: systemCommandOrigin(SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT),
      });
      // Marks M2 "Not sent" and forgets it from unsent_messages.
      await store.runtime.runPromise(sendMessagesLeftUnsent(left1));

      await store.startTurn(c1Seq, "turn-c1");
      await store.endTurn("ready");

      const c1Event = await store.turnRequestAt(c1Seq);
      await store.runtime.runPromise(markCutOff(c1Event));

      expect([...(await store.marks())]).toEqual([
        ["m2", false],
        ["m1", true],
      ]);
    } finally {
      await store.dispose();
    }
  });

  it("does not mistake a killed continuation from an earlier restart for a new one", async () => {
    const store = await makeStore();
    try {
      const m1Seq = await store.sendMessage("m1", "First request");
      await store.startTurn(m1Seq, "turn-1");
      await store.sendMessage("m2", "Second request");

      // Restart 1: C1 started working, but M2 stayed unsent at its earlier sequence.
      await store.endTurn("error");
      const c1Seq = await store.sendMessage("c1", `${UNO_WORK_NOTE_PREFIX}${RESTART_NOTE_BODY}`, {
        commandId: `${SELF_UPDATE_CONTINUE_COMMAND_PREFIX}1`,
        origin: systemCommandOrigin(SELF_UPDATE_CONTINUE_ORIGIN_COMPONENT),
      });
      await store.startTurn(c1Seq, "turn-c1");

      // Restart 2 (crash): no new continuation runs; M2 is resent and M1 must be marked cut off.
      const left2 = await store.runtime.runPromise(readMessagesLeftUnsent);
      await store.endTurn("error");
      await store.runtime.runPromise(sendMessagesLeftUnsent(left2));

      expect([...(await store.marks())]).toEqual([["m1", true]]);
    } finally {
      await store.dispose();
    }
  });
});
