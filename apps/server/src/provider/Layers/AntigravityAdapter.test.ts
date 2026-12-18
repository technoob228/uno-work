/**
 * AntigravityAdapter end to end against a stand-in for `agy acp`
 * (testUtils/fakeAntigravityAcpAgent.mjs, spawned for real):
 *   - advertises `clientCapabilities.elicitation.form`;
 *   - handles `agy`'s `ask_question` `elicitation/create` requests (string wire ids,
 *     lexical `q1`/`q10`/`q2` keys, `qN_other`, single- & multi-select, attached files)
 *     as interactive `user-input.requested` cards and answers with flat wire responses;
 *   - cancels pending elicitations on `interruptTurn`;
 *   - retries text-only when a session rejects inline image attachments for a pending question.
 */
import { chmod, copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { Effect, Fiber, Layer, Schema, Stream } from "effect";

import {
  AntigravitySettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  type ProviderUserInputAnswers,
  ThreadId,
} from "@t3tools/contracts";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import { ANTIGRAVITY_API_KEY_ENV } from "../acp/AntigravityAcpSupport.ts";
import { type AntigravityAdapterShape, makeAntigravityAdapter } from "./AntigravityAdapter.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const fakeAgent = path.resolve(__dirname, "../testUtils/fakeAntigravityAcpAgent.mjs");
const instanceId = ProviderInstanceId.make("antigravity");
const PROVIDER = ProviderDriverKind.make("antigravity");

const makeFakeAgy = () =>
  Effect.promise(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "uno-agy-adapter-"));
    const bin = path.join(root, "agy");
    await copyFile(fakeAgent, bin);
    await chmod(bin, 0o755);
    return {
      bin,
      env: {
        PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
        [ANTIGRAVITY_API_KEY_ENV]: "test-gemini-key",
      } as NodeJS.ProcessEnv,
    };
  });

const withAdapter = <A, E>(
  bin: string,
  env: NodeJS.ProcessEnv,
  use: (
    adapter: AntigravityAdapterShape,
    attachmentsDir: string,
    stateDir: string,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const config = yield* Effect.service(ServerConfig);
    const settings = Schema.decodeSync(AntigravitySettings)({ binaryPath: bin });
    const adapter = yield* makeAntigravityAdapter(settings, {
      instanceId,
      displayName: "Antigravity",
      environment: env,
    });
    return yield* use(adapter, config.attachmentsDir, config.stateDir);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "uno-agy-adapter-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const textOf = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
  events
    .flatMap((event) =>
      event.type === "content.delta" && event.payload.streamKind === "assistant_text"
        ? [event.payload.delta]
        : [],
    )
    .join("");

it.effect(
  "advertises form elicitation and round-trips agy ask_question cards (labels, custom text, and attached files)",
  () =>
    Effect.gen(function* () {
      const { bin, env } = yield* makeFakeAgy();
      yield* withAdapter(bin, env, (adapter) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make("agy-elicitation");
          yield* adapter.startSession({
            threadId,
            provider: PROVIDER,
            cwd: process.cwd(),
            runtimeMode: "full-access",
          });

          const requestedQuestions: Array<unknown> = [];
          const runWithAnswer = (promptText: string, answers: ProviderUserInputAnswers) =>
            Effect.gen(function* () {
              const eventsFiber = yield* adapter.streamEvents.pipe(
                Stream.filter((event) => event.threadId === threadId),
                Stream.tap((event) => {
                  if (event.type === "user-input.requested" && event.requestId) {
                    requestedQuestions.push(event.payload.questions);
                    return adapter.respondToUserInput(threadId, event.requestId as never, answers);
                  }
                  return Effect.void;
                }),
                Stream.takeUntil((event) => event.type === "turn.completed"),
                Stream.runCollect,
                Effect.forkChild,
              );
              yield* Effect.yieldNow;
              yield* adapter.sendTurn({ threadId, input: promptText, attachments: [] });
              return Array.from(yield* Fiber.join(eventsFiber));
            });

          // 1. Verify initialize advertised form elicitation.
          const initEvents = yield* runWithAnswer("hello", {});
          assert.equal(textOf(initEvents), "elicitation_form=true");

          // 2. ask_question with labels + attached files note on single- and multi-select.
          const askEvents = yield* runWithAnswer("ASK_QUESTION", {
            q1: "(Recommended) Built-in\n\nAttached files:\n- /tmp/shot1.png",
            q2: ["Claude Code", "Codex", "Attached files:\n- /tmp/shot2.png"],
            q10: "Only via flag",
          });

          assert.equal(requestedQuestions.length, 1);
          assert.deepEqual(
            (
              requestedQuestions[0] as ReadonlyArray<{
                id: string;
                header: string;
                question: string;
                multiSelect?: boolean;
              }>
            ).map(({ id, header, question, multiSelect }) => ({
              id,
              header,
              question,
              multiSelect,
            })),
            [
              {
                id: "q1",
                header: "Question 1",
                question: "Which architecture?",
                multiSelect: false,
              },
              {
                id: "q2",
                header: "Question 2",
                question: "Which harnesses?",
                multiSelect: true,
              },
              {
                id: "q10",
                header: "Question 3",
                question: "Enable by default?",
                multiSelect: false,
              },
            ],
          );

          const askReply = textOf(askEvents);
          assert.isTrue(askReply.startsWith("ELICITATION_RESULT:"));
          const parsedAsk = JSON.parse(askReply.slice("ELICITATION_RESULT:".length)) as {
            readonly result: unknown;
          };
          assert.deepEqual(parsedAsk.result, {
            action: "accept",
            content: {
              q1: "1",
              q1_other: "Attached files:\n- /tmp/shot1.png",
              q2: ["1", "3"],
              q2_other: "Attached files:\n- /tmp/shot2.png",
              q10_other: "Only via flag",
            },
          });
          assert.isTrue(askEvents.some((event) => event.type === "user-input.resolved"));

          yield* adapter.stopSession(threadId);
        }),
      );
    }),
);

it.effect("cancels an open ask_question elicitation when the turn is interrupted", () =>
  Effect.gen(function* () {
    const { bin, env } = yield* makeFakeAgy();
    yield* withAdapter(bin, env, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("agy-elicitation-cancel");
        yield* adapter.startSession({
          threadId,
          provider: PROVIDER,
          cwd: process.cwd(),
          runtimeMode: "full-access",
        });

        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.threadId === threadId),
          Stream.tap((event) =>
            event.type === "user-input.requested" ? adapter.interruptTurn(threadId) : Effect.void,
          ),
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* adapter.sendTurn({ threadId, input: "ASK_QUESTION", attachments: [] });
        const events = Array.from(yield* Fiber.join(eventsFiber));

        assert.isTrue(events.some((event) => event.type === "user-input.requested"));
        assert.isTrue(events.some((event) => event.type === "user-input.resolved"));
        const cancelReply = textOf(events);
        assert.isTrue(cancelReply.startsWith("ELICITATION_RESULT:"));
        const parsedCancel = JSON.parse(cancelReply.slice("ELICITATION_RESULT:".length)) as {
          readonly result: unknown;
        };
        assert.deepEqual(parsedCancel.result, { action: "cancel" });

        yield* adapter.stopSession(threadId);
      }),
    );
  }),
);

it.effect(
  "retries text-only with saved image paths when agy rejects media for a pending question",
  () =>
    Effect.gen(function* () {
      const { bin, env } = yield* makeFakeAgy();
      yield* withAdapter(bin, env, (adapter, attachmentsDir) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make("agy-media-retry");
          const attachment = {
            type: "image" as const,
            id: "agy-media-retry-00000000-0000-4000-8000-000000000001",
            name: "shot.png",
            mimeType: "image/png",
            sizeBytes: 4,
          };
          const attachmentPath = resolveAttachmentPath({ attachmentsDir, attachment });
          assert.isDefined(attachmentPath);
          yield* Effect.promise(async () => {
            await mkdir(path.dirname(attachmentPath!), { recursive: true });
            await writeFile(attachmentPath!, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
          });

          yield* adapter.startSession({
            threadId,
            provider: PROVIDER,
            cwd: process.cwd(),
            runtimeMode: "full-access",
          });

          const eventsFiber = yield* adapter.streamEvents.pipe(
            Stream.filter((event) => event.threadId === threadId),
            Stream.takeUntil((event) => event.type === "turn.completed"),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          yield* adapter.sendTurn({
            threadId,
            input: "PENDING_MEDIA_REJECT answer text",
            attachments: [attachment],
          });
          const events = Array.from(yield* Fiber.join(eventsFiber));
          const reply = textOf(events);
          assert.include(reply, "TEXT_RETRY_OK:PENDING_MEDIA_REJECT answer text");
          assert.include(reply, attachmentPath!);

          yield* adapter.stopSession(threadId);
        }),
      );
    }),
);

// Chat 09319b5e, 16.12.2026: the counter of one turn from 386k, agy's own
// compaction 520877 → 27368 at 17:27:13–17:27:23 UTC, and on.
const RECORDED_COUNTERS = [
  386_896, 396_166, 400_196, 404_231, 408_270, 412_764, 433_209, 459_572, 479_922, 499_585, 508_585,
  511_289, 520_877, 27_368, 38_309, 42_992,
];

const contextLines = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
  events.flatMap((event) =>
    event.type === "thread.state.changed"
      ? [{ state: event.payload.state, detail: event.payload.detail, turnId: event.turnId }]
      : [],
  );

const runTurn = (adapter: AntigravityAdapterShape, threadId: ThreadId, input: string) =>
  Effect.gen(function* () {
    const eventsFiber = yield* adapter.streamEvents.pipe(
      Stream.filter((event) => event.threadId === threadId),
      Stream.takeUntil((event) => event.type === "turn.completed"),
      Stream.runCollect,
      Effect.forkChild,
    );
    yield* Effect.yieldNow;
    yield* adapter.sendTurn({ threadId, input, attachments: [] });
    return Array.from(yield* Fiber.join(eventsFiber));
  });

it.effect("tells agy's silent compaction from its counter", () =>
  Effect.gen(function* () {
    const { bin, env } = yield* makeFakeAgy();
    yield* withAdapter(bin, env, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("agy-context-fill");
        yield* adapter.startSession({
          threadId,
          provider: PROVIDER,
          cwd: process.cwd(),
          runtimeMode: "full-access",
        });

        const events = yield* runTurn(adapter, threadId, `USAGE:${RECORDED_COUNTERS.join(",")}`);
        const lines = contextLines(events);
        assert.deepEqual(
          lines.map(({ state, detail }) => ({ state, detail })),
          [{ state: "compacted", detail: { beforeTokens: 520_877, afterTokens: 27_368 } }],
        );
        const turnId = events.find((event) => event.type === "turn.started")?.turnId;
        assert.isDefined(turnId);
        assert.isTrue(lines.every((line) => line.turnId === turnId));
        // The counter itself still goes to the chat's meter.
        assert.isTrue(
          events.some(
            (event) =>
              event.type === "thread.token-usage.updated" &&
              event.payload.usage.usedTokens === 27_368,
          ),
        );

        // More work after it: no second compaction.
        const next = yield* runTurn(adapter, threadId, "USAGE:60000,180000,350000");
        assert.deepEqual(contextLines(next), []);

        yield* adapter.stopSession(threadId);
      }),
    );
  }),
);

it.effect("reads no compaction into a session/load replay or a new session", () =>
  Effect.gen(function* () {
    const { bin, env } = yield* makeFakeAgy();
    yield* withAdapter(bin, { ...env, FAKE_AGY_LOAD_USAGE: "520877,27368" }, (adapter) =>
      Effect.gen(function* () {
        const loaded = ThreadId.make("agy-context-load");
        yield* adapter.startSession({
          threadId: loaded,
          provider: PROVIDER,
          cwd: process.cwd(),
          runtimeMode: "full-access",
          resumeCursor: { schemaVersion: 1, sessionId: "agy-old-session" },
        });
        const afterLoad = yield* runTurn(adapter, loaded, "USAGE:30000,41000");
        assert.deepEqual(contextLines(afterLoad), []);
        yield* adapter.stopSession(loaded);

        // A fresh session of a chat starts from its own small counter.
        const fresh = ThreadId.make("agy-context-new");
        yield* adapter.startSession({
          threadId: fresh,
          provider: PROVIDER,
          cwd: process.cwd(),
          runtimeMode: "full-access",
        });
        const first = yield* runTurn(adapter, fresh, "USAGE:0,22276,27912");
        assert.deepEqual(contextLines(first), []);
        yield* adapter.stopSession(fresh);
      }),
    );
  }),
);

it.effect(
  "puts the brief and the chat's task notes in agy's system prompt, and lets it keep the notes",
  () =>
    Effect.gen(function* () {
      const { bin, env } = yield* makeFakeAgy();
      yield* withAdapter(bin, env, (adapter, _attachmentsDir, stateDir) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make("agy-task-notes");
          yield* adapter.startSession({
            threadId,
            provider: PROVIDER,
            cwd: process.cwd(),
            runtimeMode: "approval-required",
          });
          const notePath = path.join(stateDir, "task-notes", "agy-task-notes.md");

          const meta = textOf(yield* runTurn(adapter, threadId, "SHOW_META"));
          assert.isTrue(meta.startsWith("META:"));
          const append = (
            JSON.parse(meta.slice("META:".length)) as {
              antigravity: { systemPrompt: { append: string } };
            }
          ).antigravity.systemPrompt.append;
          assert.include(append, `Keep this chat's task notes in ${notePath}`);
          assert.include(append, "hand wide reading and searching");

          // The notes: yes without a card, even in approval-required.
          const own = yield* runTurn(adapter, threadId, `EDIT_FILE:${notePath}`);
          assert.include(textOf(own), '"optionId":"allow"');
          assert.isFalse(own.some((event) => event.type === "request.opened"));

          // Anything else still asks the person.
          const other = path.join(stateDir, "task-notes", "another-chat.md");
          const eventsFiber = yield* adapter.streamEvents.pipe(
            Stream.filter((event) => event.threadId === threadId),
            Stream.takeUntil((event) => event.type === "request.opened"),
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;
          yield* adapter
            .sendTurn({ threadId, input: `EDIT_FILE:${other}`, attachments: [] })
            .pipe(Effect.forkChild);
          const asked = Array.from(yield* Fiber.join(eventsFiber));
          assert.isTrue(asked.some((event) => event.type === "request.opened"));

          yield* adapter.stopSession(threadId);
        }),
      );
    }),
);
