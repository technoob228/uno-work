/**
 * A message the agent answers with an error, on a real agent process: the chat
 * ends as failed, whatever comes first, the turn's start or its error. It used
 * to stay "Working" for ever: the error was written past the queue of the
 * agent's events, and the turn's start, still in that queue, came after it.
 */
import { existsSync, readFileSync } from "node:fs";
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
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";
const note = (name, text = "") => appendFileSync(process.argv[1] + "." + name, text + "\\n");
if (existsSync(process.argv[1] + ".broken")) process.exit(4);
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
const configOptions = [{ id: "model", name: "Model", category: "model", type: "select",
  currentValue: "default", options: [{ value: "default", name: "Default" }] }];
const waiting = [];
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.method === "session/cancel") {
    if (waiting.some(({ how }) => how === "leave")) process.exit(3);
    for (const { id, how } of waiting.splice(0)) {
      if (how === "refuse") send({ id, error: { code: -32000, message: "aborted" } });
    }
  }
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return void setTimeout(() => send({ id: msg.id, result: { protocolVersion: 1,
    agentCapabilities: { loadSession: true }, agentInfo: { name: "failing", version: "1" }, authMethods: [] } }),
    existsSync(process.argv[1] + ".slow") ? 1000 : 0);
  if (msg.method === "session/new") return send({ id: msg.id, result: { sessionId: "s-" + process.pid, configOptions } });
  if (msg.method !== "session/prompt") return send({ id: msg.id, result: { configOptions } });
  const text = msg.params.prompt.map((block) => block.text ?? "").join(" ");
  note("prompts", process.pid + " " + text);
  if (text.includes("exit for good")) return void setTimeout(() => { note("broken"); process.exit(3); }, 700);
  if (text.includes("next one is slow")) return void setTimeout(() => { note("slow"); process.exit(3); }, 700);
  if (text.includes("exit at once")) { process.stderr.write("out of memory\\n"); process.exit(3); }
  if (text.includes("answer nonsense")) return send({ id: msg.id, result: {} });
  const refuse = () => { send({ id: msg.id, error: { code: -32000, message: "quota is over" } }); note("refused"); };
  if (text.includes("refuse at once")) return refuse();
  if (text.includes("refuse later")) return void setTimeout(refuse, 700);
  if (text.includes("exit later")) return void setTimeout(() => process.exit(3), 700);
  const stop = /on stop (refuse|leave|ignore)/.exec(text);
  if (stop) return void waiting.push({ id: msg.id, how: stop[1] });
  send({ method: "session/update", params: { sessionId: msg.params.sessionId, update: {
    sessionUpdate: "agent_message_chunk", content: { type: "text", text: "All good: " + text.slice(-7) } } } });
  setTimeout(() => send({ id: msg.id, result: { stopReason: "end_turn" } }), 300);
});
`;

/** What the agent wrote down, a line each: every prompt it got (with its process), every refusal, its last word. */
type AgentNotes = (name: "prompts" | "refused" | "slow") => ReadonlyArray<string>;

const withFailingAgent = <A, E>(
  use: (harness: OrchestrationIntegrationHarness, notes: AgentNotes) => Effect.Effect<A, E>,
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
            interruptSettleTimeoutMs: 700,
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
          .pipe(
            Effect.andThen(
              use(harness, (name) =>
                existsSync(`${agent}.${name}`)
                  ? readFileSync(`${agent}.${name}`, "utf8").trimEnd().split("\n")
                  : [],
              ),
            ),
          ),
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

const pressStop = (harness: OrchestrationIntegrationHarness, threadId: ThreadId, nth = 1) =>
  harness.engine.dispatch({
    type: "thread.turn.interrupt",
    commandId: CommandId.make(`cmd-stop-${nth}`),
    threadId,
    createdAt: new Date().toISOString(),
  });

const closeChat = (harness: OrchestrationIntegrationHarness, threadId: ThreadId) =>
  harness.engine.dispatch({
    type: "thread.session.stop",
    commandId: CommandId.make("cmd-close"),
    threadId,
    createdAt: new Date().toISOString(),
  });

const detailOf = (activity: OrchestrationThread["activities"][number]) =>
  (activity.payload as { readonly detail?: string }).detail;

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
            yield* pressStop(harness, chat);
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

/** The chat runs its first message, and the agent has it. */
const startedWith = (harness: OrchestrationIntegrationHarness, kind: Kind, text: string) =>
  Effect.gen(function* () {
    const chat = yield* openChat(harness, "chat", kind);
    yield* send(harness, chat, text);
    yield* harness.waitForThread(
      chat,
      (thread) => thread.session?.status === "running" && thread.session.activeTurnId !== null,
    );
    yield* Effect.sleep("300 millis");
    return chat;
  });

const replies = (thread: OrchestrationThread) =>
  thread.messages.flatMap((message) => (message.role === "assistant" ? [message.text] : []));

const errorsShown = (harness: OrchestrationIntegrationHarness, chat: ThreadId) =>
  Effect.map(sessionsOf(harness, chat), (states) =>
    states.flatMap((state) => (state.status === "error" ? [state.lastError] : [])),
  );

for (const kind of KINDS) {
  it.live(`${kind}: Stop right after the agent refused the message stops the chat`, () =>
    withFailingAgent(
      (harness, notes) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "refuse later");
          while (notes("refused").length === 0) yield* Effect.sleep("5 millis");
          yield* Effect.sleep("30 millis");
          yield* pressStop(harness, chat);
          yield* Effect.sleep("1 second");
          const stopped = yield* harness.waitForThread(chat, () => true);
          assert.equal(stopped.session?.status, "ready");
          assert.isNull(stopped.session?.lastError ?? null);
          assert.equal(failuresIn(stopped), 0);
        }),
      { kind },
    ),
  );

  it.live(`${kind}: a chat closed in the middle of its turn shows no error`, () =>
    withFailingAgent(
      (harness) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "on stop refuse");
          yield* closeChat(harness, chat);
          yield* Effect.sleep("1 second");
          const closed = yield* harness.waitForThread(chat, () => true);
          assert.equal(closed.session?.status, "stopped");
          assert.deepEqual(yield* errorsShown(harness, chat), []);
          assert.equal(failuresIn(closed), 0);
        }),
      { kind },
    ),
  );

  it.live(`${kind}: a message sent into a turn that fails is answered, and the chat is well`, () =>
    withFailingAgent(
      (harness) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "refuse later");
          yield* send(harness, chat, "hello", 2);
          yield* harness.waitForThread(
            chat,
            (thread) => failuresIn(thread) === 1 && replies(thread).length === 1,
          );
          yield* Effect.sleep("1 second");
          const thread = yield* harness.waitForThread(chat, () => true);
          assert.equal(thread.session?.status, "ready");
          assert.isNull(thread.session?.lastError ?? null);
          assert.equal(failuresIn(thread), 1);
        }),
      { kind },
    ),
  );

  it.live(`${kind}: Stop ends two messages at once, and neither has failed`, () =>
    withFailingAgent(
      (harness) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "on stop refuse");
          yield* send(harness, chat, "on stop refuse", 2);
          yield* Effect.sleep("300 millis");
          yield* pressStop(harness, chat);
          // Hermes goes on to the one that waited.
          yield* Effect.sleep("500 millis");
          yield* pressStop(harness, chat, 2);
          yield* Effect.sleep("1500 millis");
          const thread = yield* harness.waitForThread(chat, () => true);
          assert.equal(thread.session?.status, "ready");
          assert.deepEqual(yield* errorsShown(harness, chat), []);
          assert.equal(failuresIn(thread), 0);
        }),
      { kind },
    ),
  );
}

// Cursor gets a message at once, in the middle of a turn too: none waits.
for (const kind of [CUSTOM_HARNESS_DRIVER_KIND, "hermes"] as const) {
  it.live(`${kind}: messages that waited for a dying agent go to the new one, once each`, () =>
    withFailingAgent(
      (harness, notes) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "exit later");
          yield* send(harness, chat, "hello 2", 2);
          yield* send(harness, chat, "hello 3", 3);
          const thread = yield* harness.waitForThread(
            chat,
            (thread) => answered(thread) && replies(thread).length === 2,
          );
          assert.deepEqual(replies(thread), ["All good: hello 2", "All good: hello 3"]);
          assert.equal(failuresIn(thread), 1);
          const [first, ...rest] = notes("prompts").map((line) => line.split(" ")[0]);
          assert.equal(rest.length, 2);
          assert.equal(new Set(rest).size, 1, "one new agent for both");
          assert.notInclude(rest, first);
        }),
      { kind },
    ),
  );

  it.live(`${kind}: a message that waited is not lost in silence when no agent starts`, () =>
    withFailingAgent(
      (harness) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "exit for good");
          yield* send(harness, chat, "hello", 2);
          const thread = yield* harness.waitForThread(chat, (thread) => failuresIn(thread) === 2);
          assert.equal(thread.session?.status, "error");
          assert.isNotEmpty(thread.session?.lastError);
        }),
      { kind },
    ),
  );
}

it.live("hermes: a message that waited goes to a new agent when the old one ignores Stop", () =>
  withFailingAgent(
    (harness, notes) =>
      Effect.gen(function* () {
        const chat = yield* startedWith(harness, "hermes", "on stop ignore");
        yield* send(harness, chat, "hello 2", 2);
        yield* Effect.sleep("300 millis");
        yield* pressStop(harness, chat);
        const thread = yield* harness.waitForThread(chat, answered);
        assert.deepEqual(replies(thread), ["All good: hello 2"]);
        assert.equal(failuresIn(thread), 0);
        assert.equal(new Set(notes("prompts").map((line) => line.split(" ")[0])).size, 2);
      }),
    { kind: "hermes" },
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

for (const kind of [CUSTOM_HARNESS_DRIVER_KIND, "hermes"] as const) {
  for (const [name, press, status] of [
    ["Stop", pressStop, "ready"],
    ["closing the chat", closeChat, "stopped"],
  ] as const) {
    it.live(`${kind}: ${name} calls off a message while its new agent is on its way`, () =>
      withFailingAgent(
        (harness, notes) =>
          Effect.gen(function* () {
            const chat = yield* startedWith(harness, kind, "next one is slow");
            yield* send(harness, chat, "hello", 2);
            while (notes("slow").length === 0) yield* Effect.sleep("5 millis");
            yield* Effect.sleep("400 millis");
            yield* press(harness, chat);
            // At once, not when the agent is up.
            yield* Effect.sleep("300 millis");
            assert.deepEqual(yield* harness.providerService.listSessions(), []);
            assert.equal((yield* harness.waitForThread(chat, () => true)).session?.status, status);
            yield* Effect.sleep("2 seconds");
            const later = yield* harness.waitForThread(chat, () => true);
            assert.equal(later.session?.status, status);
            assert.equal(failuresIn(later), 1);
            assert.equal(notes("prompts").length, 1);
            assert.deepEqual(yield* harness.providerService.listSessions(), []);
          }),
        { kind },
      ),
    );
  }
}

for (const kind of [CUSTOM_HARNESS_DRIVER_KIND, "hermes"] as const) {
  // While the new agent starts (1 s), and in the message it then works on.
  for (const wait of [300, 1300]) {
    it.live(
      `${kind}: a message sent ${wait} ms after the agent died joins the one that waited`,
      () =>
        withFailingAgent(
          (harness, notes) =>
            Effect.gen(function* () {
              const chat = yield* startedWith(harness, kind, "next one is slow");
              yield* send(harness, chat, "hello 2", 2);
              while (notes("slow").length === 0) yield* Effect.sleep("5 millis");
              yield* Effect.sleep(wait);
              yield* send(harness, chat, "hello 3", 3);
              yield* Effect.sleep("3 seconds");
              const thread = yield* harness.waitForThread(chat, () => true);
              assert.deepEqual(replies(thread), ["All good: hello 2", "All good: hello 3"]);
              assert.equal(notes("prompts").length, 3);
              assert.equal(thread.session?.status, "ready");
              assert.equal(failuresIn(thread), 1);
            }),
          { kind },
        ),
    );
  }
}

for (const kind of KINDS) {
  it.live(`${kind}: a message whose agent was restarted for another access says so`, () =>
    withFailingAgent(
      (harness) =>
        Effect.gen(function* () {
          const chat = yield* startedWith(harness, kind, "on stop refuse");
          yield* harness.engine.dispatch({
            type: "thread.runtime-mode.set",
            commandId: CommandId.make("cmd-access"),
            threadId: chat,
            runtimeMode: "approval-required",
            createdAt: new Date().toISOString(),
          });
          yield* Effect.sleep("2 seconds");
          const thread = yield* harness.waitForThread(chat, () => true);
          assert.equal(thread.session?.status, "ready");
          assert.isNull(thread.session?.activeTurnId ?? null);
          assert.deepEqual(yield* errorsShown(harness, chat), []);
          assert.deepEqual(
            thread.activities.flatMap((activity) =>
              activity.kind === "provider.turn.start.failed" ? [detailOf(activity)] : [],
            ),
            ["The agent was restarted before it finished this message."],
          );
        }),
      { kind },
    ),
  );
}
