/**
 * When a turn is over in the read models. Only the session knows: a turn that
 * was stopped, or ended without a word or a checkpoint, used to stay "running"
 * there, and whoever waited for the chat waited for ever.
 */
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationSessionStatus,
} from "@t3tools/contracts";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Layer, Option, Stream } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { ServerConfig } from "../../config.ts";
import { OrchestrationCommandReceiptRepositoryLive } from "../../persistence/Layers/OrchestrationCommandReceipts.ts";
import { OrchestrationEventStoreLive } from "../../persistence/Layers/OrchestrationEventStore.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { RepositoryIdentityResolverLive } from "../../project/Layers/RepositoryIdentityResolver.ts";
import { createEmptyReadModel, projectEvent } from "../projector.ts";
import { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { OrchestrationEngineLive } from "./OrchestrationEngine.ts";
import { OrchestrationProjectionPipelineLive } from "./ProjectionPipeline.ts";
import { OrchestrationProjectionSnapshotQueryLive } from "./ProjectionSnapshotQuery.ts";

const layer = OrchestrationEngineLive.pipe(
  Layer.provideMerge(OrchestrationProjectionSnapshotQueryLive),
  Layer.provide(OrchestrationProjectionPipelineLive),
  Layer.provide(OrchestrationEventStoreLive),
  Layer.provide(OrchestrationCommandReceiptRepositoryLive),
  Layer.provide(RepositoryIdentityResolverLive),
  Layer.provideMerge(SqlitePersistenceMemory),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "uno-turn-ends-" })),
  Layer.provideMerge(NodeServices.layer),
);

let chats = 0;

/** One chat, told step by step what its session does. */
const makeChat = Effect.gen(function* () {
  const engine = yield* OrchestrationEngineService;
  const sql = yield* SqlClient.SqlClient;
  const snapshots = yield* ProjectionSnapshotQuery;
  const name = `chat-${(chats += 1)}`;
  const threadId = ThreadId.make(name);
  let steps = 0;
  const at = () => new Date(Date.UTC(2026, 11, 23, 1, 0, (steps += 1))).toISOString();
  const send = (command: Record<string, unknown>) => {
    const createdAt = at();
    return engine.dispatch({
      commandId: CommandId.make(`${name}-${steps}`),
      createdAt,
      ...command,
    } as unknown as OrchestrationCommand);
  };
  const projectId = ProjectId.make(`project-${name}`);
  yield* send({
    type: "project.create",
    projectId,
    title: name,
    workspaceRoot: `/tmp/${name}`,
    defaultModelSelection: null,
  });
  yield* send({
    type: "thread.create",
    threadId,
    projectId,
    title: name,
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
  });
  return {
    session: (status: OrchestrationSessionStatus, turn: string | null = null) =>
      send({
        type: "thread.session.set",
        threadId,
        session: {
          threadId,
          status,
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: turn === null ? null : TurnId.make(turn),
          lastError: status === "error" ? "it broke" : null,
          updatedAt: at(),
        },
      }),
    interrupt: (turn?: string) =>
      send({
        type: "thread.turn.interrupt",
        threadId,
        ...(turn === undefined ? {} : { turnId: TurnId.make(turn) }),
      }),
    text: (turn: string) =>
      send({
        type: "thread.message.assistant.delta",
        threadId,
        messageId: MessageId.make(`${name}-${turn}`),
        turnId: TurnId.make(turn),
        delta: "word ",
      }),
    turns: sql<{ readonly turnId: string; readonly state: string; readonly ended: number }>`
      SELECT turn_id AS "turnId", state, completed_at IS NOT NULL AS ended
      FROM projection_turns
      WHERE thread_id = ${threadId} AND turn_id IS NOT NULL
      ORDER BY requested_at, turn_id
    `.pipe(Effect.map((rows) => rows.map((row) => `${row.turnId}:${row.state}:${row.ended}`))),
    /** The latest turn as the shell of the chat, and as the engine's own model, tell it. */
    latest: Effect.gen(function* () {
      const shell = yield* snapshots.getThreadShellById(threadId);
      const events = yield* Stream.runCollect(engine.readEvents(0));
      let model = createEmptyReadModel(at());
      for (const event of events) model = yield* projectEvent(model, event);
      return {
        shell: Option.getOrNull(shell)?.latestTurn?.state ?? null,
        model: model.threads.find((thread) => thread.id === threadId)?.latestTurn?.state ?? null,
      };
    }),
  };
});

it.layer(layer)("the end of a turn", (it) => {
  it.effect("comes with the session that is free again, also without a word", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.session("running", "a");
      assert.deepEqual(yield* chat.turns, ["a:running:0"]);
      yield* chat.session("ready");
      assert.deepEqual(yield* chat.turns, ["a:completed:1"]);
      assert.deepEqual(yield* chat.latest, { shell: "completed", model: "completed" });
    }),
  );

  it.effect("is the Stop, which names no turn", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.session("running", "a");
      yield* chat.text("a");
      yield* chat.interrupt();
      assert.deepEqual(yield* chat.turns, ["a:interrupted:1"]);
      yield* chat.session("ready");
      assert.deepEqual(yield* chat.latest, { shell: "interrupted", model: "interrupted" });
    }),
  );

  it.effect("is an error or an end of the agent", () =>
    Effect.gen(function* () {
      const broken = yield* makeChat;
      yield* broken.session("running", "a");
      yield* broken.session("error");
      assert.deepEqual(yield* broken.latest, { shell: "error", model: "error" });

      const stopped = yield* makeChat;
      yield* stopped.session("running", "a");
      yield* stopped.session("stopped");
      assert.deepEqual(yield* stopped.latest, { shell: "interrupted", model: "interrupted" });
    }),
  );

  it.effect("does not come while the agent goes on, or is asked again", () =>
    Effect.gen(function* () {
      const chat = yield* makeChat;
      yield* chat.session("running", "a");
      // A warning in the middle of the turn, then the automatic retry.
      yield* chat.session("error", "a");
      assert.deepEqual(yield* chat.turns, ["a:running:0"]);
      yield* chat.session("running");
      assert.deepEqual(yield* chat.turns, ["a:running:0"]);
      yield* chat.session("running", "b");
      assert.deepEqual(yield* chat.turns, ["a:interrupted:1", "b:running:0"]);
    }),
  );

  it.effect("is the same in both read models, whatever the order of events", () =>
    Effect.gen(function* () {
      // A fixed linear congruential generator: a failure can be run again.
      let seed = 20261223;
      const pick = (count: number) => {
        seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
        return (seed >>> 8) % count;
      };
      const free = ["ready", "error", "stopped", "interrupted", "idle"] as const;
      for (let round = 0; round < 12; round += 1) {
        const chat = yield* makeChat;
        const told: string[] = [];
        let turn = 0;
        let over = false;
        for (let step = 0; step < 10; step += 1) {
          const kind = pick(6);
          if (kind <= 1) {
            // A turn that is over does not run again; the next message starts a new one.
            turn += over ? 1 : kind;
            over = false;
            told.push(`run ${turn}`);
            yield* chat.session("running", `t${turn}`);
          } else if (kind === 2) {
            told.push("text");
            yield* chat.text(`t${turn}`);
          } else if (kind === 3) {
            told.push("stop");
            over = true;
            yield* chat.interrupt();
          } else {
            const status = free[pick(free.length)] ?? "ready";
            told.push(status);
            over = true;
            yield* chat.session(status);
            // The session runs nothing: no turn may read as running.
            const running = (yield* chat.turns).filter((row) => row.includes(":running:"));
            assert.deepEqual(running, [], told.join(", "));
          }
        }
        const { shell, model } = yield* chat.latest;
        if (told.some((step) => step.startsWith("run"))) {
          assert.equal(shell, model, told.join(", "));
        }
      }
    }),
  );
});
