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
  CursorSettings,
  CUSTOM_HARNESS_DRIVER_KIND,
  CustomHarnessSettings,
  DEFAULT_PROVIDER_INTERACTION_MODE,
  defaultInstanceIdForDriver,
  HermesSettings,
  MessageId,
  type OrchestrationSession,
  type OrchestrationThread,
  ProjectId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";

import { ServerConfig } from "../src/config.ts";
import { makeCursorAdapter } from "../src/provider/Layers/CursorAdapter.ts";
import { makeCustomHarnessAdapter } from "../src/provider/Layers/CustomHarnessAdapter.ts";
import { makeHermesAdapter } from "../src/provider/Layers/HermesAdapter.ts";
import { ServerSettingsService } from "../src/serverSettings.ts";
import {
  makeOrchestrationIntegrationHarness,
  type OrchestrationIntegrationHarness,
} from "./OrchestrationEngineHarness.integration.ts";

const PROJECT_ID = ProjectId.make("project-1");
/** The adapters that talk to an agent process over ACP. */
const KINDS = [CUSTOM_HARNESS_DRIVER_KIND, "hermes", "cursor"] as const;
type Kind = (typeof KINDS)[number];
const instanceOf = (kind: Kind) => defaultInstanceIdForDriver(ProviderDriverKind.make(kind));

/** An ACP agent that does what the message says. */
const AGENT = `
import { createInterface } from "node:readline";
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
const configOptions = [{ id: "model", name: "Model", category: "model", type: "select",
  currentValue: "default", options: [{ value: "default", name: "Default" }] }];
let waiting;
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "session/cancel" && waiting?.how === "leave") process.exit(3);
  if (msg.method === "session/cancel" && waiting) return send({ id: waiting.id, error: { code: -32000, message: "aborted" } });
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return send({ id: msg.id, result: { protocolVersion: 1,
    agentCapabilities: { loadSession: true }, agentInfo: { name: "failing", version: "1" }, authMethods: [] } });
  if (msg.method === "session/new") return send({ id: msg.id, result: { sessionId: "s-" + process.pid, configOptions } });
  if (msg.method !== "session/prompt") return send({ id: msg.id, result: { configOptions } });
  const text = msg.params.prompt.map((block) => block.text ?? "").join(" ");
  if (text.includes("exit at once")) { process.stderr.write("out of memory\\n"); process.exit(3); }
  if (text.includes("answer nonsense")) return send({ id: msg.id, result: {} });
  const refuse = () => send({ id: msg.id, error: { code: -32000, message: "quota is over" } });
  if (text.includes("refuse at once")) return refuse();
  if (text.includes("refuse later")) return void setTimeout(refuse, 700);
  if (text.includes("exit later")) return void setTimeout(() => process.exit(3), 700);
  const stop = /on stop (refuse|leave)/.exec(text);
  if (stop) return void (waiting = { id: msg.id, how: stop[1] });
  send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: {
    sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All good." } } } });
  setTimeout(() => send({ id: msg.id, result: { stopReason: "end_turn" } }), 300);
});
`;

const withFailingAgent = <A, E>(
  use: (harness: OrchestrationIntegrationHarness) => Effect.Effect<A, E>,
  options: { readonly source?: string; readonly kind?: Kind } = {},
) =>
  Effect.gen(function* () {
    const fileSystem = yield* FileSystem.FileSystem;
    const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uno-failing-agent-" });
    const agent = path.join(directory, "agent.mjs");
    yield* fileSystem.writeFileString(agent, options.source ?? AGENT);
    const binaryPath = path.join(directory, "agent");
    yield* fileSystem.writeFileString(
      binaryPath,
      `#!/bin/sh\nexec "${process.execPath}" "${agent}"\n`,
    );
    yield* fileSystem.chmod(binaryPath, 0o755);
    const kind = options.kind ?? CUSTOM_HARNESS_DRIVER_KIND;
    const environment = { PATH: process.env.PATH ?? "", HERMES_HOME: path.join(directory, "home") };
    const adapter =
      kind === "hermes"
        ? yield* makeHermesAdapter(Schema.decodeSync(HermesSettings)({ binaryPath }), {
            environment,
          })
        : kind === "cursor"
          ? yield* makeCursorAdapter(Schema.decodeSync(CursorSettings)({ binaryPath }), {
              environment,
            })
          : yield* makeCustomHarnessAdapter(
              Schema.decodeSync(CustomHarnessSettings)({ command: binaryPath, args: [] }),
              { instanceId: instanceOf(kind), displayName: "Failing", environment },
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
            defaultModelSelection: { instanceId: instanceOf(kind), model: "default" },
            createdAt: new Date().toISOString(),
          })
          .pipe(Effect.andThen(use(harness))),
      (harness) => harness.dispose,
    );
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        ServerConfig.layerTest(process.cwd(), { prefix: "uno-failing-config-" }),
        ServerSettingsService.layerTest(),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

const openChat = (
  harness: OrchestrationIntegrationHarness,
  name: string,
  kind: Kind = CUSTOM_HARNESS_DRIVER_KIND,
) =>
  harness.engine
    .dispatch({
      type: "thread.create",
      commandId: CommandId.make(`cmd-create-${name}`),
      threadId: ThreadId.make(name),
      projectId: PROJECT_ID,
      title: name,
      modelSelection: { instanceId: instanceOf(kind), model: "default" },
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

const answered = (thread: OrchestrationThread) =>
  thread.session?.status === "ready" &&
  thread.messages.some((message) => message.role === "assistant" && !message.streaming);

for (const kind of KINDS) {
  it.live(`${kind}: a chat says why its agent exited, and goes on with a new one`, () =>
    withFailingAgent(
      (harness) =>
        Effect.gen(function* () {
          const chat = yield* openChat(harness, "after-exit", kind);
          yield* send(harness, chat, "exit at once");
          const failed = yield* settled(harness, chat);
          assert.equal(failed.session?.status, "error");
          assert.match(failed.session?.lastError ?? "", /stopped: .*code 3/);

          yield* send(harness, chat, "hello", 2);
          assert.equal(failuresIn(yield* harness.waitForThread(chat, answered)), 1);
        }),
      { kind },
    ),
  );

  for (const how of ["refuse", "leave"] as const) {
    it.live(`${kind}: a stopped chat is not failed when its agent answers Stop: ${how}`, () =>
      withFailingAgent(
        (harness) =>
          Effect.gen(function* () {
            const chat = yield* openChat(harness, "stopped", kind);
            yield* send(harness, chat, `on stop ${how}`);
            yield* harness.waitForThread(
              chat,
              (thread) =>
                thread.session?.status === "running" && thread.session.activeTurnId !== null,
            );
            // The agent has the message by then.
            yield* Effect.sleep("400 millis");
            yield* harness.engine.dispatch({
              type: "thread.turn.interrupt",
              commandId: CommandId.make("cmd-stop"),
              threadId: chat,
              createdAt: new Date().toISOString(),
            });
            yield* Effect.sleep("1500 millis");
            const stopped = yield* harness.waitForThread(chat, () => true);
            assert.include(["ready", "stopped"], stopped.session?.status);
            assert.isNull(stopped.session?.lastError ?? null);
            assert.equal(failuresIn(stopped), 0);

            yield* send(harness, chat, "hello", 2);
            assert.equal(failuresIn(yield* harness.waitForThread(chat, answered)), 0);
          }),
        { kind },
      ),
    );
  }
}

it.live("a message that waited for a dying agent says why it was not sent", () =>
  withFailingAgent((harness) =>
    Effect.gen(function* () {
      const chat = yield* openChat(harness, "waited");
      yield* send(harness, chat, "exit later");
      yield* harness.waitForThread(chat, (thread) => thread.session?.status === "running");
      yield* send(harness, chat, "hello", 2);
      const thread = yield* harness.waitForThread(chat, (thread) => failuresIn(thread) === 2);
      yield* Effect.sleep("500 millis");
      for (const activity of thread.activities) {
        if (activity.kind !== "provider.turn.start.failed") continue;
        assert.match(JSON.stringify(activity.payload), /Failing stopped: .*code 3/);
      }
      assert.equal((yield* harness.waitForThread(chat, () => true)).session?.status, "error");

      yield* send(harness, chat, "hello again", 3);
      yield* harness.waitForThread(chat, answered);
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
    { source: `process.stderr.write("no licence\\n"); process.exit(3);` },
  ),
);
