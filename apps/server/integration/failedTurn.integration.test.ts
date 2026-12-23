/**
 * A message the agent answers with an error, on a real agent process: the chat
 * ends as failed, whatever comes first, the turn's start or its error. It used
 * to stay "Working" for ever: the error was written past the queue of the
 * agent's events, and the turn's start, still in that queue, came after it.
 */
import path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, FileSystem, Layer, Schema, Stream } from "effect";
import {
  CommandId,
  CUSTOM_HARNESS_DRIVER_KIND,
  CustomHarnessSettings,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  defaultInstanceIdForDriver,
  MessageId,
  type OrchestrationSession,
  type OrchestrationThread,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";

import { ServerConfig } from "../src/config.ts";
import { makeCustomHarnessAdapter } from "../src/provider/Layers/CustomHarnessAdapter.ts";
import {
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";

const PROJECT_ID = ProjectId.make("project-1");
const INSTANCE_ID = defaultInstanceIdForDriver(ProviderDriverKind.make(CUSTOM_HARNESS_DRIVER_KIND));

/** An ACP agent that does what the message says. */
const AGENT = `
import { createInterface } from "node:readline";
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return send({ id: msg.id, result: { protocolVersion: 1,
    agentCapabilities: { loadSession: false }, agentInfo: { name: "failing", version: "1" }, authMethods: [] } });
  if (msg.method === "session/new") return send({ id: msg.id, result: { sessionId: "s-" + process.pid } });
  if (msg.method !== "session/prompt") return send({ id: msg.id, error: { code: -32601, message: "no" } });
  const text = msg.params.prompt.map((block) => block.text ?? "").join(" ");
  if (text.includes("exit at once")) { process.stderr.write("out of memory\\n"); process.exit(3); }
  if (text.includes("answer nonsense")) return send({ id: msg.id, result: {} });
  const refuse = () => send({ id: msg.id, error: { code: -32000, message: "quota is over" } });
  if (text.includes("refuse at once")) return refuse();
  if (text.includes("refuse later")) return void setTimeout(refuse, 700);
  send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: {
    sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All good." } } } });
  setTimeout(() => send({ id: msg.id, result: { stopReason: "end_turn" } }), 300);
});
`;

const withFailingAgent = <A, E>(
  use: (harness: OrchestrationIntegrationHarness) => Effect.Effect<A, E>,
  source: string = AGENT,
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uno-failing-agent-" });
    const agent = path.join(directory, "agent.mjs");
    yield* fileSystem.writeFileString(agent, source);
    const adapter = yield* makeCustomHarnessAdapter(
      Schema.decodeSync(CustomHarnessSettings)({ command: process.execPath, args: [agent] }),
      {
        instanceId: INSTANCE_ID,
        displayName: "Failing",
        environment: { PATH: process.env.PATH ?? "" },
      },
    );
    return yield* Effect.acquireUseRelease(
      makeOrchestrationIntegrationHarness({ adapter }),
      (harness) =>
        harness.engine
          .dispatch({
            type: "project.create",
            commandId: CommandId.make("cmd-project-create"),
            projectId: PROJECT_ID,
            title: "Integration Project",
            workspaceRoot: harness.workspaceDir,
            defaultModelSelection: { instanceId: INSTANCE_ID, model: "default" },
            createdAt: new Date().toISOString(),
          })
          .pipe(Effect.andThen(use(harness))),
      (harness) => harness.dispose,
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "uno-failing-config-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const openChat = (harness: OrchestrationIntegrationHarness, name: string) =>
  harness.engine
    .dispatch({
      type: "thread.create",
      commandId: CommandId.make(`cmd-create-${name}`),
      threadId: ThreadId.make(name),
      projectId: PROJECT_ID,
      title: name,
      modelSelection: { instanceId: INSTANCE_ID, model: "default" },
      interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
      runtimeMode: "full-access",
      branch: null,
      worktreePath: harness.workspaceDir,
      createdAt: new Date().toISOString(),
    })
    .pipe(Effect.as(ThreadId.make(name)));

const send = (
  harness: OrchestrationIntegrationHarness,
  threadId: ThreadId,
  text: string,
  nth = 1,
) =>
  harness.engine.dispatch({
    type: "thread.turn.start",
    commandId: CommandId.make(`cmd-send-${threadId}-${nth}`),
    threadId,
    message: {
      messageId: MessageId.make(`msg-${threadId}-${nth}`),
      role: "user",
      text,
      attachments: [],
    },
    interactionMode: DEFAULT_PROVIDER_INTERACTION_MODE,
    runtimeMode: "full-access",
    createdAt: new Date().toISOString(),
  });

const failuresIn = (thread: OrchestrationThread) =>
  thread.activities.filter((activity) => activity.kind === "provider.turn.start.failed").length;

/** Every state the chat went through, in order. */
const sessionsOf = (harness: OrchestrationIntegrationHarness, threadId: ThreadId) =>
  Stream.runCollect(harness.engine.readEvents(0)).pipe(
    Effect.map((events) =>
      Array.from(events).flatMap(
        (event): ReadonlyArray<OrchestrationSession> =>
          event.type === "thread.session-set" && event.payload.threadId === threadId
            ? [event.payload.session]
            : [],
      ),
    ),
  );

/** The failure is noted, and the late events of the turn had their time too. */
const settled = (harness: OrchestrationIntegrationHarness, threadId: ThreadId) =>
  harness
    .waitForThread(threadId, (thread) => failuresIn(thread) > 0)
    .pipe(
      Effect.andThen(Effect.sleep("500 millis")),
      Effect.andThen(harness.waitForThread(threadId, () => true)),
    );

for (const [name, text, error] of [
  ["refuses", "refuse at once", /quota is over/],
  ["answers nonsense", "answer nonsense", /stopReason/],
  ["exits", "exit at once", /Failing stopped.*out of memory/s],
] as const) {
  it.live(`a chat reads failed when the agent ${name} at once`, () =>
    withFailingAgent((harness) =>
      Effect.gen(function* () {
        const chats = yield* Effect.forEach(
          Array.from({ length: 8 }, (_, nth) => nth),
          (nth) => openChat(harness, `${name.replaceAll(" ", "-")}-${nth}`),
        );
        yield* Effect.forEach(chats, (chat) => send(harness, chat, text), {
          concurrency: "unbounded",
        });
        const ended = yield* Effect.forEach(chats, (chat) => settled(harness, chat), {
          concurrency: "unbounded",
        });
        assert.deepEqual(
          ended.map((thread) => [thread.session?.status, thread.session?.activeTurnId]),
          chats.map(() => ["error" as const, null]),
        );
        for (const thread of ended) {
          assert.match(thread.session?.lastError ?? "", error);
          assert.equal(failuresIn(thread), 1);
        }
      }),
    ),
  );
}

for (const [name, first, wait] of [
  ["right after it", "refuse at once", false],
  ["while the agent thinks", "refuse later", true],
] as const) {
  it.live(`an error leaves the next message alone, sent ${name}`, () =>
    withFailingAgent((harness) =>
      Effect.gen(function* () {
        const chats = yield* Effect.forEach(
          Array.from({ length: 8 }, (_, nth) => nth),
          (nth) => openChat(harness, `late-error-${nth}`),
        );
        yield* Effect.forEach(
          chats,
          (chat) =>
            Effect.gen(function* () {
              yield* send(harness, chat, first);
              if (wait) {
                yield* harness.waitForThread(
                  chat,
                  (thread) => thread.session?.status === "running",
                );
              }
              yield* send(harness, chat, "hello", 2);
              const thread = yield* harness.waitForThread(
                chat,
                (thread) =>
                  thread.session?.status === "ready" &&
                  thread.messages.some(
                    (message) => message.role === "assistant" && !message.streaming,
                  ),
              );
              assert.equal(failuresIn(thread), 1);
              assert.isNull(thread.session?.lastError ?? null);

              const states = yield* sessionsOf(harness, chat);
              const turns = [
                ...new Set(
                  states.flatMap((state) => (state.activeTurnId ? [state.activeTurnId] : [])),
                ),
              ];
              assert.equal(turns.length, 2);
              const second = states.slice(
                states.findIndex((state) => state.activeTurnId === turns[1]),
              );
              assert.isFalse(
                second.some((state) => state.status === "error"),
                second.map((state) => state.status).join(" > "),
              );
            }),
          { concurrency: "unbounded" },
        );
      }),
    ),
  );
}

it.live("a chat goes on after an agent that exited", () =>
  withFailingAgent((harness) =>
    Effect.gen(function* () {
      const chat = yield* openChat(harness, "after-exit");
      yield* send(harness, chat, "exit at once");
      yield* settled(harness, chat);
      yield* send(harness, chat, "hello", 2);
      const thread = yield* harness.waitForThread(
        chat,
        (thread) =>
          thread.session?.status === "ready" &&
          thread.messages.some((message) => message.role === "assistant" && !message.streaming),
      );
      assert.equal(failuresIn(thread), 1);
    }),
  ),
);

it.live("a chat reads failed when the agent exits before it says a word", () =>
  withFailingAgent(
    (harness) =>
      Effect.gen(function* () {
        const chats = yield* Effect.forEach(
          Array.from({ length: 8 }, (_, nth) => nth),
          (nth) => openChat(harness, `no-start-${nth}`),
        );
        yield* Effect.forEach(chats, (chat) => send(harness, chat, "hello"), {
          concurrency: "unbounded",
        });
        const ended = yield* Effect.forEach(chats, (chat) => settled(harness, chat), {
          concurrency: "unbounded",
        });
        for (const thread of ended) {
          assert.equal(thread.session?.status, "error");
          assert.isNull(thread.session?.activeTurnId);
          assert.isNotEmpty(thread.session?.lastError);
          assert.equal(failuresIn(thread), 1);
        }
      }),
    `process.stderr.write("no licence\\n"); process.exit(3);`,
  ),
);
