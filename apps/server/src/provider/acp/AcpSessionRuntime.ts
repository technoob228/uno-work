import { randomUUID } from "node:crypto";

import {
  Cause,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Queue,
  Ref,
  Scope,
  Stream,
} from "effect";
import { ChildProcess, ChildProcessSpawner } from "effect/unstable/process";

import { sanitizeInheritedHarnessEnvironment } from "../ProviderInstanceEnvironment.ts";
import {
  prepareSandboxHost,
  sandboxedCommand,
  type HarnessSandboxSpec,
} from "../../sandbox/harnessSandbox.ts";
import * as EffectAcpClient from "effect-acp/client";
import * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import type * as EffectAcpProtocol from "effect-acp/protocol";

import {
  collectSessionConfigOptionValues,
  extractModelConfigId,
  findSessionConfigOption,
  mergeToolCallState,
  parseSessionModeState,
  parseSessionUpdateEvent,
  type AcpParsedSessionEvent,
  type AcpSessionModeState,
  type AcpToolCallState,
} from "./AcpRuntimeModel.ts";

/** SIGTERM → SIGKILL deadline for a built-in ACP harness (Hermes, Cursor) on session close. */
export const ACP_HARNESS_FORCE_KILL_AFTER_MS = 3_000;

export interface AcpSpawnInput {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  /**
   * Run through a shell. Defaults to Windows-only (for `.cmd` shims);
   * custom harnesses pass `false` — their argv is untrusted and must never be
   * interpolated.
   */
  readonly shell?: boolean;
  /**
   * Merge the daemon's `process.env` under `env` (default). Hermes, Cursor
   * and custom harnesses pass `false`: their `env` is already the sanitized
   * daemon environment (Uno secrets stripped, see ProviderInstanceEnvironment)
   * plus what the driver adds on purpose; re-merging `process.env` would hand
   * the stripped secrets back. With no `env` the child then gets the
   * sanitized daemon environment instead of inheriting it raw.
   */
  readonly inheritProcessEnv?: boolean;
  /**
   * SIGKILL this long after SIGTERM when the session closes. Unset = wait
   * for the process to exit (the historical behaviour). The spawner's own
   * release waits forever on an agent that ignores SIGTERM; Hermes, Cursor
   * and custom harnesses set it (ACP_HARNESS_FORCE_KILL_AFTER_MS).
   */
  readonly forceKillAfterMs?: number;
  /**
   * A restricted assistant's chat: the agent runs inside the assistant
   * sandbox (sandbox/harnessSandbox.ts). Never through a shell.
   */
  readonly sandbox?: HarnessSandboxSpec;
}

/** `session/load` answered with nothing about the session: `null` or `{}`. */
const isEmptyLoadResult = (value: unknown): boolean =>
  value == null || (typeof value === "object" && Object.keys(value).length === 0);

export interface AcpSessionRuntimeOptions {
  readonly spawn: AcpSpawnInput;
  readonly cwd: string;
  readonly resumeSessionId?: string;
  /**
   * MCP-серверы, передаваемые агенту в `session/new` / `session/load`.
   * Нужно агентам, которые не читают project-level `.mcp.json` из cwd
   * (например Hermes); Cursor/Claude оставляют поле пустым.
   */
  readonly mcpServers?: EffectAcpSchema.NewSessionRequest["mcpServers"];
  /**
   * Drop `http`/`sse` MCP servers the agent did not advertise in
   * `agentCapabilities.mcpCapabilities` (ACP: stdio is the only transport an
   * agent must support). Used for custom harnesses, whose support is unknown.
   */
  readonly dropUnsupportedMcpTransports?: boolean;
  /**
   * The agent answers `session/load` of a session it does not know with an
   * empty result (`{}`) instead of an error (Hermes: `load_session` → None),
   * while a real load always carries the session's modes/models. Treat an
   * empty one as a failed load and open a new session: taken as success,
   * every prompt of the chat came back `refusal` ("session not found") in
   * 50 ms and the Uno chat answered Telegram with "Готово." (box 3268,
   * 02.11.2026).
   */
  readonly emptyLoadMeansUnknownSession?: boolean;
  readonly clientCapabilities?: EffectAcpSchema.InitializeRequest["clientCapabilities"];
  readonly clientInfo: {
    readonly name: string;
    readonly version: string;
  };
  /**
   * ACP `authenticate` method id sent after `initialize`. Omitted/empty →
   * no `authenticate` call (agents that need no auth, custom harnesses
   * without a configured method).
   */
  readonly authMethodId?: string;
  /**
   * `_meta` of `initialize` (Grok CLI: `{ clientType: "extension" }`, without
   * which it silently denies what its Auto mode refuses instead of asking).
   */
  readonly initializeMeta?: Record<string, unknown>;
  /** `_meta` of `session/cancel` (Grok CLI: `{ cancelTrigger: "ctrl_c" }`). */
  readonly cancelMeta?: Record<string, unknown>;
  /**
   * How long `session/load` may take. An agent that never answers it (Grok
   * CLI can leave it open once the replay is done — upstream T3 Code) would
   * hold the chat's start until the start deadline; past this the chat
   * opens a new session instead.
   */
  readonly sessionLoadTimeoutMs?: number;
  /**
   * Receives the agent's stderr as it arrives. Stderr is always drained so a
   * chatty agent can't block on a full pipe; custom harnesses pass this to
   * keep a tail of it for diagnostics.
   */
  readonly onStderr?: (text: string) => void;
  /**
   * Agent text chunks that are the agent's own bookkeeping, not words for the
   * person (Gemini CLI's `[MODE_UPDATE] plan`): dropped before they open an
   * assistant message.
   */
  readonly dropAgentText?: (text: string) => boolean;
  /**
   * Rewrites (or drops, with `undefined`) a `session/update` before it is
   * parsed. Antigravity: its tool payloads are bounded, and its own
   * `update_steps` checklist becomes a plan (upstream T3 Code).
   */
  readonly transformSessionUpdate?: (
    notification: EffectAcpSchema.SessionNotification,
  ) => EffectAcpSchema.SessionNotification | undefined;
  readonly requestLogger?: (event: AcpSessionRequestLogEvent) => Effect.Effect<void, never>;
  readonly protocolLogging?: {
    readonly logIncoming?: boolean;
    readonly logOutgoing?: boolean;
    readonly logger?: (event: EffectAcpProtocol.AcpProtocolLogEvent) => Effect.Effect<void, never>;
  };
}

export interface AcpSessionRequestLogEvent {
  readonly method: string;
  readonly payload: unknown;
  readonly status: "started" | "succeeded" | "failed";
  readonly result?: unknown;
  readonly cause?: Cause.Cause<EffectAcpErrors.AcpError>;
}

export interface AcpSessionRuntimeStartResult {
  readonly sessionId: string;
  readonly initializeResult: EffectAcpSchema.InitializeResponse;
  readonly sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse;
  readonly modelConfigId: string | undefined;
}

export interface AcpSessionRuntimeShape {
  readonly handleRequestPermission: EffectAcpClient.AcpClientShape["handleRequestPermission"];
  readonly handleElicitation: EffectAcpClient.AcpClientShape["handleElicitation"];
  readonly handleReadTextFile: EffectAcpClient.AcpClientShape["handleReadTextFile"];
  readonly handleWriteTextFile: EffectAcpClient.AcpClientShape["handleWriteTextFile"];
  readonly handleCreateTerminal: EffectAcpClient.AcpClientShape["handleCreateTerminal"];
  readonly handleTerminalOutput: EffectAcpClient.AcpClientShape["handleTerminalOutput"];
  readonly handleTerminalWaitForExit: EffectAcpClient.AcpClientShape["handleTerminalWaitForExit"];
  readonly handleTerminalKill: EffectAcpClient.AcpClientShape["handleTerminalKill"];
  readonly handleTerminalRelease: EffectAcpClient.AcpClientShape["handleTerminalRelease"];
  readonly handleSessionUpdate: EffectAcpClient.AcpClientShape["handleSessionUpdate"];
  readonly handleElicitationComplete: EffectAcpClient.AcpClientShape["handleElicitationComplete"];
  readonly handleUnknownExtRequest: EffectAcpClient.AcpClientShape["handleUnknownExtRequest"];
  readonly handleUnknownExtNotification: EffectAcpClient.AcpClientShape["handleUnknownExtNotification"];
  readonly handleExtRequest: EffectAcpClient.AcpClientShape["handleExtRequest"];
  readonly handleExtNotification: EffectAcpClient.AcpClientShape["handleExtNotification"];
  readonly start: () => Effect.Effect<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>;
  readonly getEvents: () => Stream.Stream<AcpParsedSessionEvent, never>;
  readonly getModeState: Effect.Effect<AcpSessionModeState | undefined>;
  readonly getConfigOptions: Effect.Effect<ReadonlyArray<EffectAcpSchema.SessionConfigOption>>;
  /** Latest context window usage observed via ACP `usage_update` notifications. */
  readonly getContextUsage: Effect.Effect<
    { readonly usedTokens?: number; readonly maxTokens?: number } | undefined
  >;
  readonly prompt: (
    payload: Omit<EffectAcpSchema.PromptRequest, "sessionId">,
  ) => Effect.Effect<EffectAcpSchema.PromptResponse, EffectAcpErrors.AcpError>;
  readonly cancel: Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly setMode: (
    modeId: string,
  ) => Effect.Effect<EffectAcpSchema.SetSessionModeResponse, EffectAcpErrors.AcpError>;
  readonly setConfigOption: (
    configId: string,
    value: string | boolean,
  ) => Effect.Effect<EffectAcpSchema.SetSessionConfigOptionResponse, EffectAcpErrors.AcpError>;
  readonly setModel: (model: string) => Effect.Effect<void, EffectAcpErrors.AcpError>;
  readonly request: (
    method: string,
    payload: unknown,
  ) => Effect.Effect<unknown, EffectAcpErrors.AcpError>;
  readonly notify: (
    method: string,
    payload: unknown,
  ) => Effect.Effect<void, EffectAcpErrors.AcpError>;
}

interface AcpStartedState extends AcpSessionRuntimeStartResult {}

type AcpStartState =
  | { readonly _tag: "NotStarted" }
  | {
      readonly _tag: "Starting";
      readonly deferred: Deferred.Deferred<AcpSessionRuntimeStartResult, EffectAcpErrors.AcpError>;
    }
  | { readonly _tag: "Started"; readonly result: AcpStartedState };

interface AcpAssistantSegmentState {
  readonly nextSegmentIndex: number;
  readonly activeItemId?: string;
}

interface EnsureActiveAssistantSegmentResult {
  readonly itemId: string;
  readonly startedEvent?: Extract<AcpParsedSessionEvent, { readonly _tag: "AssistantItemStarted" }>;
}

export class AcpSessionRuntime extends Context.Service<AcpSessionRuntime, AcpSessionRuntimeShape>()(
  "t3/provider/acp/AcpSessionRuntime",
) {
  static layer(
    options: AcpSessionRuntimeOptions,
  ): Layer.Layer<
    AcpSessionRuntime,
    EffectAcpErrors.AcpError,
    ChildProcessSpawner.ChildProcessSpawner
  > {
    return Layer.effect(AcpSessionRuntime, makeAcpSessionRuntime(options));
  }
}

const makeAcpSessionRuntime = (
  options: AcpSessionRuntimeOptions,
): Effect.Effect<
  AcpSessionRuntimeShape,
  EffectAcpErrors.AcpError,
  ChildProcessSpawner.ChildProcessSpawner | Scope.Scope
> =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const runtimeScope = yield* Scope.Scope;
    const eventQueue = yield* Queue.unbounded<AcpParsedSessionEvent>();
    const modeStateRef = yield* Ref.make<AcpSessionModeState | undefined>(undefined);
    const toolCallsRef = yield* Ref.make(new Map<string, AcpToolCallState>());
    const assistantSegmentRef = yield* Ref.make<AcpAssistantSegmentState>({ nextSegmentIndex: 0 });
    // Нумерация сегментов начинается с нуля при каждом запуске рантайма, а
    // резюмнутая сессия уже сохранила сообщения с теми же индексами в прошлых
    // запусках (реплей двигает счётчик недетерминированно — соседние сообщения
    // без tool-границы сливаются). Nonce в id исключает коллизии между запусками.
    const assistantSegmentRunNonce = randomUUID().slice(0, 8);
    const configOptionsRef = yield* Ref.make(sessionConfigOptionsFromSetup(undefined));
    const contextUsageRef = yield* Ref.make<
      { readonly usedTokens?: number; readonly maxTokens?: number } | undefined
    >(undefined);
    const startStateRef = yield* Ref.make<AcpStartState>({ _tag: "NotStarted" });

    const logRequest = (event: AcpSessionRequestLogEvent) =>
      options.requestLogger ? options.requestLogger(event) : Effect.void;

    const runLoggedRequest = <A>(
      method: string,
      payload: unknown,
      effect: Effect.Effect<A, EffectAcpErrors.AcpError>,
    ): Effect.Effect<A, EffectAcpErrors.AcpError> =>
      logRequest({ method, payload, status: "started" }).pipe(
        Effect.flatMap(() =>
          effect.pipe(
            Effect.tap((result) =>
              logRequest({
                method,
                payload,
                status: "succeeded",
                result,
              }),
            ),
            Effect.onError((cause) =>
              logRequest({
                method,
                payload,
                status: "failed",
                cause,
              }),
            ),
          ),
        ),
      );

    const spawnEnv =
      options.spawn.inheritProcessEnv === false
        ? (options.spawn.env ?? sanitizeInheritedHarnessEnvironment(process.env))
        : options.spawn.env
          ? { ...process.env, ...options.spawn.env }
          : undefined;
    const sandbox = options.spawn.sandbox;
    if (sandbox) {
      yield* Effect.try({
        try: () => prepareSandboxHost(sandbox),
        catch: (cause) =>
          new EffectAcpErrors.AcpSpawnError({ command: options.spawn.command, cause }),
      });
    }
    const command = sandbox
      ? sandboxedCommand(
          sandbox,
          options.spawn.command,
          options.spawn.args,
          (spawnEnv ?? process.env).PATH,
        )
      : { command: options.spawn.command, args: options.spawn.args };
    const child = yield* spawner
      .spawn(
        ChildProcess.make(command.command, [...command.args], {
          ...(options.spawn.cwd ? { cwd: options.spawn.cwd } : {}),
          ...(spawnEnv ? { env: spawnEnv } : {}),
          shell: sandbox ? false : (options.spawn.shell ?? process.platform === "win32"),
        }),
      )
      .pipe(
        Effect.provideService(Scope.Scope, runtimeScope),
        Effect.mapError(
          (cause) =>
            new EffectAcpErrors.AcpSpawnError({
              command: options.spawn.command,
              cause,
            }),
        ),
      );

    const forceKillAfterMs = options.spawn.forceKillAfterMs;
    if (forceKillAfterMs !== undefined) {
      // Added after the spawn, so it runs first on close. The spawner's own
      // release awaits the exit after SIGTERM with no deadline (its
      // forceKillAfter only bounds sending the signal), so an agent that
      // ignores SIGTERM would hang the session's scope forever.
      yield* Scope.addFinalizer(
        runtimeScope,
        child.kill({ killSignal: "SIGTERM" }).pipe(
          Effect.timeoutOption(Duration.millis(forceKillAfterMs)),
          Effect.flatMap((exited) =>
            exited._tag === "Some"
              ? Effect.void
              : child
                  .kill({ killSignal: "SIGKILL" })
                  .pipe(Effect.timeoutOption(Duration.millis(forceKillAfterMs))),
          ),
          Effect.ignore,
        ),
      );
    }

    // Always drain stderr even when `onStderr` is unset: Effect spawns piped
    // stdio by default, and a chatty ACP child (e.g. `hermes acp` logging tool
    // calls to fd 2) fills the OS pipe buffer and deadlocks in write(2) if the
    // parent never reads it.
    const onStderr = options.onStderr;
    yield* (
      onStderr
        ? child.stderr.pipe(
            Stream.decodeText(),
            Stream.runForEach((text) =>
              Effect.sync(() => {
                try {
                  onStderr(text);
                } catch {
                  // A throwing observer must never stop draining stderr.
                }
              }),
            ),
          )
        : child.stderr.pipe(Stream.runDrain)
    ).pipe(Effect.ignore, Effect.forkIn(runtimeScope));

    const acpContext = yield* Layer.build(
      EffectAcpClient.layerChildProcess(child, {
        ...(options.protocolLogging?.logIncoming !== undefined
          ? { logIncoming: options.protocolLogging.logIncoming }
          : {}),
        ...(options.protocolLogging?.logOutgoing !== undefined
          ? { logOutgoing: options.protocolLogging.logOutgoing }
          : {}),
        ...(options.protocolLogging?.logger ? { logger: options.protocolLogging.logger } : {}),
      }),
    ).pipe(Effect.provideService(Scope.Scope, runtimeScope));

    const acp = yield* Effect.service(EffectAcpClient.AcpClient).pipe(Effect.provide(acpContext));

    const transformSessionUpdate = options.transformSessionUpdate;
    yield* acp.handleSessionUpdate((incoming) => {
      const notification = transformSessionUpdate ? transformSessionUpdate(incoming) : incoming;
      if (notification === undefined) return Effect.void;
      return handleSessionUpdate({
        queue: eventQueue,
        modeStateRef,
        contextUsageRef,
        toolCallsRef,
        assistantSegmentRef,
        runNonce: assistantSegmentRunNonce,
        params: notification,
        ...(options.dropAgentText ? { dropAgentText: options.dropAgentText } : {}),
      });
    });

    const initializeClientCapabilities = {
      fs: {
        readTextFile: false,
        writeTextFile: false,
        ...options.clientCapabilities?.fs,
      },
      terminal: options.clientCapabilities?.terminal ?? false,
      ...(options.clientCapabilities?.auth ? { auth: options.clientCapabilities.auth } : {}),
      ...(options.clientCapabilities?.elicitation
        ? { elicitation: options.clientCapabilities.elicitation }
        : {}),
      ...(options.clientCapabilities?._meta ? { _meta: options.clientCapabilities._meta } : {}),
    } satisfies NonNullable<EffectAcpSchema.InitializeRequest["clientCapabilities"]>;

    const getStartedState = Effect.gen(function* () {
      const state = yield* Ref.get(startStateRef);
      if (state._tag === "Started") {
        return state.result;
      }
      return yield* new EffectAcpErrors.AcpTransportError({
        detail: "ACP session runtime has not been started",
        cause: new Error("ACP session runtime has not been started"),
      });
    });

    const validateConfigOptionValue = (
      configId: string,
      value: string | boolean,
    ): Effect.Effect<void, EffectAcpErrors.AcpError> =>
      Effect.gen(function* () {
        const configOption = findSessionConfigOption(yield* Ref.get(configOptionsRef), configId);
        if (!configOption) {
          return;
        }
        if (configOption.type === "boolean") {
          if (typeof value === "boolean") {
            return;
          }
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: `Invalid value ${JSON.stringify(value)} for session config option "${configOption.id}": expected boolean`,
            data: {
              configId: configOption.id,
              expectedType: "boolean",
              receivedValue: value,
            },
          });
        }
        if (typeof value !== "string") {
          return yield* new EffectAcpErrors.AcpRequestError({
            code: -32602,
            errorMessage: `Invalid value ${JSON.stringify(value)} for session config option "${configOption.id}": expected string`,
            data: {
              configId: configOption.id,
              expectedType: "string",
              receivedValue: value,
            },
          });
        }
        const allowedValues = collectSessionConfigOptionValues(configOption);
        if (allowedValues.includes(value)) {
          return;
        }
        return yield* new EffectAcpErrors.AcpRequestError({
          code: -32602,
          errorMessage: `Invalid value ${JSON.stringify(value)} for session config option "${configOption.id}": expected one of ${allowedValues.join(", ")}`,
          data: {
            configId: configOption.id,
            allowedValues,
            receivedValue: value,
          },
        });
      });

    const updateConfigOptions = (
      response:
        | EffectAcpSchema.SetSessionConfigOptionResponse
        | EffectAcpSchema.LoadSessionResponse
        | EffectAcpSchema.NewSessionResponse
        | EffectAcpSchema.ResumeSessionResponse,
    ): Effect.Effect<void> => Ref.set(configOptionsRef, sessionConfigOptionsFromSetup(response));

    const updateCurrentModeId = (modeId: string): Effect.Effect<void> =>
      Ref.update(modeStateRef, (current) =>
        current ? { ...current, currentModeId: modeId } : current,
      );

    const setConfigOption = (
      configId: string,
      value: string | boolean,
    ): Effect.Effect<EffectAcpSchema.SetSessionConfigOptionResponse, EffectAcpErrors.AcpError> =>
      validateConfigOptionValue(configId, value).pipe(
        Effect.flatMap(() => getStartedState),
        Effect.flatMap((started) =>
          Ref.get(configOptionsRef).pipe(
            Effect.flatMap((configOptions) => {
              const existing = findSessionConfigOption(configOptions, configId);
              if (existing && configOptionCurrentValueMatches(existing, value)) {
                return Effect.succeed({
                  configOptions,
                } satisfies EffectAcpSchema.SetSessionConfigOptionResponse);
              }
              const requestPayload =
                typeof value === "boolean"
                  ? ({
                      sessionId: started.sessionId,
                      configId,
                      type: "boolean",
                      value,
                    } satisfies EffectAcpSchema.SetSessionConfigOptionRequest)
                  : ({
                      sessionId: started.sessionId,
                      configId,
                      value: String(value),
                    } satisfies EffectAcpSchema.SetSessionConfigOptionRequest);
              return runLoggedRequest(
                "session/set_config_option",
                requestPayload,
                acp.agent.setSessionConfigOption(requestPayload),
              ).pipe(Effect.tap((response) => updateConfigOptions(response)));
            }),
          ),
        ),
      );

    const startOnce = Effect.gen(function* () {
      const initializePayload = {
        protocolVersion: 1,
        clientCapabilities: initializeClientCapabilities,
        clientInfo: options.clientInfo,
        ...(options.initializeMeta ? { _meta: options.initializeMeta } : {}),
      } satisfies EffectAcpSchema.InitializeRequest;

      const initializeResult = yield* runLoggedRequest(
        "initialize",
        initializePayload,
        acp.agent.initialize(initializePayload),
      );

      const authMethodId = options.authMethodId?.trim();
      if (authMethodId) {
        const authenticatePayload = {
          methodId: authMethodId,
        } satisfies EffectAcpSchema.AuthenticateRequest;

        yield* runLoggedRequest(
          "authenticate",
          authenticatePayload,
          acp.agent.authenticate(authenticatePayload),
        );
      }

      let sessionId: string;
      let sessionSetupResult:
        | EffectAcpSchema.LoadSessionResponse
        | EffectAcpSchema.NewSessionResponse
        | EffectAcpSchema.ResumeSessionResponse;
      const mcpCapabilities = initializeResult.agentCapabilities?.mcpCapabilities;
      const mcpServers = (options.mcpServers ?? []).filter((server) => {
        if (!options.dropUnsupportedMcpTransports || !("type" in server)) return true;
        if (server.type === "http") return mcpCapabilities?.http === true;
        if (server.type === "sse") return mcpCapabilities?.sse === true;
        return true;
      });
      if (options.resumeSessionId) {
        const loadPayload = {
          sessionId: options.resumeSessionId,
          cwd: options.cwd,
          mcpServers,
        } satisfies EffectAcpSchema.LoadSessionRequest;
        const load = runLoggedRequest(
          "session/load",
          loadPayload,
          acp.agent.loadSession(loadPayload),
        );
        const resumed = yield* (
          options.sessionLoadTimeoutMs === undefined
            ? load
            : load.pipe(
                Effect.timeoutOrElse({
                  duration: Duration.millis(options.sessionLoadTimeoutMs),
                  orElse: () =>
                    Effect.fail(
                      new EffectAcpErrors.AcpTransportError({
                        detail: "session/load did not answer in time",
                        cause: new Error("session/load did not answer in time"),
                      }),
                    ),
                }),
              )
        ).pipe(Effect.exit);
        if (
          Exit.isSuccess(resumed) &&
          !(options.emptyLoadMeansUnknownSession === true && isEmptyLoadResult(resumed.value))
        ) {
          sessionId = options.resumeSessionId;
          sessionSetupResult = resumed.value;
          // session/load реплеит всю историю через session/update ДО своего
          // ответа, так что всё, что сейчас лежит в очереди — реплей, а не
          // живой трафик: у клиента эта история уже есть. Выбрасываем его
          // (иначе адаптер переизлучит историю как свежие события, и хвост
          // реплея припишется первому turn'у). Счётчик сегментов НЕ сбрасываем:
          // реплей его продвинул ровно на длину истории, и id новых сообщений
          // не коллизят с уже сохранёнными от прошлых запусков этой сессии.
          // `Queue.clear`, not `takeAll`: `takeAll` waits for at least one
          // event, so a session whose load replays nothing into the queue
          // (only commands/usage updates, or an empty history) hung here —
          // and with it the assistant prewarm, which blocks every chat's
          // turn start on the machine (seen on 0.0.93/0.0.94 after a restart).
          yield* Queue.clear(eventQueue);
          yield* Ref.set(toolCallsRef, new Map());
          yield* Ref.update(assistantSegmentRef, (state) => ({
            nextSegmentIndex: state.nextSegmentIndex,
          }));
        } else {
          // Whatever a failed or abandoned load replayed is not this session's.
          yield* Queue.clear(eventQueue);
          yield* Ref.set(toolCallsRef, new Map());
          const createPayload = {
            cwd: options.cwd,
            mcpServers,
          } satisfies EffectAcpSchema.NewSessionRequest;
          const created = yield* runLoggedRequest(
            "session/new",
            createPayload,
            acp.agent.createSession(createPayload),
          );
          sessionId = created.sessionId;
          sessionSetupResult = created;
        }
      } else {
        const createPayload = {
          cwd: options.cwd,
          mcpServers,
        } satisfies EffectAcpSchema.NewSessionRequest;
        const created = yield* runLoggedRequest(
          "session/new",
          createPayload,
          acp.agent.createSession(createPayload),
        );
        sessionId = created.sessionId;
        sessionSetupResult = created;
      }

      yield* Ref.set(modeStateRef, parseSessionModeState(sessionSetupResult));
      yield* Ref.set(configOptionsRef, sessionConfigOptionsFromSetup(sessionSetupResult));

      const nextState = {
        sessionId,
        initializeResult,
        sessionSetupResult,
        modelConfigId: extractModelConfigId(sessionSetupResult),
      } satisfies AcpStartedState;
      return nextState;
    });

    const start = Effect.gen(function* () {
      const deferred = yield* Deferred.make<
        AcpSessionRuntimeStartResult,
        EffectAcpErrors.AcpError
      >();
      const effect = yield* Ref.modify(startStateRef, (state) => {
        switch (state._tag) {
          case "Started":
            return [Effect.succeed(state.result), state] as const;
          case "Starting":
            return [Deferred.await(state.deferred), state] as const;
          case "NotStarted":
            return [
              startOnce.pipe(
                Effect.tap((result) =>
                  Ref.set(startStateRef, { _tag: "Started", result }).pipe(
                    Effect.andThen(Deferred.succeed(deferred, result)),
                  ),
                ),
                Effect.onError((cause) =>
                  Deferred.failCause(deferred, cause).pipe(
                    Effect.andThen(Ref.set(startStateRef, { _tag: "NotStarted" })),
                  ),
                ),
              ),
              { _tag: "Starting", deferred } satisfies AcpStartState,
            ] as const;
        }
      });
      return yield* effect;
    });

    return {
      handleRequestPermission: acp.handleRequestPermission,
      handleElicitation: acp.handleElicitation,
      handleReadTextFile: acp.handleReadTextFile,
      handleWriteTextFile: acp.handleWriteTextFile,
      handleCreateTerminal: acp.handleCreateTerminal,
      handleTerminalOutput: acp.handleTerminalOutput,
      handleTerminalWaitForExit: acp.handleTerminalWaitForExit,
      handleTerminalKill: acp.handleTerminalKill,
      handleTerminalRelease: acp.handleTerminalRelease,
      handleSessionUpdate: acp.handleSessionUpdate,
      handleElicitationComplete: acp.handleElicitationComplete,
      handleUnknownExtRequest: acp.handleUnknownExtRequest,
      handleUnknownExtNotification: acp.handleUnknownExtNotification,
      handleExtRequest: acp.handleExtRequest,
      handleExtNotification: acp.handleExtNotification,
      start: () => start,
      getEvents: () => Stream.fromQueue(eventQueue),
      getModeState: Ref.get(modeStateRef),
      getConfigOptions: Ref.get(configOptionsRef),
      getContextUsage: Ref.get(contextUsageRef),
      prompt: (payload) =>
        getStartedState.pipe(
          Effect.flatMap((started) => {
            const requestPayload = {
              sessionId: started.sessionId,
              ...payload,
            } satisfies EffectAcpSchema.PromptRequest;
            return closeActiveAssistantSegment({
              queue: eventQueue,
              assistantSegmentRef,
            }).pipe(
              Effect.andThen(
                runLoggedRequest(
                  "session/prompt",
                  requestPayload,
                  acp.agent.prompt(requestPayload),
                ),
              ),
              Effect.tap(() =>
                closeActiveAssistantSegment({
                  queue: eventQueue,
                  assistantSegmentRef,
                }),
              ),
            );
          }),
        ),
      cancel: getStartedState.pipe(
        Effect.flatMap((started) =>
          acp.agent.cancel({
            sessionId: started.sessionId,
            ...(options.cancelMeta ? { _meta: options.cancelMeta } : {}),
          }),
        ),
      ),
      setMode: (modeId) =>
        Ref.get(modeStateRef).pipe(
          Effect.flatMap((modeState) => {
            if (modeState?.currentModeId === modeId) {
              return Effect.succeed({} satisfies EffectAcpSchema.SetSessionModeResponse);
            }
            return setConfigOption("mode", modeId).pipe(
              Effect.tap(() => updateCurrentModeId(modeId)),
              Effect.as({} satisfies EffectAcpSchema.SetSessionModeResponse),
            );
          }),
        ),
      setConfigOption,
      setModel: (model) =>
        getStartedState.pipe(
          Effect.flatMap((started) => setConfigOption(started.modelConfigId ?? "model", model)),
          Effect.asVoid,
        ),
      request: (method, payload) =>
        runLoggedRequest(method, payload, acp.raw.request(method, payload)),
      notify: acp.raw.notify,
    } satisfies AcpSessionRuntimeShape;
  });

function sessionConfigOptionsFromSetup(
  response:
    | {
        readonly configOptions?: ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null;
      }
    | undefined,
): ReadonlyArray<EffectAcpSchema.SessionConfigOption> {
  return response?.configOptions ?? [];
}

function configOptionCurrentValueMatches(
  configOption: EffectAcpSchema.SessionConfigOption,
  value: string | boolean,
): boolean {
  const currentValue = configOption.currentValue;
  if (configOption.type === "boolean") {
    return currentValue === value;
  }
  if (typeof currentValue !== "string") {
    return false;
  }
  return currentValue.trim() === String(value).trim();
}

const handleSessionUpdate = ({
  queue,
  modeStateRef,
  contextUsageRef,
  toolCallsRef,
  assistantSegmentRef,
  runNonce,
  params,
  dropAgentText,
}: {
  readonly queue: Queue.Queue<AcpParsedSessionEvent>;
  readonly modeStateRef: Ref.Ref<AcpSessionModeState | undefined>;
  readonly contextUsageRef: Ref.Ref<
    { readonly usedTokens?: number; readonly maxTokens?: number } | undefined
  >;
  readonly toolCallsRef: Ref.Ref<Map<string, AcpToolCallState>>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
  readonly runNonce: string;
  readonly params: EffectAcpSchema.SessionNotification;
  readonly dropAgentText?: (text: string) => boolean;
}): Effect.Effect<void> =>
  Effect.gen(function* () {
    // A `session/load` replay the agent marks as one (Grok CLI:
    // `_meta.isReplay`). The history is already in the chat, and a replay
    // that outlives the load answer would land in the first turn.
    if (isReplayNotification(params)) return;
    const parsed = parseSessionUpdateEvent(params);
    if (parsed.modeId) {
      yield* Ref.update(modeStateRef, (current) =>
        current === undefined ? current : updateModeState(current, parsed.modeId!),
      );
    }
    for (const event of parsed.events) {
      if (event._tag === "UsageUpdated") {
        yield* Ref.update(contextUsageRef, (current) => {
          const usedTokens = event.usedTokens > 0 ? event.usedTokens : current?.usedTokens;
          const maxTokens = event.maxTokens ?? current?.maxTokens;
          return usedTokens === undefined && maxTokens === undefined
            ? undefined
            : {
                ...(usedTokens !== undefined ? { usedTokens } : {}),
                ...(maxTokens !== undefined ? { maxTokens } : {}),
              };
        });
        yield* Queue.offer(queue, event);
        continue;
      }
      if (event._tag === "ToolCallUpdated") {
        yield* closeActiveAssistantSegment({
          queue,
          assistantSegmentRef,
        });
        const { previous, merged } = yield* Ref.modify(toolCallsRef, (current) => {
          const previous = current.get(event.toolCall.toolCallId);
          const nextToolCall = mergeToolCallState(previous, event.toolCall);
          const next = new Map(current);
          if (nextToolCall.status === "completed" || nextToolCall.status === "failed") {
            next.delete(nextToolCall.toolCallId);
          } else {
            next.set(nextToolCall.toolCallId, nextToolCall);
          }
          return [{ previous, merged: nextToolCall }, next] as const;
        });
        if (!shouldEmitToolCallUpdate(previous, merged)) {
          continue;
        }
        yield* Queue.offer(queue, {
          _tag: "ToolCallUpdated",
          toolCall: merged,
          rawPayload: event.rawPayload,
        });
        continue;
      }
      if (event._tag === "ReasoningDelta") {
        // One thought line per stretch between assistant messages: the id
        // follows the segment counter, so a later stretch starts a new line.
        const { nextSegmentIndex } = yield* Ref.get(assistantSegmentRef);
        yield* Queue.offer(queue, {
          ...event,
          itemId: `reasoning:${params.sessionId}:run:${runNonce}:segment:${nextSegmentIndex}`,
        });
        continue;
      }
      if (event._tag === "ContentDelta") {
        if (dropAgentText?.(event.text)) continue;
        if (event.text.trim().length === 0) {
          const assistantSegmentState = yield* Ref.get(assistantSegmentRef);
          if (!assistantSegmentState.activeItemId) {
            continue;
          }
        }
        const itemId = yield* ensureActiveAssistantSegment({
          queue,
          assistantSegmentRef,
          sessionId: params.sessionId,
          runNonce,
        });
        yield* Queue.offer(queue, {
          ...event,
          itemId,
        });
        continue;
      }
      yield* Queue.offer(queue, event);
    }
  });

function isReplayNotification(params: EffectAcpSchema.SessionNotification): boolean {
  const meta = (value: unknown): unknown =>
    typeof value === "object" && value !== null ? (value as { _meta?: unknown })._meta : undefined;
  const isReplay = (value: unknown): boolean =>
    typeof value === "object" &&
    value !== null &&
    (value as { isReplay?: unknown }).isReplay === true;
  return isReplay(meta(params)) || isReplay(meta(params.update));
}

function updateModeState(modeState: AcpSessionModeState, nextModeId: string): AcpSessionModeState {
  const normalized = nextModeId.trim();
  if (!normalized) {
    return modeState;
  }
  return modeState.availableModes.some((mode) => mode.id === normalized)
    ? {
        ...modeState,
        currentModeId: normalized,
      }
    : modeState;
}

function shouldEmitToolCallUpdate(
  previous: AcpToolCallState | undefined,
  next: AcpToolCallState,
): boolean {
  if (next.status === "completed" || next.status === "failed") {
    return true;
  }
  if (!next.detail) {
    return false;
  }
  return previous === undefined || previous.title !== next.title || previous.detail !== next.detail;
}

const assistantItemId = (sessionId: string, runNonce: string, segmentIndex: number) =>
  `assistant:${sessionId}:run:${runNonce}:segment:${segmentIndex}`;

const ensureActiveAssistantSegment = ({
  queue,
  assistantSegmentRef,
  sessionId,
  runNonce,
}: {
  readonly queue: Queue.Queue<AcpParsedSessionEvent>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
  readonly sessionId: string;
  readonly runNonce: string;
}) =>
  Ref.modify<AcpAssistantSegmentState, EnsureActiveAssistantSegmentResult>(
    assistantSegmentRef,
    (current) => {
      if (current.activeItemId) {
        return [{ itemId: current.activeItemId }, current] as const;
      }
      const itemId = assistantItemId(sessionId, runNonce, current.nextSegmentIndex);
      return [
        {
          itemId,
          startedEvent: {
            _tag: "AssistantItemStarted",
            itemId,
          } satisfies Extract<AcpParsedSessionEvent, { readonly _tag: "AssistantItemStarted" }>,
        },
        {
          nextSegmentIndex: current.nextSegmentIndex + 1,
          activeItemId: itemId,
        } satisfies AcpAssistantSegmentState,
      ] as const;
    },
  ).pipe(
    Effect.flatMap((result) =>
      result.startedEvent
        ? Queue.offer(queue, result.startedEvent).pipe(Effect.as(result.itemId))
        : Effect.succeed(result.itemId),
    ),
  );

const closeActiveAssistantSegment = ({
  queue,
  assistantSegmentRef,
}: {
  readonly queue: Queue.Queue<AcpParsedSessionEvent>;
  readonly assistantSegmentRef: Ref.Ref<AcpAssistantSegmentState>;
}) =>
  Ref.modify(assistantSegmentRef, (current) => {
    if (!current.activeItemId) {
      return [undefined, current] as const;
    }
    return [
      {
        _tag: "AssistantItemCompleted",
        itemId: current.activeItemId,
      } satisfies AcpParsedSessionEvent,
      {
        nextSegmentIndex: current.nextSegmentIndex,
      } satisfies AcpAssistantSegmentState,
    ] as const;
  }).pipe(Effect.flatMap((event) => (event ? Queue.offer(queue, event) : Effect.void)));
