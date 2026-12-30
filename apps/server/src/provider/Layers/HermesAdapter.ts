/**
 * HermesAdapterLive — Hermes Agent (`hermes acp`) via ACP.
 *
 * Форк CursorAdapter с hermes-спецификой:
 *   - модель применяется нативным `session/set_model` двойным вызовом
 *     (см. HermesAcpSupport — защита от угона провайдера в openrouter);
 *   - режим — нативный `session/set_mode` (edit-approval политики,
 *     plan-режима нет);
 *   - cursor extension-методы (ask_question / create_plan / update_todos)
 *     отсутствуют;
 *   - project-level `.mcp.json` из cwd конвертируется в `mcpServers` для
 *     `session/new` — Hermes сам файл не читает.
 *
 * @module HermesAdapterLive
 */
import * as nodePath from "node:path";

import {
  ApprovalRequestId,
  APPROVAL_EXPIRED_DECISION,
  ASSISTANT_PROJECT_ID,
  type AssistantLlmProvider,
  type HermesSettings,
  DEFAULT_MODEL_BY_PROVIDER,
  EventId,
  type ProviderApprovalDecision,
  type ProviderContextMessage,
  type ProviderRuntimeEvent,
  type ProviderSession,
  type ProviderUserInputAnswers,
  ProviderDriverKind,
  ProviderInstanceId,
  RuntimeRequestId,
  type ThreadId,
  TurnId,
  UNO_FAST_GATEWAY_MODEL,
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
import type * as EffectAcpSchema from "effect-acp/schema";
import { readAssistantLlmProvider } from "@t3tools/shared/assistantLlm";

import { resolveAttachmentPath } from "../../attachmentStore.ts";
import type { OutsideMark } from "../../automations/outsideThreads.ts";
import { UNO_WORK_MCP_SERVER_NAME } from "../../unoWork/constants.ts";
import { hermesWorkspaceOptions, joinNotes } from "../../myComputer/computerWorkspaceHarness.ts";
import { ServerConfig } from "../../config.ts";
import {
  ProviderAdapterProcessError,
  ProviderAdapterRequestError,
  ProviderAdapterSessionNotFoundError,
  ProviderAdapterValidationError,
} from "../Errors.ts";
import { endAcpTurn, RESTARTED_MID_TURN, sessionAfterDeath } from "../startedTurn.ts";
import { acpPermissionResponse, mapAcpToAdapterError } from "../acp/AcpAdapterSupport.ts";
import { isUnoBillingFailureReply, normalizeUnoBillingErrorMessage } from "../unoBilling.ts";
import { type AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import {
  makeAcpAssistantItemEvent,
  makeAcpContentDeltaEvent,
  makeAcpPlanUpdatedEvent,
  makeAcpRequestOpenedEvent,
  makeAcpRequestResolvedEvent,
  makeAcpTokenUsageUpdatedEvent,
  makeAcpToolCallEvent,
} from "../acp/AcpCoreRuntimeEvents.ts";
import { parsePermissionRequest } from "../acp/AcpRuntimeModel.ts";
import { makeAcpNativeLoggers } from "../acp/AcpNativeLogging.ts";
import {
  applyHermesAcpModelSelection,
  buildHermesConfigYaml,
  HERMES_APPROVAL_TIMEOUT_SECONDS,
  HERMES_DISPATCHER_COMPRESSION,
  assistantPromptStamp,
  dispatcherPromptStamp,
  hermesEnvironmentHint,
  resumableSessionId,
  HERMES_DISPATCHER_DISABLED_TOOLSETS,
  HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS,
  HERMES_OUTSIDE_TEXT_NOTE,
  HERMES_DISPATCHER_MCP_TOOLS,
  HERMES_MODE_DONT_ASK,
  type HermesLlmRoute,
  applyHermesLlmRoute,
  hermesProviderIdOf,
  hermesThreadHomeLinks,
  makeHermesAcpRuntime,
  parseMcpJsonToAcpServers,
  withManagerCallerHeader,
  resolveHermesBaseModelId,
  resolveHermesModeId,
  setHermesSessionMode,
} from "../acp/HermesAcpSupport.ts";
import {
  buildAssistantContextHint,
  buildHermesHandoffPrompt,
  routingChangedNote,
  routingTable,
} from "../acp/hermesHandoff.ts";
import { repairHermesSessionHistory } from "../acp/hermesSessionRepair.ts";
import { linkThreadHome } from "../acp/hermesThreadHomeLinks.ts";
import { sharedSkillsRoot } from "../../skills/skillInstaller.ts";
import { hermesSandboxExtras } from "../../sandbox/harnessSandboxExtras.ts";
import {
  projectsChangedNote,
  projectsInPrompt,
  projectsStamp,
} from "../../assistants/projectsHint.ts";
import { lockHermesSkillHub } from "../../assistants/skillHubLock.ts";
import { type HermesAdapterShape } from "../Services/HermesAdapter.ts";
import { type EventNdjsonLogger, makeEventNdjsonLogger } from "./EventNdjsonLogger.ts";

const PROVIDER = ProviderDriverKind.make("hermes");
/** The failed turn's error when Hermes no longer knows the chat's session. */
export const HERMES_SESSION_LOST_MESSAGE =
  "Hermes lost this chat's session (it restarted); the chat starts a new one.";
const HERMES_RESUME_VERSION = 1 as const;
const HERMES_DEFAULT_MODEL = DEFAULT_MODEL_BY_PROVIDER[PROVIDER] ?? "anthropic/claude-haiku-4.5";
/**
 * После `session/cancel` даём hermes столько времени довести in-flight
 * `session/prompt` до конца. Не успел — рвём ACP-сессию: иначе prompt-лок
 * висит вечно и следующее сообщение треда встаёт в очередь навсегда.
 */
const HERMES_INTERRUPT_SETTLE_TIMEOUT_MS = 10_000;

/**
 * Hermes stops waiting for a permission answer on its own and refuses: after
 * 60 s in 0.19 (hardcoded), after `approvals.timeout` from 0.21 on (we write
 * {@link HERMES_APPROVAL_TIMEOUT_SECONDS} into config.yaml, so a person who
 * stepped away for a few minutes still finds a live card). It doesn't tell the
 * client, so the card would stay with an Allow nothing listens to and the
 * agent's "denied" would read as the person's own. We end the wait first: the
 * card closes and says what happened.
 */
export function hermesPermissionWaitMs(agentVersion: string | undefined): number {
  const [major, minor] = (agentVersion ?? "").split(".").map(Number);
  const readsApprovalTimeout = (major ?? 0) > 0 || (minor ?? 0) >= 21;
  return readsApprovalTimeout ? (HERMES_APPROVAL_TIMEOUT_SECONDS - 5) * 1_000 : 55_000;
}

export interface HermesAdapterLiveOptions {
  readonly environment?: NodeJS.ProcessEnv;
  /**
   * Env-оверлей, вычисляемый per-session по контексту треда (threadId + cwd) —
   * browser bridge выдаёт scoped-токен, привязывающий запросы харнесса
   * к его проекту.
   */
  readonly bridgeEnvironment?: (context: {
    readonly threadId?: string;
    readonly cwd?: string;
  }) => Record<string, string>;
  readonly nativeEventLogPath?: string;
  readonly nativeEventLogger?: EventNdjsonLogger;
  /**
   * Selections are honored when `modelSelection.instanceId` matches this value.
   * Defaults to the built-in instance id (`hermes`).
   */
  readonly instanceId?: typeof ProviderInstanceId.Type;
  /**
   * Optional per-session settings resolver — see CursorAdapterLiveOptions:
   * production binds settings at construction, tests pass a resolver that
   * reads the latest snapshot.
   */
  readonly resolveSettings?: Effect.Effect<HermesSettings>;
  /** Test hook — see HERMES_INTERRUPT_SETTLE_TIMEOUT_MS. */
  readonly interruptSettleTimeoutMs?: number;
  /** Test hook — see HERMES_PERMISSION_WAIT_MS. */
  readonly permissionWaitMs?: number;
  /**
   * Where this session's LLM calls go, by the `llmProvider` option of its
   * model selection (Uno gateway by default, or a key the person brought).
   * The failure is a sentence for the person ("No xAI key on this computer…").
   * Absent (tests): the static environment decides.
   */
  /**
   * This chat's MCP servers: built-in uno-work + settings.mcpServers, read per
   * session. `sandboxed`: a restricted assistant's chat — the owner's own
   * servers (their keys, their reach) stay out of it.
   */
  readonly extraMcpServers?: (context: {
    readonly threadId: string;
    readonly cwd: string;
    readonly sandboxed?: boolean;
  }) => ReadonlyArray<EffectAcpSchema.McpServer>;
  /** Tool-call timeouts (seconds) of those servers by name — written to config.yaml. */
  readonly extraMcpToolTimeoutsSec?: (context: {
    readonly threadId: string;
    readonly cwd: string;
    readonly sandboxed?: boolean;
  }) => Readonly<Record<string, number>>;
  /**
   * Whose words besides the owner's this chat holds, read at the time of the
   * call (`automations/outsideThreads.ts`). With a group's members, and in an
   * assistant's conversation with any outside text, the session gets no tools
   * of this computer and no servers but Uno's own. Absent (tests): nobody's.
   */
  readonly outsideMark?: (threadId: string) => Effect.Effect<OutsideMark>;
  readonly resolveLlmRoute?: (input: {
    readonly threadId: ThreadId;
    readonly provider: AssistantLlmProvider;
  }) => Effect.Effect<HermesLlmRoute, string>;
  /**
   * Whether this session's Hermes must not install skills from its public
   * hubs (ClawHub & co.). An assistant workspace is always locked; this adds
   * whole computers (an assistant's own computer). Absent: workspace only.
   */
  readonly lockSkillHub?: (context: {
    readonly threadId: string;
    readonly cwd: string;
  }) => Effect.Effect<boolean>;
  /**
   * The account has the new assistants (console ASSISTANTS_MVP): only then is
   * an assistant workspace's hub closed. Without it the computer's assistant
   * keeps its 0.0.105 behaviour. Absent (tests): on.
   */
  readonly assistantsEnabled?: Effect.Effect<boolean>;
  /**
   * An assistant's duties and rules from its team record, by its project id
   * (`assistants/profileHint.ts`), for its session's system prompt. Absent
   * (tests): only its files.
   */
  readonly assistantProfile?: (projectId: string) => Effect.Effect<string | null>;
  /**
   * The projects an assistant manages, by its project id
   * (`assistants/projectsHint.ts`), for its session's system prompt; read
   * again on every turn, so a new project reaches a running session. Absent
   * (tests): none.
   */
  readonly assistantProjects?: (projectId: string) => Effect.Effect<string | null>;
}

/** Marker of an assistant workspace (AssistantService): its NOTES.md is the assistant's memory. */
export const ASSISTANT_WORKSPACE_MARKER = ".uno-assistant.json";

/** `{"projectId": "assistant-…"}` in the folder's marker, or null. */
export function assistantProjectIdOfMarker(raw: string): string | null {
  try {
    const parsed = JSON.parse(raw) as { projectId?: unknown };
    return typeof parsed.projectId === "string" && parsed.projectId.startsWith("assistant-")
      ? parsed.projectId
      : null;
  } catch {
    return null;
  }
}
/** The assistant's own MCP server in its workspace `.mcp.json` (manager/mcp.ts). */
const MANAGER_MCP_SERVER_NAME = "uno-manager";
/** `MANAGER_WAIT_MAX_TIMEOUT_SEC` (contracts/manager.ts): the longest wait_for_thread. */
const MANAGER_WAIT_MAX_TIMEOUT_SEC = 3_600;
const ASSISTANT_NOTES_FILE = "NOTES.md";

/** The `session/prompt` currently holding the thread's prompt lock. */
interface InFlightPrompt {
  readonly turnId: TurnId;
  /** Completing it makes sendTurn drop the prompt and release the lock. */
  readonly abort: Deferred.Deferred<void>;
  /** Completed once the prompt finished, failed or was aborted. */
  readonly settled: Deferred.Deferred<void>;
}

interface PendingApproval {
  readonly decision: Deferred.Deferred<ProviderApprovalDecision>;
  readonly kind: string | "unknown";
}

interface HermesSessionContext {
  readonly threadId: ThreadId;
  session: ProviderSession;
  readonly scope: Scope.Closeable;
  readonly acp: AcpSessionRuntimeShape;
  readonly sessionId: string;
  notificationFiber: Fiber.Fiber<void, never> | undefined;
  readonly pendingApprovals: Map<ApprovalRequestId, PendingApproval>;
  readonly turns: Array<{ id: TurnId; items: Array<unknown> }>;
  lastPlanFingerprint: string | undefined;
  /** Последняя применённая пара (model, mode) — чтобы не гонять двойной set_model на каждый turn. */
  lastAppliedModel: string | undefined;
  lastAppliedModeId: string | undefined;
  /** Hermes' own version (`initialize`): what it does with an unanswered request. */
  readonly agentVersion: string | undefined;
  /** The person chose "Always allow" on a file edit in this session. */
  editsAllowedForSession: boolean;
  /** The turn a prompt is running for; undefined between turns. */
  activeTurnId: TurnId | undefined;
  /**
   * The last turn started on this session. Updates Hermes sends after its
   * prompt returned (the segment close, a late chunk) still belong to it.
   */
  lastTurnId: TurnId | undefined;
  /** The prompt holding the prompt lock (interruptTurn may have to drop it). */
  inFlightPrompt: InFlightPrompt | undefined;
  stopped: boolean;
  /** Stopped to make way for a new session of the same chat. */
  replaced: boolean;
  /**
   * Why this session takes no more messages: its process ended by itself,
   * ignored Stop, or lost the session. The next message starts a new one
   * (`hasSession`), and the one that waited here goes there too.
   */
  spent: string | undefined;
  /** How many times the person pressed Stop: a turn that saw it change was stopped, not broken. */
  stops: number;
  /** LLM provider the hermes process was started with (env is per process). */
  readonly llmProvider: AssistantLlmProvider;
  /** Hermes' own provider id of that process (`openai-api`, `openai-codex`, the Claude plugin). */
  readonly hermesProvider: string;
  /**
   * The session starts empty (not resumed) — its first prompt carries the
   * chat's visible history (hermesHandoff.ts). Cleared after that prompt.
   */
  handoffPending: boolean;
  /** NOTES.md went into this session's system prompt (assistantContextHint): no second copy. */
  readonly notesInSystemPrompt: boolean;
  /**
   * The ROUTING.md table the model last saw (system prompt or a turn); null
   * outside an assistant folder. A changed file rides along the next turn.
   */
  routingSeen: string | null | undefined;
  /**
   * The "Your projects" block the model last saw (system prompt or a turn);
   * undefined outside an assistant folder. A changed list rides along the
   * next turn.
   */
  projectsSeen: string | null | undefined;
  /**
   * Whether the folder is an assistant's own: there any outside text closes
   * the tools, not only a group's members ({@link closedToOutsiders}).
   */
  readonly inAssistantWorkspace: boolean;
  /**
   * Built with all its tools, for the owner alone: once the chat holds other
   * people's words it is not used again (`hasSession`).
   */
  readonly ownerOnly: boolean;
  /** The last turn that has streamed assistant text (the 402 check looks at a turn's first text only). */
  replyTextTurnId: TurnId | undefined;
  /** The last turn whose `turn.completed` has gone out. */
  completedTurnId: TurnId | undefined;
  /**
   * The Uno gateway refused a turn for billing (Hermes relays that as the
   * turn's reply, `HTTP 402: …`). `ready` resolves once the human message
   * has been emitted, so the turn can fail right after it.
   */
  billingFailure:
    | { readonly turnId: TurnId; readonly message: string; readonly ready: Promise<void> }
    | undefined;
}

/** The turn an update from Hermes belongs to: the running one, else the last one. */
function eventTurnId(ctx: HermesSessionContext | undefined): TurnId | undefined {
  return ctx === undefined ? undefined : (ctx.activeTurnId ?? ctx.lastTurnId);
}

function settlePendingApprovalsAsCancelled(
  pendingApprovals: ReadonlyMap<ApprovalRequestId, PendingApproval>,
): Effect.Effect<void> {
  const pendingEntries = Array.from(pendingApprovals.values());
  return Effect.forEach(
    pendingEntries,
    (pending) => Deferred.succeed(pending.decision, "cancel").pipe(Effect.ignore),
    {
      discard: true,
    },
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseHermesResume(
  raw: unknown,
): { sessionId: string; promptStamp?: string; projectsStamp?: string } | undefined {
  if (!isRecord(raw)) return undefined;
  if (raw.schemaVersion !== HERMES_RESUME_VERSION) return undefined;
  if (typeof raw.sessionId !== "string" || !raw.sessionId.trim()) return undefined;
  return {
    sessionId: raw.sessionId.trim(),
    ...(typeof raw.promptStamp === "string" ? { promptStamp: raw.promptStamp } : {}),
    ...(typeof raw.projectsStamp === "string" ? { projectsStamp: raw.projectsStamp } : {}),
  };
}

function selectAutoApprovedPermissionOption(
  request: EffectAcpSchema.RequestPermissionRequest,
): string | undefined {
  const allowAlwaysOption = request.options.find((option) => option.kind === "allow_always");
  if (typeof allowAlwaysOption?.optionId === "string" && allowAlwaysOption.optionId.trim()) {
    return allowAlwaysOption.optionId.trim();
  }

  const allowOnceOption = request.options.find((option) => option.kind === "allow_once");
  if (typeof allowOnceOption?.optionId === "string" && allowOnceOption.optionId.trim()) {
    return allowOnceOption.optionId.trim();
  }

  return undefined;
}

export function makeHermesAdapter(
  hermesSettings: HermesSettings,
  options?: HermesAdapterLiveOptions,
) {
  return Effect.gen(function* () {
    const boundInstanceId = options?.instanceId ?? ProviderInstanceId.make("hermes");
    const interruptSettleTimeoutMs =
      options?.interruptSettleTimeoutMs ?? HERMES_INTERRUPT_SETTLE_TIMEOUT_MS;
    const fileSystem = yield* FileSystem.FileSystem;
    const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const serverConfig = yield* Effect.service(ServerConfig);
    const nativeEventLogger =
      options?.nativeEventLogger ??
      (options?.nativeEventLogPath !== undefined
        ? yield* makeEventNdjsonLogger(options.nativeEventLogPath, {
            stream: "native",
          })
        : undefined);
    const managedNativeEventLogger =
      options?.nativeEventLogger === undefined ? nativeEventLogger : undefined;

    const sessions = new Map<ThreadId, HermesSessionContext>();
    const threadLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    // Отдельные локи для session/prompt: prompt держит пермит минуты, а
    // threadLocks должны оставаться свободными для stopSession/startSession.
    const promptLocksRef = yield* SynchronizedRef.make(new Map<string, Semaphore.Semaphore>());
    const runtimeEventPubSub = yield* PubSub.unbounded<ProviderRuntimeEvent>();

    const nowIso = Effect.map(DateTime.now, DateTime.formatIso);
    const nextEventId = Effect.map(Random.nextUUIDv4, (id) => EventId.make(id));
    const makeEventStamp = () => Effect.all({ eventId: nextEventId, createdAt: nowIso });

    const offerRuntimeEvent = (event: ProviderRuntimeEvent) =>
      PubSub.publish(runtimeEventPubSub, event).pipe(Effect.asVoid);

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

    /**
     * Hermes ends a turn the Uno gateway refused for billing with the error as
     * the turn's reply — `HTTP 402: <gateway message>` (hermes
     * conversation_loop.py, non-retryable client error → final_response) —
     * and a normal end_turn. Show the human sentence in its place and finalize
     * it as the turn's message right away (the Telegram relay reads that
     * message once the turn is over); sendTurn then fails the turn as
     * billing_error, which brings up the chat's top-up banner.
     */
    const emitBillingFailureReply = (input: {
      readonly ctx: HermesSessionContext;
      readonly turnId: TurnId;
      readonly itemId: string | undefined;
      readonly message: string;
      readonly detail: string;
      readonly rawPayload: unknown;
      readonly lateForTurn: boolean;
    }) =>
      Effect.gen(function* () {
        const { ctx, turnId } = input;
        yield* Effect.logWarning("hermes turn refused by the Uno gateway for billing", {
          threadId: ctx.threadId,
          turnId,
          detail: input.detail.slice(0, 300),
        });
        yield* offerRuntimeEvent(
          makeAcpContentDeltaEvent({
            stamp: yield* makeEventStamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId,
            ...(input.itemId ? { itemId: input.itemId } : {}),
            text: input.message,
            rawPayload: input.rawPayload,
          }),
        );
        if (input.itemId) {
          yield* offerRuntimeEvent(
            makeAcpAssistantItemEvent({
              stamp: yield* makeEventStamp(),
              provider: PROVIDER,
              threadId: ctx.threadId,
              turnId,
              itemId: input.itemId,
              lifecycle: "item.completed",
            }),
          );
        }
        if (input.lateForTurn) {
          yield* offerRuntimeEvent({
            type: "runtime.error",
            ...(yield* makeEventStamp()),
            provider: PROVIDER,
            threadId: ctx.threadId,
            payload: { message: input.message, class: "billing_error", detail: input.detail },
          });
        }
      });

    const emitPlanUpdate = (
      ctx: HermesSessionContext,
      payload: {
        readonly explanation?: string | null;
        readonly plan: ReadonlyArray<{
          readonly step: string;
          readonly status: "pending" | "inProgress" | "completed";
        }>;
      },
      rawPayload: unknown,
      method: string,
    ) =>
      Effect.gen(function* () {
        const fingerprint = `${eventTurnId(ctx) ?? "no-turn"}:${JSON.stringify(payload)}`;
        if (ctx.lastPlanFingerprint === fingerprint) {
          return;
        }
        ctx.lastPlanFingerprint = fingerprint;
        yield* offerRuntimeEvent(
          makeAcpPlanUpdatedEvent({
            stamp: yield* makeEventStamp(),
            provider: PROVIDER,
            threadId: ctx.threadId,
            turnId: eventTurnId(ctx),
            payload,
            source: "acp.jsonrpc",
            method,
            rawPayload,
          }),
        );
      });

    const requireSession = (
      threadId: ThreadId,
    ): Effect.Effect<HermesSessionContext, ProviderAdapterSessionNotFoundError> => {
      const ctx = sessions.get(threadId);
      if (!ctx || ctx.stopped) {
        return Effect.fail(
          new ProviderAdapterSessionNotFoundError({ provider: PROVIDER, threadId }),
        );
      }
      return Effect.succeed(ctx);
    };

    const stopSessionInternal = (ctx: HermesSessionContext) =>
      Effect.gen(function* () {
        if (ctx.stopped) return;
        ctx.stopped = true;
        yield* settlePendingApprovalsAsCancelled(ctx.pendingApprovals);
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
            exitKind: "graceful",
            ...(ctx.replaced ? { replaced: true } : {}),
          },
        });
      });

    /**
     * Применяет model+mode к сессии, пропуская уже применённые значения.
     * Модель — двойной `session/set_model`, режим — `session/set_mode`.
     */
    /**
     * Hermes offers an edit only Allow and Deny, so "Always allow" on a file
     * would be one more single Allow and the next edit would ask again. The
     * standing permission is its `dont_ask` mode: every edit of this session
     * except sensitive paths (.env, keys, .git), which keep asking. Commands
     * have their own "Allow for session" option and need nothing here.
     */
    const allowEditsForSession = (ctx: HermesSessionContext, requestKind: string) =>
      Effect.gen(function* () {
        if (requestKind !== "edit" || ctx.editsAllowedForSession) return;
        ctx.editsAllowedForSession = true;
        yield* setHermesSessionMode({
          runtime: ctx.acp,
          sessionId: ctx.sessionId,
          modeId: HERMES_MODE_DONT_ASK,
          mapError: (cause) =>
            mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/set_mode", cause),
        });
        ctx.lastAppliedModeId = HERMES_MODE_DONT_ASK;
      }).pipe(
        Effect.catch((cause) =>
          Effect.logWarning("hermes: could not keep edits allowed for the session").pipe(
            Effect.annotateLogs({ cause: cause.message }),
          ),
        ),
      );

    const applyHermesSessionConfiguration = (input: {
      readonly ctx: HermesSessionContext;
      readonly model: string | undefined;
    }) =>
      Effect.gen(function* () {
        const ctx = input.ctx;
        const model = resolveHermesBaseModelId(input.model) ?? HERMES_DEFAULT_MODEL;
        if (ctx.lastAppliedModel !== model) {
          yield* applyHermesAcpModelSelection({
            runtime: ctx.acp,
            sessionId: ctx.sessionId,
            model,
            hermesProvider: ctx.hermesProvider,
            mapError: (cause) =>
              mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/set_model", cause),
          });
          ctx.lastAppliedModel = model;
        }

        const modeId = ctx.editsAllowedForSession
          ? HERMES_MODE_DONT_ASK
          : resolveHermesModeId(ctx.session.runtimeMode);
        if (ctx.lastAppliedModeId !== modeId) {
          yield* setHermesSessionMode({
            runtime: ctx.acp,
            sessionId: ctx.sessionId,
            modeId,
            mapError: (cause) =>
              mapAcpToAdapterError(PROVIDER, ctx.threadId, "session/set_mode", cause),
          });
          ctx.lastAppliedModeId = modeId;
        }
        return model;
      });

    /** The session goes without the owner's tools ({@link HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS}). */
    const closedToOutsiders = (threadId: string, assistantWorkspace: boolean) =>
      (options?.outsideMark?.(threadId) ?? Effect.succeed(null)).pipe(
        Effect.map((mark) => mark === "members" || (mark === "text" && assistantWorkspace)),
      );

    const startSession: HermesAdapterShape["startSession"] = (input) =>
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

          const cwd = nodePath.resolve(input.cwd.trim());
          const hermesModelSelection =
            input.modelSelection?.instanceId === boundInstanceId ? input.modelSelection : undefined;
          const existing = sessions.get(input.threadId);
          if (existing && !existing.stopped) {
            existing.replaced = true;
            yield* stopSessionInternal(existing);
          }

          const pendingApprovals = new Map<ApprovalRequestId, PendingApproval>();
          const sessionScope = yield* Scope.make("sequential");
          let sessionScopeTransferred = false;
          yield* Effect.addFinalizer(() =>
            sessionScopeTransferred ? Effect.void : Scope.close(sessionScope, Exit.void),
          );
          let ctx!: HermesSessionContext;

          const resumeCursor = parseHermesResume(input.resumeCursor);
          const acpNativeLoggers = makeAcpNativeLoggers({
            nativeEventLogger,
            provider: PROVIDER,
            threadId: input.threadId,
          });

          const effectiveHermesSettings = options?.resolveSettings
            ? yield* options.resolveSettings
            : hermesSettings;

          const llmProvider = readAssistantLlmProvider(hermesModelSelection);
          const llmRoute = options?.resolveLlmRoute
            ? yield* options
                .resolveLlmRoute({ threadId: input.threadId, provider: llmProvider })
                .pipe(
                  Effect.mapError(
                    (detail) =>
                      new ProviderAdapterProcessError({
                        provider: PROVIDER,
                        threadId: input.threadId,
                        detail,
                      }),
                  ),
                )
            : undefined;

          // Hermes не читает project-level .mcp.json — передаём его содержимое
          // (например uno-manager воркспейса ассистента) через session/new.
          const mcpJsonRaw = yield* fileSystem
            .readFileString(nodePath.join(cwd, ".mcp.json"))
            .pipe(Effect.orElseSucceed(() => ""));
          // The workspace's own servers (the assistant's uno-manager) win over
          // the owner's custom ones (settings.mcpServers) of the same name.
          // The assistant's uno-manager learns which of its conversations
          // calls (work it hands off is reported back there).
          const inAssistantWorkspace = yield* fileSystem
            .exists(nodePath.join(cwd, ASSISTANT_WORKSPACE_MARKER))
            .pipe(Effect.orElseSucceed(() => false));
          // People the owner let in write here (a group's members). Hermes
          // calls any server without a question: only Uno's own two stay,
          // they know whose words the chat holds.
          const withOutsiders = yield* closedToOutsiders(input.threadId, inAssistantWorkspace);
          const allowedServer = (server: EffectAcpSchema.McpServer) =>
            !withOutsiders ||
            (inAssistantWorkspace && server.name === MANAGER_MCP_SERVER_NAME) ||
            server.name === UNO_WORK_MCP_SERVER_NAME;
          const withoutOwnersServers = input.harnessSandbox !== undefined || withOutsiders;
          const workspaceMcpServers = withManagerCallerHeader(
            mcpJsonRaw ? parseMcpJsonToAcpServers(mcpJsonRaw) : [],
            MANAGER_MCP_SERVER_NAME,
            input.threadId,
          ).filter(allowedServer);
          const workspaceMcpNames = new Set(workspaceMcpServers.map((server) => server.name));
          const mcpServers = [
            ...workspaceMcpServers,
            ...(
              options?.extraMcpServers?.({
                threadId: input.threadId,
                cwd,
                sandboxed: withoutOwnersServers,
              }) ?? []
            ).filter((server) => allowedServer(server) && !workspaceMcpNames.has(server.name)),
          ];

          // Per-thread HERMES_HOME: серверы MCP и дефолтная модель зашиваются
          // в config.yaml — так `mcp-*` toolsets переживают agent-rebuild на
          // session/set_model (ACP-переданные mcpServers его НЕ переживают),
          // а state.db не делится между конкурентными hermes-процессами.
          // Resume находит сессию: тот же thread → тот же home.
          const baseHermesHome =
            options?.environment?.HERMES_HOME ??
            nodePath.join(serverConfig.stateDir, `hermes-home-${boundInstanceId}`);
          const threadHermesHome = nodePath.join(baseHermesHome, "threads", input.threadId);
          const configuredModel =
            resolveHermesBaseModelId(hermesModelSelection?.model) ?? HERMES_DEFAULT_MODEL;
          // SOUL.md / USER.md / the newest NOTES.md in the system prompt: a
          // status or dispatch turn needs no file reads (assistantContextHint).
          // The projects it manages go there too, with their folders: where
          // a hand-off goes is known from the first message (projectsHint.ts).
          // undefined: not an assistant, or a daemon without the projects
          // service — nothing is tracked.
          const assistantProjects =
            inAssistantWorkspace && options?.assistantProjects
              ? yield* readAssistantProjects(cwd)
              : undefined;
          const assistantContext = inAssistantWorkspace
            ? yield* readAssistantContext(cwd, assistantProjects ?? null)
            : null;
          // The Uno chat is a dispatcher: no terminal, files, browser or web
          // of its own (HERMES_DISPATCHER_DISABLED_TOOLSETS). Other
          // assistants keep Hermes' tools.
          const dispatcherOnly =
            inAssistantWorkspace && (yield* readMarkerProjectId(cwd)) === ASSISTANT_PROJECT_ID;
          // Any assistant's session is resumed only when built as now: its
          // system prompt is frozen, so other instructions (or a prompt from
          // before its own files reached it) mean a fresh session.
          const assistantAgentsMd = inAssistantWorkspace
            ? yield* fileSystem
                .readFileString(nodePath.join(cwd, "AGENTS.md"))
                .pipe(Effect.orElseSucceed(() => ""))
            : "";
          const promptStamp = dispatcherOnly
            ? dispatcherPromptStamp(assistantAgentsMd)
            : inAssistantWorkspace
              ? assistantPromptStamp(assistantAgentsMd, withOutsiders)
              : undefined;
          const resumeSessionId = resumableSessionId(resumeCursor, promptStamp);
          if (resumeCursor !== undefined && resumeSessionId === undefined) {
            yield* Effect.logInfo(
              "hermes: the assistant's instructions or tools changed — a fresh session",
              { threadId: input.threadId, dispatcherOnly },
            );
          }
          const hermesProvider = hermesProviderIdOf(llmRoute);
          const workspace = input.computerWorkspace
            ? hermesWorkspaceOptions(input.computerWorkspace)
            : null;
          // This session's own block for the system prompt: an assistant's
          // files and projects, a project on the person's computer.
          const ownHint = joinNotes(
            assistantContext?.hint,
            workspace?.note,
            withOutsiders && !dispatcherOnly ? HERMES_OUTSIDE_TEXT_NOTE : undefined,
          );
          yield* fileSystem.makeDirectory(threadHermesHome, { recursive: true }).pipe(
            Effect.andThen(
              fileSystem.writeFileString(
                nodePath.join(threadHermesHome, "config.yaml"),
                buildHermesConfigYaml({
                  model: configuredModel,
                  provider: hermesProvider,
                  mcpServers,
                  mcpToolTimeoutSec: {
                    // The assistant's wait_for_thread blocks for up to an hour;
                    // Hermes' own default would cut it at 300 s.
                    ...(workspaceMcpNames.has(MANAGER_MCP_SERVER_NAME)
                      ? { [MANAGER_MCP_SERVER_NAME]: MANAGER_WAIT_MAX_TIMEOUT_SEC + 60 }
                      : {}),
                    ...options?.extraMcpToolTimeoutsSec?.({
                      threadId: input.threadId,
                      cwd,
                      sandboxed: withoutOwnersServers,
                    }),
                  },
                  skillsExternalDirs: [sharedSkillsRoot()],
                  ...(ownHint !== undefined ? { environmentHint: ownHint } : {}),
                  // The project is on the person's computer: Hermes' own
                  // terminal and files off, uno-work's workspace_* tools there.
                  // With people the owner let in: off as well.
                  ...((workspace || withOutsiders) && !dispatcherOnly
                    ? {
                        disabledToolsets: [
                          ...new Set([
                            ...(workspace?.disabledToolsets ?? []),
                            ...(withOutsiders ? HERMES_OUTSIDE_TEXT_DISABLED_TOOLSETS : []),
                          ]),
                        ],
                      }
                    : {}),
                  ...(dispatcherOnly
                    ? {
                        disabledToolsets: HERMES_DISPATCHER_DISABLED_TOOLSETS,
                        mcpToolsInclude: HERMES_DISPATCHER_MCP_TOOLS,
                        compression: HERMES_DISPATCHER_COMPRESSION,
                      }
                    : {}),
                  speechToText: llmProvider === "uno",
                  // Hermes' own session titles off the chat model (see
                  // HERMES_TITLE_GENERATION_TIMEOUT_SECONDS). A brought key
                  // keeps the default: its provider may not serve uno/fast.
                  ...(llmProvider === "uno" ? { sideTaskModel: UNO_FAST_GATEWAY_MODEL } : {}),
                }),
              ),
            ),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: `Failed to prepare HERMES_HOME: ${cause.message}`,
                  cause,
                }),
            ),
          );

          // What the chat's home borrows from the shared one: Hermes' runtime
          // (≥ 0.21), the assistant's ChatGPT sign-in, the Claude plugin.
          yield* Effect.tryPromise(() =>
            linkThreadHome(
              hermesThreadHomeLinks({
                provider: llmProvider,
                threadHome: threadHermesHome,
                sharedHome: baseHermesHome,
                join: nodePath.join,
              }),
            ),
          ).pipe(
            Effect.catch((cause) =>
              Effect.logWarning("hermes thread home links failed").pipe(
                Effect.annotateLogs({ threadId: input.threadId, cause: String(cause) }),
              ),
            ),
          );

          // Skills for assistants come only from the Uno catalog: close
          // Hermes' own hub (ClawHub & co.) in this HERMES_HOME.
          const lockHub =
            (inAssistantWorkspace &&
              (options?.assistantsEnabled ? yield* options.assistantsEnabled : true)) ||
            (options?.lockSkillHub
              ? yield* options.lockSkillHub({ threadId: input.threadId, cwd })
              : false);
          if (lockHub) {
            yield* Effect.tryPromise(() => lockHermesSkillHub(threadHermesHome)).pipe(
              Effect.tap((outcome) =>
                outcome === "already-locked"
                  ? Effect.void
                  : Effect.logInfo("hermes skills hub locked for an assistant").pipe(
                      Effect.annotateLogs({ threadId: input.threadId, outcome }),
                    ),
              ),
              Effect.catch((cause) =>
                Effect.logWarning("hermes skills hub lock failed").pipe(
                  Effect.annotateLogs({ threadId: input.threadId, cause: String(cause) }),
                ),
              ),
            );
          }

          // A turn that died mid-API-call can leave a duplicated tool-call row
          // behind; replaying it bricks the thread on `400 assistant message
          // must not be empty`. Heal it while the database is ours — the
          // hermes process for this thread is not up yet.
          yield* repairHermesSessionHistory(threadHermesHome);

          const baseEnvironment = {
            ...options?.environment,
            ...options?.bridgeEnvironment?.({ threadId: input.threadId, cwd }),
          };
          const environmentHintEnv = hermesEnvironmentHint({
            brief: baseEnvironment.HERMES_ENVIRONMENT_HINT,
            own: dispatcherOnly ? assistantContext?.hint : ownHint,
            dispatcherOnly,
          });
          const sessionEnvironment = {
            // The route wins over the static gateway env and the app label of
            // the bridge overlay: it already carries the right base URL (or,
            // on a subscription, takes the gateway key out).
            ...(llmRoute ? applyHermesLlmRoute(baseEnvironment, llmRoute) : baseEnvironment),
            HERMES_HOME: threadHermesHome,
            // Hermes has one embedder slot and the env wins over config.yaml's
            // `agent.environment_hint`: the session's own block rides in the
            // env too, or it never reaches the model (hermesEnvironmentHint).
            // The dispatcher hands work off: the 14k-character Uno Work brief
            // (apps, widgets, sites…) is for the chats that do it, so its own
            // files go in instead of the brief; others get both.
            ...(environmentHintEnv !== undefined
              ? { HERMES_ENVIRONMENT_HINT: environmentHintEnv }
              : {}),
          };
          // A restricted assistant's chat: `hermes acp` in the sandbox with this
          // chat's home and the shared one it links into; on the person's
          // Claude plan Hermes runs Claude Code, so Claude's state comes too.
          const sandbox = input.harnessSandbox
            ? {
                plan: input.harnessSandbox,
                extras: hermesSandboxExtras({
                  threadHome: threadHermesHome,
                  sharedHome: baseHermesHome,
                  skillsDirs: [sharedSkillsRoot(input.harnessSandbox.home)],
                  ...(llmProvider === "claude"
                    ? {
                        claude: {
                          claudeHome: input.harnessSandbox.home,
                          workDirs: input.harnessSandbox.writableDirs,
                        },
                      }
                    : {}),
                }),
              }
            : undefined;
          const acp = yield* makeHermesAcpRuntime({
            hermesSettings: effectiveHermesSettings,
            hermesProvider,
            ...(sandbox ? { sandbox } : {}),
            ...(Object.keys(sessionEnvironment).length > 0
              ? { environment: sessionEnvironment }
              : {}),
            childProcessSpawner,
            cwd,
            ...(resumeSessionId ? { resumeSessionId } : {}),
            ...(mcpServers.length > 0 ? { mcpServers } : {}),
            clientInfo: { name: "t3-code", version: "0.0.0" },
            ...acpNativeLoggers,
          }).pipe(
            Effect.provideService(Scope.Scope, sessionScope),
            Effect.mapError(
              (cause) =>
                new ProviderAdapterProcessError({
                  provider: PROVIDER,
                  threadId: input.threadId,
                  detail: cause.message,
                  cause,
                }),
            ),
          );
          const started = yield* Effect.gen(function* () {
            yield* acp.handleRequestPermission((params) =>
              Effect.gen(function* () {
                yield* logNative(input.threadId, "session/request_permission", params);
                if (input.runtimeMode === "full-access") {
                  const autoApprovedOptionId = selectAutoApprovedPermissionOption(params);
                  if (autoApprovedOptionId !== undefined) {
                    return {
                      outcome: {
                        outcome: "selected" as const,
                        optionId: autoApprovedOptionId,
                      },
                    };
                  }
                }
                const permissionRequest = parsePermissionRequest(params);
                const requestId = ApprovalRequestId.make(crypto.randomUUID());
                const runtimeRequestId = RuntimeRequestId.make(requestId);
                const decision = yield* Deferred.make<ProviderApprovalDecision>();
                pendingApprovals.set(requestId, {
                  decision,
                  kind: permissionRequest.kind,
                });
                yield* offerRuntimeEvent(
                  makeAcpRequestOpenedEvent({
                    stamp: yield* makeEventStamp(),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: eventTurnId(ctx),
                    requestId: runtimeRequestId,
                    permissionRequest,
                    detail: permissionRequest.detail ?? JSON.stringify(params).slice(0, 2000),
                    args: params,
                    source: "acp.jsonrpc",
                    method: "session/request_permission",
                    rawPayload: params,
                  }),
                );
                const answered = yield* Deferred.await(decision).pipe(
                  Effect.timeoutOption(
                    options?.permissionWaitMs ?? hermesPermissionWaitMs(ctx?.agentVersion),
                  ),
                );
                pendingApprovals.delete(requestId);
                if (Option.getOrUndefined(answered) === "acceptForSession") {
                  yield* allowEditsForSession(ctx, permissionRequest.kind);
                }
                yield* offerRuntimeEvent(
                  makeAcpRequestResolvedEvent({
                    stamp: yield* makeEventStamp(),
                    provider: PROVIDER,
                    threadId: input.threadId,
                    turnId: eventTurnId(ctx),
                    requestId: runtimeRequestId,
                    permissionRequest,
                    decision: Option.getOrElse(
                      answered,
                      (): ProviderApprovalDecision | typeof APPROVAL_EXPIRED_DECISION =>
                        APPROVAL_EXPIRED_DECISION,
                    ),
                  }),
                );
                return acpPermissionResponse(
                  params,
                  Option.getOrElse(answered, (): ProviderApprovalDecision => "cancel"),
                );
              }),
            );
            return yield* acp.start();
          }).pipe(
            Effect.mapError((error) =>
              mapAcpToAdapterError(PROVIDER, input.threadId, "session/start", error),
            ),
          );

          // The projects in this session's system prompt. Hermes froze the
          // prompt when the session was created: one that came back holds
          // the list it was built with (its cursor's stamp) — none at all
          // when it dates from before the list. The cursor keeps that stamp.
          const resumed = resumeSessionId !== undefined && started.sessionId === resumeSessionId;
          const promptProjectsStamp =
            assistantProjects === undefined
              ? undefined
              : resumed
                ? resumeCursor?.projectsStamp
                : projectsStamp(assistantProjects);

          const now = yield* nowIso;
          const session: ProviderSession = {
            provider: PROVIDER,
            providerInstanceId: boundInstanceId,
            status: "ready",
            runtimeMode: input.runtimeMode,
            cwd,
            model: hermesModelSelection?.model,
            threadId: input.threadId,
            resumeCursor: {
              schemaVersion: HERMES_RESUME_VERSION,
              sessionId: started.sessionId,
              ...(promptStamp !== undefined ? { promptStamp } : {}),
              ...(promptProjectsStamp !== undefined ? { projectsStamp: promptProjectsStamp } : {}),
            },
            createdAt: now,
            updatedAt: now,
          };

          ctx = {
            threadId: input.threadId,
            session,
            scope: sessionScope,
            acp,
            sessionId: started.sessionId,
            notificationFiber: undefined,
            pendingApprovals,
            turns: [],
            lastPlanFingerprint: undefined,
            // Свежая сессия стартует на модели из config.yaml — начальный
            // set_model не нужен. При resume hermes восстанавливает модель
            // из своей БД сессий, поэтому форсим один set_model-проход.
            lastAppliedModel: resumeSessionId ? undefined : configuredModel,
            lastAppliedModeId: undefined,
            agentVersion: started.initializeResult.agentInfo?.version,
            editsAllowedForSession: false,
            activeTurnId: undefined,
            lastTurnId: undefined,
            inFlightPrompt: undefined,
            stopped: false,
            replaced: false,
            spent: undefined,
            stops: 0,
            llmProvider,
            hermesProvider,
            handoffPending: resumeSessionId === undefined || started.sessionId !== resumeSessionId,
            notesInSystemPrompt: assistantContext?.withNotes ?? false,
            routingSeen: inAssistantWorkspace
              ? routingTable(
                  yield* fileSystem
                    .readFileString(nodePath.join(cwd, "ROUTING.md"))
                    .pipe(Effect.orElseSucceed(() => "")),
                )
              : undefined,
            // A session that came back with another list (or none) in its
            // prompt gets the list of now with its first message.
            projectsSeen:
              assistantProjects === undefined
                ? undefined
                : projectsInPrompt({
                    current: assistantProjects,
                    resumed,
                    resumedStamp: resumeCursor?.projectsStamp,
                  }),
            inAssistantWorkspace,
            ownerOnly: !withOutsiders,
            replyTextTurnId: undefined,
            completedTurnId: undefined,
            billingFailure: undefined,
          };

          yield* applyHermesSessionConfiguration({
            ctx,
            model: hermesModelSelection?.model,
          });

          const nf = yield* Stream.runDrain(
            Stream.mapEffect(acp.getEvents(), (event) =>
              Effect.gen(function* () {
                switch (event._tag) {
                  case "ModeChanged":
                    return;
                  case "UsageUpdated":
                    if (event.usedTokens <= 0) return;
                    yield* offerRuntimeEvent(
                      makeAcpTokenUsageUpdatedEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: eventTurnId(ctx),
                        usage: {
                          usedTokens: event.usedTokens,
                          ...(event.maxTokens !== undefined ? { maxTokens: event.maxTokens } : {}),
                        },
                        method: "session/update",
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  case "AssistantItemStarted":
                    yield* offerRuntimeEvent(
                      makeAcpAssistantItemEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: eventTurnId(ctx),
                        itemId: event.itemId,
                        lifecycle: "item.started",
                      }),
                    );
                    return;
                  case "AssistantItemCompleted":
                    yield* offerRuntimeEvent(
                      makeAcpAssistantItemEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: eventTurnId(ctx),
                        itemId: event.itemId,
                        lifecycle: "item.completed",
                      }),
                    );
                    return;
                  case "PlanUpdated":
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    yield* emitPlanUpdate(ctx, event.payload, event.rawPayload, "session/update");
                    return;
                  case "ToolCallUpdated":
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    yield* offerRuntimeEvent(
                      makeAcpToolCallEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: eventTurnId(ctx),
                        toolCall: event.toolCall,
                        rawPayload: event.rawPayload,
                      }),
                    );
                    return;
                  case "ReasoningDelta": {
                    const turnId = eventTurnId(ctx);
                    if (turnId === undefined) return;
                    yield* offerRuntimeEvent(
                      makeAcpContentDeltaEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId,
                        ...(event.itemId ? { itemId: event.itemId } : {}),
                        text: event.text,
                        rawPayload: event.rawPayload,
                        streamKind: "reasoning_text",
                      }),
                    );
                    return;
                  }
                  case "ContentDelta": {
                    yield* logNative(ctx.threadId, "session/update", event.rawPayload);
                    // Synchronous from here to the first yield: sendTurn reads
                    // and writes the same fields and must not interleave.
                    const turnId = eventTurnId(ctx);
                    const firstTextOfTurn =
                      turnId !== undefined &&
                      ctx.replyTextTurnId !== turnId &&
                      event.text.trim().length > 0;
                    if (firstTextOfTurn) ctx.replyTextTurnId = turnId;
                    if (
                      firstTextOfTurn &&
                      ctx.llmProvider === "uno" &&
                      isUnoBillingFailureReply(event.text)
                    ) {
                      const message = normalizeUnoBillingErrorMessage(event.text);
                      // The turn already reported completed (the prompt
                      // returned before this chunk was handled): no turn to
                      // fail any more — raise a billing runtime error instead.
                      const lateForTurn = ctx.completedTurnId === turnId;
                      let settle = () => {};
                      if (!lateForTurn) {
                        ctx.billingFailure = {
                          turnId,
                          message,
                          ready: new Promise<void>((resolve) => {
                            settle = resolve;
                          }),
                        };
                      }
                      yield* emitBillingFailureReply({
                        ctx,
                        turnId,
                        itemId: event.itemId,
                        message,
                        detail: event.text,
                        rawPayload: event.rawPayload,
                        lateForTurn,
                      }).pipe(Effect.ensuring(Effect.sync(() => settle())));
                      return;
                    }
                    yield* offerRuntimeEvent(
                      makeAcpContentDeltaEvent({
                        stamp: yield* makeEventStamp(),
                        provider: PROVIDER,
                        threadId: ctx.threadId,
                        turnId: eventTurnId(ctx),
                        ...(event.itemId ? { itemId: event.itemId } : {}),
                        text: event.text,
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
          const live = ctx;
          yield* acp.awaitTermination.pipe(
            Effect.map((error) => {
              live.spent = `Hermes stopped: ${error.message}`;
            }),
            Effect.forkIn(sessionScope),
          );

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
            payload: { state: "ready", reason: "Hermes ACP session ready" },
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

    /** The assistant a workspace belongs to, by its marker (written by the daemon); null if none. */
    const readMarkerProjectId = (cwd: string) =>
      fileSystem.readFileString(nodePath.join(cwd, ASSISTANT_WORKSPACE_MARKER)).pipe(
        Effect.map(assistantProjectIdOfMarker),
        Effect.orElseSucceed(() => null),
      );

    /** The "Your projects" block of the assistant a workspace belongs to; null: none. */
    const readAssistantProjects = (cwd: string) =>
      Effect.gen(function* () {
        const projectId = yield* readMarkerProjectId(cwd);
        return projectId !== null && options?.assistantProjects
          ? yield* options.assistantProjects(projectId).pipe(Effect.orElseSucceed(() => null))
          : null;
      });

    /** The assistant's own files for {@link buildAssistantContextHint} (missing ones are empty). */
    const readAssistantContext = (cwd: string, projects: string | null) =>
      Effect.gen(function* () {
        const read = (name: string) =>
          fileSystem.readFileString(nodePath.join(cwd, name)).pipe(Effect.orElseSucceed(() => ""));
        const projectId = yield* readMarkerProjectId(cwd);
        const profile =
          projectId !== null && options?.assistantProfile
            ? yield* options.assistantProfile(projectId).pipe(Effect.orElseSucceed(() => null))
            : null;
        return buildAssistantContextHint({
          soul: yield* read("SOUL.md"),
          user: yield* read("USER.md"),
          notes: yield* read(ASSISTANT_NOTES_FILE),
          routing: yield* read("ROUTING.md"),
          profile,
          projects,
          readAt: yield* nowIso,
        });
      });

    /** First prompt of a fresh session: carried history + the assistant's NOTES.md. */
    const readHandoffPrompt = (
      ctx: HermesSessionContext,
      currentText: string,
      contextMessages: ReadonlyArray<ProviderContextMessage>,
    ) =>
      Effect.gen(function* () {
        const cwd = ctx.session.cwd;
        const isAssistantWorkspace =
          cwd !== undefined &&
          (yield* fileSystem
            .exists(nodePath.join(cwd, ASSISTANT_WORKSPACE_MARKER))
            .pipe(Effect.orElseSucceed(() => false)));
        const notes =
          isAssistantWorkspace && cwd !== undefined && !ctx.notesInSystemPrompt
            ? yield* fileSystem
                .readFileString(nodePath.join(cwd, ASSISTANT_NOTES_FILE))
                .pipe(Effect.orElseSucceed(() => ""))
            : "";
        const prompt = buildHermesHandoffPrompt({
          currentText,
          contextMessages,
          notes: notes.trim().length > 0 ? notes : null,
        });
        if (prompt !== currentText) {
          yield* Effect.logInfo(
            "hermes session handoff: carried chat history into a fresh session",
            {
              threadId: ctx.threadId,
              contextMessages: contextMessages.length,
              withNotes: notes.trim().length > 0,
            },
          );
        }
        return prompt;
      });

    /**
     * The prompt of `turnId` is over: the session is no longer in a turn (it
     * used to report that turn as active forever — an idle chat looked busy
     * to economy mode and to the live-harness cap). No-op when another turn
     * has started since.
     */
    const endTurn = (ctx: HermesSessionContext, turnId: TurnId) =>
      Effect.gen(function* () {
        if (ctx.activeTurnId !== turnId) return;
        ctx.activeTurnId = undefined;
        ctx.session = { ...ctx.session, activeTurnId: undefined, updatedAt: yield* nowIso };
      });

    const sendTurn: HermesAdapterShape["sendTurn"] = (
      input,
      startNextSession,
      handOver = Effect.void,
    ) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(input.threadId);
        const turnId = TurnId.make(crypto.randomUUID());
        const turnModelSelection =
          input.modelSelection?.instanceId === boundInstanceId ? input.modelSelection : undefined;
        const model = turnModelSelection?.model ?? ctx.session.model;
        // Для turn.started модель считаем чисто (тот же резолв, что внутри
        // applyHermesSessionConfiguration) — сам set_model уедет под лок ниже.
        const displayModel = resolveHermesBaseModelId(model) ?? HERMES_DEFAULT_MODEL;

        if (
          turnModelSelection !== undefined &&
          readAssistantLlmProvider(turnModelSelection) !== ctx.llmProvider
        ) {
          // The env of a running hermes process cannot change; the reactor
          // restarts the session on a provider switch. Reaching here means it
          // did not — say so instead of silently answering on the old one.
          yield* Effect.logWarning("hermes turn asks for another LLM provider than the session", {
            threadId: input.threadId,
            sessionProvider: ctx.llmProvider,
            requestedProvider: readAssistantLlmProvider(turnModelSelection),
          });
        }

        const promptParts: Array<EffectAcpSchema.ContentBlock> = [];
        const userText = input.input?.trim() ?? "";
        let handoffText = ctx.handoffPending
          ? yield* readHandoffPrompt(ctx, userText, input.contextMessages ?? [])
          : userText;
        ctx.handoffPending = false;
        if (ctx.routingSeen !== undefined && ctx.session.cwd !== undefined) {
          const routing = yield* fileSystem
            .readFileString(nodePath.join(ctx.session.cwd, "ROUTING.md"))
            .pipe(Effect.orElseSucceed(() => ""));
          const changed = routingChangedNote(ctx.routingSeen, routing);
          if (changed !== null) {
            ctx.routingSeen = routingTable(routing);
            handoffText = `${changed}\n\n${handoffText}`;
          }
        }
        if (
          ctx.projectsSeen !== undefined &&
          ctx.session.cwd !== undefined &&
          options?.assistantProjects
        ) {
          const projects = yield* readAssistantProjects(ctx.session.cwd);
          const changed = projectsChangedNote(ctx.projectsSeen, projects);
          if (changed !== null) {
            ctx.projectsSeen = projects;
            handoffText = `${changed}\n\n${handoffText}`;
          }
        }
        if (handoffText.length > 0) {
          promptParts.push({ type: "text", text: handoffText });
        }
        if (input.attachments && input.attachments.length > 0) {
          for (const attachment of input.attachments) {
            if (attachment.type !== "image") {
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
            promptParts.push({
              type: "image",
              data: Buffer.from(bytes).toString("base64"),
              mimeType: attachment.mimeType,
            });
          }
        }

        if (promptParts.length === 0) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "sendTurn",
            issue: "Turn requires non-empty text or attachments.",
          });
        }

        // hermes acp на второй session/prompt при активном turn'е мгновенно
        // отвечает end_turn с текстом «Queued for the next turn», а реальный
        // ответ стримит внутри ПЕРВОГО prompt'а — очередь на его стороне
        // неотключаема. Сериализуем prompt'ы сами: turn честно висит pending,
        // пока предыдущий не завершится. interruptTurn (acp.cancel) файберы,
        // ждущие этот семафор, не отменяет. turn.started шлём только взяв лок:
        // иначе ждущий turn выглядит «работающим», хотя hermes его ещё не видел.
        return yield* withPromptLock(
          input.threadId,
          Effect.gen(function* () {
            // Сессия могла быть перезапущена, пока ждали лок; её новый старт
            // держит лок чата — дождёмся его.
            const waitedFor = yield* withThreadLock(
              input.threadId,
              Effect.sync(() => sessions.get(input.threadId) ?? ctx),
            );
            const liveCtx =
              waitedFor.spent === undefined && !waitedFor.replaced
                ? waitedFor
                : yield* sessionAfterDeath({
                    provider: PROVIDER,
                    reason: waitedFor.spent ?? RESTARTED_MID_TURN,
                    startNextSession,
                    liveSession: () => {
                      const next = sessions.get(input.threadId);
                      return next?.spent === undefined ? next : undefined;
                    },
                  });
            // The chat was closed, or the message called off, while it waited.
            if (liveCtx === undefined || liveCtx.stopped) {
              return {
                threadId: input.threadId,
                turnId,
                resumeCursor: waitedFor.session.resumeCursor,
              };
            }
            yield* handOver;
            const stopsAtStart = liveCtx.stops;
            yield* offerRuntimeEvent({
              type: "turn.started",
              ...(yield* makeEventStamp()),
              provider: PROVIDER,
              threadId: input.threadId,
              turnId,
              payload: { model: displayModel },
            });
            return yield* Effect.gen(function* () {
              // set_model/set_mode нельзя слать во время чужого активного
              // turn'а — поэтому конфигурация тоже под локом.
              const resolvedModel = yield* applyHermesSessionConfiguration({
                ctx: liveCtx,
                model,
              });
              liveCtx.activeTurnId = turnId;
              liveCtx.lastTurnId = turnId;
              liveCtx.lastPlanFingerprint = undefined;
              liveCtx.session = {
                ...liveCtx.session,
                activeTurnId: turnId,
                updatedAt: yield* nowIso,
              };

              const inFlight: InFlightPrompt = {
                turnId,
                abort: yield* Deferred.make<void>(),
                settled: yield* Deferred.make<void>(),
              };
              liveCtx.inFlightPrompt = inFlight;
              const outcome = yield* liveCtx.acp
                .prompt({
                  prompt: promptParts,
                })
                .pipe(
                  Effect.mapError((error) =>
                    mapAcpToAdapterError(PROVIDER, input.threadId, "session/prompt", error),
                  ),
                  Effect.map((result) => ({ _tag: "completed" as const, result })),
                  // interruptTurn gave up on a graceful cancel: drop the prompt
                  // (interrupting it) so the prompt lock is released.
                  Effect.raceFirst(
                    Deferred.await(inFlight.abort).pipe(Effect.as({ _tag: "aborted" as const })),
                  ),
                  // A failed or interrupted prompt ends the turn as well.
                  Effect.onError(() => endTurn(liveCtx, turnId)),
                  Effect.ensuring(
                    Effect.gen(function* () {
                      if (liveCtx.inFlightPrompt === inFlight) {
                        liveCtx.inFlightPrompt = undefined;
                      }
                      yield* Deferred.succeed(inFlight.settled, undefined);
                    }),
                  ),
                );
              if (outcome._tag === "aborted") {
                // interruptTurn already emitted turn.completed(interrupted).
                yield* endTurn(liveCtx, turnId);
                liveCtx.completedTurnId = turnId;
                return {
                  threadId: input.threadId,
                  turnId,
                  resumeCursor: liveCtx.session.resumeCursor,
                };
              }
              const result = outcome.result;

              liveCtx.turns.push({ id: turnId, items: [{ prompt: promptParts, result }] });
              liveCtx.session = {
                ...liveCtx.session,
                updatedAt: yield* nowIso,
                model: resolvedModel,
              };
              yield* endTurn(liveCtx, turnId);

              // Synchronous read-and-mark: the notification fiber decides on the
              // same fields whether a billing reply can still fail this turn.
              const billingFailure =
                liveCtx.billingFailure?.turnId === turnId ? liveCtx.billingFailure : undefined;
              liveCtx.billingFailure = undefined;
              liveCtx.completedTurnId = turnId;
              if (billingFailure !== undefined) {
                // The human reply goes out (and is finalized) before the turn fails.
                yield* Effect.promise(() => billingFailure.ready).pipe(
                  Effect.timeoutOption(Duration.seconds(5)),
                );
              }

              // `refusal` is what `hermes acp` answers a prompt for a session it
              // does not know (lost on a restart before it was ever saved): it
              // never reaches the model, so every next prompt fails the same
              // way. End the turn as failed and close the session: the next
              // turn recovers it through ProviderService, and a load Hermes
              // cannot serve opens a new one (nullLoadMeansUnknownSession).
              const sessionLost = billingFailure === undefined && result.stopReason === "refusal";
              yield* offerRuntimeEvent({
                type: "turn.completed",
                ...(yield* makeEventStamp()),
                provider: PROVIDER,
                threadId: input.threadId,
                turnId,
                payload:
                  billingFailure !== undefined
                    ? {
                        state: "failed",
                        stopReason: result.stopReason ?? null,
                        errorMessage: billingFailure.message,
                      }
                    : sessionLost
                      ? {
                          state: "failed",
                          stopReason: result.stopReason ?? null,
                          errorMessage: HERMES_SESSION_LOST_MESSAGE,
                        }
                      : {
                          state: result.stopReason === "cancelled" ? "cancelled" : "completed",
                          stopReason: result.stopReason ?? null,
                        },
              });
              if (sessionLost) {
                liveCtx.spent = HERMES_SESSION_LOST_MESSAGE;
                yield* Effect.logWarning("Hermes does not know the session; restarting it", {
                  threadId: input.threadId,
                  turnId,
                });
                yield* withThreadLock(
                  input.threadId,
                  Effect.suspend(() =>
                    sessions.get(input.threadId) === liveCtx
                      ? stopSessionInternal(liveCtx)
                      : Effect.void,
                  ),
                );
              }

              return {
                threadId: input.threadId,
                turnId,
                resumeCursor: liveCtx.session.resumeCursor,
              };
            }).pipe(
              endAcpTurn({
                provider: PROVIDER,
                agentName: "Hermes",
                acp: liveCtx.acp,
                sessionClosed: () => liveCtx.stopped,
                sessionReplaced: () => liveCtx.replaced,
                stoppedByPerson: () => liveCtx.stops !== stopsAtStart,
                emitEnd: (payload) =>
                  Effect.gen(function* () {
                    yield* endTurn(liveCtx, turnId);
                    liveCtx.completedTurnId = turnId;
                    yield* offerRuntimeEvent({
                      type: "turn.completed",
                      ...(yield* makeEventStamp()),
                      provider: PROVIDER,
                      threadId: input.threadId,
                      turnId,
                      payload,
                    });
                  }),
                stopped: () => ({
                  threadId: input.threadId,
                  turnId,
                  resumeCursor: liveCtx.session.resumeCursor,
                }),
              }),
            );
          }),
        );
      });

    const interruptTurn: HermesAdapterShape["interruptTurn"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        ctx.stops += 1;
        yield* settlePendingApprovalsAsCancelled(ctx.pendingApprovals);
        yield* Effect.ignore(
          ctx.acp.cancel.pipe(
            Effect.mapError((error) =>
              mapAcpToAdapterError(PROVIDER, threadId, "session/cancel", error),
            ),
          ),
        );
        const inFlight = ctx.inFlightPrompt;
        if (!inFlight) {
          return;
        }
        const settled = yield* Deferred.await(inFlight.settled).pipe(
          Effect.timeoutOption(interruptSettleTimeoutMs),
        );
        if (Option.isSome(settled) || ctx.inFlightPrompt !== inFlight) {
          return;
        }
        // hermes ignored session/cancel: the prompt (and with it the prompt
        // lock) would hang forever and queue every later message. Finish the
        // turn as interrupted, drop the prompt and tear the ACP session down;
        // the next sendTurn recovers it through ProviderService (startSession
        // with the persisted resume cursor).
        yield* Effect.logWarning("Hermes did not settle the prompt after cancel; restarting", {
          threadId,
          turnId: inFlight.turnId,
          timeoutMs: interruptSettleTimeoutMs,
        });
        yield* offerRuntimeEvent({
          type: "turn.completed",
          ...(yield* makeEventStamp()),
          provider: PROVIDER,
          threadId,
          turnId: inFlight.turnId,
          payload: {
            state: "interrupted",
            stopReason: "cancel_timeout",
            errorMessage: "Hermes did not stop after cancel; session restarted.",
          },
        });
        ctx.spent = "Hermes did not stop when asked";
        yield* Deferred.succeed(inFlight.abort, undefined);
        yield* Deferred.await(inFlight.settled);
        yield* withThreadLock(
          threadId,
          Effect.suspend(() =>
            sessions.get(threadId) === ctx ? stopSessionInternal(ctx) : Effect.void,
          ),
        );
      });

    const respondToRequest: HermesAdapterShape["respondToRequest"] = (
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

    // Hermes не задаёт пользовательских вопросов через ext-методы (в отличие
    // от cursor/ask_question) — pending-запросов не бывает по построению.
    const respondToUserInput: HermesAdapterShape["respondToUserInput"] = (
      threadId,
      requestId,
      _answers: ProviderUserInputAnswers,
    ) =>
      Effect.gen(function* () {
        yield* requireSession(threadId);
        return yield* new ProviderAdapterRequestError({
          provider: PROVIDER,
          method: "session/user_input",
          detail: `Unknown pending user-input request: ${requestId}`,
        });
      });

    const readThread: HermesAdapterShape["readThread"] = (threadId) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        return { threadId, turns: ctx.turns };
      });

    const rollbackThread: HermesAdapterShape["rollbackThread"] = (threadId, numTurns) =>
      Effect.gen(function* () {
        const ctx = yield* requireSession(threadId);
        if (!Number.isInteger(numTurns) || numTurns < 1) {
          return yield* new ProviderAdapterValidationError({
            provider: PROVIDER,
            operation: "rollbackThread",
            issue: "numTurns must be an integer >= 1.",
          });
        }
        const nextLength = Math.max(0, ctx.turns.length - numTurns);
        ctx.turns.splice(nextLength);
        return { threadId, turns: ctx.turns };
      });

    const stopSession: HermesAdapterShape["stopSession"] = (threadId, replaced = false) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          const ctx = yield* requireSession(threadId);
          ctx.replaced = replaced;
          yield* stopSessionInternal(ctx);
        }),
      );

    const listSessions: HermesAdapterShape["listSessions"] = () =>
      Effect.sync(() => Array.from(sessions.values(), (c) => ({ ...c.session })));

    const hasSession: HermesAdapterShape["hasSession"] = (threadId) =>
      Effect.gen(function* () {
        const c = sessions.get(threadId);
        if (c === undefined || c.stopped || c.spent !== undefined) return false;
        // Between turns only: a new session replaces it on the next message.
        if (!c.ownerOnly || c.activeTurnId !== undefined) return true;
        return !(yield* closedToOutsiders(threadId, c.inAssistantWorkspace));
      });

    const stopAll: HermesAdapterShape["stopAll"] = () =>
      Effect.forEach(sessions.values(), stopSessionInternal, { discard: true });

    yield* Effect.addFinalizer(() =>
      Effect.forEach(sessions.values(), stopSessionInternal, { discard: true }).pipe(
        Effect.tap(() => PubSub.shutdown(runtimeEventPubSub)),
        Effect.tap(() => managedNativeEventLogger?.close() ?? Effect.void),
      ),
    );

    const streamEvents = Stream.fromPubSub(runtimeEventPubSub);

    return {
      provider: PROVIDER,
      capabilities: {
        sessionModelSwitch: "in-session",
        holdsMessages: true,
        harnessSandbox: true,
        computerWorkspace: true,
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
      streamEvents,
    } satisfies HermesAdapterShape;
  });
}
