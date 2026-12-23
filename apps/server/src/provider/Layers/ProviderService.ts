/**
 * ProviderServiceLive - Cross-provider orchestration layer.
 *
 * Routes validated transport/API calls to provider adapters through
 * `ProviderAdapterRegistry` and `ProviderSessionDirectory`, and exposes a
 * unified provider event stream for subscribers.
 *
 * It does not implement provider protocol details (adapter concern).
 *
 * @module ProviderServiceLive
 */
import {
  ModelSelection,
  NonNegativeInt,
  ThreadId,
  ProviderInterruptTurnInput,
  ProviderRespondToRequestInput,
  ProviderRespondToUserInputInput,
  ProviderSendTurnInput,
  ProviderSessionStartInput,
  ProviderStopSessionInput,
  type ProviderInstanceId,
  type ProviderDriverKind,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type RuntimeMode,
} from "@t3tools/contracts";
import {
  Cause,
  Effect,
  Fiber,
  Layer,
  Option,
  PubSub,
  Ref,
  Schema,
  SchemaIssue,
  Scope,
  Stream,
} from "effect";

import {
  increment,
  providerMetricAttributes,
  providerRuntimeEventsTotal,
  providerSessionsTotal,
  providerTurnDuration,
  providerTurnsTotal,
  providerTurnMetricAttributes,
  withMetrics,
} from "../../observability/Metrics.ts";
import {
  type ProviderAdapterError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionClosedError,
  ProviderAdapterSessionNotFoundError,
  ProviderValidationError,
} from "../Errors.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import {
  HarnessSandboxPolicy,
  harnessSandboxSignature,
  type HarnessSandboxDecision,
} from "../Services/HarnessSandboxPolicy.ts";
import {
  ComputerWorkspacePolicy,
  computerWorkspaceSignature,
  harnessCantUseComputerMessage,
  type ComputerWorkspaceDecision,
} from "../Services/ComputerWorkspacePolicy.ts";
import {
  CommandGuardPolicy,
  harnessNotGuardableMessage,
  type CommandGuardPlan,
} from "../Services/CommandGuardPolicy.ts";
import { ProviderAdapterRegistry } from "../Services/ProviderAdapterRegistry.ts";
import { ProviderService, type ProviderServiceShape } from "../Services/ProviderService.ts";
import {
  ProviderSessionDirectory,
  type ProviderRuntimeBinding,
  type ProviderRuntimeBindingWithMetadata,
} from "../Services/ProviderSessionDirectory.ts";
import { whenWritable } from "../../persistence/whenWritable.ts";
import { type EventNdjsonLogger } from "./EventNdjsonLogger.ts";
import { ProviderEventLoggers } from "./ProviderEventLoggers.ts";
import { redactSecretsDeep } from "../../secretRedaction.ts";
import { AnalyticsService } from "../../telemetry/Services/AnalyticsService.ts";
import { type LiveHarnessSession, selectSessionsToEvict } from "../harnessBudget.ts";
import {
  forgetSessionActivity,
  getSessionActivity,
  lastActivityMs,
  recordRuntimeEvent,
} from "../sessionActivity.ts";
import { makeOpenTurns } from "../openTurns.ts";
import { makeSessionStarts } from "../sessionStarts.ts";
import { makeTurnStops } from "../turnStops.ts";

/**
 * Hook for tests that want to override the canonical event logger pulled
 * from `ProviderEventLoggers`. Production wiring leaves this undefined and
 * reads the logger off the tag.
 */
export interface ProviderServiceLiveOptions {
  readonly canonicalEventLogger?: EventNdjsonLogger;
  /**
   * Cap on live harness processes (`harnessBudget.ts`). Starting a session
   * over the cap first stops the least recently used idle ones; they resume
   * on their thread's next message. `null`/absent — no cap.
   */
  readonly maxLiveProcesses?: number | null;
  /** Tests only: how long a stopped agent may take (`turnStops.ts`). */
  readonly stopGraceMs?: number;
  /** Tests only: {@link TAKE_LIMIT_MS}. */
  readonly takeLimitMs?: number;
}

/**
 * An agent that has nothing to do and still doesn't take a message for this
 * long is not going to. As long as `WAIT_STALE_INFLIGHT_MS` (threadWait.ts):
 * the chat and whoever waits for it give up together.
 */
const TAKE_LIMIT_MS = 120_000;

/** A restricted assistant's chat on a harness that can't run in the sandbox. */
export function harnessNotSandboxableMessage(provider: string): string {
  return `This assistant works only in its selected projects, and the ${provider} agent can't be held to them on this computer. Start the chat on Claude Code, Codex or Hermes, or give the assistant All projects.`;
}

/** What a sandbox decision adds to the adapter's start input. */
/** approval-required < auto-accept-edits < full-access (as in @t3tools/shared/assistantPreset). */
const RUNTIME_RANK: Readonly<Record<RuntimeMode, number>> = {
  "approval-required": 0,
  "auto-accept-edits": 1,
  "full-access": 2,
};

const sandboxStartFields = (decision: HarnessSandboxDecision) =>
  decision._tag === "sandbox" ? { harnessSandbox: decision.plan } : {};

const ProviderRollbackConversationInput = Schema.Struct({
  threadId: ThreadId,
  numTurns: NonNegativeInt,
});

function toValidationError(
  operation: string,
  issue: string,
  cause?: unknown,
): ProviderValidationError {
  return new ProviderValidationError({
    operation,
    issue,
    ...(cause !== undefined ? { cause } : {}),
  });
}

const decodeInputOrValidationError = <S extends Schema.Top>(input: {
  readonly operation: string;
  readonly schema: S;
  readonly payload: unknown;
}) =>
  Schema.decodeUnknownEffect(input.schema)(input.payload).pipe(
    Effect.mapError(
      (schemaError) =>
        new ProviderValidationError({
          operation: input.operation,
          issue: SchemaIssue.makeFormatterDefault()(schemaError.issue),
          cause: schemaError,
        }),
    ),
  );

function toRuntimeStatus(session: ProviderSession): "starting" | "running" | "stopped" | "error" {
  switch (session.status) {
    case "connecting":
      return "starting";
    case "error":
      return "error";
    case "closed":
      return "stopped";
    case "ready":
    case "running":
    default:
      return "running";
  }
}

function toRuntimePayloadFromSession(
  session: ProviderSession,
  extra?: {
    readonly modelSelection?: unknown;
    readonly lastRuntimeEvent?: string;
    readonly lastRuntimeEventAt?: string;
  },
): Record<string, unknown> {
  return {
    cwd: session.cwd ?? null,
    model: session.model ?? null,
    activeTurnId: session.activeTurnId ?? null,
    lastError: session.lastError ?? null,
    lastErrorClass: session.lastErrorClass ?? null,
    ...(extra?.modelSelection !== undefined ? { modelSelection: extra.modelSelection } : {}),
    ...(extra?.lastRuntimeEvent !== undefined ? { lastRuntimeEvent: extra.lastRuntimeEvent } : {}),
    ...(extra?.lastRuntimeEventAt !== undefined
      ? { lastRuntimeEventAt: extra.lastRuntimeEventAt }
      : {}),
  };
}

function readPersistedModelSelection(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): ModelSelection | undefined {
  if (!runtimePayload || typeof runtimePayload !== "object" || Array.isArray(runtimePayload)) {
    return undefined;
  }
  const raw = "modelSelection" in runtimePayload ? runtimePayload.modelSelection : undefined;
  return Schema.is(ModelSelection)(raw) ? raw : undefined;
}

/** The last stop (or this one) has written it down, nothing is left to say. */
const isWrittenAsStopped = (binding: ProviderRuntimeBinding): boolean => {
  const payload = binding.runtimePayload as { readonly activeTurnId?: unknown } | null | undefined;
  return binding.status === "stopped" && (payload?.activeTurnId ?? null) === null;
};

function readPersistedCwd(
  runtimePayload: ProviderRuntimeBinding["runtimePayload"],
): string | undefined {
  if (!runtimePayload || typeof runtimePayload !== "object" || Array.isArray(runtimePayload)) {
    return undefined;
  }
  const rawCwd = "cwd" in runtimePayload ? runtimePayload.cwd : undefined;
  if (typeof rawCwd !== "string") return undefined;
  const trimmed = rawCwd.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

const dieOnMissingBindingInstanceId = (
  operation: string,
  payload: {
    readonly providerInstanceId?: ProviderInstanceId | undefined;
    readonly provider?: ProviderDriverKind | undefined;
  },
): ProviderInstanceId => {
  if (payload.providerInstanceId !== undefined) {
    return payload.providerInstanceId;
  }
  throw new Error(
    payload.provider
      ? `${operation}: provider instance id is required for provider '${payload.provider}'.`
      : `${operation}: provider instance id is required.`,
  );
};

/**
 * The adapter had no live session for the message, so no agent has seen it:
 * safe to hand over again. An error with a cause came from the agent itself,
 * which may have taken the message before it died.
 */
const sessionGoneUnsent = (error: unknown): boolean =>
  isSessionGone(error) && error.cause === undefined;
const isSessionGone = Schema.is(
  Schema.Union([ProviderAdapterSessionNotFoundError, ProviderAdapterSessionClosedError]),
);

const correlateRuntimeEventWithInstance = (
  source: {
    readonly instanceId: ProviderInstanceId;
    readonly provider: ProviderDriverKind;
  },
  event: ProviderRuntimeEvent,
): ProviderRuntimeEvent => {
  if (event.provider !== source.provider) {
    throw new Error(
      `ProviderService.streamEvents: provider instance '${source.instanceId}' is backed by driver '${source.provider}' but emitted driver '${event.provider}'.`,
    );
  }
  if (event.providerInstanceId !== undefined && event.providerInstanceId !== source.instanceId) {
    throw new Error(
      `ProviderService.streamEvents: provider instance '${source.instanceId}' emitted event for instance '${event.providerInstanceId}'.`,
    );
  }
  return { ...event, providerInstanceId: source.instanceId };
};

const makeProviderService = Effect.fn("makeProviderService")(function* (
  options?: ProviderServiceLiveOptions,
) {
  const analytics = yield* Effect.service(AnalyticsService);
  const eventLoggers = yield* ProviderEventLoggers;
  // Options-provided logger wins (test overrides); otherwise we take whatever
  // the `ProviderEventLoggers` tag exposes — `undefined` means "no canonical
  // log writer is attached", which downstream code already handles as a
  // no-op.
  const canonicalEventLogger = options?.canonicalEventLogger ?? eventLoggers.canonical;

  const registry = yield* ProviderAdapterRegistry;
  const directory = yield* ProviderSessionDirectory;
  const runtimeEventPubSub = yield* PubSub.unbounded<ProviderRuntimeEvent>();
  const serviceScope = yield* Scope.Scope;
  const openTurns = makeOpenTurns();
  const starts = yield* makeSessionStarts();
  // Restricted assistants' chats run in the sandbox (or not at all); see
  // HarnessSandboxPolicy. Absent (tests): every chat runs as always.
  const sandboxPolicy = Option.getOrUndefined(yield* Effect.serviceOption(HarnessSandboxPolicy));
  // The sandbox each live session was started with: a session whose
  // decision changed since (the person narrowed or widened the assistant's
  // projects) is restarted before its next turn.
  const sandboxSignatures = new Map<ThreadId, string>();
  // Chats whose project is on the person's own computer (computers
  // lifecycle): the harness runs here, its tools there. Absent (tests): local.
  const computerPolicy = Option.getOrUndefined(
    yield* Effect.serviceOption(ComputerWorkspacePolicy),
  );
  const computerSignatures = new Map<ThreadId, string>();
  // Chats started here at a cloud chat's request: held to the rules of this
  // computer by the adapter, or not run at all. Absent (tests): none is held.
  const guardPolicy = Option.getOrUndefined(yield* Effect.serviceOption(CommandGuardPolicy));

  // Единая точка, через которую проходит всё, что отдают харнессы: вывод
  // инструментов, текст ассистента, ошибки. Маскируем секреты здесь — до
  // канонического лога, истории треда и UI (агент мог прочитать settings.json
  // или env и вывести ключ в шаге).
  const publishRuntimeEvent = (event: ProviderRuntimeEvent): Effect.Effect<void> =>
    Effect.sync(() => {
      recordRuntimeEvent(event);
      return redactSecretsDeep(event);
    }).pipe(
      Effect.tap((canonicalEvent) =>
        canonicalEventLogger
          ? canonicalEventLogger.write(canonicalEvent, canonicalEvent.threadId)
          : Effect.void,
      ),
      Effect.flatMap((canonicalEvent) => PubSub.publish(runtimeEventPubSub, canonicalEvent)),
      Effect.asVoid,
    );

  const requireBindingInstanceId = (
    operation: string,
    payload: {
      readonly providerInstanceId?: ProviderInstanceId | undefined;
      readonly provider?: ProviderDriverKind | undefined;
    },
  ): Effect.Effect<ProviderInstanceId, ProviderValidationError> =>
    payload.providerInstanceId !== undefined
      ? Effect.succeed(payload.providerInstanceId)
      : Effect.fail(
          toValidationError(
            operation,
            payload.provider
              ? `Provider instance id is required for provider '${payload.provider}'.`
              : "Provider instance id is required.",
          ),
        );

  /**
   * The sandbox decision for a session about to start: the plan to hand the
   * adapter (`undefined` = run as always), or the turn's error when a
   * restricted assistant's chat can't be held to its projects.
   */
  const resolveHarnessSandbox = (input: {
    readonly threadId: ThreadId;
    readonly cwd: string | undefined;
    readonly adapter: ProviderAdapterShape<ProviderAdapterError>;
  }): Effect.Effect<HarnessSandboxDecision, ProviderAdapterRequestError> =>
    Effect.gen(function* () {
      if (sandboxPolicy === undefined) return { _tag: "none" } as const;
      const decision = yield* sandboxPolicy.decide({ threadId: input.threadId, cwd: input.cwd });
      if (decision._tag === "refuse") {
        return yield* new ProviderAdapterRequestError({
          provider: input.adapter.provider,
          method: "assistant-sandbox",
          detail: decision.message,
        });
      }
      if (decision._tag === "sandbox" && input.adapter.capabilities.harnessSandbox !== true) {
        return yield* new ProviderAdapterRequestError({
          provider: input.adapter.provider,
          method: "assistant-sandbox",
          detail: harnessNotSandboxableMessage(input.adapter.provider),
        });
      }
      if (decision._tag === "sandbox") {
        yield* Effect.logInfo("provider.session.sandboxed", {
          threadId: input.threadId,
          provider: input.adapter.provider,
          assistant: decision.plan.assistantProjectId,
          writableDirs: decision.plan.writableDirs,
        });
      }
      return decision;
    });

  /**
   * Where the chat's project lives: the plan for the adapter, or the turn's
   * error when the chat can't run (the computer is a tool, removed; the
   * harness can't work there; an assistant held to its projects).
   */
  const resolveComputerWorkspace = (input: {
    readonly threadId: ThreadId;
    readonly adapter: ProviderAdapterShape<ProviderAdapterError>;
    readonly sandbox: HarnessSandboxDecision;
  }): Effect.Effect<ComputerWorkspaceDecision, ProviderAdapterRequestError> =>
    Effect.gen(function* () {
      if (computerPolicy === undefined) return { _tag: "local" } as const;
      const decision = yield* computerPolicy.decide({ threadId: input.threadId });
      if (decision._tag === "local") return decision;
      const refuse = (detail: string) =>
        new ProviderAdapterRequestError({
          provider: input.adapter.provider,
          method: "computer-workspace",
          detail,
        });
      if (decision._tag === "refuse") return yield* refuse(decision.message);
      if (input.sandbox._tag === "sandbox") {
        return yield* refuse(
          `This assistant is held to selected projects, and ${decision.plan.computerName} is outside them.`,
        );
      }
      if (input.adapter.capabilities.computerWorkspace !== true) {
        return yield* refuse(
          harnessCantUseComputerMessage(input.adapter.provider, decision.plan.computerName),
        );
      }
      yield* Effect.logInfo("provider.session.computer-workspace", {
        threadId: input.threadId,
        provider: input.adapter.provider,
        computerId: decision.plan.computerId,
      });
      return decision;
    });

  /** The rules a chat is held to here, or the turn's error when its harness can't hold it. */
  const resolveCommandGuard = (input: {
    readonly threadId: ThreadId;
    readonly adapter: ProviderAdapterShape<ProviderAdapterError>;
  }): Effect.Effect<{ readonly commandGuard?: CommandGuardPlan }, ProviderAdapterRequestError> =>
    Effect.gen(function* () {
      if (guardPolicy === undefined) return {};
      const plan = yield* guardPolicy.decide({ threadId: input.threadId });
      if (plan === null) return {};
      if (input.adapter.capabilities.commandGuard !== true) {
        return yield* new ProviderAdapterRequestError({
          provider: input.adapter.provider,
          method: "command-guard",
          detail: harnessNotGuardableMessage(input.adapter.provider),
        });
      }
      yield* Effect.logInfo("provider.session.command-guard", {
        threadId: input.threadId,
        provider: input.adapter.provider,
      });
      return { commandGuard: plan };
    });

  const computerStartFields = (decision: ComputerWorkspaceDecision) =>
    decision._tag === "computer" ? { computerWorkspace: decision.plan } : {};

  /**
   * The mode the request asked for, narrowed to the ceiling of the assistant
   * the chat belongs to ("Cautious" = auto-accept-edits). The person's own
   * chats and "Autonomous" assistants: unchanged. Logged when it bites,
   * so a chat that says "Full access" in the app but asks is explained.
   */
  const capRuntimeMode = (threadId: ThreadId, requested: RuntimeMode) =>
    Effect.gen(function* () {
      if (sandboxPolicy === undefined) return requested;
      const ceiling = yield* sandboxPolicy.runtimeCeiling({ threadId });
      if (ceiling === null || RUNTIME_RANK[requested] <= RUNTIME_RANK[ceiling]) return requested;
      yield* Effect.logInfo("provider.runtime_mode.capped", {
        threadId,
        requested,
        applied: ceiling,
      });
      return ceiling;
    });

  const upsertSessionBinding = (
    session: ProviderSession,
    threadId: ThreadId,
    extra?: {
      readonly modelSelection?: unknown;
      readonly lastRuntimeEvent?: string;
      readonly lastRuntimeEventAt?: string;
    },
  ) =>
    Effect.gen(function* () {
      const providerInstanceId = yield* requireBindingInstanceId(
        "ProviderService.upsertSessionBinding",
        session,
      );
      yield* directory.upsert({
        threadId,
        provider: session.provider,
        providerInstanceId,
        runtimeMode: session.runtimeMode,
        status: toRuntimeStatus(session),
        ...(session.resumeCursor !== undefined ? { resumeCursor: session.resumeCursor } : {}),
        runtimePayload: toRuntimePayloadFromSession(session, extra),
      });
    });

  const processRuntimeEvent = (
    source: {
      readonly instanceId: ProviderInstanceId;
      readonly provider: ProviderDriverKind;
    },
    event: ProviderRuntimeEvent,
  ): Effect.Effect<void> =>
    Effect.suspend(() =>
      Effect.forEach(
        openTurns.pass(correlateRuntimeEventWithInstance(source, event)),
        (canonicalEvent) =>
          increment(providerRuntimeEventsTotal, {
            provider: canonicalEvent.provider,
            eventType: canonicalEvent.type,
          }).pipe(Effect.andThen(publishRuntimeEvent(canonicalEvent))),
        { discard: true },
      ),
    ).pipe(
      // One bad event must not end the subscription: every chat of this agent
      // would go silent until a restart.
      Effect.catchCause((cause) =>
        Effect.logError("provider runtime event dropped").pipe(
          Effect.annotateLogs({
            instanceId: source.instanceId,
            eventType: event.type,
            threadId: event.threadId,
            cause: Cause.pretty(cause),
          }),
        ),
      ),
    );

  // `subscribedAdapters` is our source-of-truth for "which instance adapters
  // are currently wired into the runtime event bus". It both tracks the set
  // of live subscriptions (so `reconcileInstanceSubscriptions` can diff and
  // fork only the *new* or *rebuilt* ones) and serves as the dynamic adapter
  // list consumed by `stopStaleSessionsForThread`, `listSessions`, and
  // `runStopAll` — replacing the pre-Slice-D startup snapshot so hot-added
  // instances become visible to those call sites as soon as settings edits
  // land.
  const subscribedAdapters = yield* Ref.make(
    new Map<ProviderInstanceId, ProviderAdapterShape<ProviderAdapterError>>(),
  );

  const getAdapterEntries = Ref.get(subscribedAdapters).pipe(
    Effect.map((map) => Array.from(map.entries())),
  );

  // Rebuild the map of id → adapter from the registry and fork a new event
  // subscription for every instance that is either brand new or whose adapter
  // identity changed (indicating the underlying `ProviderInstance` was torn
  // down and rebuilt by `ProviderInstanceRegistry.reconcile`). Orphaned
  // fibers for removed/replaced instances exit on their own because their
  // adapter's `streamEvents` source terminates when the old scope closes.
  const reconcileInstanceSubscriptions = Effect.gen(function* () {
    const previous = yield* Ref.get(subscribedAdapters);
    const currentIds = yield* registry.listInstances();
    const next = new Map<ProviderInstanceId, ProviderAdapterShape<ProviderAdapterError>>();
    for (const id of currentIds) {
      const adapterOption = yield* registry
        .getByInstance(id)
        .pipe(Effect.tapError(Effect.logWarning), Effect.option);
      if (Option.isNone(adapterOption)) continue;
      const adapter = adapterOption.value;
      next.set(id, adapter);
      if (previous.get(id) !== adapter) {
        yield* Stream.runForEach(adapter.streamEvents, (event) =>
          processRuntimeEvent(
            {
              instanceId: id,
              provider: adapter.provider,
            },
            event,
          ),
        ).pipe(Effect.forkScoped);
      }
    }
    yield* Ref.set(subscribedAdapters, next);
  });

  const instanceChanges = yield* registry.subscribeChanges;
  yield* reconcileInstanceSubscriptions;
  yield* Stream.runForEach(
    Stream.fromSubscription(instanceChanges),
    () => reconcileInstanceSubscriptions,
  ).pipe(Effect.forkScoped);

  const recoverSessionForThread = Effect.fn("recoverSessionForThread")(function* (input: {
    readonly binding: ProviderRuntimeBinding;
    readonly operation: string;
  }) {
    const bindingInstanceId = yield* requireBindingInstanceId(input.operation, input.binding);
    yield* Effect.annotateCurrentSpan({
      "provider.operation": "recover-session",
      "provider.kind": input.binding.provider,
      "provider.instance_id": bindingInstanceId,
      "provider.thread_id": input.binding.threadId,
    });
    return yield* Effect.gen(function* () {
      const adapter = yield* registry.getByInstance(bindingInstanceId);
      const hasResumeCursor =
        input.binding.resumeCursor !== null && input.binding.resumeCursor !== undefined;
      const hasActiveSession = yield* adapter.hasSession(input.binding.threadId);
      if (hasActiveSession) {
        const activeSessions = yield* adapter.listSessions();
        const existing = activeSessions.find(
          (session) => session.threadId === input.binding.threadId,
        );
        if (existing) {
          yield* upsertSessionBinding(
            { ...existing, providerInstanceId: bindingInstanceId },
            input.binding.threadId,
          );
          yield* analytics.record("provider.session.recovered", {
            provider: existing.provider,
            strategy: "adopt-existing",
            hasResumeCursor: existing.resumeCursor !== undefined,
          });
          return { adapter, session: existing } as const;
        }
      }

      if (!hasResumeCursor) {
        return yield* toValidationError(
          input.operation,
          `Cannot recover thread '${input.binding.threadId}' because no provider resume state is persisted.`,
        );
      }

      const persistedCwd = readPersistedCwd(input.binding.runtimePayload);
      const persistedModelSelection = readPersistedModelSelection(input.binding.runtimePayload);

      const sandbox = yield* resolveHarnessSandbox({
        threadId: input.binding.threadId,
        cwd: persistedCwd,
        adapter,
      });
      const computer = yield* resolveComputerWorkspace({
        threadId: input.binding.threadId,
        adapter,
        sandbox,
      });
      const guard = yield* resolveCommandGuard({ threadId: input.binding.threadId, adapter });
      yield* enforceLiveProcessCap({
        threadId: input.binding.threadId,
        instanceId: bindingInstanceId,
        adapter,
      });
      const resume = adapter.startSession({
        threadId: input.binding.threadId,
        provider: input.binding.provider,
        providerInstanceId: bindingInstanceId,
        ...(persistedCwd ? { cwd: persistedCwd } : {}),
        ...(persistedModelSelection ? { modelSelection: persistedModelSelection } : {}),
        ...(hasResumeCursor ? { resumeCursor: input.binding.resumeCursor } : {}),
        runtimeMode: yield* capRuntimeMode(
          input.binding.threadId,
          input.binding.runtimeMode ?? "full-access",
        ),
        ...sandboxStartFields(sandbox),
        ...computerStartFields(computer),
        ...guard,
      });
      const resumed = yield* starts.bounded(adapter.provider, resume);
      sandboxSignatures.set(input.binding.threadId, harnessSandboxSignature(sandbox));
      computerSignatures.set(input.binding.threadId, computerWorkspaceSignature(computer));
      if (resumed.provider !== adapter.provider) {
        return yield* toValidationError(
          input.operation,
          `Adapter/provider mismatch while recovering thread '${input.binding.threadId}'. Expected '${adapter.provider}', received '${resumed.provider}'.`,
        );
      }

      yield* upsertSessionBinding(
        { ...resumed, providerInstanceId: bindingInstanceId },
        input.binding.threadId,
      );
      yield* analytics.record("provider.session.recovered", {
        provider: resumed.provider,
        strategy: "resume-thread",
        hasResumeCursor: resumed.resumeCursor !== undefined,
      });
      return { adapter, session: resumed } as const;
    }).pipe(
      (recovery) => starts.alone(input.binding.threadId, recovery),
      withMetrics({
        counter: providerSessionsTotal,
        attributes: providerMetricAttributes(input.binding.provider, {
          operation: "recover",
        }),
      }),
    );
  });

  const resolveRoutableSession = Effect.fn("resolveRoutableSession")(function* (input: {
    readonly threadId: ThreadId;
    readonly operation: string;
    readonly allowRecovery: boolean;
  }) {
    const bindingOption = yield* directory.getBinding(input.threadId);
    const binding = Option.getOrUndefined(bindingOption);
    if (!binding) {
      return yield* toValidationError(
        input.operation,
        `Cannot route thread '${input.threadId}' because no persisted provider binding exists.`,
      );
    }
    const instanceId = yield* requireBindingInstanceId(input.operation, binding);
    const adapter = yield* registry.getByInstance(instanceId);

    const hasRequestedSession = yield* adapter.hasSession(input.threadId);
    if (hasRequestedSession) {
      return {
        adapter,
        instanceId,
        threadId: input.threadId,
        isActive: true,
      } as const;
    }

    if (!input.allowRecovery) {
      return {
        adapter,
        instanceId,
        threadId: input.threadId,
        isActive: false,
      } as const;
    }

    const recovered = yield* recoverSessionForThread({
      binding,
      operation: input.operation,
    });
    return {
      adapter: recovered.adapter,
      instanceId,
      threadId: input.threadId,
      isActive: true,
    } as const;
  });

  const stopStaleSessionsForThread = Effect.fn("stopStaleSessionsForThread")(function* (input: {
    readonly threadId: ThreadId;
    readonly currentInstanceId: ProviderInstanceId;
  }) {
    const currentAdapters = yield* getAdapterEntries;
    yield* Effect.forEach(
      currentAdapters,
      ([instanceId, adapter]) =>
        instanceId === input.currentInstanceId
          ? Effect.void
          : Effect.gen(function* () {
              const hasSession = yield* adapter.hasSession(input.threadId);
              if (!hasSession) {
                return;
              }

              yield* adapter.stopSession(input.threadId).pipe(
                Effect.tap(() =>
                  analytics.record("provider.session.stopped", {
                    provider: adapter.provider,
                  }),
                ),
                Effect.catchCause((cause) =>
                  Effect.logWarning("provider.session.stop-stale-failed", {
                    threadId: input.threadId,
                    provider: adapter.provider,
                    cause,
                  }),
                ),
              );
            }),
      { discard: true },
    );
  });

  // Frees room for a new harness process when the machine's cap is reached:
  // stops the least recently used idle per-thread sessions (never one with a
  // turn in flight). The binding keeps its resume cursor, so the evicted
  // thread continues its conversation on the next message.
  const enforceLiveProcessCap = Effect.fn("enforceLiveProcessCap")(function* (incoming: {
    readonly threadId: ThreadId;
    readonly instanceId: ProviderInstanceId;
    readonly adapter: ProviderAdapterShape<ProviderAdapterError>;
  }) {
    const maxLive = options?.maxLiveProcesses;
    if (maxLive === undefined || maxLive === null) return;
    const bindings = yield* directory
      .listBindings()
      .pipe(Effect.orElseSucceed(() => [] as ReadonlyArray<ProviderRuntimeBindingWithMetadata>));
    const lastSeenByThread = new Map(
      bindings.map((binding) => [binding.threadId, Date.parse(binding.lastSeenAt)] as const),
    );
    const live: LiveHarnessSession[] = [];
    for (const [instanceId, adapter] of yield* getAdapterEntries) {
      const sessions = yield* adapter.listSessions();
      for (const session of sessions) {
        const lastSeenStored = lastSeenByThread.get(session.threadId);
        const activity = getSessionActivity(session.threadId);
        const lastSeen =
          lastSeenStored !== undefined && !Number.isNaN(lastSeenStored)
            ? lastActivityMs(lastSeenStored, activity)
            : activity.lastEventMs;
        const updated = Date.parse(session.updatedAt);
        live.push({
          threadId: session.threadId,
          instanceId,
          sharesProcess: adapter.capabilities.sharesProcessAcrossSessions === true,
          busy:
            session.status === "running" ||
            session.status === "connecting" ||
            session.activeTurnId !== undefined ||
            activity.backgroundTaskCount > 0,
          lastActivityMs:
            lastSeen !== undefined && !Number.isNaN(lastSeen)
              ? lastSeen
              : Number.isNaN(updated)
                ? 0
                : updated,
        });
      }
    }
    const victims = selectSessionsToEvict({
      live,
      incoming: {
        threadId: incoming.threadId,
        instanceId: incoming.instanceId,
        sharesProcess: incoming.adapter.capabilities.sharesProcessAcrossSessions === true,
      },
      maxLive,
    });
    for (const victim of victims) {
      yield* stopSession({ threadId: ThreadId.make(victim) }).pipe(
        Effect.tap(() =>
          Effect.logInfo("provider.session.evicted", {
            threadId: victim,
            forThreadId: incoming.threadId,
            maxLiveProcesses: maxLive,
            reason: "live_process_cap",
          }),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("provider.session.evict-failed", {
            threadId: victim,
            cause: Cause.pretty(cause),
          }),
        ),
      );
    }
  });

  const startSession: ProviderServiceShape["startSession"] = Effect.fn("startSession")(
    function* (threadId, rawInput) {
      const parsed = yield* decodeInputOrValidationError({
        operation: "ProviderService.startSession",
        schema: ProviderSessionStartInput,
        payload: rawInput,
      });

      const resolvedInstanceId = yield* requireBindingInstanceId(
        "ProviderService.startSession",
        parsed,
      );
      let metricProvider = parsed.provider ?? String(resolvedInstanceId);
      yield* Effect.annotateCurrentSpan({
        "provider.operation": "start-session",
        "provider.instance_id": resolvedInstanceId,
        "provider.thread_id": threadId,
        "provider.runtime_mode": parsed.runtimeMode,
      });
      const hadSession = yield* registry.getByInstance(resolvedInstanceId).pipe(
        Effect.flatMap((adapter) => adapter.hasSession(threadId)),
        // What is wrong with the instance is told below.
        Effect.orElseSucceed(() => true),
      );
      return yield* Effect.gen(function* () {
        const instanceInfo = yield* registry.getInstanceInfo(resolvedInstanceId);
        const resolvedProvider = instanceInfo.driverKind;
        metricProvider = resolvedProvider;
        if (parsed.provider !== undefined && parsed.provider !== resolvedProvider) {
          return yield* toValidationError(
            "ProviderService.startSession",
            `Provider instance '${resolvedInstanceId}' belongs to driver '${resolvedProvider}', not '${parsed.provider}'.`,
          );
        }
        const input = {
          ...parsed,
          threadId,
          provider: resolvedProvider,
        };
        if (!instanceInfo.enabled) {
          return yield* toValidationError(
            "ProviderService.startSession",
            `Provider instance '${resolvedInstanceId}' is disabled in Uno Work settings.`,
          );
        }
        const persistedBinding = Option.getOrUndefined(yield* directory.getBinding(threadId));
        const effectiveResumeCursor =
          input.resumeCursor ??
          (persistedBinding?.providerInstanceId === resolvedInstanceId
            ? persistedBinding.resumeCursor
            : undefined);
        const effectiveCwd =
          input.cwd ??
          (persistedBinding?.providerInstanceId === resolvedInstanceId
            ? readPersistedCwd(persistedBinding.runtimePayload)
            : undefined);
        yield* Effect.annotateCurrentSpan({
          "provider.kind": resolvedProvider,
          "provider.resume_cursor.source":
            input.resumeCursor !== undefined
              ? "request"
              : effectiveResumeCursor !== undefined &&
                  persistedBinding?.providerInstanceId === resolvedInstanceId
                ? "persisted"
                : "none",
          "provider.resume_cursor.present": effectiveResumeCursor !== undefined,
          "provider.cwd.source":
            input.cwd !== undefined
              ? "request"
              : effectiveCwd !== undefined &&
                  persistedBinding?.providerInstanceId === resolvedInstanceId
                ? "persisted"
                : "none",
          "provider.cwd.effective": effectiveCwd ?? "",
        });
        const adapter = yield* registry.getByInstance(resolvedInstanceId);
        const runtimeMode = yield* capRuntimeMode(threadId, input.runtimeMode);
        if (!hadSession) {
          // Asked for an agent where there was none; a message opened it again
          // meanwhile. Another start would end it, with that message.
          const opened = (yield* adapter.listSessions()).find(
            (session) =>
              session.threadId === threadId &&
              session.runtimeMode === runtimeMode &&
              (effectiveCwd === undefined || session.cwd === effectiveCwd),
          );
          if (opened !== undefined) {
            const status = openTurns.of(threadId).length > 0 ? "running" : "ready";
            return { ...opened, providerInstanceId: resolvedInstanceId, status } as const;
          }
        }
        const sandbox = yield* resolveHarnessSandbox({ threadId, cwd: effectiveCwd, adapter });
        const computer = yield* resolveComputerWorkspace({ threadId, adapter, sandbox });
        const guard = yield* resolveCommandGuard({ threadId, adapter });
        yield* enforceLiveProcessCap({ threadId, instanceId: resolvedInstanceId, adapter });
        const starting = adapter.startSession({
          ...input,
          runtimeMode,
          providerInstanceId: resolvedInstanceId,
          ...(effectiveCwd !== undefined ? { cwd: effectiveCwd } : {}),
          ...(effectiveResumeCursor !== undefined ? { resumeCursor: effectiveResumeCursor } : {}),
          ...sandboxStartFields(sandbox),
          ...computerStartFields(computer),
          ...guard,
        });
        const session = yield* starts.bounded(adapter.provider, starting);
        sandboxSignatures.set(threadId, harnessSandboxSignature(sandbox));
        computerSignatures.set(threadId, computerWorkspaceSignature(computer));

        if (session.provider !== adapter.provider) {
          return yield* toValidationError(
            "ProviderService.startSession",
            `Adapter/provider mismatch: requested '${adapter.provider}', received '${session.provider}'.`,
          );
        }
        const sessionWithInstance = {
          ...session,
          providerInstanceId: resolvedInstanceId,
        };

        yield* stopStaleSessionsForThread({
          threadId,
          currentInstanceId: resolvedInstanceId,
        });
        yield* upsertSessionBinding(sessionWithInstance, threadId, {
          modelSelection: input.modelSelection,
        });
        yield* analytics.record("provider.session.started", {
          provider: sessionWithInstance.provider,
          runtimeMode: input.runtimeMode,
          hasResumeCursor: sessionWithInstance.resumeCursor !== undefined,
          hasCwd: typeof effectiveCwd === "string" && effectiveCwd.trim().length > 0,
          hasModel:
            typeof input.modelSelection?.model === "string" &&
            input.modelSelection.model.trim().length > 0,
        });

        return sessionWithInstance;
      }).pipe(
        (start) => starts.alone(threadId, start),
        withMetrics({
          counter: providerSessionsTotal,
          attributes: () =>
            providerMetricAttributes(metricProvider, {
              operation: "start",
            }),
        }),
      );
    },
  );

  /**
   * Before a turn on a live session: if the chat's sandbox decision changed
   * since the session started (its assistant's projects were narrowed or
   * widened), stop it — the turn then resumes it under the new decision. A
   * chat that may no longer run at all is stopped and the turn refused.
   */
  const reconcileHarnessSandbox = Effect.fn("reconcileHarnessSandbox")(function* (
    threadId: ThreadId,
  ) {
    if (sandboxPolicy === undefined) return;
    const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
    if (binding?.providerInstanceId === undefined) return;
    const adapter = yield* registry.getByInstance(binding.providerInstanceId);
    if (!(yield* adapter.hasSession(threadId))) return;
    const live = (yield* adapter.listSessions()).find((session) => session.threadId === threadId);
    const cwd = live?.cwd ?? readPersistedCwd(binding.runtimePayload);
    const decision = yield* sandboxPolicy.decide({ threadId, cwd });
    const started = sandboxSignatures.get(threadId) ?? "none";
    if (harnessSandboxSignature(decision) === started) return;
    yield* Effect.logInfo("provider.session.sandbox-changed", {
      threadId,
      provider: adapter.provider,
      from: started === "none" ? "none" : "sandbox",
      to: decision._tag,
    });
    yield* adapter.stopSession(threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider.session.sandbox-restart-stop-failed", {
          threadId,
          cause: Cause.pretty(cause),
        }),
      ),
    );
    sandboxSignatures.delete(threadId);
    if (decision._tag === "refuse") {
      return yield* new ProviderAdapterRequestError({
        provider: adapter.provider,
        method: "assistant-sandbox",
        detail: decision.message,
      });
    }
  });

  /**
   * Before a turn: a chat that may no longer run where its project is (the
   * computer became a tool, was removed) is refused; one whose place changed
   * since its session started is restarted (the turn resumes it there).
   */
  const reconcileComputerWorkspace = Effect.fn("reconcileComputerWorkspace")(function* (
    threadId: ThreadId,
  ) {
    if (computerPolicy === undefined) return;
    const decision = yield* computerPolicy.decide({ threadId });
    const binding = Option.getOrUndefined(yield* directory.getBinding(threadId));
    if (decision._tag === "refuse") {
      return yield* new ProviderAdapterRequestError({
        provider: binding?.provider ?? "unknown",
        method: "computer-workspace",
        detail: decision.message,
      });
    }
    if (binding?.providerInstanceId === undefined) return;
    const adapter = yield* registry.getByInstance(binding.providerInstanceId);
    if (!(yield* adapter.hasSession(threadId))) return;
    const started = computerSignatures.get(threadId) ?? "local";
    if (computerWorkspaceSignature(decision) === started) return;
    yield* Effect.logInfo("provider.session.computer-workspace-changed", {
      threadId,
      provider: adapter.provider,
      from: started,
      to: decision._tag,
    });
    yield* adapter.stopSession(threadId).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("provider.session.computer-restart-stop-failed", {
          threadId,
          cause: Cause.pretty(cause),
        }),
      ),
    );
  });

  const turnStops = makeTurnStops({
    openTurns,
    ...(options?.stopGraceMs !== undefined ? { graceMs: options.stopGraceMs } : {}),
    interrupt: (threadId, turnId) =>
      resolveRoutableSession({
        threadId,
        operation: "ProviderService.interruptTurn",
        allowRecovery: false,
      }).pipe(
        Effect.flatMap((routed) =>
          routed.isActive ? routed.adapter.interruptTurn(threadId, turnId) : Effect.void,
        ),
        Effect.timeoutOption("5 seconds"),
        Effect.ignoreCause({ log: true }),
      ),
    end: (threadId) =>
      Effect.suspend(() => stopSession({ threadId })).pipe(
        Effect.timeoutOption("30 seconds"),
        Effect.ignoreCause({ log: true }),
      ),
  });

  /** Resolves once the chat's agent had no turn open for {@link TAKE_LIMIT_MS}. */
  const neverTaken = (threadId: ThreadId) => {
    const limitMs = options?.takeLimitMs ?? TAKE_LIMIT_MS;
    const pollMs = limitMs / 20;
    return Effect.gen(function* () {
      // Counted in looks, not by the clock: a computer that slept didn't wait.
      for (let left = limitMs; left > 0; left -= pollMs) {
        yield* Effect.sleep(pollMs);
        if (openTurns.of(threadId).length > 0) left = limitMs;
      }
    });
  };

  /**
   * The hand-over itself, with an end: an agent that lives but no longer
   * listens never answers it, and the chat waited for ever. Such an agent is
   * ended; its conversation is saved, and the next message starts it again.
   */
  const taken = <A, E>(threadId: ThreadId, provider: string, handOver: Effect.Effect<A, E>) =>
    Effect.gen(function* () {
      const sending = yield* handOver.pipe(Effect.forkChild);
      const answer = yield* Fiber.await(sending).pipe(
        Effect.raceFirst(Effect.as(neverTaken(threadId), null)),
      );
      if (answer !== null) return yield* answer;
      yield* Effect.logWarning("the agent did not take a message; ending it").pipe(
        Effect.annotateLogs({ threadId, provider }),
      );
      yield* Effect.suspend(() => stopSession({ threadId })).pipe(
        Effect.timeoutOption("30 seconds"),
        Effect.ignoreCause({ log: true }),
      );
      yield* Fiber.interrupt(sending).pipe(Effect.timeoutOption("5 seconds"));
      return yield* new ProviderAdapterRequestError({
        provider,
        method: "sendTurn",
        detail: "The agent stopped responding and didn't take your message. Send it again.",
      });
    });

  const sendTurn: ProviderServiceShape["sendTurn"] = Effect.fn("sendTurn")(function* (rawInput) {
    const parsed = yield* decodeInputOrValidationError({
      operation: "ProviderService.sendTurn",
      schema: ProviderSendTurnInput,
      payload: rawInput,
    });

    const input = {
      ...parsed,
      attachments: parsed.attachments ?? [],
    };
    if (!input.input && input.attachments.length === 0) {
      return yield* toValidationError(
        "ProviderService.sendTurn",
        "Either input text or at least one attachment is required",
      );
    }
    yield* Effect.annotateCurrentSpan({
      "provider.operation": "send-turn",
      "provider.thread_id": input.threadId,
      "provider.interaction_mode": input.interactionMode,
      "provider.attachment_count": input.attachments.length,
    });
    let metricProvider = "unknown";
    let metricModel = input.modelSelection?.model;
    const handOver = (stopped: () => boolean) =>
      Effect.gen(function* () {
        const routed = yield* resolveRoutableSession({
          threadId: input.threadId,
          operation: "ProviderService.sendTurn",
          allowRecovery: true,
        });
        metricProvider = routed.adapter.provider;
        metricModel = input.modelSelection?.model;
        yield* Effect.annotateCurrentSpan({
          "provider.kind": routed.adapter.provider,
          ...(input.modelSelection?.model ? { "provider.model": input.modelSelection.model } : {}),
        });
        if (stopped()) {
          return yield* new ProviderAdapterRequestError({
            provider: routed.adapter.provider,
            method: "sendTurn",
            detail: "Stopped before the agent got the message.",
          });
        }
        const turn = yield* taken(
          input.threadId,
          routed.adapter.provider,
          routed.adapter.sendTurn(input),
        );
        return { routed, turn, turnId: turn.turnId };
      });
    return yield* Effect.gen(function* () {
      yield* reconcileHarnessSandbox(input.threadId);
      yield* reconcileComputerWorkspace(input.threadId);
      const { routed, turn } = yield* turnStops.send(input.threadId, (stopped) =>
        handOver(stopped).pipe(
          Effect.catchIf(
            (error) => sessionGoneUnsent(error) && !stopped(),
            // The session ended while the message was on its way (idle for long,
            // a Stop of a hung agent): open it again and hand over once more.
            () =>
              handOver(stopped).pipe(
                Effect.mapError((error) =>
                  sessionGoneUnsent(error)
                    ? new ProviderAdapterRequestError({
                        provider: metricProvider,
                        method: "sendTurn",
                        detail:
                          "The agent closed before it took your message, twice. Send the message again.",
                      })
                    : error,
                ),
              ),
          ),
        ),
      );
      // The agent has the message: a disk that is full right now is no failure of it.
      yield* whenWritable(
        "the agent's session",
        directory.upsert({
          threadId: input.threadId,
          provider: routed.adapter.provider,
          providerInstanceId: routed.instanceId,
          status: "running",
          ...(turn.resumeCursor !== undefined ? { resumeCursor: turn.resumeCursor } : {}),
          runtimePayload: {
            ...(input.modelSelection !== undefined ? { modelSelection: input.modelSelection } : {}),
            activeTurnId: turn.turnId,
            lastRuntimeEvent: "provider.sendTurn",
            lastRuntimeEventAt: new Date().toISOString(),
          },
        }),
      );
      yield* analytics.record("provider.turn.sent", {
        provider: routed.adapter.provider,
        model: input.modelSelection?.model,
        interactionMode: input.interactionMode,
        attachmentCount: input.attachments.length,
        hasInput: typeof input.input === "string" && input.input.trim().length > 0,
      });
      return turn;
    }).pipe(
      withMetrics({
        counter: providerTurnsTotal,
        timer: providerTurnDuration,
        attributes: () =>
          providerTurnMetricAttributes({
            provider: metricProvider,
            model: metricModel,
            extra: {
              operation: "send",
            },
          }),
      }),
    );
  });

  const interruptTurn: ProviderServiceShape["interruptTurn"] = Effect.fn("interruptTurn")(
    function* (rawInput) {
      const input = yield* decodeInputOrValidationError({
        operation: "ProviderService.interruptTurn",
        schema: ProviderInterruptTurnInput,
        payload: rawInput,
      });
      let metricProvider = "unknown";
      const watch = yield* turnStops.stop(input.threadId).pipe(Effect.forkIn(serviceScope));
      return yield* Effect.gen(function* () {
        const routed = yield* resolveRoutableSession({
          threadId: input.threadId,
          operation: "ProviderService.interruptTurn",
          // No agent, nothing to stop: starting one for that takes a while.
          allowRecovery: false,
        });
        metricProvider = routed.adapter.provider;
        yield* Effect.annotateCurrentSpan({
          "provider.operation": "interrupt-turn",
          "provider.kind": routed.adapter.provider,
          "provider.thread_id": input.threadId,
          "provider.turn_id": input.turnId,
        });
        if (routed.isActive) {
          yield* routed.adapter.interruptTurn(routed.threadId, input.turnId).pipe(
            // A hung agent doesn't answer the interrupt either.
            Effect.raceFirst(
              Fiber.join(watch).pipe(
                Effect.flatMap((outcome) => (outcome === "ended" ? Effect.void : Effect.never)),
              ),
            ),
          );
        }
        yield* analytics.record("provider.turn.interrupted", {
          provider: routed.adapter.provider,
        });
      }).pipe(
        withMetrics({
          counter: providerTurnsTotal,
          outcomeAttributes: () =>
            providerMetricAttributes(metricProvider, {
              operation: "interrupt",
            }),
        }),
      );
    },
  );

  const respondToRequest: ProviderServiceShape["respondToRequest"] = Effect.fn("respondToRequest")(
    function* (rawInput) {
      const input = yield* decodeInputOrValidationError({
        operation: "ProviderService.respondToRequest",
        schema: ProviderRespondToRequestInput,
        payload: rawInput,
      });
      let metricProvider = "unknown";
      return yield* Effect.gen(function* () {
        const routed = yield* resolveRoutableSession({
          threadId: input.threadId,
          operation: "ProviderService.respondToRequest",
          allowRecovery: true,
        });
        metricProvider = routed.adapter.provider;
        yield* Effect.annotateCurrentSpan({
          "provider.operation": "respond-to-request",
          "provider.kind": routed.adapter.provider,
          "provider.thread_id": input.threadId,
          "provider.request_id": input.requestId,
        });
        yield* routed.adapter.respondToRequest(routed.threadId, input.requestId, input.decision);
        yield* analytics.record("provider.request.responded", {
          provider: routed.adapter.provider,
          decision: input.decision,
        });
      }).pipe(
        withMetrics({
          counter: providerTurnsTotal,
          outcomeAttributes: () =>
            providerMetricAttributes(metricProvider, {
              operation: "approval-response",
            }),
        }),
      );
    },
  );

  const respondToUserInput: ProviderServiceShape["respondToUserInput"] = Effect.fn(
    "respondToUserInput",
  )(function* (rawInput) {
    const input = yield* decodeInputOrValidationError({
      operation: "ProviderService.respondToUserInput",
      schema: ProviderRespondToUserInputInput,
      payload: rawInput,
    });
    let metricProvider = "unknown";
    return yield* Effect.gen(function* () {
      const routed = yield* resolveRoutableSession({
        threadId: input.threadId,
        operation: "ProviderService.respondToUserInput",
        allowRecovery: true,
      });
      metricProvider = routed.adapter.provider;
      yield* Effect.annotateCurrentSpan({
        "provider.operation": "respond-to-user-input",
        "provider.kind": routed.adapter.provider,
        "provider.thread_id": input.threadId,
        "provider.request_id": input.requestId,
      });
      yield* routed.adapter.respondToUserInput(routed.threadId, input.requestId, input.answers);
    }).pipe(
      withMetrics({
        counter: providerTurnsTotal,
        outcomeAttributes: () =>
          providerMetricAttributes(metricProvider, {
            operation: "user-input-response",
          }),
      }),
    );
  });

  const stopSession: ProviderServiceShape["stopSession"] = Effect.fn("stopSession")(
    function* (rawInput) {
      const input = yield* decodeInputOrValidationError({
        operation: "ProviderService.stopSession",
        schema: ProviderStopSessionInput,
        payload: rawInput,
      });
      if (input.callOffMessages === true) turnStops.callOff(input.threadId);
      let metricProvider = "unknown";
      return yield* Effect.gen(function* () {
        const routed = yield* resolveRoutableSession({
          threadId: input.threadId,
          operation: "ProviderService.stopSession",
          allowRecovery: false,
        });
        metricProvider = routed.adapter.provider;
        yield* Effect.annotateCurrentSpan({
          "provider.operation": "stop-session",
          "provider.kind": routed.adapter.provider,
          "provider.thread_id": input.threadId,
        });
        if (routed.isActive) {
          yield* routed.adapter.stopSession(routed.threadId);
        }
        sandboxSignatures.delete(input.threadId);
        forgetSessionActivity(input.threadId);
        yield* directory.upsert({
          threadId: input.threadId,
          provider: routed.adapter.provider,
          providerInstanceId: routed.instanceId,
          status: "stopped",
          ...(input.forgetResume === true ? { resumeCursor: null } : {}),
          runtimePayload: {
            activeTurnId: null,
          },
        });
        yield* analytics.record("provider.session.stopped", {
          provider: routed.adapter.provider,
        });
      }).pipe(
        withMetrics({
          counter: providerSessionsTotal,
          outcomeAttributes: () =>
            providerMetricAttributes(metricProvider, {
              operation: "stop",
            }),
        }),
      );
    },
  );

  const listSessions: ProviderServiceShape["listSessions"] = Effect.fn("listSessions")(
    function* () {
      const currentAdapters = yield* getAdapterEntries;
      const sessionsByProvider = yield* Effect.forEach(currentAdapters, ([instanceId, adapter]) =>
        adapter.listSessions().pipe(
          Effect.map((sessions) =>
            sessions.map((session) => ({
              ...session,
              providerInstanceId: instanceId,
            })),
          ),
        ),
      );
      const activeSessions = sessionsByProvider.flatMap((sessions) => sessions);
      // Only live adapter sessions appear in this response. Resolving every
      // historical binding here made each call scale with the full thread
      // history (≈2k bindings → 2k SELECTs per poll) instead of the active
      // session set. Upstream t3code 9a7b1e21e5.
      const persistedBindings = yield* Effect.forEach(
        [...new Set(activeSessions.map((session) => session.threadId))],
        (threadId) =>
          directory
            .getBinding(threadId)
            .pipe(Effect.orElseSucceed(() => Option.none<ProviderRuntimeBinding>())),
        { concurrency: "unbounded" },
      ).pipe(Effect.orElseSucceed(() => [] as Array<Option.Option<ProviderRuntimeBinding>>));
      const bindingsByThreadId = new Map<ThreadId, ProviderRuntimeBinding>();
      for (const bindingOption of persistedBindings) {
        const binding = Option.getOrUndefined(bindingOption);
        if (binding) {
          bindingsByThreadId.set(binding.threadId, binding);
        }
      }

      const sessions: ProviderSession[] = [];
      for (const session of activeSessions) {
        const binding = bindingsByThreadId.get(session.threadId);
        if (!binding) {
          sessions.push(session);
          continue;
        }

        const overrides: {
          resumeCursor?: ProviderSession["resumeCursor"];
          runtimeMode?: ProviderSession["runtimeMode"];
          providerInstanceId?: ProviderSession["providerInstanceId"];
        } = {};
        overrides.providerInstanceId = dieOnMissingBindingInstanceId(
          "ProviderService.listSessions",
          binding,
        );
        if (binding.provider !== session.provider) {
          return yield* Effect.die(
            new Error(
              `ProviderService.listSessions: thread '${session.threadId}' is active on provider '${session.provider}' but persisted binding names provider '${binding.provider}'.`,
            ),
          );
        }
        if (overrides.providerInstanceId !== session.providerInstanceId) {
          return yield* Effect.die(
            new Error(
              `ProviderService.listSessions: thread '${session.threadId}' is active on provider instance '${session.providerInstanceId}' but persisted binding names '${overrides.providerInstanceId}'.`,
            ),
          );
        }
        if (session.resumeCursor === undefined && binding.resumeCursor !== undefined) {
          overrides.resumeCursor = binding.resumeCursor;
        }
        if (binding.runtimeMode !== undefined) {
          overrides.runtimeMode = binding.runtimeMode;
        }
        sessions.push(Object.assign({}, session, overrides));
      }
      return sessions;
    },
  );

  const getCapabilities: ProviderServiceShape["getCapabilities"] = (instanceId) =>
    registry.getByInstance(instanceId).pipe(Effect.map((adapter) => adapter.capabilities));

  const getInstanceInfo: ProviderServiceShape["getInstanceInfo"] = (instanceId) =>
    registry.getInstanceInfo(instanceId);

  const rollbackConversation: ProviderServiceShape["rollbackConversation"] = Effect.fn(
    "rollbackConversation",
  )(function* (rawInput) {
    const input = yield* decodeInputOrValidationError({
      operation: "ProviderService.rollbackConversation",
      schema: ProviderRollbackConversationInput,
      payload: rawInput,
    });
    if (input.numTurns === 0) {
      return;
    }
    let metricProvider = "unknown";
    return yield* Effect.gen(function* () {
      const routed = yield* resolveRoutableSession({
        threadId: input.threadId,
        operation: "ProviderService.rollbackConversation",
        allowRecovery: true,
      });
      metricProvider = routed.adapter.provider;
      yield* Effect.annotateCurrentSpan({
        "provider.operation": "rollback-conversation",
        "provider.kind": routed.adapter.provider,
        "provider.thread_id": input.threadId,
        "provider.rollback_turns": input.numTurns,
      });
      yield* routed.adapter.rollbackThread(routed.threadId, input.numTurns);
      yield* analytics.record("provider.conversation.rolled_back", {
        provider: routed.adapter.provider,
        turns: input.numTurns,
      });
    }).pipe(
      withMetrics({
        counter: providerTurnsTotal,
        outcomeAttributes: () =>
          providerMetricAttributes(metricProvider, {
            operation: "rollback",
          }),
      }),
    );
  });

  const runStopAll = Effect.fn("runStopAll")(function* () {
    const threadIds = yield* directory.listThreadIds();
    const currentAdapters = yield* getAdapterEntries;
    const activeSessions = yield* Effect.forEach(currentAdapters, ([instanceId, adapter]) =>
      adapter.listSessions().pipe(
        Effect.map((sessions) =>
          sessions.map((session) => ({
            ...session,
            providerInstanceId: instanceId,
          })),
        ),
      ),
    ).pipe(Effect.map((sessionsByAdapter) => sessionsByAdapter.flatMap((sessions) => sessions)));
    yield* Effect.forEach(activeSessions, (session) =>
      upsertSessionBinding(session, session.threadId, {
        lastRuntimeEvent: "provider.stopAll",
        lastRuntimeEventAt: new Date().toISOString(),
      }),
    ).pipe(Effect.asVoid);
    yield* Effect.forEach(currentAdapters, ([, adapter]) => adapter.stopAll()).pipe(Effect.asVoid);
    // Only the chats that had an agent: the rest say "stopped" already. Writing
    // all 2500 again took two seconds, as long as the desktop lets a stop take.
    const bindings = yield* directory.listBindings().pipe(
      Effect.map((all) => all.filter((binding) => !isWrittenAsStopped(binding))),
      Effect.orElseSucceed(() => []),
    );
    yield* Effect.forEach(bindings, (binding) => {
      const providerInstanceId = dieOnMissingBindingInstanceId("ProviderService.stopAll", binding);
      return directory.upsert({
        threadId: binding.threadId,
        provider: binding.provider,
        providerInstanceId,
        status: "stopped",
        runtimePayload: {
          activeTurnId: null,
          lastRuntimeEvent: "provider.stopAll",
          lastRuntimeEventAt: new Date().toISOString(),
        },
      });
    }).pipe(Effect.asVoid);
    yield* analytics.record("provider.sessions.stopped_all", {
      sessionCount: threadIds.length,
    });
    yield* analytics.flush;
  });

  yield* Effect.addFinalizer(() =>
    runStopAll().pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("failed to stop provider service", { cause: Cause.pretty(cause) }),
      ),
    ),
  );

  return {
    startSession,
    sendTurn,
    interruptTurn,
    respondToRequest,
    respondToUserInput,
    stopSession,
    listSessions,
    getCapabilities,
    getInstanceInfo,
    rollbackConversation,
    // Each access creates a fresh PubSub subscription so that multiple
    // consumers (ProviderRuntimeIngestion, CheckpointReactor, etc.) each
    // independently receive all runtime events.
    get streamEvents(): ProviderServiceShape["streamEvents"] {
      return Stream.fromPubSub(runtimeEventPubSub);
    },
  } satisfies ProviderServiceShape;
});

export const ProviderServiceLive = Layer.effect(ProviderService, makeProviderService());

export function makeProviderServiceLive(options?: ProviderServiceLiveOptions) {
  return Layer.effect(ProviderService, makeProviderService(options));
}
