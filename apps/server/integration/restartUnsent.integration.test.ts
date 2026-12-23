/**
 * A restart of Uno Work with messages still waiting for the agent, on a real
 * agent process: each reaches the agent once, or the chat says "Not sent".
 * They used to be gone, while the chat showed them as sent.
 */
import { cpSync } from "node:fs";

import { assert, it } from "@effect/vitest";
import { CommandId, type OrchestrationThread } from "@t3tools/contracts";
import { messagesNotSent, sendAgainCommandId } from "@t3tools/shared/unsentMessage";
import { Effect } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";
import { vi } from "vitest";

import { makeSqlitePersistenceLive } from "../src/persistence/Layers/Sqlite.ts";
import { workingTurnsOf, writeRestartTurns } from "../src/selfUpdateTurns.ts";
import {
  type AgentNotes,
  createProject,
  type Kind,
  KINDS,
  makeFailingAgent,
  openChat,
  pressStop,
  send,
  withServices,
} from "./failingAgent.integration.ts";
import type { OrchestrationIntegrationHarness } from "./OrchestrationEngineHarness.integration.ts";

const daemon = vi.hoisted(() => ({ stopping: false }));
vi.mock("../src/daemonStopping.ts", () => ({
  isDaemonStopping: () => daemon.stopping,
  watchDaemonStop: () => undefined,
}));

type Daemon = OrchestrationIntegrationHarness & { readonly stop: Effect.Effect<void> };

/** SIGTERM: a restart, a deploy, an update. The next daemon starts on the same files. */
const stopped = (first: Daemon) =>
  Effect.gen(function* () {
    daemon.stopping = true;
    const { threads } = yield* first.snapshotQuery.getSnapshot().pipe(Effect.orDie);
    yield* Effect.promise(() =>
      writeRestartTurns(first.stateDir, workingTurnsOf(threads), Date.now()),
    );
    yield* first.stop;
    daemon.stopping = false;
    return first.rootDir;
  });

/** Killed: nothing of the daemon ran after this moment. */
const killed = (first: Daemon) =>
  Effect.gen(function* () {
    const copy = `${first.rootDir}-killed`;
    cpSync(first.rootDir, copy, { recursive: true });
    yield* first.stop;
    return copy;
  });

const WAYS = { stopped, killed } as const;

/** What the agent got of these words, without the process and Uno Work's own notes. */
const got = (notes: AgentNotes, ...words: ReadonlyArray<string>) =>
  notes("prompts").flatMap((line) => words.filter((word) => line.endsWith(word)));

const idle = (thread: OrchestrationThread) => thread.session?.status === "ready";

const until = (what: string, test: () => boolean) =>
  Effect.gen(function* () {
    for (let tries = 0; tries < 200; tries += 1) {
      if (test()) return;
      yield* Effect.sleep("50 millis");
    }
    assert.fail(`never: ${what}`);
  });

const notSentIn = (thread: OrchestrationThread) => messagesNotSent(thread.activities);

const chatWith = (kind: Kind, first: string, options: { holdsWhenToldToGoOn?: boolean } = {}) =>
  Effect.gen(function* () {
    const agent = yield* makeFailingAgent({ kind, ...options });
    const before = yield* agent.startDaemon();
    yield* createProject(before, kind);
    const chat = yield* openChat(before, "chat", kind);
    yield* send(before, chat, first);
    yield* until("the first message goes", () => agent.notes("prompts").length === 1);
    return { ...agent, before, chat };
  });

for (const how of ["stopped", "killed"] as const) {
  // Cursor takes a message at once, also into a running turn: nothing waits there.
  for (const kind of KINDS.filter((kind) => kind !== "cursor")) {
    it.live(`messages that waited behind a turn go once after Uno Work was ${how}, ${kind}`, () =>
      withServices(
        Effect.gen(function* () {
          const { startDaemon, notes, before, chat } = yield* chatWith(kind, "on stop ignore");
          yield* send(before, chat, "second", 2);
          yield* send(before, chat, "third", 3);
          yield* Effect.sleep("500 millis");
          const rootDir = yield* WAYS[how](before);
          assert.deepEqual(got(notes, "ignore", "second", "third"), ["ignore"]);

          const after = yield* startDaemon(rootDir);
          yield* until("both go", () => got(notes, "second", "third").length === 2);
          const thread = yield* after.waitForThread(chat, idle);
          yield* Effect.sleep("1 seconds");
          // In their order, once each, and the first is not asked again.
          assert.deepEqual(got(notes, "ignore", "second", "third"), ["ignore", "second", "third"]);
          if (how === "stopped") {
            assert.match(notes("prompts")[1] ?? "", /restarted and your last response was cut off/);
          }
          // The chat has no second copy of them.
          assert.equal(thread.messages.filter(({ text }) => text === "second").length, 1);
          // The one that ran goes on by a note, or says that it was cut off.
          assert.deepEqual(
            [...notSentIn(thread)].map(([messageId, { cutOff }]) => [messageId, cutOff]),
            how === "stopped" ? [] : [["msg-chat-1", true]],
          );

          // Nothing is left for the next start.
          yield* after.stop;
          yield* startDaemon(rootDir);
          yield* Effect.sleep("1500 millis");
          assert.equal(got(notes, "second", "third").length, 2);
        }),
      ),
    );
  }

  it.live(`a message whose agent was still starting goes once after Uno Work was ${how}`, () =>
    withServices(
      Effect.gen(function* () {
        const { startDaemon, notes } = yield* makeFailingAgent({ slowStart: true });
        const before = yield* startDaemon();
        yield* createProject(before);
        const chat = yield* openChat(before, "chat");
        yield* send(before, chat, "hello");
        yield* Effect.sleep("300 millis");
        const rootDir = yield* WAYS[how](before);
        assert.deepEqual(notes("prompts"), []);

        const after = yield* startDaemon(rootDir);
        yield* after.waitForThread(chat, (thread) => idle(thread) && notes("prompts").length > 0);
        yield* Effect.sleep("1 seconds");
        // Its own words, not "go on where you stopped": the agent had nothing yet.
        assert.equal(notes("prompts").length, 1);
        assert.deepEqual(got(notes, "hello"), ["hello"]);
      }),
    ),
  );
}

it.live(
  "a message whose agent was killed when it went on after a restart says that it was cut off",
  () =>
    withServices(
      Effect.gen(function* () {
        const { startDaemon, notes, before, chat } = yield* chatWith("hermes", "on stop ignore", {
          holdsWhenToldToGoOn: true,
        });
        yield* send(before, chat, "second", 2);
        yield* Effect.sleep("500 millis");
        const between = yield* startDaemon(yield* stopped(before));
        yield* until("it is told to go on", () => notes("prompts").length === 2);
        yield* between.waitForThread(chat, (thread) => thread.session?.activeTurnId != null);
        const after = yield* startDaemon(yield* killed(between));
        yield* until("the second goes", () => got(notes, "second").length === 1);
        const thread = yield* after.waitForThread(chat, idle);
        // On the person's own message: under Uno Work's note nobody would see it.
        assert.deepEqual([...notSentIn(thread).keys()], ["msg-chat-1"]);
        assert.deepEqual(got(notes, "ignore", "second"), ["ignore", "second"]);
      }),
    ),
);

it.live("a message that was with the agent already does not go again", () =>
  withServices(
    Effect.gen(function* () {
      const { startDaemon, notes, before, chat } = yield* chatWith("hermes", "on stop ignore");
      yield* before.waitForThread(chat, (thread) => thread.session?.activeTurnId != null);
      const rootDir = yield* killed(before);
      const after = yield* startDaemon(rootDir);
      yield* Effect.sleep("1500 millis");
      assert.equal(notes("prompts").length, 1);
      const thread = yield* after.waitForThread(chat, () => true);
      assert.equal(notSentIn(thread).size, 0);
      assert.match(thread.session?.lastError ?? "", /did not survive a server restart/);
    }),
  ),
);

/** A killed daemon that left "second" waiting, and `change` made to what it left on disk. */
const restartAfter = (change: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const { startDaemon, notes, before, chat } = yield* chatWith("hermes", "on stop ignore");
    yield* send(before, chat, "second", 2);
    yield* Effect.sleep("500 millis");
    const rootDir = yield* killed(before);
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      for (const statement of change) yield* sql.unsafe(statement);
    }).pipe(
      Effect.provide(makeSqlitePersistenceLive(before.dbPath.replace(before.rootDir, rootDir))),
      Effect.orDie,
    );
    return { after: yield* startDaemon(rootDir), chat, notes };
  });

for (const [name, change] of [
  // Killed between "it goes to the agent now" and the turn in the chat.
  ["was just going to the agent", "UPDATE unsent_messages SET state = 'handing'"],
  ["waited through restart after restart", "UPDATE unsent_messages SET resends = 3"],
  ["is from long ago", "UPDATE orchestration_events SET occurred_at = '2026-01-01T00:00:00.000Z'"],
] as const) {
  it.live(`a message that ${name} is marked, and goes once when the person says so`, () =>
    withServices(
      Effect.gen(function* () {
        const { after, chat, notes } = yield* restartAfter([change]);
        const marked = yield* after.waitForThread(chat, (thread) => notSentIn(thread).size > 0);
        yield* Effect.sleep("500 millis");
        assert.deepEqual(got(notes, "second"), []);

        const [[messageId, mark] = []] = notSentIn(marked);
        assert.isTrue(messageId !== undefined && mark !== undefined);
        const sendAgain = after.engine.dispatch({
          type: "thread.turn.start",
          commandId: CommandId.make(sendAgainCommandId(mark!.id)),
          threadId: chat,
          message: { messageId: messageId!, role: "user", text: "", attachments: [] },
          resend: true,
          interactionMode: "default",
          runtimeMode: "full-access",
          createdAt: new Date().toISOString(),
        });
        // From two devices at once.
        yield* Effect.all([sendAgain, sendAgain], { concurrency: "unbounded" });
        yield* until("it goes", () => got(notes, "second").length > 0);
        const thread = yield* after.waitForThread(chat, idle);
        yield* Effect.sleep("1 seconds");
        assert.equal(got(notes, "second").length, 1);
        assert.equal(notSentIn(thread).size, 0);
        assert.equal(thread.messages.filter(({ text }) => text === "second").length, 1);
      }),
    ),
  );
}

it.live("a message from Telegram is left to the connector, which runs it again itself", () =>
  withServices(
    Effect.gen(function* () {
      // It is known by its command: after a run of its own the connector's row is about the new one.
      const { after, chat, notes } = yield* restartAfter([
        `UPDATE orchestration_events SET command_id = 'telegram:' || command_id
         WHERE sequence IN (SELECT sequence FROM unsent_messages)`,
      ]);
      yield* Effect.sleep("2 seconds");
      assert.deepEqual(got(notes, "second"), []);
      const thread = yield* after.waitForThread(chat, () => true);
      // Only the one before it, which its agent was killed over.
      assert.deepEqual(
        [...notSentIn(thread)].map(([id, { cutOff }]) => [id, cutOff]),
        [["msg-chat-1", true]],
      );
    }),
  ),
);

it.live("a message the person's Stop came after is theirs to send", () =>
  withServices(
    Effect.gen(function* () {
      const { startDaemon, notes, before, chat } = yield* chatWith("hermes", "on stop ignore");
      yield* send(before, chat, "second", 2);
      yield* pressStop(before, chat);
      yield* Effect.sleep("200 millis");
      const after = yield* startDaemon(yield* killed(before));
      yield* after.waitForThread(chat, (thread) => notSentIn(thread).size > 0);
      yield* Effect.sleep("500 millis");
      assert.deepEqual(got(notes, "second"), []);
    }),
  ),
);
