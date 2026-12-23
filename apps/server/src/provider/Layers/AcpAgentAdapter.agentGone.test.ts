/**
 * The agent's process ends by itself: in a turn, at rest, or it can't be
 * stopped. The chat must say so and go on with the next message; it used to
 * keep the dead session and wait for it forever.
 */
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, FileSystem, Layer, Schema, Stream } from "effect";

import {
  CursorSettings,
  CustomHarnessSettings,
  HermesSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRuntimeEvent,
  ThreadId,
} from "@t3tools/contracts";

import { ServerConfig } from "../../config.ts";
import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import { makeCursorAdapter } from "./CursorAdapter.ts";
import { makeCustomHarnessAdapter } from "./CustomHarnessAdapter.ts";
import { makeHermesAdapter } from "./HermesAdapter.ts";

const instanceId = ProviderInstanceId.make("harness-mortal");

/** An ACP agent that does what the prompt says: `die`, `garble`, `rest-leave`, `mute`, or an echo. */
const AGENT = `
import { createInterface } from "node:readline";
const send = (msg) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...msg }) + "\\n");
const say = (sessionId, text) => send({ method: "session/update", params: { sessionId, update: {
  sessionUpdate: "agent_message_chunk", content: { type: "text", text } } } });
createInterface({ input: process.stdin }).on("line", (line) => {
  const msg = JSON.parse(line);
  if (msg.id === undefined) return;
  if (msg.method === "initialize") return send({ id: msg.id, result: { protocolVersion: 1,
    agentCapabilities: { loadSession: false }, agentInfo: { name: "mortal", version: "1" }, authMethods: [] } });
  if (msg.method === "session/new") return send({ id: msg.id, result: { sessionId: "s-" + process.pid } });
  if (msg.method === "session/set_config_option") return send({ id: msg.id, result: { configOptions: [] } });
  if (msg.method !== "session/prompt") return send({ id: msg.id, result: {} });
  const text = msg.params.prompt.map((block) => block.text ?? "").join(" ");
  if (/\\bdie\\b/.test(text)) { process.stderr.write("out of memory\\n"); process.exit(3); }
  if (/\\bmute\\b/.test(text)) return;
  say(msg.params.sessionId, "pid " + process.pid);
  // Nobody can read it any more, and it takes its time to go.
  if (/\\bgarble\\b/.test(text)) {
    process.on("SIGTERM", () => {});
    setInterval(() => {}, 1000);
    return setTimeout(() => process.stdout.write("[warn] rate limit\\n"), 100);
  }
  send({ id: msg.id, result: { stopReason: "end_turn" } });
  if (/rest-leave/.test(text)) setTimeout(() => process.exit(0), 50);
});
`;

/** Every adapter that speaks ACP to a process of its own. */
const kinds = [
  {
    name: "a custom agent",
    provider: ProviderDriverKind.make("acp"),
    make: (agent: string, _directory: string) =>
      makeCustomHarnessAdapter(
        Schema.decodeSync(CustomHarnessSettings)({ command: process.execPath, args: [agent] }),
        { instanceId, displayName: "Mortal", environment: { PATH: process.env.PATH ?? "" } },
      ),
  },
  {
    name: "Hermes",
    provider: ProviderDriverKind.make("hermes"),
    make: (agent: string, directory: string) =>
      makeHermesAdapter(Schema.decodeSync(HermesSettings)({ binaryPath: agent }), {
        environment: { PATH: process.env.PATH ?? "", HERMES_HOME: path.join(directory, "home") },
      }),
  },
  {
    name: "Cursor",
    provider: ProviderDriverKind.make("cursor"),
    make: (agent: string, _directory: string) =>
      makeCursorAdapter(Schema.decodeSync(CursorSettings)({ binaryPath: agent }), {
        environment: { PATH: process.env.PATH ?? "" },
      }),
  },
] as const;
type Kind = (typeof kinds)[number];

const withAdapter = <A, E, R>(
  kind: Kind,
  use: (input: {
    readonly adapter: ProviderAdapterShape<ProviderAdapterError>;
    readonly events: Array<ProviderRuntimeEvent>;
    readonly waitFor: (what: string, seen: () => boolean) => Effect.Effect<void>;
  }) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uno-mortal-" });
      const agent = path.join(directory, "agent.mjs");
      yield* fileSystem.writeFileString(agent, `#!${process.execPath}\n${AGENT}`);
      yield* fileSystem.chmod(agent, 0o755);
      const adapter = yield* kind.make(agent, directory);
      const events: Array<ProviderRuntimeEvent> = [];
      yield* adapter.streamEvents.pipe(
        Stream.runForEach((event) => Effect.sync(() => void events.push(event))),
        Effect.forkScoped,
      );
      const waitFor = (what: string, seen: () => boolean) =>
        Effect.gen(function* () {
          for (let left = 200; left > 0; left -= 1) {
            if (seen()) return;
            yield* Effect.sleep("25 millis");
          }
          assert.fail(
            `never came: ${what}; events: ${events.map((event) => event.type).join(", ")}`,
          );
        });
      return yield* use({ adapter, events, waitFor });
    }),
  ).pipe(
    Effect.provide(
      ServerConfig.layerTest(process.cwd(), { prefix: "uno-mortal-config-" }).pipe(
        Layer.provideMerge(NodeServices.layer),
      ),
    ),
  );

const start = (kind: Kind, threadId: ThreadId) => ({
  threadId,
  provider: kind.provider,
  cwd: process.cwd(),
  runtimeMode: "full-access" as const,
});

const said = (events: ReadonlyArray<ProviderRuntimeEvent>) =>
  events.flatMap((event) => (event.type === "content.delta" ? [event.payload.delta] : []));

describe.each(kinds)("$name whose process is gone", (kind) => {
  it.live("ends the turn it died in, with the reason, and the session", () =>
    withAdapter(kind, ({ adapter, events, waitFor }) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("dies-in-a-turn");
        yield* adapter.startSession(start(kind, threadId));
        // The agent had the message: that is a turn that failed, not a message that didn't go.
        yield* adapter
          .sendTurn({ threadId, input: "die", attachments: [] })
          .pipe(Effect.timeout("8 seconds"));
        yield* waitFor("session.exited", () =>
          events.some((event) => event.type === "session.exited"),
        );
        const exited = events.find((event) => event.type === "session.exited");
        if (exited?.type !== "session.exited") return;
        assert.equal(exited.payload.exitKind, "error");
        assert.match(exited.payload.reason ?? "", /stopped|exited/);
        assert.isFalse(yield* adapter.hasSession(threadId));
      }),
    ),
  );

  it.live("starts anew for the next message when it left at rest", () =>
    withAdapter(kind, ({ adapter, events, waitFor }) =>
      Effect.gen(function* () {
        const threadId = ThreadId.make("leaves-at-rest");
        yield* adapter.startSession(start(kind, threadId));
        yield* adapter
          .sendTurn({ threadId, input: "rest-leave", attachments: [] })
          .pipe(Effect.timeout("8 seconds"));
        yield* waitFor("session.exited", () =>
          events.some((event) => event.type === "session.exited"),
        );
        assert.isFalse(yield* adapter.hasSession(threadId));

        yield* adapter.startSession(start(kind, threadId));
        yield* adapter
          .sendTurn({ threadId, input: "hello", attachments: [] })
          .pipe(Effect.timeout("8 seconds"));
        yield* waitFor("the second answer", () => said(events).length === 2);
        const [first, second] = said(events);
        assert.notEqual(first, second);
      }),
    ),
  );
});

const alive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe.each(kinds)("$name that is slow to go", (kind) => {
  it.live(
    "is gone before the chat's next one starts, and leaves that one alone",
    () =>
      withAdapter(kind, ({ adapter, events, waitFor }) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make("slow-to-go");
          yield* adapter.startSession(start(kind, threadId));
          yield* adapter
            .sendTurn({ threadId, input: "garble", attachments: [] })
            .pipe(Effect.timeout("8 seconds"), Effect.forkChild);
          yield* waitFor("its answer", () => said(events).length === 1);
          const oldPid = Number(said(events)[0]?.slice(4));
          // As ProviderService does: no session, so a new one, then the message.
          for (let left = 200; left > 0 && (yield* adapter.hasSession(threadId)); left -= 1) {
            yield* Effect.sleep("10 millis");
          }
          yield* adapter.startSession(start(kind, threadId));
          assert.isFalse(alive(oldPid), "two agents in one chat");
          yield* adapter
            .sendTurn({ threadId, input: "hello", attachments: [] })
            .pipe(Effect.timeout("8 seconds"));
          yield* waitFor("the second answer", () => said(events).length === 2);
          yield* Effect.sleep("500 millis");

          const types = events.map((event) => event.type);
          assert.equal(types.filter((type) => type === "session.exited").length, 1);
          assert.isBelow(types.indexOf("session.exited"), types.lastIndexOf("session.started"));
          assert.isTrue(yield* adapter.hasSession(threadId), "the new session was removed");
        }),
      ),
    20_000,
  );
});

// Cursor takes a message in the middle of a turn, so nothing waits there.
describe.each(kinds.filter((kind) => kind.name !== "Cursor"))(
  "$name that never answers",
  (kind) => {
    it.live("gives back the message that waited behind the one it hangs on", () =>
      withAdapter(kind, ({ adapter, events, waitFor }) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make("waits-behind-a-mute");
          yield* adapter.startSession(start(kind, threadId));
          const first = yield* adapter
            .sendTurn({ threadId, input: "mute", attachments: [] })
            .pipe(Effect.forkChild);
          yield* waitFor("the first turn", () =>
            events.some((event) => event.type === "turn.started"),
          );
          const second = yield* adapter
            .sendTurn({ threadId, input: "hello", attachments: [] })
            .pipe(Effect.forkChild);
          yield* Effect.sleep("200 millis");
          yield* adapter.stopSession(threadId).pipe(Effect.timeout("8 seconds"));
          yield* Fiber.await(first).pipe(Effect.timeout("5 seconds"));

          // Failed unsent: ProviderService hands it to a new session.
          const sent = yield* Fiber.await(second).pipe(Effect.timeout("5 seconds"));
          assert.isTrue(Exit.isFailure(sent), "the waiting message was taken for sent");
          assert.match(String(sent), /ProviderAdapterSessionNotFoundError/);
          assert.equal(events.filter((event) => event.type === "turn.started").length, 1);
        }),
      ),
    );
  },
);
