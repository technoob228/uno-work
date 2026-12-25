/**
 * Whether Antigravity is signed in, end to end: the driver, its short session
 * and a chat against a stand-in for `agy` (testUtils/fakeAntigravityAcpAgent.mjs).
 * A sign-in Google has ended used to be "ready" for as long as its file lay there.
 */
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { AntigravitySettings, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { Effect, Exit, Layer, Schema } from "effect";
import { chmod, copyFile, mkdir, mkdtemp, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";

import { vi } from "vitest";

import { BrowserBridgeTest } from "../../browserBridge.ts";
import { ServerConfig } from "../../config.ts";
import { noteIdleSleep, notePersonSeen, resetPersonSignal } from "../../economy/personSignal.ts";
import { antigravityTokenFile } from "../acp/AntigravityAcpSupport.ts";
import { NoOpProviderEventLoggers, ProviderEventLoggers } from "../Layers/ProviderEventLoggers.ts";
import { AntigravityDriver } from "./AntigravityDriver.ts";

const fakeAgent = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../testUtils/fakeAntigravityAcpAgent.mjs",
);

/** A computer with `agy`, a stored Google sign-in, and what Google says to it. */
const makeComputer = (says: "" | "ended" | "offline") =>
  Effect.promise(async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "uno-agy-driver-"));
    const bin = path.join(root, "agy");
    await copyFile(fakeAgent, bin);
    await chmod(bin, 0o755);
    const google = path.join(root, "google");
    await writeFile(google, says);
    const env = {
      PATH: `${path.dirname(process.execPath)}${path.delimiter}${process.env.PATH ?? ""}`,
      GEMINI_HOME: path.join(root, ".gemini"),
      FAKE_AGY_SIGN_IN: google,
      DISPLAY: "",
      WAYLAND_DISPLAY: "",
    };
    const tokenFile = antigravityTokenFile(env);
    await mkdir(path.dirname(tokenFile), { recursive: true });
    const signIn = (token: string) =>
      writeFile(tokenFile, JSON.stringify({ token: { refresh_token: token } }));
    await signIn("first");
    return { bin, env, signIn, google: (next: string) => writeFile(google, next) };
  });
type Computer = Effect.Success<ReturnType<typeof makeComputer>>;

const withDriver = <A, E>(
  computer: Computer,
  use: (
    instance: Effect.Success<ReturnType<typeof AntigravityDriver.create>>,
  ) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const instance = yield* AntigravityDriver.create({
      instanceId: ProviderInstanceId.make("antigravity"),
      displayName: undefined,
      accentColor: undefined,
      environment: Object.entries(computer.env).map(([name, value]) => ({
        name,
        value,
        sensitive: false,
      })),
      enabled: true,
      config: Schema.decodeSync(AntigravitySettings)({ binaryPath: computer.bin }),
    });
    return yield* use(instance);
  }).pipe(
    Effect.scoped,
    Effect.provide(
      Layer.mergeAll(
        BrowserBridgeTest,
        Layer.succeed(ProviderEventLoggers, NoOpProviderEventLoggers),
        ServerConfig.layerTest(process.cwd(), { prefix: "uno-agy-driver-" }),
      ).pipe(Layer.provideMerge(NodeServices.layer)),
    ),
  );

type Instance = Effect.Success<ReturnType<typeof AntigravityDriver.create>>;
/** Looks at what the app is shown until it is so, for ten seconds. */
const shows = (instance: Instance, auth: "authenticated" | "unauthenticated") =>
  Effect.gen(function* () {
    for (let i = 0; ; i++) {
      const snapshot = yield* instance.snapshot.getSnapshot;
      if (snapshot.auth.status === auth || i >= 100) return snapshot;
      yield* Effect.promise(() => new Promise((done) => setTimeout(done, 100)));
    }
  });
const startChat = (instance: Instance, id: string) =>
  Effect.exit(
    instance.adapter.startSession({
      threadId: ThreadId.make(id),
      provider: instance.driverKind,
      cwd: process.cwd(),
      runtimeMode: "full-access",
    }),
  );
const quiet = process.platform === "linux";

it.live.skipIf(!quiet)("finds out by itself that Google has ended the sign-in", () =>
  Effect.gen(function* () {
    const computer = yield* makeComputer("ended");
    yield* withDriver(computer, (instance) =>
      Effect.gen(function* () {
        const snapshot = yield* shows(instance, "unauthenticated");
        assert.equal(snapshot.status, "error");
        assert.equal(snapshot.auth.type, "google-file");
        assert.include(snapshot.message, "Your Google sign-in has ended");
        // A chat says the same, and how to set it right.
        const refused = yield* startChat(instance, "refused");
        assert.isTrue(Exit.isFailure(refused));
        assert.include(JSON.stringify(refused), "Sign in on this computer");
        // Signed in again, and looked at the way a finished sign-in does: no restart is needed.
        yield* Effect.promise(async () => {
          await computer.google("");
          await computer.signIn("second");
        });
        yield* instance.snapshot.refresh;
        assert.equal((yield* shows(instance, "authenticated")).status, "ready");
        assert.isTrue(Exit.isSuccess(yield* startChat(instance, "works")));
      }),
    );
  }),
);

it.live("a chat finds it out, and says so in plain words", () =>
  Effect.gen(function* () {
    const computer = yield* makeComputer("");
    yield* withDriver(computer, (instance) =>
      Effect.gen(function* () {
        assert.equal((yield* shows(instance, "authenticated")).status, "ready");
        yield* Effect.promise(() => computer.google("ended"));
        const refused = JSON.stringify(yield* startChat(instance, "refused"));
        assert.include(refused, "Your Google sign-in for Antigravity has ended");
        assert.equal((yield* shows(instance, "unauthenticated")).status, "error");
      }),
    );
  }),
);

it.live("without the network the sign-in is still there", () =>
  Effect.gen(function* () {
    const computer = yield* makeComputer("offline");
    yield* withDriver(computer, (instance) =>
      Effect.gen(function* () {
        const failed = JSON.stringify(yield* startChat(instance, "offline"));
        assert.include(failed, "no such host");
        const snapshot = yield* instance.snapshot.refresh;
        assert.equal(snapshot.auth.status, "authenticated");
        assert.equal(snapshot.status, "ready");
      }),
    );
  }),
);

it.live.skipIf(!quiet)(
  "asks again later only when the computer is in use, if it sleeps when idle",
  () =>
    Effect.gen(function* () {
      const computer = yield* makeComputer("");
      const realNow = Date.now.bind(Date);
      let ahead = 0;
      const clock = vi.spyOn(Date, "now").mockImplementation(() => realNow() + ahead);
      resetPersonSignal();
      yield* withDriver(computer, (instance) =>
        Effect.gen(function* () {
          const snapshot = instance.snapshot;
          const wait = (ms: number) => Effect.promise(() => new Promise((r) => setTimeout(r, ms)));
          // The first look is over once its models are there.
          for (let i = 0; i < 100; i++) {
            if ((yield* snapshot.getSnapshot).models.some((m) => m.slug === "gemini-4-neon")) break;
            yield* wait(100);
          }
          yield* Effect.promise(() => computer.google("ended"));
          noteIdleSleep(600_000);
          ahead = 31 * 60_000;
          yield* snapshot.refreshUnasked ?? snapshot.refresh;
          yield* wait(1_500);
          assert.equal((yield* snapshot.getSnapshot).auth.status, "authenticated");
          notePersonSeen(Date.now());
          yield* snapshot.refreshUnasked ?? snapshot.refresh;
          assert.equal((yield* shows(instance, "unauthenticated")).status, "error");
        }),
      );
      clock.mockRestore();
      resetPersonSignal();
    }),
);
