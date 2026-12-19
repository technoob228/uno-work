/**
 * AntigravityAdapter end to end against a stand-in for `agy acp`
 * (testUtils/fakeAntigravityAcpAgent.mjs, spawned for real):
 *   - advertises `clientCapabilities.elicitation.form`;
 *   - handles `agy`'s `ask_question` `elicitation/create` requests (string wire ids,
 *     lexical `q1`/`q10`/`q2` keys, `qN_other`, single- & multi-select, attached files)
 *     as interactive `user-input.requested` cards and answers with flat wire responses;
 *   - cancels pending elicitations on `interruptTurn`;
 *   - Stop ends a turn that waited behind the running one, and such a turn
 *     starts (`turn.started`) only when its own prompt does;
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
  use: (adapter: AntigravityAdapterShape, attachmentsDir: string) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const config = yield* Effect.service(ServerConfig);
    const settings = Schema.decodeSync(AntigravitySettings)({ binaryPath: bin });
    const adapter = yield* makeAntigravityAdapter(settings, {
      instanceId,
      displayName: "Antigravity",
      environment: env,
    });
    return yield* use(adapter, config.attachmentsDir);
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

// 14.12.2026, chat 61a2a412: a message sent with "Send now" waited behind the
// running prompt. Stop cancelled only the prompt in flight, the waiting one
// then ran for 8 minutes in a chat that read "ready" — no Stop to press, and
// every message to another agent was refused as "still working".
it.effect("Stop also ends a turn that waited behind the running one", () =>
  Effect.gen(function* () {
    const { bin, env } = yield* makeFakeAgy();
    yield* withAdapter(bin, env, (adapter) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("agy-stop-waiting-turn");
        yield* adapter.startSession({
          threadId,
          provider: PROVIDER,
          cwd: process.cwd(),
          runtimeMode: "full-access",
        });

        let completedTurns = 0;
        const eventsFiber = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.threadId === threadId),
          Stream.tap((event) =>
            event.type === "user-input.requested"
              ? Effect.gen(function* () {
                  // The first prompt is in flight (it waits for an answer):
                  // this one waits behind it.
                  yield* adapter
                    .sendTurn({ threadId, input: "second message", attachments: [] })
                    .pipe(Effect.ignore, Effect.forkChild);
                  yield* Effect.promise(
                    () => new Promise<void>((resolve) => setTimeout(resolve, 50)),
                  );
                  yield* adapter.interruptTurn(threadId);
                })
              : Effect.void,
          ),
          Stream.takeUntil((event) => {
            if (event.type === "turn.completed") completedTurns += 1;
            return completedTurns === 2;
          }),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* adapter.sendTurn({ threadId, input: "ASK_QUESTION", attachments: [] });
        const events = Array.from(yield* Fiber.join(eventsFiber));

        const lifecycle = events.flatMap((event) =>
          event.type === "turn.started"
            ? [{ turnId: event.turnId, step: "started" }]
            : event.type === "turn.completed"
              ? [{ turnId: event.turnId, step: event.payload.state }]
              : [],
        );
        // The waiting turn starts after the first one ended, not when it was sent.
        assert.deepEqual(
          lifecycle.map((entry) => entry.step),
          ["started", "cancelled", "started", "cancelled"],
        );
        assert.equal(lifecycle[0]?.turnId, lifecycle[1]?.turnId);
        assert.equal(lifecycle[2]?.turnId, lifecycle[3]?.turnId);
        assert.notEqual(lifecycle[0]?.turnId, lifecycle[2]?.turnId);
        // The agent never saw the second message: a plain prompt answers this.
        assert.notInclude(textOf(events), "elicitation_form=");

        // The chat is free again: the next message runs as usual.
        const nextFiber = yield* adapter.streamEvents.pipe(
          Stream.filter((event) => event.threadId === threadId),
          Stream.takeUntil((event) => event.type === "turn.completed"),
          Stream.runCollect,
          Effect.forkChild,
        );
        yield* Effect.yieldNow;
        yield* adapter.sendTurn({ threadId, input: "third message", attachments: [] });
        assert.equal(textOf(Array.from(yield* Fiber.join(nextFiber))), "elicitation_form=true");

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
