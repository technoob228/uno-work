/**
 * AcpAgentAdapter — a standard ACP agent as a Uno Work provider: custom
 * harnesses (docs/custom-harness.md, CustomHarnessAdapter.ts) and the
 * built-in Gemini CLI (GeminiAdapter.ts). One agent process + one ACP
 * session per chat thread, on the shared {@link AcpSessionRuntime}. What is
 * agent-specific — how to launch it, which ACP mode a turn runs in, which
 * permission requests need no card, a check before the process starts —
 * comes in as an {@link AcpAgentProfile}.
 *
 * What it adds on top of the runtime, all agent-agnostic:
 *   - permission requests → our Approve / Deny cards, mapped onto the
 *     agent's options by standard `kind` (never by id); `full-access` and
 *     `auto-accept-edits` answer without asking;
 *   - model selection from what the agent advertises in `session/new`;
 *   - project-level `.mcp.json` of the session folder → `mcpServers`
 *     (stdio always; http/sse only if the agent supports them);
 *   - prompts serialized per thread (an agent may not accept a second
 *     `session/prompt` while one runs);
 *   - image attachments only when the agent declared `promptCapabilities.image`;
 *   - the agent's stderr kept as a tail and attached to failures.
 *
 * @module CustomHarnessAdapter
 */
import * as nodePath from "node:path";

import {
  ApprovalRequestId,
  EventId,
  type ProviderApprovalDecision,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderOptionSelection,
  type ProviderUserInputAnswers,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  type ThreadId,
  type TurnCompletedPayload,
  TurnId,
  type ProviderInteractionMode,
  type RuntimeMode,
  type UserInputQuestion,
} from "@t3tools/contracts";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Option,
  PubSub,
  Random,
  Scope,
  Semaphore,
  Stream,
  SynchronizedRef,
} from "effect";
import { ChildProcessSpawner } from "effect/unstable/process";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import {
  agentDeath,
  endReplacedTurn,
  endStartedTurn,
  RESTARTED_MID_TURN,
  sessionAfterDeath,
} from "../startedTurn.ts";
import { mapAcpToAdapterError } from "../acp/AcpAdapterSupport.ts";
import { type AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import {
  buildAcpPromptUsageSnapshot,
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  makeAcpTokenUsageUpdatedEvent,
  makeAcpToolCallEvent,
} from "../acp/AcpCoreRuntimeEvents.ts";
import { acpPermissionResponse, optionOfKinds } from "../acp/AcpAdapterSupport.ts";
import {
  type ElicitationQuestionForm,
  parseElicitationForm,
  withRequiredFieldCheck,
} from "../acp/AcpElicitationForm.ts";
import {
  acpWorkspaceOptions,
  isAcpBlockedLocalToolPermission,
  isAcpUnoWorkToolPermission,
  joinNotes,
} from "../../myComputer/computerWorkspaceHarness.ts";
import type { ComputerWorkspacePlan } from "../Services/ComputerWorkspacePolicy.ts";
import { type AcpToolCallState, parsePermissionRequest } from "../acp/AcpRuntimeModel.ts";
import { makeAcpNativeLoggers } from "../acp/AcpNativeLogging.ts";
import {
  applyCustomHarnessModel,
  autoApprovedPermissionOption,
  CUSTOM_HARNESS_DEFAULT_MODEL,
  type DiscoveredModels,
  discoverSessionModels,
  makeCustomAcpRuntime,
  makeTextTail,
} from "../acp/CustomAcpSupport.ts";
import { parseMcpJsonToAcpServers } from "../acp/HermesAcpSupport.ts";
import type { ProviderAdapterError } from "../Errors.ts";
import type { ProviderAdapterShape } from "../Services/ProviderAdapter.ts";
import { type EventNdjsonLogger } from "./EventNdjsonLogger.ts";

const RESUME_VERSION = 1 as const;

export interface AcpAgentAdapterShape extends ProviderAdapterShape<ProviderAdapterError> {}

/** The agent's executable and argv, or why it can't start here. */
export type AcpAgentLaunch =
  | {
      readonly ok: true;
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      /** The process environment, when the agent needs it rewritten (Antigravity: sign-in storage). */
      readonly environment?: NodeJS.ProcessEnv;
      /** `initialize.clientInfo`, when the agent wants a particular one (Antigravity by version). */
      readonly clientInfo?: { readonly name: string; readonly version: string };
    }
  | { readonly ok: false; readonly reason: string };

/** Config option writes for a picked model and its options, or why the pick can't apply. */
export type AcpAgentModelPlan =
  | {
      readonly ok: true;
      /** The model id the chat shows afterwards (undefined: keep the current). */
      readonly model?: string;
      readonly writes: ReadonlyArray<{ readonly configId: string; readonly value: string }>;
    }
  | { readonly ok: false; readonly reason: string };

/** What a session's ACP mode is picked from (before the first turn and before each one). */
export interface AcpAgentModeInput {
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly modeState: {
    readonly currentModeId: string;
    readonly availableModeIds: ReadonlyArray<string>;
  };
}

/** Everything that differs between ACP agents. */
export interface AcpAgentProfile {
  readonly provider: ProviderDriverKind;
  /** Folder the session runs in (`session/new.cwd` and the process cwd). */
  readonly resolveCwd: (threadCwd: string) => string;
  /** Executable + argv, resolved against the session's environment. */
  readonly resolveLaunch: (env: NodeJS.ProcessEnv) => Promise<AcpAgentLaunch>;
  /** Appended to "<name> cannot start: <reason>". */
  readonly launchFailureHint: string;
  /**
   * ACP `authenticate` method sent after `initialize`; absent: none. A
   * function picks it from the session's environment (Grok: its API key when
   * one is set, else the stored sign-in).
   */
  readonly authMethodId?: string | ((env: NodeJS.ProcessEnv) => Promise<string | undefined>);
  /** `_meta` of `initialize` (see AcpSessionRuntimeOptions.initializeMeta). */
  readonly initializeMeta?: Record<string, unknown>;
  /** `_meta` of `session/cancel`. */
  readonly cancelMeta?: Record<string, unknown>;
  /** Give up on a `session/load` that doesn't answer and open a new session. */
  readonly sessionLoadTimeoutMs?: number;
  /**
   * Refuse to start before spawning (the agent would hang or fail in a way
   * that says less), e.g. Gemini CLI not signed in. Returns the reason.
   */
  readonly preflight?: (env: NodeJS.ProcessEnv) => Promise<string | undefined>;
  /**
   * The agent failed to start, or refused a message, with this text. Returns
   * what to tell the person instead of it, if the agent knows better.
   */
  readonly explainFailure?: (env: NodeJS.ProcessEnv, detail: string) => Promise<string | undefined>;
  /** The ACP handshake (initialize → session/new or load) must finish within this. */
  readonly startTimeoutMs?: number;
  /** The error when it doesn't. */
  readonly startTimeoutMessage?: string;
  /**
   * The ACP mode the session should be in, or `undefined` to leave it. Sent
   * with `session/set_mode` when it differs from the current one.
   */
  readonly modeFor?: (input: AcpAgentModeInput) => string | undefined;
  /**
   * A permission request answered without a card, whatever the mode (Gemini:
   * the uno-work tools, which ask the person themselves). Returns the option id.
   */
  readonly autoApprove?: (request: EffectAcpSchema.RequestPermissionRequest) => string | undefined;
  /** Agent text chunks that are the agent's bookkeeping, never shown. */
  readonly dropAgentText?: (text: string) => boolean;
  /**
   * A message the agent must not get (Grok: a slash command that would turn
   * its permission prompts off). Returns why, shown as the turn's error.
   */
  readonly refusePrompt?: (text: string) => string | undefined;
  /**
   * A fresh per-session rewrite of `session/update`s before they are parsed
   * (see AcpSessionRuntimeOptions.transformSessionUpdate).
   */
  readonly makeSessionUpdateTransform?: () => (
    notification: EffectAcpSchema.SessionNotification,
  ) => EffectAcpSchema.SessionNotification | undefined;
  /**
   * The agent's own model selection (Antigravity: thinking levels as a
   * separate option, legacy ids). Replaces the generic model switch.
   */
  readonly planModel?: (input: {
    readonly configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>;
    readonly model: string | undefined;
    readonly options: ReadonlyArray<ProviderOptionSelection> | undefined;
  }) => AcpAgentModelPlan;
  /**
   * A permission request that is really the agent's question to the person
   * (Antigravity: `interaction_*`), shown as a question card.
   */
  readonly userInputQuestion?: (
    request: EffectAcpSchema.RequestPermissionRequest,
  ) => UserInputQuestion | undefined;
  /** The answer to such a question as the permission response; undefined: cancel. */
  readonly userInputResponse?: (
    request: EffectAcpSchema.RequestPermissionRequest,
    answers: ProviderUserInputAnswers,
  ) => EffectAcpSchema.RequestPermissionResponse | undefined;
  /**
   * Custom mapping for ACP form elicitations (`elicitation/create` /
   * `session/elicitation`), e.g. Antigravity's `ask_question` form. Falls back
   * to the generic ACP form parser when omitted or returning `undefined`.
   */
  readonly extractElicitationForm?: (
    request: EffectAcpSchema.ElicitationRequest,
  ) => ElicitationQuestionForm | undefined;
  /**
   * Whether a failed `session/prompt` carrying inline image attachments should
   * retry once as text-only (with saved image paths noted in text).
   */
  readonly shouldRetryPromptWithoutMedia?: (errorMessage: string) => boolean;
  /** True when the harness supports brain-in-the-cloud execution via `workspace_*` MCP tools. */
  readonly computerWorkspace?: boolean;
}

/**
 * How long an agent may take to end its turn after Stop. Then its process goes:
 * it held every later message of the chat for ever.
 */
const ACP_AGENT_INTERRUPT_SETTLE_TIMEOUT_MS = 10_000;

export interface AcpAgentAdapterOptions {
  readonly instanceId: ProviderInstanceId;
  readonly displayName: string;
  /** Base environment of the agent process (daemon env is merged underneath). */
  readonly environment: NodeJS.ProcessEnv;
  /** Per-thread overlay (browser bridge token, …). */
  readonly bridgeEnvironment?: (context: {
    readonly threadId?: string;
    readonly cwd?: string;
  }) => Record<string, string>;
  /** Extra MCP servers for every session (e.g. Uno Work's own). */
  readonly extraMcpServers?: (context: {
    readonly threadId: string;
    readonly cwd: string;
  }) => ReadonlyArray<EffectAcpSchema.McpServer>;
  readonly nativeEventLogger?: EventNdjsonLogger;
  /** Test hook, see ACP_AGENT_INTERRUPT_SETTLE_TIMEOUT_MS. */
  readonly interruptSettleTimeoutMs?: number;
  /**
   * The Uno Work environment brief. ACP has no system-prompt slot, so it
   * rides as a leading text block on the first prompt of a fresh session
   * (like Cursor); a resumed session already has it in its history.
   */
  readonly harnessInstructions?: string;
  /** Called with every session's discovered models (the picker learns them). */
  readonly onModelsDiscovered?: (discovered: DiscoveredModels) => void;
  /** Called with the session's config options after start and after every change we make. */
  readonly onConfigOptions?: (
    configOptions: ReadonlyArray<EffectAcpSchema.SessionConfigOption>,
  ) => void;
  readonly clientVersion?: string;
}

interface PendingApproval {
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
}

interface PendingUserInput {
  readonly answers: Deferred.Deferred<ProviderUserInputAnswers | undefined>;
}

interface SessionContext {
  readonly threadId: ThreadId;
  session: ProviderSession;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntimeShape;
  readonly sessionId: string;
  readonly discovered: DiscoveredModels;
  readonly acceptsImages: boolean;
  readonly stderr: ReturnType<typeof makeTextTail>;
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly pendingUserInputs: Map<ApprovalRequestId, PendingUserInput>;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  lastPlanFingerprint: string | undefined;
  /** The brief still owed to this ACP session (see harnessInstructions). */
  pendingHarnessInstructions: string | undefined;
  /** Non-undefined when commands & files execute on the person's computer via workspace_* MCP tools. */
  readonly computerWorkspace: ComputerWorkspacePlan | undefined;
  currentModel: string | undefined;
  /** The ACP mode the session is in (agents that advertise `modes`). */
  currentModeId: string | undefined;
  readonly availableModeIds: ReadonlyArray<string>;
  activeTurnId: TurnId | undefined;
  /** Latest context window fill reported during the active turn via ACP `usage_update`. */
  turnContextUsedTokens: number | undefined;
  /** Latest context window size reported for this session via ACP `usage_update`. */
  lastContextMaxTokens: number | undefined;
  /** Latest usage emitted for the active turn, to avoid overwriting prompt totals with a late bare `usage_update`. */
  lastEmittedPromptUsage: { readonly usedTokens: number; readonly maxTokens?: number } | undefined;
  /**
   * Tool calls of the active turn the agent has not finished. A turn that
   * fails or is cancelled leaves them running in the chat forever unless
   * they are closed (upstream T3 Code settles them the same way).
   */
  openToolCalls: Map<string, AcpToolCallState>;
  stopped: boolean;
  /** Stopped to make way for a new session of the same chat. */
  replaced: boolean;
  /** Done when `stopped` is set: with the reason when the agent ended by itself. */
  readonly ended: Deferred.Deferred<string | undefined>;
  /** The turn that runs, if any: done when it is over. */
  turnOver: Deferred.Deferred<void> | undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseResume(raw: unknown): { sessionId: string } | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.schemaVersion !== RESUME_VERSION) return undefined;
  if (typeof raw.sessionId !== "string" || !raw.sessionId.trim()) return undefined;
  return { sessionId: raw.sessionId.trim() };
}

/**
 * The words of an agent's JSON-RPC error. The ACP client turns an error
 * answer to `session/prompt` into a defect carrying only its message, and
 * some agents put an API's whole JSON body there — Gemini CLI 0.70 answers a
 * refused key with `{"error":{"message":"{\n \"error\": {\"message\":
 * \"API key not valid…\"…`. Unwraps such JSON down to the innermost message.
 */
export function agentErrorText(defect: unknown): string {
  // Grok CLI answers a refused key with a bare "Internal error" and the
  // words in `data.message` ("API error (status 400 Bad Request): …
  // Incorrect API key provided…", seen live 23.11.2026).
  const data =
    typeof defect === "object" && defect !== null && "data" in defect
      ? (defect as { data: unknown }).data
      : undefined;
  const dataMessage =
    typeof data === "string"
      ? data
      : typeof data === "object" && data !== null && "message" in data
        ? (data as { message: unknown }).message
        : undefined;
  let text =
    typeof dataMessage === "string" && dataMessage.trim()
      ? dataMessage
      : defect instanceof Error
        ? defect.message
        : typeof defect === "object" && defect !== null && "message" in defect
          ? String((defect as { message: unknown }).message)
          : String(defect);
  for (let depth = 0; depth < 4; depth += 1) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      break;
    }
    if (typeof parsed !== "object" || parsed === null) break;
    const record = parsed as { error?: unknown; message?: unknown };
    const inner =
      typeof record.error === "object" && record.error !== null
        ? (record.error as { message?: unknown }).message
        : record.message;
    if (typeof inner !== "string") break;
    text = inner;
  }
  return text.trim() || "The agent failed without a message.";
}

function withStderr(detail: string, stderr: string): string {
  const tail = stderr.trim().split("\n").slice(-12).join("\n").trim();
  return tail.length > 0 ? `${detail}\n\nAgent stderr (last lines):\n${tail}` : detail;
}

function settleAsCancelled(pending: ReadonlyMap<ApprovalRequestId, PendingApproval>) {
  return Effect.forEach(
    Array.from(pending.values()),
    (entry) => Deferred.succeed(entry.decision, "cancel").pipe(Effect.ignore),
    { discard: true },
  );
}

function settleUserInputs(pending: ReadonlyMap<ApprovalRequestId, PendingUserInput>) {
  return Effect.forEach(
    Array.from(pending.values()),
    (entry) => Deferred.succeed(entry.answers, undefined).pipe(Effect.ignore),
    { discard: true },
  );
}

export function makeAcpAgentAdapter(profile: AcpAgentProfile, options: AcpAgentAdapterOptions) {
  const PROVIDER = profile.provider;
  return Effect.gen(function* () {
    const boundInstanceId = options.instanceId;
    const adapterScope = yield* Scope.Scope;
    const fileSystem = yield* FileSystem.FileSystem;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serverConfig = yield* Effect.service(ServerConfig);
    const nativeEventLogger = options.nativeEventLogger;
    const interruptSettleTimeoutMs =
      options.interruptSettleTimeoutMs ?? ACP_AGENT_INTERRUPT_SETTLE_TIMEOUT_MS;

    const sessions = new Map<ThreadId, SessionContext>();
    const threadLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    const promptLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    /**
     * How many times each chat was stopped. A turn that waited behind the
     * prompt lock when Stop came compares its number and does not run: Stop
     * ends the waiting messages too, not only the prompt in flight.
     */
    const stopEpochs = new Map<string, number>();
    const runtimeEventPubSub = yield* PubSub.unbounded<ProviderRuntimeEvent>();

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const nextEventId = Effect.map(Random.nextUUIDv4, (id) => EventId.make(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });
    const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEventPubSub, event).pipe(Effect.asVoid);
    const inPlainWords = (detail: string): Effect.Effect<string | undefined> =>
      profile.explainFailure
        ? Effect.promise(() =>
            profile.explainFailure!(options.environment, detail).catch(() => undefined),
          )
        : Effect.succeed(undefined);

    const getKeyedSemaphore = (
      locksRef: SynchronizedRef.SynchronizedRef<Map<string, Semaphore.Semaphore>>,
      key: string,
    ) =>
      SynchronizedRef.modifyEffect(locksRef, (current) => {
        const existing: Option.Option<Semaphore.Semaphore> = Option.fromNullishOr(current.get(key));
        return Option.match(existing, {
          onNone: () =>
            Semaphore.make(1).pipe(
              Effect.map((semaphore) => {
                const next = new Map(current);
                next.set(key, semaphore);
                return [semaphore, next] as const;
              }),
            ),
          onSome: (semaphore) => Effect.succeed([semaphore, current] as const),
        });
      });
    const withThreadLock = <A, E, R>(threadId: string, effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(getKeyedSemaphore(threadLocksRef, threadId), (semaphore) =>
        semaphore.withPermit(effect),
      );
    const withPromptLock = <A, E, R>(threadId: string, effect: Effect.Effect<A, E, R>) =>
      Effect.flatMap(getKeyedSemaphore(promptLocksRef, threadId), (semaphore) =>
        semaphore.withPermit(effect),
      );

    const logNative = (threadId: ThreadId, method: string, payload: unknown) =>
      Effect.gen(function* () {
        if (!nativeEventLogger) return;
        const observedAt = new Date().toISOString();
        yield* nativeEventLogger.write(
          {
            observedAt,
            event: {
              id: crypto.randomUUID(),
              kind: "notification",
              provider: PROVIDER,
              createdAt: observedAt,
              method,
              threadId,
              payload,
            },
          },
          threadId,
        );
      });

    const requireSession = (
      threadId: ThreadId,
    ): Effect.Effect<SessionContext, ProviderAdapterSessionNotFoundError> => {
      const ctx = sessions.get(threadId);
      if (!ctx || ctx.stopped) {
        return Effect.fail(
          new ProviderAdapterSessionNotFoundError({ provider: PROVIDER, threadId }),
        );
      }
      return Effect.succeed(ctx);
    };

    const stopSessionInternal = (
      ctx: SessionContext,
      failure?: string,
      exitKind: "graceful" | "error" = failure === undefined ? "graceful" : "error",
    ) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        ctx.stopped = true;
        yield* Deferred.succeed(ctx.ended, failure);
        yield* settleAsCancelled(ctx.pendingApprovals);
        yield* settleUserInputs(ctx.pendingUserInputs);
        if (ctx.notificationFiber) {
          yield* Fiber.interrupt(ctx.notificationFiber);
        }
        yield* Effect.ignore(Scope.close(ctx.scope, Exit.void));
        sessions.delete(ctx.threadId);
        yield* offerRuntimeEvent({
          type: "session.exited",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId: ctx.threadId,
          payload: {
            ...(exitKind === "graceful" || failure === undefined
              ? { exitKind: "graceful" }
              : { exitKind, reason: failure }),
            ...(ctx.replaced ? { replaced: true } : {}),
          },
        });
      });

    /**
     * The agent died, in a turn or at rest: the session ends with it, and the
     * next message starts a new one (resumed). A dead session used to stay
     * here as "ready", and every later message waited for it forever.
     */
    const endWithAgent = (ctx: SessionContext) =>
      ctx.acp.awaitTermination.pipe(
        Effect.raceFirst(Effect.as(Deferred.await(ctx.ended), undefined)),
        Effect.flatMap((error) =>
          Effect.suspend(() => {
            if (ctx.stopped || error === undefined) return Effect.void;
            const detail = withStderr(
              `${options.displayName} stopped: ${error.message}`,
              ctx.stderr.get(),
            );
            return Effect.logWarning("acp agent ended by itself").pipe(
              Effect.annotateLogs({ provider: PROVIDER, threadId: ctx.threadId, detail }),
              // With the lock: the next session starts once this one is put away.
              Effect.andThen(withThreadLock(ctx.threadId, stopSessionInternal(ctx, detail))),
            );
          }),
        ),
      );

    const applyModel = (
      ctx: SessionContext,
      model: string | undefined,
      modelOptions?: ReadonlyArray<ProviderOptionSelection>,
    ) =>
      Effect.gen(function* () {
        if (profile.planModel) {
          // A model switch changes which other options exist (thinking
          // levels), so plan again after each round of writes.
          let wrote = false;
          for (let round = 0; round < 3; round += 1) {
            const plan = profile.planModel({
              configOptions: yield* ctx.acp.getConfigOptions,
              model,
              options: modelOptions,
            });
            if (!plan.ok) {
              return yield* new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session/set_config_option",
                detail: plan.reason,
              });
            }
            if (plan.model !== undefined) ctx.currentModel = plan.model;
            if (plan.writes.length === 0) break;
            for (const write of plan.writes) {
              yield* ctx.acp
                .setConfigOption(write.configId, write.value)
                .pipe(
                  Effect.mapError((cause) =>
                    mapAcpToAdapterError(
                      PROVIDER,
                      ctx.threadId,
                      "session/set_config_option",
                      cause,
                    ),
                  ),
                );
            }
            wrote = true;
          }
          if (wrote) options.onConfigOptions?.(yield* ctx.acp.getConfigOptions);
          return;
        }
        const target = model?.trim() || undefined;
        if (!target || target === ctx.currentModel) return;
        const applied = yield* applyCustomHarnessModel({
          runtime: ctx.acp,
          sessionId: ctx.sessionId,
          discovered: ctx.discovered,
          model: target,
          mapError: (cause) =>
            mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/set_model", cause),
        });
        if (applied || target === CUSTOM_HARNESS_DEFAULT_MODEL) ctx.currentModel = target;
      });

    /** `session/set_mode` to what the profile wants for this turn, when it differs. */
    const applyMode = (
      ctx: SessionContext,
      input: {
        readonly runtimeMode: RuntimeMode;
        readonly interactionMode: ProviderInteractionMode | undefined;
      },
    ) =>
      Effect.gen(function* () {
        if (!profile.modeFor || ctx.availableModeIds.length === 0) return;
        const wanted = profile.modeFor({
          ...input,
          modeState: {
            currentModeId: ctx.currentModeId ?? "",
            availableModeIds: ctx.availableModeIds,
          },
        });
        if (!wanted || wanted === ctx.currentModeId) return;
        if (!ctx.availableModeIds.includes(wanted)) return;
        yield* ctx.acp
          .request("session/set_mode", { sessionId: ctx.sessionId, modeId: wanted })
          .pipe(
            Effect.mapError((cause: EffectAcpErrors.AcpError) =>
              mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/set_mode", cause),
            ),
          );
        ctx.currentModeId = wanted;
      });

    const startSession: AcpAgentAdapterShape["startSession"] = (input) =>
      withThreadLock(
        input.threadId,
        Effect.gen(function* () {
          if (input.provider !== undefined && input.provider !== PROVIDER) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: `Expected provider '${PROVIDER}' but received '${input.provider}'.`,
            });
          }
          if (!input.cwd?.trim()) {
            return yield* new ProviderAdapterValidationError({
              provider: PROVIDER,
              operation: "startSession",
              issue: "cwd is required and must be non-empty.",
            });
          }
          const threadCwd = nodePath.resolve(input.cwd.trim());
          const cwd = profile.resolveCwd(threadCwd);
          const modelSelection =
            input.modelSelection?.instanceId === boundInstanceId ? input.modelSelection : undefined;

          const existing = sessions.get(input.threadId);
          if (existing && !existing.stopped) {
            existing.replaced = true;
            yield* stopSessionInternal(existing);
          }

          const sessionEnvironment: NodeJS.ProcessEnv = {
            ...options.environment,
            ...options.bridgeEnvironment?.({ threadId: input.threadId, cwd: threadCwd }),
            UNO_WORK: "1",
            UNO_WORK_THREAD_ID: input.threadId,
            UNO_WORK_PROJECT_DIR: threadCwd,
            UNO_WORK_HARNESS_ID: boundInstanceId,
          };
          const executable = yield* Effect.promise(() => profile.resolveLaunch(sessionEnvironment));
          if (!executable.ok) {
            return yield* new ProviderAdapterProcessError({
              provider: PROVIDER,
              threadId: input.threadId,
              detail: `${options.displayName} cannot start: ${executable.reason} ${profile.launchFailureHint}`,
            });
          }
          if (profile.preflight) {
            const refused = yield* Effect.promise(() => profile.preflight!(sessionEnvironment));
            if (refused) {
              return yield* new ProviderAdapterRequestError({
                provider: PROVIDER,
                method: "session/start",
                detail: refused,
              });
            }
          }

          const mcpJsonRaw = yield* fileSystem
            .readFileString(nodePath.join(cwd, ".mcp.json"))
            .pipe(Effect.orElseSucceed(() => ""));
          const mcpServers = [
            ...(mcpJsonRaw ? parseMcpJsonToAcpServers(mcpJsonRaw) : []),
            ...(options.extraMcpServers?.({ threadId: input.threadId, cwd }) ?? []),
          ];

          const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
          const pendingUserInputs = new Map<ApprovalRequestId, PendingUserInput>();
          const sessionScope = yield* Scope.make("sequential");
          let sessionScopeTransferred = false;
          yield* Effect.addFinalizer(() =>
            sessionScopeTransferred ? Effect.void : Scope.close(sessionScope, Exit.void),
          );
          let ctx!: SessionContext;
          const stderr = makeTextTail();
          const resumeSessionId = parseResume(input.resumeCursor)?.sessionId;
          const pickAuthMethod = profile.authMethodId;
          const authMethodId =
            typeof pickAuthMethod === "function"
              ? yield* Effect.promise(() => pickAuthMethod(sessionEnvironment))
              : pickAuthMethod;

          const acp = yield* makeCustomAcpRuntime({
            childProcessSpawner,
            command: executable.command,
            args: executable.args,
            environment: executable.environment ?? sessionEnvironment,
            cwd,
            ...(resumeSessionId ? { resumeSessionId } : {}),
            ...(mcpServers.length > 0 ? { mcpServers } : {}),
            ...(authMethodId ? { authMethodId } : {}),
            ...(profile.initializeMeta ? { initializeMeta: profile.initializeMeta } : {}),
            ...(profile.cancelMeta ? { cancelMeta: profile.cancelMeta } : {}),
            ...(profile.sessionLoadTimeoutMs !== undefined
              ? { sessionLoadTimeoutMs: profile.sessionLoadTimeoutMs }
              : {}),
            onStderr: stderr.append,
            ...(profile.dropAgentText ? { dropAgentText: profile.dropAgentText } : {}),
            ...(profile.makeSessionUpdateTransform
              ? { transformSessionUpdate: profile.makeSessionUpdateTransform() }
              : {}),
            clientInfo: executable.clientInfo ?? {
              name: "uno-work",
              version: options.clientVersion ?? "0.0.0",
            },
            clientCapabilities: {
              elicitation: { form: {} },
            },
            ...makeAcpNativeLoggers({
              nativeEventLogger,
              provider: PROVIDER,
              threadId: input.threadId,
            }),
          }).pipe(
            Effect.provideService(Scope.Scope, sessionScope),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: withStderr(cause.message, stderr.get()),
                  cause,
                }),
            ),
          );

          const started = yield* Effect.gen(function* () {
            yield* acp.handleRequestPermission((params) =>
              Effect.gen(function* () {
                yield* logNative(input.threadId, "session/request_permission", params);
                const question = profile.userInputQuestion?.(params);
                if (question !== undefined) {
                  const requestId = ApprovalRequestId.make(crypto.randomUUID());
                  const runtimeRequestId = RuntimeRequestId.make(requestId);
                  const answers = yield* Deferred.make<ProviderUserInputAnswers | undefined>();
                  pendingUserInputs.set(requestId, { answers });
                  yield* offerRuntimeEvent({
                    type: "user-input.requested",
                    ...(yield* makeEventStamp()),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: ctx?.activeTurnId,
                    requestId: runtimeRequestId,
                    payload: { questions: [question] },
                    raw: {
                      source: "acp.jsonrpc",
                      method: "session/request_permission",
                      payload: params,
                    },
                  });
                  const resolved = yield* Deferred.await(answers);
                  pendingUserInputs.delete(requestId);
                  yield* offerRuntimeEvent({
                    type: "user-input.resolved",
                    ...(yield* makeEventStamp()),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: ctx?.activeTurnId,
                    requestId: runtimeRequestId,
                    payload: { answers: resolved ?? {} },
                  });
                  const response =
                    resolved === undefined
                      ? undefined
                      : profile.userInputResponse?.(params, resolved);
                  return response ?? { outcome: { outcome: "cancelled" as const } };
                }
                if (input.computerWorkspace !== undefined) {
                  if (isAcpUnoWorkToolPermission(params)) {
                    const allow = optionOfKinds(params, ["allow_once", "allow_always"]);
                    if (allow !== undefined) {
                      return { outcome: { outcome: "selected" as const, optionId: allow } };
                    }
                  }
                  if (isAcpBlockedLocalToolPermission(params)) {
                    yield* Effect.logInfo("acp.computer-workspace.blocked-local-tool", {
                      provider: PROVIDER,
                      threadId: input.threadId,
                      title: params.toolCall.title ?? "",
                      kind: params.toolCall.kind ?? "",
                    });
                    return acpPermissionResponse(params, "decline");
                  }
                }
                const runtimeMode = ctx?.session.runtimeMode ?? input.runtimeMode;
                const autoOption =
                  profile.autoApprove?.(params) ??
                  autoApprovedPermissionOption(
                    params,
                    input.computerWorkspace !== undefined ? "approval-required" : runtimeMode,
                  );
                if (autoOption !== undefined) {
                  return { outcome: { outcome: "selected" as const, optionId: autoOption } };
                }
                const permissionRequest = parsePermissionRequest(params);
                const requestId = ApprovalRequestId.make(crypto.randomUUID());
                const runtimeRequestId = RuntimeRequestId.make(requestId);
                const decision = yield* Deferred.make<ProviderApprovalDecision>();
                pendingApprovals.set(requestId, { decision });
                yield* offerRuntimeEvent(
                  makeAcpRequestOpenedEvent({
                    stamp: yield* makeEventStamp(),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: ctx?.activeTurnId,
                    requestId: runtimeRequestId,
                    permissionRequest,
                    detail: permissionRequest.detail ?? JSON.stringify(params).slice(0, 2000),
                    args: params,
                    source: "acp.jsonrpc",
                    method: "session/request_permission",
                    rawPayload: params,
                  }),
                );
                const resolved = yield* Deferred.await(decision);
                pendingApprovals.delete(requestId);
                yield* offerRuntimeEvent(
                  makeAcpRequestResolvedEvent({
                    stamp: yield* makeEventStamp(),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: ctx?.activeTurnId,
                    requestId: runtimeRequestId,
                    permissionRequest,
                    decision: resolved,
                  }),
                );
                return acpPermissionResponse(params, resolved);
              }),
            );
            yield* acp.handleElicitation((params) =>
              Effect.gen(function* () {
                yield* logNative(input.threadId, "elicitation/create", params);
                if (params.mode !== "form") {
                  return { action: { action: "decline" as const } };
                }
                const nativeForm = profile.extractElicitationForm?.(params);
                const parsedForm =
                  nativeForm === undefined
                    ? parseElicitationForm(params.requestedSchema, params.message, {
                        allowOther:
                          isRecord(params._meta) &&
                          params._meta["cognition.ai/allowOther"] === true,
                      })
                    : undefined;
                const form: ElicitationQuestionForm | undefined =
                  nativeForm !== undefined
                    ? withRequiredFieldCheck(nativeForm, params.requestedSchema)
                    : parsedForm === undefined
                      ? undefined
                      : {
                          questions: parsedForm.questions,
                          respond: (answers) => {
                            const content = parsedForm.content(answers);
                            return content === undefined
                              ? { action: "cancel" as const }
                              : { action: "accept" as const, content };
                          },
                        };
                if (form === undefined || form.questions.length === 0) {
                  return { action: { action: "decline" as const } };
                }
                const requestId = ApprovalRequestId.make(crypto.randomUUID());
                const runtimeRequestId = RuntimeRequestId.make(requestId);
                const answers = yield* Deferred.make<ProviderUserInputAnswers | undefined>();
                pendingUserInputs.set(requestId, { answers });
                yield* offerRuntimeEvent({
                  type: "user-input.requested",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId: ctx?.activeTurnId,
                  requestId: runtimeRequestId,
                  payload: { questions: form.questions },
                  raw: {
                    source: "acp.jsonrpc",
                    method: "elicitation/create",
                    payload: params,
                  },
                });
                const resolved = yield* Deferred.await(answers);
                pendingUserInputs.delete(requestId);
                yield* offerRuntimeEvent({
                  type: "user-input.resolved",
                  ...(yield* makeEventStamp()),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId: ctx?.activeTurnId,
                  requestId: runtimeRequestId,
                  payload: { answers: resolved ?? {} },
                });
                return {
                  action:
                    resolved === undefined ? { action: "cancel" as const } : form.respond(resolved),
                };
              }),
            );
            const handshake = acp.start();
            if (!profile.startTimeoutMs) return yield* handshake;
            const timed = yield* handshake.pipe(
              Effect.timeoutOption(Duration.millis(profile.startTimeoutMs)),
            );
            if (Option.isNone(timed)) {
              return yield* new ProviderAdapterProcessError({
                provider: PROVIDER,
                threadId: input.threadId,
                detail: withStderr(
                  profile.startTimeoutMessage ??
                    `${options.displayName} did not finish starting in time.`,
                  stderr.get(),
                ),
              });
            }
            return timed.value;
          }).pipe(
            Effect.mapError((error) => {
              if (error._tag === "ProviderAdapterProcessError") return error;
              const mapped = mapAcpToAdapterError(PROVIDER, input.threadId, "session/start", error);
              return new ProviderAdapterProcessError({
                provider: PROVIDER,
                threadId: input.threadId,
                detail: withStderr(
                  `${options.displayName} did not complete the ACP handshake: ${error.message}`,
                  stderr.get(),
                ),
                cause: mapped,
              });
            }),
            Effect.catch((error) =>
              Effect.flatMap(inPlainWords(error.detail), (plain) =>
                Effect.fail(
                  plain === undefined
                    ? error
                    : new ProviderAdapterProcessError({
                        provider: PROVIDER,
                        threadId: input.threadId,
                        detail: plain,
                        cause: error,
                      }),
                ),
              ),
            ),
          );

          const discovered = discoverSessionModels(started.sessionSetupResult);
          const modeState = started.sessionSetupResult.modes ?? undefined;
          if (discovered.models.length > 0) options.onModelsDiscovered?.(discovered);
          options.onConfigOptions?.(started.sessionSetupResult.configOptions ?? []);

          const now = yield* nowIso;
          const session: ProviderSession = {
            provider: PROVIDER,
            providerInstanceId: boundInstanceId,
            status: "ready",
            runtimeMode: input.runtimeMode,
            cwd,
            model: modelSelection?.model,
            threadId: input.threadId,
            resumeCursor: { schemaVersion: RESUME_VERSION, sessionId: started.sessionId },
            createdAt: now,
            updatedAt: now,
          };

          ctx = {
            threadId: input.threadId,
            session,
            scope: sessionScope,
            acp,
            sessionId: started.sessionId,
            discovered,
            acceptsImages:
              started.initializeResult.agentCapabilities?.promptCapabilities?.image === true,
            stderr,
            notificationFiber: undefined,
            pendingApprovals,
            pendingUserInputs,
            turns: [],
            lastPlanFingerprint: undefined,
            currentModel: discovered.current,
            currentModeId: modeState?.currentModeId,
            availableModeIds: (modeState?.availableModes ?? []).map((mode) => mode.id),
            activeTurnId: undefined,
            turnContextUsedTokens: undefined,
            lastContextMaxTokens: undefined,
            lastEmittedPromptUsage: undefined,
            openToolCalls: new Map(),
            stopped: false,
            replaced: false,
            ended: yield* Deferred.make<string | undefined>(),
            turnOver: undefined,
            pendingHarnessInstructions: joinNotes(
              resumeSessionId !== undefined && started.sessionId === resumeSessionId
                ? undefined
                : options.harnessInstructions,
              input.computerWorkspace
                ? acpWorkspaceOptions(input.computerWorkspace).note
                : undefined,
            ),
            computerWorkspace: input.computerWorkspace,
          };

          yield* applyModel(ctx, modelSelection?.model, modelSelection?.options);
          yield* applyMode(ctx, {
            runtimeMode:
              input.computerWorkspace !== undefined ? "approval-required" : input.runtimeMode,
            interactionMode: undefined,
          });

          const nf = yield* Stream.runDrain(
            Stream.mapEffect(acp.getEvents(), (event) =>
              Effect.gen(function* () {
                switch (event._tag) {
                  case "ModeChanged":
                    return;
                  case "AssistantItemStarted":
                  case "AssistantItemCompleted":
                    yield* offerRuntimeEvent(
                      makeAcpAssistantItemEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: ctx.activeTurnId,
                        itemId: event.itemId,
                        lifecycle:
                          event._tag === "AssistantItemStarted" ? "item.started" : "item.completed",
                      }),
                    );
                    return;
                  case "PlanUpdated": {
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    const fingerprint = `${ctx.activeTurnId ?? "no-turn"}:${JSON.stringify(event.payload)}`;
                    if (ctx.lastPlanFingerprint === fingerprint) return;
                    ctx.lastPlanFingerprint = fingerprint;
                    yield* offerRuntimeEvent(
                      makeAcpPlanUpdatedEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: ctx.activeTurnId,
                        payload: event.payload,
                        source: "acp.jsonrpc",
                        method: "session/update",
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  }
                  case "ToolCallUpdated":
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    if (
                      event.toolCall.status === "completed" ||
                      event.toolCall.status === "failed"
                    ) {
                      ctx.openToolCalls.delete(event.toolCall.toolCallId);
                    } else if (ctx.activeTurnId !== undefined) {
                      ctx.openToolCalls.set(event.toolCall.toolCallId, event.toolCall);
                    }
                    yield* offerRuntimeEvent(
                      makeAcpToolCallEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: ctx.activeTurnId,
                        toolCall: event.toolCall,
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  case "ContentDelta":
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    yield* offerRuntimeEvent(
                      makeAcpContentDeltaEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: ctx.activeTurnId,
                        ...(event.itemId ? { itemId: event.itemId } : {}),
                        text: event.text,
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  case "ReasoningDelta":
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    if (ctx.activeTurnId === undefined) return;
                    yield* offerRuntimeEvent(
                      makeAcpContentDeltaEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: ctx.activeTurnId,
                        ...(event.itemId ? { itemId: event.itemId } : {}),
                        text: event.text,
                        rawPayload: event.rawPayload,
                        streamKind: "reasoning_text",
                      }),
                    );
                    return;
                  case "UsageUpdated": {
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    if (event.maxTokens !== undefined) {
                      ctx.lastContextMaxTokens = event.maxTokens;
                    }
                    if (event.usedTokens <= 0) return;
                    ctx.turnContextUsedTokens = event.usedTokens;
                    const maxTokens = event.maxTokens ?? ctx.lastContextMaxTokens;
                    if (
                      ctx.lastEmittedPromptUsage !== undefined &&
                      ctx.lastEmittedPromptUsage.usedTokens === event.usedTokens &&
                      ctx.lastEmittedPromptUsage.maxTokens === maxTokens
                    ) {
                      return;
                    }
                    yield* offerRuntimeEvent(
                      makeAcpTokenUsageUpdatedEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: ctx.activeTurnId,
                        usage: {
                          usedTokens: event.usedTokens,
                          ...(maxTokens !== undefined ? { maxTokens } : {}),
                        },
                        method: "session/update",
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  }
                }
              }),
            ),
          ).pipe(
            // Tied to the session, not to the fiber that started it: a start run
            // inside a race (the assistant prewarm under Effect.timeout) ends
            // that fiber right away, and a child listener died with it — the
            // harness answered, nobody read it (Uno chat mute on 0.0.94–0.0.100).
            Effect.forkIn(sessionScope),
          );

          ctx.notificationFiber = nf;
          sessions.set(input.threadId, ctx);
          sessionScopeTransferred = true;
          // In the adapter's scope: ending the session closes the session's own.
          yield* endWithAgent(ctx).pipe(Effect.forkIn(adapterScope));

          yield* offerRuntimeEvent({
            type: "session.started",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { resume: started.initializeResult },
          });
          yield* offerRuntimeEvent({
            type: "session.state.changed",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { state: "ready", reason: `${options.displayName} ACP session ready` },
          });
          yield* offerRuntimeEvent({
            type: "thread.started",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: input.threadId,
            payload: { providerThreadId: started.sessionId },
          });
          return session;
        }).pipe(Effect.scoped),
      );

    const sendTurn: AcpAgentAdapterShape["sendTurn"] = (
      input,
      startNextSession,
      handOver = Effect.void,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(input.threadId);
        const refused = profile.refusePrompt?.(input.input ?? "");
        if (refused !== undefined) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/prompt",
            detail: refused,
          });
        }
        const turnId = TurnId.make(crypto.randomUUID());
        const turnModelSelection =
          input.modelSelection?.instanceId === boundInstanceId ? input.modelSelection : undefined;
        const model = turnModelSelection?.model ?? ctx.session.model;
        const modelOptions = turnModelSelection?.options;
        const stopEpochAtSend = stopEpochs.get(String(input.threadId)) ?? 0;

        const promptParts: Array<EffectAcpSchema.ContentBlock> = [];
        if (input.input?.trim()) {
          promptParts.push({ type: "text", text: input.input.trim() });
        }
        let skippedImages = 0;
        const attachedImages: Array<{ readonly name: string; readonly path: string }> = [];
        for (const attachment of input.attachments ?? []) {
          if (attachment.type !== "image") continue;
          if (!ctx.acceptsImages) {
            skippedImages += 1;
            continue;
          }
          const attachmentPath = resolveAttachmentPath({
            attachmentsDir: serverConfig.attachmentsDir,
            attachment,
          });
          if (!attachmentPath) {
            return yield* new ProviderAdapterRequestError({
              provider: PROVIDER,
              method: "session/prompt",
              detail: `Invalid attachment id '${attachment.id}'.`,
            });
          }
          const bytes = yield* fileSystem.readFile(attachmentPath).pipe(
            Effect.mapError(
              (cause) =>
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "session/prompt",
                  detail: cause.message,
                  cause,
                }),
            ),
          );
          attachedImages.push({ name: attachment.name, path: attachmentPath });
          promptParts.push({
            type: "image",
            data: Buffer.from(bytes).toString("base64"),
            mimeType: attachment.mimeType,
          });
        }
        if (skippedImages > 0) {
          promptParts.push({
            type: "text",
            text: `[${skippedImages} image attachment(s) omitted: this agent does not accept images.]`,
          });
        }
        if (promptParts.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Turn requires non-empty text or attachments.",
          });
        }

        const stoppedByPerson = () =>
          (stopEpochs.get(String(input.threadId)) ?? 0) !== stopEpochAtSend;
        const turnResult = (liveCtx: SessionContext) => ({
          threadId: input.threadId,
          turnId,
          resumeCursor: liveCtx.session.resumeCursor,
        });
        const emitEnd = (payload: TurnCompletedPayload) =>
          Effect.gen(function* () {
            yield* offerRuntimeEvent({
              type: "turn.completed",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              turnId,
              payload,
            });
          });

        const endAsStopped = (liveCtx: SessionContext) =>
          Effect.as(emitEnd({ state: "cancelled", stopReason: "cancelled" }), turnResult(liveCtx));

        const runTurn = (liveCtx: SessionContext) =>
          Effect.gen(function* () {
            // Only now, with the lock: a turn that waits behind another one
            // has not started. Announced at send, its start was dropped as a
            // conflict with the running turn, and the chat read "ready" while
            // the agent worked on it — no Stop, and other agents refused.
            yield* offerRuntimeEvent({
              type: "turn.started",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              turnId,
              payload: { model: model ?? liveCtx.currentModel ?? CUSTOM_HARNESS_DEFAULT_MODEL },
            });
            // The person pressed Stop while this message waited for the
            // prompt before it: it ends as stopped, the agent never sees it.
            if (stoppedByPerson()) return yield* endAsStopped(liveCtx);
            yield* applyModel(liveCtx, model, modelOptions);
            yield* applyMode(liveCtx, {
              runtimeMode:
                liveCtx.computerWorkspace !== undefined
                  ? "approval-required"
                  : liveCtx.session.runtimeMode,
              interactionMode: input.interactionMode,
            });
            liveCtx.activeTurnId = turnId;
            liveCtx.turnContextUsedTokens = undefined;
            liveCtx.lastEmittedPromptUsage = undefined;
            liveCtx.openToolCalls = new Map();
            liveCtx.lastPlanFingerprint = undefined;
            liveCtx.session = {
              ...liveCtx.session,
              activeTurnId: turnId,
              updatedAt: yield* nowIso,
            };

            const pendingInstructions = liveCtx.pendingHarnessInstructions;
            liveCtx.pendingHarnessInstructions = undefined;
            const initialPrompt: Array<EffectAcpSchema.ContentBlock> = pendingInstructions
              ? [
                  {
                    type: "text",
                    text: `<uno-work-instructions>\n${pendingInstructions}\n</uno-work-instructions>`,
                  },
                  ...promptParts,
                ]
              : promptParts;

            const runPrompt = (parts: ReadonlyArray<EffectAcpSchema.ContentBlock>) =>
              liveCtx.acp.prompt({ prompt: [...parts] }).pipe(
                Effect.mapError((error) => {
                  const mapped = mapAcpToAdapterError(
                    PROVIDER,
                    input.threadId,
                    "session/prompt",
                    error,
                  );
                  return mapped._tag === "ProviderAdapterRequestError"
                    ? new ProviderAdapterRequestError({
                        provider: PROVIDER,
                        method: "session/prompt",
                        detail: withStderr(agentErrorText(error), liveCtx.stderr.get()),
                        cause: error,
                      })
                    : mapped;
                }),
                // An error answer of the agent arrives as a defect (see
                // agentErrorText): a failed turn with the agent's own words,
                // not a crash of the chat.
                Effect.catchDefect((defect) =>
                  Effect.fail(
                    new ProviderAdapterRequestError({
                      provider: PROVIDER,
                      method: "session/prompt",
                      detail: agentErrorText(defect),
                      cause: defect,
                    }),
                  ),
                ),
              );

            const result = yield* runPrompt(initialPrompt).pipe(
              Effect.catch((error) => {
                if (
                  attachedImages.length === 0 ||
                  !profile.shouldRetryPromptWithoutMedia?.(error.message)
                ) {
                  return Effect.fail(error);
                }
                const textOnlyParts = initialPrompt.filter((part) => part.type !== "image");
                const existingText = textOnlyParts
                  .map((part) => (part.type === "text" ? part.text : ""))
                  .join("\n");
                for (const image of attachedImages) {
                  if (!existingText.includes(image.path)) {
                    textOnlyParts.push({
                      type: "text",
                      text: `[Attached image "${image.name}" is on disk at ${image.path}.]`,
                    });
                  }
                }
                return runPrompt(textOnlyParts);
              }),
              Effect.tapError(() => settleOpenToolCalls(liveCtx, turnId)),
              // Agents answer a cancelled prompt with an error too: the person
              // stopped it, nothing broke.
              Effect.catch((error) =>
                stoppedByPerson()
                  ? Effect.void
                  : Effect.flatMap(inPlainWords(error.message), (plain) =>
                      Effect.fail(
                        plain === undefined
                          ? error
                          : new ProviderAdapterRequestError({
                              provider: PROVIDER,
                              method: "session/prompt",
                              detail: plain,
                              cause: error,
                            }),
                      ),
                    ),
              ),
            );
            if (result === undefined) return yield* endAsStopped(liveCtx);
            if (result.stopReason === "cancelled") {
              yield* settleOpenToolCalls(liveCtx, turnId);
            }

            liveCtx.turns.push({ id: turnId, items: [{ prompt: promptParts, result }] });
            const runtimeContextUsage = yield* liveCtx.acp.getContextUsage;
            const promptUsage = buildAcpPromptUsageSnapshot({
              usage: result.usage,
              contextUsedTokens: liveCtx.turnContextUsedTokens ?? runtimeContextUsage?.usedTokens,
              contextMaxTokens: liveCtx.lastContextMaxTokens ?? runtimeContextUsage?.maxTokens,
            });
            if (promptUsage) {
              liveCtx.lastEmittedPromptUsage = {
                usedTokens: promptUsage.usedTokens,
                ...(promptUsage.maxTokens !== undefined
                  ? { maxTokens: promptUsage.maxTokens }
                  : {}),
              };
              yield* offerRuntimeEvent(
                makeAcpTokenUsageUpdatedEvent({
                  stamp: yield* makeEventStamp(),
                  provider: PROVIDER,
                  threadId: input.threadId,
                  turnId,
                  usage: promptUsage,
                  method: "session/prompt",
                  rawPayload: result,
                }),
              );
            }
            liveCtx.session = {
              ...liveCtx.session,
              activeTurnId: turnId,
              updatedAt: yield* nowIso,
              ...(liveCtx.currentModel ? { model: liveCtx.currentModel } : {}),
            };
            yield* offerRuntimeEvent({
              type: "turn.completed",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              turnId,
              payload: {
                state: result.stopReason === "cancelled" ? "cancelled" : "completed",
                stopReason: result.stopReason ?? null,
              },
            });
            return turnResult(liveCtx);
          });

        const whenSessionEnds = (
          endedCtx: SessionContext,
          stopped: Effect.Effect<ReturnType<typeof turnResult>>,
        ) =>
          Deferred.await(endedCtx.ended).pipe(
            Effect.flatMap((reason) => {
              if (reason === undefined && (stoppedByPerson() || !endedCtx.replaced)) {
                return Effect.succeed(turnResult(endedCtx));
              }
              // Some agents answer Stop by leaving: nothing broke.
              if (stoppedByPerson()) return stopped;
              if (reason === undefined) return endReplacedTurn(PROVIDER, emitEnd);
              return Effect.fail(
                new ProviderAdapterRequestError({
                  provider: PROVIDER,
                  method: "session/prompt",
                  detail: reason,
                }),
              );
            }),
          );

        return yield* withPromptLock(
          input.threadId,
          Effect.gen(function* () {
            // Another session may be here by now, or none: the agent can die on
            // the message this one waited for. A session on its way up holds
            // the thread's lock.
            let liveCtx = yield* withThreadLock(
              input.threadId,
              Effect.sync(() => sessions.get(input.threadId) ?? ctx),
            );
            if (liveCtx.stopped) {
              const reason = yield* Deferred.await(liveCtx.ended);
              if (stoppedByPerson() || (reason === undefined && !liveCtx.replaced)) {
                return turnResult(liveCtx);
              }
              const next = yield* sessionAfterDeath({
                provider: PROVIDER,
                reason: reason ?? RESTARTED_MID_TURN,
                startNextSession,
                liveSession: () => sessions.get(input.threadId),
              });
              if (next === undefined) return turnResult(liveCtx);
              liveCtx = next;
            }
            const session = liveCtx;
            yield* handOver;
            const turnOver = yield* Deferred.make<void>();
            session.turnOver = turnOver;
            const withItsSession = whenSessionEnds(session, endAsStopped(session));
            // The prompt ends with its session, or it would hold the lock
            // of this chat for an agent that is gone.
            return yield* Effect.raceFirst(
              runTurn(session).pipe(
                Effect.catchCause((cause) =>
                  Effect.flatMap(agentDeath(session.acp), (death) => {
                    if (Option.isSome(death)) return withItsSession;
                    return stoppedByPerson() ? endAsStopped(session) : Effect.failCause(cause);
                  }),
                ),
              ),
              withItsSession,
            ).pipe(endStartedTurn(emitEnd), Effect.ensuring(Deferred.succeed(turnOver, undefined)));
          }),
        );
      });

    /**
     * Close what a failed or cancelled turn left open, as failed. Not on a
     * completed turn: an agent may finish its answer with a tool still
     * running in the background (a dev server), which reports later.
     */
    const settleOpenToolCalls = (ctx: SessionContext, turnId: TurnId) =>
      Effect.gen(function* () {
        const open = Array.from(ctx.openToolCalls.values());
        ctx.openToolCalls = new Map();
        for (const toolCall of open) {
          yield* offerRuntimeEvent(
            makeAcpToolCallEvent({
              stamp: yield* makeEventStamp(),
              provider: PROVIDER,
              threadId: ctx.threadId,
              turnId,
              toolCall: { ...toolCall, status: "failed" },
              rawPayload: { settled: true, toolCallId: toolCall.toolCallId },
            }),
          );
        }
      });

    const interruptTurn: AcpAgentAdapterShape["interruptTurn"] = (threadId) =>
      Effect.gen(function* () {
        // First, and without a session too: the turns waiting behind the
        // prompt lock must see the stop whatever happens below.
        stopEpochs.set(String(threadId), (stopEpochs.get(String(threadId)) ?? 0) + 1);
        const ctx = yield* requireSession(threadId);
        yield* settleAsCancelled(ctx.pendingApprovals);
        yield* settleUserInputs(ctx.pendingUserInputs);
        const { turnOver } = ctx;
        yield* Effect.ignore(ctx.acp.cancel);
        if (turnOver === undefined) return;
        const over = yield* Deferred.await(turnOver).pipe(
          Effect.timeoutOption(interruptSettleTimeoutMs),
        );
        if (Option.isSome(over)) return;
        yield* Effect.logWarning("acp agent did not end its turn after Stop; restarting it").pipe(
          Effect.annotateLogs({
            provider: PROVIDER,
            threadId,
            timeoutMs: interruptSettleTimeoutMs,
          }),
        );
        // The turn reads stopped, and what was sent since goes to the next process.
        yield* withThreadLock(
          threadId,
          stopSessionInternal(ctx, `${options.displayName} did not stop when asked`, "graceful"),
        );
      });

    const respondToRequest: AcpAgentAdapterShape["respondToRequest"] = (
      threadId,
      requestId,
      decision,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingApprovals.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/request_permission",
            detail: `Unknown pending approval request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.decision, decision);
      });

    // Pending user-input requests come from ACP form elicitations
    // (`elicitation/create` / `session/elicitation`) or permission requests
    // interpreted as questions by the agent's profile (Antigravity `interaction_*`).
    const respondToUserInput: AcpAgentAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      answers: ProviderUserInputAnswers,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        const pending = ctx.pendingUserInputs.get(requestId);
        if (!pending) {
          return yield* new ProviderAdapterRequestError({
            provider: PROVIDER,
            method: "session/user_input",
            detail: `Unknown pending user-input request: ${requestId}`,
          });
        }
        yield* Deferred.succeed(pending.answers, answers);
      });

    const readThread: AcpAgentAdapterShape["readThread"] = (threadId) =>
      Effect.map(requireSession(threadId), (ctx) => ({ threadId, turns: ctx.turns }));

    const rollbackThread: AcpAgentAdapterShape["rollbackThread"] = (threadId, numTurns) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        if (!Number.isInteger(numTurns) || numTurns < 1) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "rollbackThread",
            issue: "numTurns must be an integer >= 1.",
          });
        }
        ctx.turns.splice(Math.max(0, ctx.turns.length - numTurns));
        return { threadId, turns: ctx.turns };
      });

    const stopSession: AcpAgentAdapterShape["stopSession"] = (threadId, replaced = false) =>
      withThreadLock(
        threadId,
        Effect.flatMap(requireSession(threadId), (ctx) => {
          ctx.replaced = replaced;
          return stopSessionInternal(ctx);
        }),
      );

    const listSessions: AcpAgentAdapterShape["listSessions"] = () =>
      Effect.sync(() => Array.from(sessions.values(), (c) => ({ ...c.session })));

    const hasSession: AcpAgentAdapterShape["hasSession"] = (threadId) =>
      Effect.sync(() => {
        const c = sessions.get(threadId);
        return c !== undefined && !c.stopped;
      });

    const stopAll: AcpAgentAdapterShape["stopAll"] = () =>
      Effect.forEach(sessions.values(), (ctx) => stopSessionInternal(ctx), { discard: true });

    yield* Effect.addFinalizer(() =>
      Effect.forEach(sessions.values(), (ctx) => stopSessionInternal(ctx), { discard: true }).pipe(
        Effect.tap(() => PubSub.shutdown(runtimeEventPubSub)),
      ),
    );

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        holdsMessages: true,
        ...(profile.computerWorkspace === true ? { computerWorkspace: true } : {}),
      },
      startSession,
      sendTurn,
      interruptTurn,
      readThread,
      rollbackThread,
      respondToRequest,
      respondToUserInput,
      stopSession,
      listSessions,
      hasSession,
      stopAll,
      streamEvents: Stream.fromPubSub(runtimeEventPubSub),
    } satisfies AcpAgentAdapterShape;
  });
}
