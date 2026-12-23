import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import { Effect, Layer, Schema } from "effect";
import { afterEach, beforeEach, describe, expect, it as vitestIt, vi } from "vitest";

import { OpenCodeSettings } from "@t3tools/contracts";
import { ServerConfig } from "../../config.ts";
import { KNOWN_MODELS_MAX_AGE_MS, knownModelsFile } from "../openCodeKnownModels.ts";
import {
  OpenCodeRuntime,
  OpenCodeRuntimeError,
  type OpenCodeRuntimeShape,
} from "../opencodeRuntime.ts";
import {
  checkOpenCodeProviderStatus,
  clearOpenCodeVersionCache,
  orderOpenCodeModels,
  type ProviderPresentation,
} from "./OpenCodeProvider.ts";
import type { OpenCodeInventory } from "../opencodeRuntime.ts";

const DEFAULT_VERSION_STDOUT = "opencode 1.14.19\n";

/**
 * The legacy `OpenCodeProviderLive` Layer + `OpenCodeProvider` service tag
 * are deleted. The snapshot-producing logic they wrapped now lives in the
 * standalone `checkOpenCodeProviderStatus(settings, cwd)` Effect, which
 * drivers call directly when building their per-instance snapshot
 * `ServerProviderShape`. Tests mirror that shape: build a settings payload,
 * invoke the check, assert on the returned snapshot.
 */

const runtimeMock = {
  state: {
    runVersionError: null as Error | null,
    versionCalls: 0,
    versionStdout: DEFAULT_VERSION_STDOUT,
    versionStderr: "",
    inventoryError: null as Error | null,
    closeCalls: 0,
    startCalls: 0,
    endedBecause: null as string | null,
    inventory: {
      providerList: { connected: [] as string[], all: [] as unknown[], default: {} },
      agents: [] as unknown[],
    } as unknown,
  },
  reset() {
    this.state.runVersionError = null;
    this.state.versionCalls = 0;
    this.state.versionStdout = DEFAULT_VERSION_STDOUT;
    this.state.versionStderr = "";
    this.state.inventoryError = null;
    this.state.closeCalls = 0;
    this.state.startCalls = 0;
    this.state.endedBecause = null;
    this.state.inventory = {
      providerList: { connected: [], all: [] as unknown[], default: {} },
      agents: [] as unknown[],
    };
  },
};

const runOpenCodeVersion = () =>
  runtimeMock.state.runVersionError
    ? Effect.fail(
        new OpenCodeRuntimeError({
          operation: "runOpenCodeCommand",
          detail: runtimeMock.state.runVersionError.message,
          cause: runtimeMock.state.runVersionError,
        }),
      )
    : Effect.succeed({
        stdout: runtimeMock.state.versionStdout,
        stderr: runtimeMock.state.versionStderr,
        code: 0,
      });

const OpenCodeRuntimeTestDouble: OpenCodeRuntimeShape = {
  startOpenCodeServerProcess: () =>
    Effect.succeed({
      url: "http://127.0.0.1:4301",
      exitCode: Effect.never,
    }),
  connectToOpenCodeServer: ({ serverUrl }) =>
    Effect.gen(function* () {
      if (!serverUrl) {
        runtimeMock.state.startCalls += 1;
        yield* Effect.addFinalizer(() =>
          Effect.sync(() => {
            runtimeMock.state.closeCalls += 1;
          }),
        );
      }
      return {
        url: serverUrl ?? "http://127.0.0.1:4301",
        exitCode: null,
        endedBecause: Effect.sync(() => runtimeMock.state.endedBecause),
        external: Boolean(serverUrl),
      };
    }),
  runOpenCodeCommand: () =>
    Effect.suspend(() => {
      runtimeMock.state.versionCalls += 1;
      return Effect.void;
    }).pipe(Effect.andThen(runOpenCodeVersion())),
  createOpenCodeSdkClient: () =>
    ({}) as unknown as ReturnType<OpenCodeRuntimeShape["createOpenCodeSdkClient"]>,
  loadOpenCodeInventory: () =>
    runtimeMock.state.inventoryError
      ? Effect.fail(
          new OpenCodeRuntimeError({
            operation: "loadOpenCodeInventory",
            detail: runtimeMock.state.inventoryError.message,
            cause: runtimeMock.state.inventoryError,
          }),
        )
      : Effect.succeed(runtimeMock.state.inventory as OpenCodeInventory),
};

beforeEach(() => {
  runtimeMock.reset();
  clearOpenCodeVersionCache();
});

const testLayer = Layer.succeed(OpenCodeRuntime, OpenCodeRuntimeTestDouble).pipe(
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), process.cwd())),
  Layer.provideMerge(NodeServices.layer),
);

const makeOpenCodeSettings = (overrides?: Partial<OpenCodeSettings>): OpenCodeSettings =>
  Schema.decodeSync(OpenCodeSettings)({
    enabled: true,
    binaryPath: "opencode",
    serverUrl: "",
    serverPassword: "",
    customModels: [],
    ...overrides,
  });

it.layer(testLayer)("checkOpenCodeProviderStatus", (it) => {
  it.effect("shows a codex-style missing binary message", () =>
    Effect.gen(function* () {
      runtimeMock.state.runVersionError = new Error("spawn opencode ENOENT");
      const snapshot = yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());

      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.installed, false);
      assert.equal(snapshot.message, "OpenCode CLI (`opencode`) is not installed or not on PATH.");
    }),
  );

  it.effect("hides generic Effect.tryPromise text for local CLI probe failures", () =>
    Effect.gen(function* () {
      runtimeMock.state.runVersionError = new Error("An error occurred in Effect.tryPromise");
      const snapshot = yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());

      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.installed, true);
      assert.equal(snapshot.message, "Failed to execute OpenCode CLI health check.");
    }),
  );

  it.effect("emits OpenCode variant defaults so trait picker can resolve a visible selection", () =>
    Effect.gen(function* () {
      runtimeMock.state.inventory = {
        providerList: {
          connected: ["openai"],
          all: [
            {
              id: "openai",
              name: "OpenAI",
              models: {
                "gpt-5.4": {
                  id: "gpt-5.4",
                  name: "GPT-5.4",
                  variants: {
                    none: {},
                    low: {},
                    medium: {},
                    high: {},
                    xhigh: {},
                  },
                },
              },
            },
          ],
          default: {},
        },
        agents: [
          { name: "build", hidden: false, mode: "primary" },
          { name: "plan", hidden: false, mode: "primary" },
        ],
      };

      const snapshot = yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());
      const model = snapshot.models.find((entry) => entry.slug === "openai/gpt-5.4");

      assert.ok(model);
      const variantDescriptor = model.capabilities?.optionDescriptors?.find(
        (descriptor) => descriptor.id === "variant" && descriptor.type === "select",
      );
      assert.ok(variantDescriptor && variantDescriptor.type === "select");
      assert.equal(
        variantDescriptor.options.find((option) => option.isDefault === true)?.id,
        "medium",
      );
      const agentDescriptor = model.capabilities?.optionDescriptors?.find(
        (descriptor) => descriptor.id === "agent" && descriptor.type === "select",
      );
      assert.ok(agentDescriptor && agentDescriptor.type === "select");
      assert.equal(
        agentDescriptor.options.find((option) => option.isDefault === true)?.id,
        "build",
      );
    }),
  );

  it.effect("labels Uno reasoning variants as effort", () =>
    Effect.gen(function* () {
      runtimeMock.state.inventory = {
        providerList: {
          connected: ["uno"],
          all: [
            {
              id: "uno",
              name: "Uno",
              models: {
                "openai/gpt-5.5": {
                  id: "openai/gpt-5.5",
                  name: "GPT-5.5",
                  variants: {
                    none: {},
                    low: {},
                    medium: {},
                    high: {},
                  },
                },
              },
            },
          ],
          default: {},
        },
        agents: [],
      };

      const snapshot = yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());
      const model = snapshot.models.find((entry) => entry.slug === "uno/openai/gpt-5.5");

      assert.ok(model);
      const variantDescriptor = model.capabilities?.optionDescriptors?.find(
        (descriptor) => descriptor.id === "variant" && descriptor.type === "select",
      );
      assert.ok(variantDescriptor && variantDescriptor.type === "select");
      assert.equal(variantDescriptor.label, "Effort");
    }),
  );

  it.effect("asks an installed binary for its version once, not on every probe", () =>
    Effect.gen(function* () {
      // Any existing absolute file stands in for the uno-code binary.
      const settings = makeOpenCodeSettings({ binaryPath: process.execPath });
      const first = yield* checkOpenCodeProviderStatus(settings, process.cwd());
      const second = yield* checkOpenCodeProviderStatus(settings, process.cwd());

      assert.equal(runtimeMock.state.versionCalls, 1);
      assert.equal(first.version, "1.14.19");
      assert.equal(second.version, "1.14.19");
    }),
  );

  it.effect("keeps asking a binary that is too old", () =>
    Effect.gen(function* () {
      runtimeMock.state.versionStdout = "0.1.0\n";
      const settings = makeOpenCodeSettings({ binaryPath: process.execPath });
      yield* checkOpenCodeProviderStatus(settings, process.cwd());
      const second = yield* checkOpenCodeProviderStatus(settings, process.cwd());

      assert.equal(runtimeMock.state.versionCalls, 2);
      assert.equal(second.status, "error");
    }),
  );

  it.effect("closes the local OpenCode server scope after provider refresh", () =>
    Effect.gen(function* () {
      yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());

      assert.equal(runtimeMock.state.closeCalls, 1);
    }),
  );

  it.effect("says that the server was stopped for its memory, not that a fetch failed", () =>
    Effect.gen(function* () {
      runtimeMock.state.inventoryError = new Error("fetch failed");
      runtimeMock.state.endedBecause = "OpenCode took 2.1 GB of memory.";
      const snapshot = yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());
      expect(snapshot.message).toContain("OpenCode took 2.1 GB of memory.");
    }),
  );

  it.effect("parses version from stderr when stdout is empty", () =>
    Effect.gen(function* () {
      // Our uno-code fork prints `--version` on stderr; the previous
      // implementation looked at stdout only and reported the version as
      // missing, which surfaced as "Unable to determine OpenCode version" even
      // though the binary was healthy.
      runtimeMock.state.versionStdout = "";
      runtimeMock.state.versionStderr = "1.14.48-uno.1\n";
      runtimeMock.state.inventory = {
        providerList: { connected: ["uno"], all: [], default: {} },
        agents: [],
      };

      const snapshot = yield* checkOpenCodeProviderStatus(makeOpenCodeSettings(), process.cwd());

      assert.equal(snapshot.installed, true);
      // parseGenericCliVersion normalises "1.14.48-uno.1" → "1.14.48".
      assert.equal(snapshot.version, "1.14.48");
      assert.ok(snapshot.message);
      assert.ok(!snapshot.message.includes("Unable to determine"));
    }),
  );

  it.effect("uses provided presentation labels for stale-version messages", () =>
    Effect.gen(function* () {
      const unoPresentation: ProviderPresentation = {
        displayName: "Uno",
        binaryCommand: "uno-code",
        minimumVersion: "1.14.48",
        showInteractionModeToggle: false,
      };
      runtimeMock.state.versionStdout = "1.14.0\n";

      const snapshot = yield* checkOpenCodeProviderStatus(
        makeOpenCodeSettings(),
        process.cwd(),
        process.env,
        unoPresentation,
      );

      assert.equal(snapshot.status, "error");
      assert.ok(snapshot.message);
      assert.ok(
        snapshot.message.includes("Uno"),
        `expected message to mention "Uno", got: ${snapshot.message}`,
      );
      assert.ok(
        !snapshot.message.includes("OpenCode"),
        `expected message to not mention "OpenCode", got: ${snapshot.message}`,
      );
    }),
  );

  it.effect("uses provided presentation labels for ENOENT messages", () =>
    Effect.gen(function* () {
      const unoPresentation: ProviderPresentation = {
        displayName: "Uno",
        binaryCommand: "uno-code",
        minimumVersion: "1.14.48",
        showInteractionModeToggle: false,
      };
      runtimeMock.state.runVersionError = new Error("spawn uno-code ENOENT");

      const snapshot = yield* checkOpenCodeProviderStatus(
        makeOpenCodeSettings(),
        process.cwd(),
        process.env,
        unoPresentation,
      );

      assert.equal(snapshot.installed, false);
      assert.equal(snapshot.message, "Uno CLI (`uno-code`) is not installed or not on PATH.");
    }),
  );
});

it.layer(testLayer)("checkOpenCodeProviderStatus with configured server URL", (it) => {
  it.effect("surfaces a friendly auth error for configured servers", () =>
    Effect.gen(function* () {
      runtimeMock.state.inventoryError = new Error("401 Unauthorized");
      const snapshot = yield* checkOpenCodeProviderStatus(
        makeOpenCodeSettings({
          serverUrl: "http://127.0.0.1:9999",
          serverPassword: "secret-password",
        }),
        process.cwd(),
      );

      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.installed, true);
      assert.equal(
        snapshot.message,
        "OpenCode server rejected authentication. Check the server URL and password.",
      );
    }),
  );

  it.effect("surfaces a friendly connection error for configured servers", () =>
    Effect.gen(function* () {
      runtimeMock.state.inventoryError = new Error(
        "fetch failed: connect ECONNREFUSED 127.0.0.1:9999",
      );
      const snapshot = yield* checkOpenCodeProviderStatus(
        makeOpenCodeSettings({
          serverUrl: "http://127.0.0.1:9999",
          serverPassword: "secret-password",
        }),
        process.cwd(),
      );

      assert.equal(snapshot.status, "error");
      assert.equal(snapshot.installed, true);
      assert.equal(
        snapshot.message,
        "Couldn't reach the configured OpenCode server at http://127.0.0.1:9999. Check that the server is running and the URL is correct.",
      );
    }),
  );
});

describe("the models already known", () => {
  let home = "";
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "opencode-known-"));
    writeFileSync(join(home, "opencode"), "binary");
    runtimeMock.state.inventory = {
      providerList: {
        connected: ["acme"],
        all: [{ id: "acme", name: "Acme", models: { one: { id: "one", name: "One" } } }],
        default: {},
      },
      agents: [],
    };
  });
  afterEach(() => {
    vi.useRealTimers();
    rmSync(home, { recursive: true, force: true });
  });

  /** `asked`: somebody pressed Refresh. Otherwise it is a start or the timer. */
  const check = (options: { readonly asked?: boolean; readonly env?: NodeJS.ProcessEnv } = {}) =>
    checkOpenCodeProviderStatus(
      makeOpenCodeSettings({ customModels: ["acme/mine"] }),
      home,
      { HOME: home, PATH: home, UNO_WORK_BRIDGE_TOKEN: String(Math.random()), ...options.env },
      undefined,
      { file: knownModelsFile(join(home, "caches"), "opencode"), reuse: options.asked !== true },
    );
  const slugs = (snapshot: { readonly models: ReadonlyArray<{ readonly slug: string }> }) =>
    snapshot.models.map((model) => model.slug);

  it.effect("start no server while nothing here has changed", () =>
    Effect.gen(function* () {
      const first = yield* check();
      clearOpenCodeVersionCache(); // the daemon was started again
      const second = yield* check();

      assert.equal(runtimeMock.state.startCalls, 1);
      assert.equal(runtimeMock.state.versionCalls, 1);
      assert.deepEqual(slugs(first), ["acme/one", "acme/mine"]);
      assert.deepEqual({ ...second, checkedAt: "" }, { ...first, checkedAt: "" });
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("are asked for again on Refresh, a sign-in, a key, settings or a new version", () =>
    Effect.gen(function* () {
      yield* check();
      yield* check({ asked: true });
      assert.equal(runtimeMock.state.startCalls, 2);

      const auth = join(home, ".local", "share", "opencode");
      mkdirSync(auth, { recursive: true });
      writeFileSync(join(auth, "auth.json"), "{}");
      yield* check();
      assert.equal(runtimeMock.state.startCalls, 3);

      yield* check({ env: { ACME_API_KEY: "secret-value" } });
      assert.equal(runtimeMock.state.startCalls, 4);

      yield* check({ env: { ACME_API_KEY: "secret-value", OPENCODE_CONFIG_CONTENT: "{}" } });
      assert.equal(runtimeMock.state.startCalls, 5);

      writeFileSync(join(home, "opencode"), "a newer binary");
      yield* check();
      assert.equal(runtimeMock.state.startCalls, 6);
      yield* check();
      assert.equal(runtimeMock.state.startCalls, 6);

      const kept = readFileSync(knownModelsFile(join(home, "caches"), "opencode"), "utf8");
      assert.equal(kept.includes("secret-value"), false);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("are asked for once a day all the same", () =>
    Effect.gen(function* () {
      yield* check();
      vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + KNOWN_MODELS_MAX_AGE_MS + 1 });
      yield* check();
      assert.equal(runtimeMock.state.startCalls, 2);
    }).pipe(Effect.provide(testLayer)),
  );

  it.effect("are not kept while nothing is connected or the check failed", () =>
    Effect.gen(function* () {
      const answer = runtimeMock.state.inventory;
      runtimeMock.state.inventory = {
        providerList: { connected: [], all: [], default: {} },
        agents: [],
      };
      yield* check();
      runtimeMock.state.inventory = answer;
      runtimeMock.state.inventoryError = new Error("it broke");
      assert.equal((yield* check()).status, "error");
      runtimeMock.state.inventoryError = null;
      assert.equal((yield* check()).status, "ready");
      assert.equal(runtimeMock.state.startCalls, 3);
    }).pipe(Effect.provide(testLayer)),
  );
});

describe("orderOpenCodeModels", () => {
  const model = (slug: string, name: string) =>
    ({ slug, name, isCustom: false, capabilities: null }) as never;

  vitestIt("puts Uno AI first: Smart, Fast, then the gateway's order; the rest by name", () => {
    const ordered = orderOpenCodeModels([
      model("opencode/zen-free", "Big Pickle (Free)"),
      model("uno/anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5"),
      model("opencode/grok-code", "Grok Code Fast (Free)"),
      model("uno/openai/gpt-5.5", "GPT-5.5"),
      model("uno/uno/fast", "Fast"),
      model("anthropic/claude-sonnet-5.5", "Claude Sonnet 5.5"),
      model("uno/uno/smart", "Smart"),
    ]).map((entry) => (entry as { slug: string }).slug);
    expect(ordered).toEqual([
      "uno/uno/smart",
      "uno/uno/fast",
      "uno/anthropic/claude-sonnet-5.5",
      "uno/openai/gpt-5.5",
      "opencode/zen-free",
      "anthropic/claude-sonnet-5.5",
      "opencode/grok-code",
    ]);
  });

  vitestIt("never lists OpenCode's free models above Smart (walk 29.10)", () => {
    // As opencode 1.18.32 hands them over: its Zen free models first, then the
    // Uno AI provider (here just Smart and Fast — the list of an hours account,
    // or the fallback when the gateway's list didn't come).
    const ordered = orderOpenCodeModels([
      model("opencode/nemotron-3.5-lightning-free", "Nemotron 3.5 Lightning Free"),
      model("opencode/mimo-v2.6-flash-free", "MiMo-V2.6-Flash Free"),
      model("opencode/big-pickle", "Big Pickle"),
      model("opencode/beam-free", "Beam Free"),
      model("opencode/glm-5.3-flash-free", "GLM-5.3-Flash Free"),
      model("opencode/deepseek-v4.1-flash-free", "DeepSeek V4.1 Flash Free"),
      model("opencode/flint-40b-free", "Flint 40B Free"),
      model("opencode/ling-3.0-flash-fin-free", "Ling 3.0 Flash Fin Free"),
      model("uno/uno/smart", "Smart"),
      model("uno/uno/fast", "Fast"),
    ]).map((entry) => (entry as { slug: string }).slug);
    expect(ordered.slice(0, 3)).toEqual(["uno/uno/smart", "uno/uno/fast", "opencode/beam-free"]);
    expect(ordered).toHaveLength(10);
  });

  vitestIt("without Uno AI keeps the plain name order", () => {
    const ordered = orderOpenCodeModels([
      model("opencode/b", "Beta"),
      model("opencode/a", "Alpha"),
    ]).map((entry) => (entry as { slug: string }).slug);
    expect(ordered).toEqual(["opencode/a", "opencode/b"]);
  });
});
