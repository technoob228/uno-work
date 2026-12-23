/**
 * A Claude process that starts and never says a word (a broken network at its
 * start, a stuck disk), and one that does not go when it is told to. The real SDK with a real process: a fake query would
 * hide who waits for whom.
 */
import * as path from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  ClaudeSettings,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import { Effect, Exit, Fiber, FileSystem, Layer, Option, Schedule, Schema } from "effect";

import { ServerConfig } from "../../config.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { makeClaudeAdapter } from "./ClaudeAdapter.ts";

const MUTE = `#!${process.execPath}
process.stdin.resume();
setInterval(() => {}, 1000);
`;

/** Its input is over, and it stays: a background command of its own still runs. */
const BUSY = `#!${process.execPath}
require("node:fs").appendFileSync(__dirname + "/pids", process.pid + "\\n");
process.on("SIGTERM", () => {});
process.stdin.resume();
setInterval(() => {}, 1000);
`;

const isAlive = (pid: number) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

describe("a Claude that stays for its background command", () => {
  it.live(
    "does not hold up the next agent of its chat, and is ended by force",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uno-busy-" });
        const binaryPath = path.join(directory, "claude");
        yield* fileSystem.writeFileString(binaryPath, BUSY);
        yield* fileSystem.chmod(binaryPath, 0o755);
        const pids = fileSystem
          .readFileString(path.join(directory, "pids"))
          .pipe(Effect.map((text) => text.trim().split("\n").map(Number)));
        // It does not listen to SIGTERM, and would outlive the test.
        yield* Effect.addFinalizer(() =>
          pids.pipe(
            Effect.map((all) => all.filter(isAlive).forEach((pid) => process.kill(pid, "SIGKILL"))),
            Effect.ignore,
          ),
        );
        const adapter = yield* makeClaudeAdapter(
          Schema.decodeSync(ClaudeSettings)({ binaryPath }),
          { environment: { PATH: process.env.PATH ?? "", HOME: directory } },
        );
        const start = adapter.startSession({
          threadId: ThreadId.make("busy"),
          provider: ProviderDriverKind.make("claudeAgent"),
          cwd: directory,
          runtimeMode: "full-access",
        });
        yield* start;
        yield* pids.pipe(Effect.retry({ times: 50, schedule: Schedule.spaced("100 millis") }));

        const next = yield* start.pipe(Effect.timeoutOption("5 seconds"));
        assert.isTrue(Option.isSome(next), "the next agent waits for the old one");
        const [old] = yield* pids;
        if (old === undefined) return assert.fail("the old agent never ran");
        for (let left = 100; left > 0 && isAlive(old); left -= 1) {
          yield* Effect.sleep("100 millis");
        }
        assert.isFalse(isAlive(old), "the old agent is still there");
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "uno-busy-config-" }).pipe(
            Layer.provideMerge(ServerSettingsService.layerTest()),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    30_000,
  );
});

describe("a Claude that hangs at its start", () => {
  it.live(
    "can be ended, and the message on its way comes back unsent",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const directory = yield* fileSystem.makeTempDirectoryScoped({ prefix: "uno-mute-" });
        const binaryPath = path.join(directory, "claude");
        yield* fileSystem.writeFileString(binaryPath, MUTE);
        yield* fileSystem.chmod(binaryPath, 0o755);
        const adapter = yield* makeClaudeAdapter(
          Schema.decodeSync(ClaudeSettings)({ binaryPath }),
          { environment: { PATH: process.env.PATH ?? "", HOME: directory } },
        );
        const threadId = ThreadId.make("mute");
        yield* adapter
          .startSession({
            threadId,
            provider: ProviderDriverKind.make("claudeAgent"),
            cwd: directory,
            runtimeMode: "full-access",
          })
          .pipe(Effect.timeout("5 seconds"));
        const sending = yield* adapter
          .sendTurn({
            threadId,
            input: "hello",
            attachments: [],
            interactionMode: "default",
            modelSelection: {
              instanceId: ProviderInstanceId.make("claudeAgent"),
              model: "claude-haiku-4-5",
            },
          })
          .pipe(Effect.forkChild);
        yield* Effect.sleep("300 millis");
        assert.isUndefined(sending.pollUnsafe());

        const ended = yield* adapter.stopSession(threadId).pipe(Effect.timeoutOption("5 seconds"));
        assert.isTrue(Option.isSome(ended), "the session did not end");
        const sent = yield* Fiber.await(sending).pipe(Effect.timeoutOption("3 seconds"));
        assert.isTrue(Option.isSome(sent), "the message still waits for the dead session");
        if (Option.isNone(sent)) return;
        assert.isTrue(Exit.isFailure(sent.value));
        assert.match(String(sent.value), /ProviderAdapterSessionClosedError|closed/);
      }).pipe(
        Effect.scoped,
        Effect.provide(
          ServerConfig.layerTest(process.cwd(), { prefix: "uno-mute-config-" }).pipe(
            Layer.provideMerge(ServerSettingsService.layerTest()),
            Layer.provideMerge(NodeServices.layer),
          ),
        ),
      ),
    30_000,
  );
});
