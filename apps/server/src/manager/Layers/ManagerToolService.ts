import type {
  ManagerActionProposal,
  ManagerCreateThreadInput,
  ManagerPendingApprovalSummary,
  ManagerProposedAction,
  ManagerScope,
  ManagerThreadSummary,
  ManagerWaitMode,
  ManagerWaitStatus,
  ManagerWaitThreadResult,
  ManagerWriteReceipt,
  OrchestrationThreadShell,
  ProjectId,
  Reminder,
} from "@t3tools/contracts";
import {
  MANAGER_PROPOSAL_TTL_MINUTES,
  MANAGER_READ_THREAD_DETAIL_DEFAULT_MESSAGES,
  MANAGER_READ_THREAD_DETAIL_MAX_MESSAGE_CHARS,
  MANAGER_WAIT_ASSISTANT_MAX_TIMEOUT_SEC,
  MANAGER_WAIT_DEFAULT_TIMEOUT_SEC,
  ManagerProposalId,
  ThreadId,
  ManagerSlackConnectorConfig,
  ManagerTelegramConnectorConfig,
  type ReminderConnectorKind,
} from "@t3tools/contracts";
import { Clock, Effect, Layer, Option, Queue, Schema, Stream } from "effect";
import * as crypto from "node:crypto";
import * as os from "node:os";

import { OrchestrationEngineService } from "../../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepositoryLive } from "../../persistence/Layers/ProjectionTurns.ts";
import { ProjectionTurnRepository } from "../../persistence/Services/ProjectionTurns.ts";
import { ProjectionPendingApprovalRepository } from "../../persistence/Services/ProjectionPendingApprovals.ts";
import { ManagerActionProposalRepository } from "../../persistence/Services/ManagerActionProposals.ts";
import { ManagerConnectorRepository } from "../../persistence/Services/ManagerConnectors.ts";
import { RemindersRepository } from "../../persistence/Services/Reminders.ts";
import {
  ManagerInvalidRequestError,
  ManagerNotFoundError,
  ManagerPresetDeniedError,
  ManagerProjectNotAllowedError,
  ManagerProposalResolutionError,
  ManagerScopeDeniedError,
  type ManagerToolError,
} from "../Errors.ts";
import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";
import { ManagerApprovalService } from "../Services/ManagerApprovalService.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import {
  applyPersonRoute,
  applyTableRoute,
  defaultModelChoice,
  readRoutingRoutes,
  selectionNotReadyMessage,
} from "../personRouting.ts";
import { wrapUntrustedContent } from "../../untrustedContent.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { checkTargetComputer, ownBoxIdFromSettings } from "../../assistants/targetComputer.ts";
import { readTeam } from "../../assistants/teamStore.ts";
import { remoteComputersOption } from "../../remoteComputers/RemoteComputers.ts";
import { assistantDisplayName } from "../../remoteComputers/remoteChatHost.ts";
import {
  portableFolder,
  remoteChatPermission,
  remoteChatStartedNote,
} from "../../remoteComputers/remoteChatPolicy.ts";
import { assistantProjectOfCaller } from "../../assistants/schedules.ts";
import { owningAssistant, readStartedChats } from "../../assistants/localAssistantStore.ts";
import { ServerConfig } from "../../config.ts";
import { withAssistantChatRule } from "../../agentThreads/logic.ts";
import { isAssistantConversationThread } from "../assistantPush.ts";
import { AssistantPushService } from "../Services/AssistantPush.ts";
import {
  finishWorkStatus,
  pickRemoteWorkStatus,
  pickWorkStatusCandidates,
  remoteWorkStatusRow,
  workStatusRow,
  type WorkStatusShell,
} from "../workStatus.ts";
import { ManagerBudgetService } from "../Services/ManagerBudgetService.ts";
import {
  changedFilesOf,
  clipReply,
  eventTouchesThreads,
  turnDurationMs,
  WAIT_EVENT_DEBOUNCE_MS,
  WAIT_FALLBACK_POLL_MS,
} from "../threadWait.ts";
import { makeThreadSettlementProbe, type SettledProbe } from "../threadSettlement.ts";
import {
  type ManagerCaller,
  ManagerToolService,
  type ManagerToolServiceShape,
} from "../Services/ManagerToolService.ts";
import type { AssistantAction } from "@t3tools/shared/assistantPreset";
import {
  callerPreset,
  createRuntimeFor,
  executesAtOnce,
  presetDenial,
  steerDenial,
} from "../assistantPresetGate.ts";

function requireScope(
  caller: ManagerCaller,
  scope: ManagerScope,
): Effect.Effect<void, ManagerScopeDeniedError> {
  return caller.scopes.includes(scope)
    ? Effect.void
    : Effect.fail(new ManagerScopeDeniedError({ requiredScope: scope }));
}

/** An assistant token's preset (Full / Helper / Observer) refuses the action. */
function requirePresetAllows(
  caller: ManagerCaller,
  action: AssistantAction,
): Effect.Effect<void, ManagerPresetDeniedError> {
  const denial = presetDenial(caller, action);
  return denial === null
    ? Effect.void
    : Effect.fail(new ManagerPresetDeniedError({ detail: denial }));
}

/**
 * Reminders go to the person's own messenger and touch no chat: every
 * assistant preset may set them (Observer too); other tokens need write.
 */
function requireReminderAccess(
  caller: ManagerCaller,
): Effect.Effect<void, ManagerScopeDeniedError | ManagerPresetDeniedError> {
  return callerPreset(caller) === null
    ? requireScope(caller, "threads:write")
    : requirePresetAllows(caller, "remind");
}

function isProjectAllowed(caller: ManagerCaller, projectId: ProjectId): boolean {
  return caller.projectAllowlist === "all" || caller.projectAllowlist.includes(projectId);
}

function requireProjectAllowed(
  caller: ManagerCaller,
  projectId: ProjectId,
): Effect.Effect<void, ManagerProjectNotAllowedError> {
  return isProjectAllowed(caller, projectId)
    ? Effect.void
    : Effect.fail(new ManagerProjectNotAllowedError({ projectId }));
}

/** What list_threads adds to a thread's summary. */
type ThreadSummaryExtra = {
  -readonly [K in "projectTitle" | "cwd" | "spawnedByThreadId" | "lastAssistantText"]?: Exclude<
    ManagerThreadSummary[K],
    undefined
  >;
};

function toThreadSummary(
  shell: OrchestrationThreadShell,
  extra: ThreadSummaryExtra = {},
): ManagerThreadSummary {
  return {
    ...extra,
    threadId: shell.id,
    projectId: shell.projectId,
    title: shell.title,
    runtimeMode: shell.runtimeMode,
    sessionStatus: shell.session?.status ?? null,
    latestTurn: shell.latestTurn,
    updatedAt: shell.updatedAt,
    archivedAt: shell.archivedAt,
    hasPendingApprovals: shell.hasPendingApprovals,
    hasPendingUserInput: shell.hasPendingUserInput,
  };
}

/** Threads in a list_threads reply that also carry their last answer. */
const MANAGER_LIST_THREADS_PREVIEW_LIMIT = 25;
const MANAGER_LIST_THREADS_PREVIEW_CHARS = 200;

/** The start of the last non-empty assistant message, or null. */
export function lastAssistantPreview(
  messages: ReadonlyArray<{ readonly role: string; readonly text: string }>,
): string | null {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role !== "assistant") continue;
    const text = message.text.trim();
    if (text.length === 0) continue;
    return text.length > MANAGER_LIST_THREADS_PREVIEW_CHARS
      ? `${text.slice(0, MANAGER_LIST_THREADS_PREVIEW_CHARS)}…`
      : text;
  }
  return null;
}

/**
 * An assistant's own token waits at most {@link MANAGER_WAIT_ASSISTANT_MAX_TIMEOUT_SEC}:
 * it hands work off and ends its turn; the daemon reports the outcome
 * (`assistantPush.ts`). Everyone else keeps the long wait.
 */
export function effectiveWaitTimeoutSec(
  caller: ManagerCaller,
  requested: number | undefined,
): number {
  return assistantProjectOfCaller(caller) === null
    ? (requested ?? MANAGER_WAIT_DEFAULT_TIMEOUT_SEC)
    : Math.min(
        requested ?? MANAGER_WAIT_ASSISTANT_MAX_TIMEOUT_SEC,
        MANAGER_WAIT_ASSISTANT_MAX_TIMEOUT_SEC,
      );
}

function timingSafeStringEqual(a: string, b: string): boolean {
  if (a.length === 0 || a.length !== b.length) {
    return false;
  }
  return crypto.timingSafeEqual(Buffer.from(a, "utf8"), Buffer.from(b, "utf8"));
}

const makeManagerToolService = Effect.gen(function* () {
  const projectionSnapshotQuery = yield* ProjectionSnapshotQuery;
  const pendingApprovalRepository = yield* ProjectionPendingApprovalRepository;
  const proposalRepository = yield* ManagerActionProposalRepository;
  const budgetService = yield* ManagerBudgetService;
  const approvalService = yield* ManagerApprovalService;
  const remindersRepository = yield* RemindersRepository;
  const connectorRepository = yield* ManagerConnectorRepository;
  const orchestrationEngine = yield* OrchestrationEngineService;
  const projectionTurnRepository = yield* ProjectionTurnRepository;
  // Optional: test wirings without providers skip the person's routing rows.
  const providerRegistry = Option.getOrNull(yield* Effect.serviceOption(ProviderRegistry));
  const settingsService = Option.getOrNull(yield* Effect.serviceOption(ServerSettingsService));

  /**
   * The model a chat the assistant starts runs on, after the person's
   * routing rows (personRouting.ts). Fails — no chat — when their harness
   * isn't ready here.
   */
  const routedModelSelection = (caller: ManagerCaller, input: ManagerCreateThreadInput) =>
    Effect.gen(function* () {
      const requested = input.modelSelection ?? null;
      const assistantProjectId = assistantProjectOfCaller(caller);
      if (providerRegistry === null || assistantProjectId === null) return requested;
      const assistantProject = yield* projectionSnapshotQuery
        .getProjectShellById(assistantProjectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isNone(assistantProject)) return requested;
      const routes = yield* Effect.promise(() =>
        readRoutingRoutes(assistantProject.value.workspaceRoot, input.taskType),
      );
      const providers = yield* providerRegistry.getProviders;
      const settings =
        settingsService === null
          ? null
          : yield* settingsService.getSettings.pipe(Effect.orElseSucceed(() => null));
      const harnessUnoCredits = settings?.harnessUnoCredits ?? {};
      const routed = applyPersonRoute({
        route: routes.person,
        requested,
        personAsked: input.personAsked === true,
        providers,
      });
      if (routed.kind === "not-ready") {
        return yield* new ManagerInvalidRequestError({ detail: routed.message });
      }
      // Nothing named: the person's Default model (Settings → AI) when its
      // harness is ready here, then the table's own row; still null → the
      // strongest ready model (ManagerApprovalService) — the app's "Auto".
      const selection =
        routed.kind === "selection"
          ? routed.selection
          : (requested ??
            defaultModelChoice(
              settings?.defaultModelSelection ?? null,
              providers,
              harnessUnoCredits,
            ) ??
            applyTableRoute({ route: routes.table, providers, harnessUnoCredits }));
      // Not started on a harness that can't take it here: the model asks.
      const notReady =
        selection === null
          ? null
          : selectionNotReadyMessage(selection, providers, harnessUnoCredits);
      if (notReady !== null) return yield* new ManagerInvalidRequestError({ detail: notReady });
      return selection;
    });

  const getAllowedThreadShell = (caller: ManagerCaller, threadId: ThreadId) =>
    Effect.gen(function* () {
      const shell = yield* projectionSnapshotQuery.getThreadShellById(threadId);
      if (Option.isNone(shell)) {
        return yield* new ManagerNotFoundError({ entity: "thread", id: threadId });
      }
      yield* requireProjectAllowed(caller, shell.value.projectId);
      return shell.value;
    });

  const listPendingApprovalsForThreads = (
    threads: ReadonlyArray<OrchestrationThreadShell>,
  ): Effect.Effect<ReadonlyArray<ManagerPendingApprovalSummary>, ProjectionRepositoryError> =>
    Effect.forEach(
      threads.filter((thread) => thread.hasPendingApprovals),
      (thread) =>
        pendingApprovalRepository.listByThreadId({ threadId: thread.id }).pipe(
          Effect.map((approvals) =>
            approvals
              .filter((approval) => approval.status === "pending")
              .map(
                (approval): ManagerPendingApprovalSummary => ({
                  threadId: approval.threadId,
                  requestId: approval.requestId,
                  createdAt: approval.createdAt,
                }),
              ),
          ),
        ),
      { concurrency: 4 },
    ).pipe(Effect.map((nested) => nested.flat()));

  const fileProposal = (
    caller: ManagerCaller,
    action: ManagerProposedAction,
  ): Effect.Effect<ManagerWriteReceipt, ManagerToolError> =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:write");
      yield* budgetService.checkWriteBudget(caller, action.kind);

      const nowMs = Date.now();
      const proposal: ManagerActionProposal = {
        proposalId: ManagerProposalId.make(crypto.randomUUID()),
        tokenId: caller.tokenId,
        action,
        status: "pending",
        nonce: crypto.randomBytes(16).toString("hex"),
        requestedAt: new Date(nowMs).toISOString(),
        expiresAt: new Date(nowMs + MANAGER_PROPOSAL_TTL_MINUTES * 60 * 1_000).toISOString(),
        resolvedAt: null,
        resolvedBy: null,
        resolutionCommandIds: [],
      };
      yield* proposalRepository.create(proposal);
      yield* Effect.logInfo("manager proposal filed").pipe(
        Effect.annotateLogs({
          proposalId: proposal.proposalId,
          tokenId: caller.tokenId,
          actionKind: action.kind,
          autoApprove: caller.autoApprove,
        }),
      );

      // Auto-approve tier (in-app assistant): execute right away. The
      // proposal row is still written and resolved as `auto:<tokenId>`, so
      // the audit trail is identical to the manual path.
      if (executesAtOnce(caller)) {
        const resolved = yield* approvalService.resolve({
          proposalId: proposal.proposalId,
          decision: "approved",
          resolvedBy: `auto:${caller.tokenId}`,
        });
        return {
          status: "executed",
          proposalId: resolved.proposalId,
          commandIds: resolved.resolutionCommandIds,
        } satisfies ManagerWriteReceipt;
      }

      return {
        status: "pending-approval",
        proposalId: proposal.proposalId,
        nonce: proposal.nonce,
        expiresAt: proposal.expiresAt,
      } satisfies ManagerWriteReceipt;
    });

  const listThreads: ManagerToolServiceShape["listThreads"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      if (input.projectId !== undefined) {
        yield* requireProjectAllowed(caller, input.projectId);
      }
      const snapshot = yield* projectionSnapshotQuery.getShellSnapshot();
      const allowedProjects = snapshot.projects.filter(
        (project) =>
          isProjectAllowed(caller, project.id) &&
          (input.projectId === undefined || project.id === input.projectId),
      );
      const allowedProjectIds = new Set(allowedProjects.map((project) => project.id));
      const projectById = new Map(allowedProjects.map((project) => [project.id, project]));
      const threads = snapshot.threads
        .filter((thread) => allowedProjectIds.has(thread.projectId) && thread.archivedAt === null)
        .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
      // "What is everyone doing" in one call: the most recent threads also
      // carry the start of their last answer (bounded: each is a detail read).
      const previewIds = new Set(
        threads.slice(0, MANAGER_LIST_THREADS_PREVIEW_LIMIT).map((thread) => thread.id),
      );
      const previews = new Map(
        yield* Effect.forEach(
          [...previewIds],
          (threadId) =>
            projectionSnapshotQuery.getThreadDetailById(threadId).pipe(
              Effect.map((detail) => {
                const text = Option.isSome(detail)
                  ? lastAssistantPreview(detail.value.messages)
                  : null;
                return [threadId, text] as const;
              }),
            ),
          { concurrency: 4 },
        ),
      );
      return {
        projects: allowedProjects.map((project) => ({
          projectId: project.id,
          title: project.title,
        })),
        threads: threads.map((thread) => {
          const project = projectById.get(thread.projectId);
          const preview = previews.get(thread.id) ?? null;
          const extra: ThreadSummaryExtra = {
            cwd: thread.worktreePath ?? project?.workspaceRoot ?? null,
            spawnedByThreadId: thread.spawnedByThreadId ?? null,
          };
          if (project) extra.projectTitle = project.title;
          if (previewIds.has(thread.id)) {
            extra.lastAssistantText = preview === null ? null : wrapUntrustedContent(preview);
          }
          return toThreadSummary(thread, extra);
        }),
      };
    });

  const getThreadStatus: ManagerToolServiceShape["getThreadStatus"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      const shell = yield* getAllowedThreadShell(caller, input.threadId);
      const approvals = yield* pendingApprovalRepository
        .listByThreadId({ threadId: shell.id })
        .pipe(
          Effect.map((rows) =>
            rows
              .filter((row) => row.status === "pending")
              .map(
                (row): ManagerPendingApprovalSummary => ({
                  threadId: row.threadId,
                  requestId: row.requestId,
                  createdAt: row.createdAt,
                }),
              ),
          ),
        );
      return { thread: toThreadSummary(shell), pendingApprovals: approvals };
    });

  // ---------------------------------------------------------------------
  // wait_for_thread(s): block daemon-side instead of letting the brain poll.
  // ---------------------------------------------------------------------

  const { probe: probeThread } = yield* makeThreadSettlementProbe;
  // Optional: unit wirings without the push service / a state dir.
  const push = Option.getOrNull(yield* Effect.serviceOption(AssistantPushService));
  const serverConfig = Option.getOrNull(yield* Effect.serviceOption(ServerConfig));

  /** Tell the push which conversation hands `threadId` work (before the turn starts). */
  const noteCaller = (caller: ManagerCaller, threadId: ThreadId) => {
    const assistantProjectId = assistantProjectOfCaller(caller);
    return push === null || assistantProjectId === null || caller.callerThreadId === undefined
      ? Effect.void
      : push.noteCaller({
          threadId,
          assistantProjectId,
          conversationThreadId: caller.callerThreadId,
        });
  };

  const toWaitResult = (
    threadId: ThreadId,
    probe: SettledProbe | null,
    unsettledStatus: Extract<ManagerWaitStatus, "timeout" | "running">,
    settledImmediately: boolean,
  ): ManagerWaitThreadResult => {
    if (probe === null) {
      return {
        threadId,
        status: unsettledStatus,
        settledImmediately: false,
        turnId: null,
        turnStartedAt: null,
        turnCompletedAt: null,
        turnDurationMs: null,
        lastAssistantMessage: null,
        lastAssistantMessageTruncated: false,
        changedFiles: null,
        changedFilesTotal: 0,
        pendingApprovals: [],
        pendingRequest: null,
        error: null,
      };
    }
    const turn = probe.verdict.turn;
    const reply = clipReply(probe.reply);
    const files = changedFilesOf(turn);
    return {
      threadId,
      status: probe.verdict.status,
      settledImmediately,
      turnId: turn?.turnId ?? null,
      turnStartedAt: turn?.startedAt ?? null,
      turnCompletedAt: turn?.completedAt ?? null,
      turnDurationMs: turnDurationMs(turn),
      lastAssistantMessage: reply.text,
      lastAssistantMessageTruncated: reply.truncated,
      changedFiles: files.files === null ? null : [...files.files],
      changedFilesTotal: files.total,
      pendingApprovals: [...probe.pendingApprovals],
      pendingRequest: probe.pendingRequest,
      error: probe.verdict.error,
    };
  };

  const waitForThreadIds = (
    caller: ManagerCaller,
    threadIds: ReadonlyArray<ThreadId>,
    mode: ManagerWaitMode,
    timeoutSec: number,
  ) =>
    Effect.scoped(
      Effect.gen(function* () {
        yield* requireScope(caller, "threads:read");
        const unique = [...new Set(threadIds)];
        for (const threadId of unique) {
          yield* getAllowedThreadShell(caller, threadId);
        }
        const startedMs = yield* Clock.currentTimeMillis;
        const deadlineMs = startedMs + timeoutSec * 1_000;

        // Wake-ups come from the orchestration event stream (what the UI
        // listens to); the fallback poll covers a missed or absent stream.
        const wake = yield* Queue.sliding<void>(1);
        const watched: ReadonlySet<string> = new Set(unique);
        yield* orchestrationEngine.streamDomainEvents.pipe(
          Stream.filter((event) => eventTouchesThreads(event, watched)),
          Stream.runForEach(() => Queue.offer(wake, undefined)),
          Effect.forkScoped,
        );
        yield* Effect.yieldNow;

        const settled = new Map<ThreadId, SettledProbe>();
        const settledImmediately = new Set<ThreadId>();
        let firstPass = true;
        let done = false;
        while (true) {
          for (const threadId of unique) {
            if (settled.has(threadId)) continue;
            const probe = yield* probeThread(threadId);
            if (probe !== null) {
              settled.set(threadId, probe);
              if (firstPass) settledImmediately.add(threadId);
            }
          }
          firstPass = false;
          done = mode === "any" ? settled.size > 0 : settled.size === unique.length;
          const nowMs = yield* Clock.currentTimeMillis;
          if (done || nowMs >= deadlineMs) break;
          yield* Effect.raceFirst(
            Queue.take(wake),
            Effect.sleep(Math.min(WAIT_FALLBACK_POLL_MS, deadlineMs - nowMs)),
          );
          // Coalesce an event burst into a single re-evaluation.
          const afterWakeMs = yield* Clock.currentTimeMillis;
          yield* Effect.sleep(
            Math.max(0, Math.min(WAIT_EVENT_DEBOUNCE_MS, deadlineMs - afterWakeMs)),
          );
          yield* Queue.clear(wake);
        }
        const endedMs = yield* Clock.currentTimeMillis;
        const unsettledStatus = done ? "running" : "timeout";
        return {
          waitedMs: Math.max(0, endedMs - startedMs),
          timedOut: !done,
          results: unique.map((threadId) =>
            toWaitResult(
              threadId,
              settled.get(threadId) ?? null,
              unsettledStatus,
              settledImmediately.has(threadId),
            ),
          ),
        };
      }),
    );

  const waitForThread: ManagerToolServiceShape["waitForThread"] = (caller, input) =>
    waitForThreadIds(
      caller,
      [input.threadId],
      "all",
      effectiveWaitTimeoutSec(caller, input.timeoutSec),
    ).pipe(
      Effect.map((outcome) => ({
        ...(outcome.results[0] as ManagerWaitThreadResult),
        waitedMs: outcome.waitedMs,
      })),
    );

  const waitForThreads: ManagerToolServiceShape["waitForThreads"] = (caller, input) => {
    const mode = input.mode ?? "all";
    return waitForThreadIds(
      caller,
      input.threadIds,
      mode,
      effectiveWaitTimeoutSec(caller, input.timeoutSec),
    ).pipe(Effect.map((outcome) => ({ mode, ...outcome })));
  };

  const readThreadDetail: ManagerToolServiceShape["readThreadDetail"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      const shell = yield* getAllowedThreadShell(caller, input.threadId);
      const detail = yield* projectionSnapshotQuery.getThreadDetailById(shell.id);
      if (Option.isNone(detail)) {
        return yield* new ManagerNotFoundError({ entity: "thread", id: input.threadId });
      }
      const limit = input.lastMessages ?? MANAGER_READ_THREAD_DETAIL_DEFAULT_MESSAGES;
      const allMessages = detail.value.messages;
      const selected = allMessages.slice(-limit);
      return {
        thread: toThreadSummary(shell),
        messages: selected.map((message) => {
          const truncated = message.text.length > MANAGER_READ_THREAD_DETAIL_MAX_MESSAGE_CHARS;
          const text = truncated
            ? message.text.slice(0, MANAGER_READ_THREAD_DETAIL_MAX_MESSAGE_CHARS)
            : message.text;
          return {
            role: message.role,
            // User messages are still wrapped: they may quote agent output and
            // the manager must treat the whole transcript as data.
            text: wrapUntrustedContent(text),
            createdAt: message.createdAt,
            truncated,
          };
        }),
        omittedMessageCount: Math.max(0, allMessages.length - selected.length),
      };
    });

  const listPendingApprovals: ManagerToolServiceShape["listPendingApprovals"] = (caller) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      const snapshot = yield* projectionSnapshotQuery.getShellSnapshot();
      const allowedThreads = snapshot.threads.filter(
        (thread) => isProjectAllowed(caller, thread.projectId) && thread.archivedAt === null,
      );
      const approvals = yield* listPendingApprovalsForThreads(allowedThreads);
      return { approvals };
    });

  // Optional: tests and older wirings run without settings (= a laptop).
  const serverSettings = yield* Effect.serviceOption(ServerSettingsService);
  const ownBoxId = Option.match(serverSettings, {
    onNone: () => Effect.succeed<number | null>(null),
    onSome: (service) =>
      service.getSettings.pipe(
        Effect.map((settings) => ownBoxIdFromSettings(settings.uno)),
        Effect.orElseSucceed(() => null),
      ),
  });

  const remoteComputers = yield* remoteComputersOption;

  /** The assistant's name as the person sees it (its team name, else its project's title). */
  const assistantNameOf = (projectId: string) =>
    Effect.gen(function* () {
      const project = yield* projectionSnapshotQuery
        .getProjectShellById(projectId as ProjectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const team =
        serverConfig === null
          ? null
          : yield* Effect.promise(() => readTeam(serverConfig.stateDir, projectId)).pipe(
              Effect.orElseSucceed(() => null),
            );
      return assistantDisplayName(
        projectId,
        Option.isSome(project) ? project.value.title : "",
        team?.name ?? null,
      );
    });

  /** create_thread on another computer of the account (assistants D). */
  const createRemoteThread = (
    caller: ManagerCaller,
    input: Parameters<ManagerToolServiceShape["createThread"]>[1],
    target: { readonly boxId: number; readonly name: string },
  ) =>
    Effect.gen(function* () {
      if (remoteComputers === null) {
        return yield* new ManagerInvalidRequestError({
          detail: "Starting chats on another computer isn't available in this Uno Work.",
        });
      }
      yield* requirePresetAllows(caller, "start-chat");
      const assistantProjectId = assistantProjectOfCaller(caller);
      const assistantName =
        assistantProjectId === null ? null : yield* assistantNameOf(assistantProjectId);
      const permission = remoteChatPermission({
        allowlist: caller.projectAllowlist,
        assistantName,
        computerName: target.name,
      });
      if (!permission.ok) {
        return yield* new ManagerInvalidRequestError({ detail: permission.message });
      }
      if (!executesAtOnce(caller)) {
        return yield* new ManagerInvalidRequestError({
          detail:
            "Only an assistant's own token starts chats on another computer (they can't wait as a proposal). Start it on this computer instead.",
        });
      }
      // A project of this computer goes as its folder; otherwise the id is
      // the other computer's project.
      const local = yield* projectionSnapshotQuery
        .getProjectShellById(input.projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      const started = yield* remoteComputers
        .startChat({
          target,
          text: withAssistantChatRule(input.prompt),
          title: input.title,
          ...(Option.isSome(local)
            ? { cwd: portableFolder(local.value.workspaceRoot, os.homedir()) }
            : { projectId: input.projectId }),
          ...(input.modelSelection
            ? { provider: input.modelSelection.instanceId, model: input.modelSelection.model }
            : {}),
          runtimeMode: createRuntimeFor(caller, input.runtimeMode ?? "approval-required"),
          startedBy: {
            assistantName: assistantName ?? "Uno manager",
            assistantProjectId,
            fromThreadId: caller.callerThreadId ?? "",
            preset: callerPreset(caller),
          },
        })
        .pipe(
          Effect.mapError((error) => new ManagerInvalidRequestError({ detail: error.message })),
        );
      const watched =
        push !== null && assistantProjectId !== null && caller.callerThreadId !== undefined;
      if (watched) {
        yield* push.watchRemote({
          threadId: started.threadId,
          assistantProjectId,
          conversationThreadId: caller.callerThreadId,
          boxId: target.boxId,
          computerName: target.name,
        });
      }
      return {
        status: "started-on-another-computer",
        threadId: started.threadId,
        computer: { boxId: target.boxId, name: target.name },
        title: started.title,
        note: remoteChatStartedNote(target.name, watched, false),
      } satisfies ManagerWriteReceipt;
    });

  const createThread: ManagerToolServiceShape["createThread"] = (caller, input) =>
    Effect.gen(function* () {
      if (remoteComputers === null) {
        const target = checkTargetComputer(input.computerId, yield* ownBoxId);
        if (!target.ok) {
          return yield* new ManagerInvalidRequestError({ detail: target.message });
        }
      } else {
        const target = yield* remoteComputers
          .resolveTarget(input.computerId)
          .pipe(
            Effect.mapError((error) => new ManagerInvalidRequestError({ detail: error.message })),
          );
        if (target.kind === "box") return yield* createRemoteThread(caller, input, target);
      }
      yield* requirePresetAllows(caller, "start-chat");
      yield* requireProjectAllowed(caller, input.projectId);
      const project = yield* projectionSnapshotQuery.getProjectShellById(input.projectId);
      if (Option.isNone(project)) {
        return yield* new ManagerNotFoundError({ entity: "project", id: input.projectId });
      }
      // Hard v1 rule: manager-created threads default to approval-required.
      // A full-access request is representable but still lands as an explicit
      // pending proposal like every other write. A Helper's chats never run
      // freer than approval-required (its preset), whatever it asks for.
      const runtimeMode = createRuntimeFor(caller, input.runtimeMode ?? "approval-required");
      // The id is chosen now, so the receipt names the new chat (no
      // list_threads round trip) and the push knows who asked for it.
      const modelSelection = yield* routedModelSelection(caller, input);
      const threadId = ThreadId.make(crypto.randomUUID());
      yield* noteCaller(caller, threadId);
      const receipt = yield* fileProposal(caller, {
        kind: "create-thread",
        projectId: input.projectId,
        title: input.title,
        prompt: input.prompt,
        modelSelection,
        runtimeMode,
        threadId,
      });
      return receipt.status === "executed" ? { ...receipt, threadId } : receipt;
    });

  const sendTurn: ManagerToolServiceShape["sendTurn"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requirePresetAllows(caller, "write-chat");
      const shell = yield* getAllowedThreadShell(caller, input.threadId);
      const steer = steerDenial(caller, shell.runtimeMode);
      if (steer !== null) return yield* new ManagerPresetDeniedError({ detail: steer });
      yield* noteCaller(caller, input.threadId);
      return yield* fileProposal(caller, {
        kind: "send-turn",
        threadId: input.threadId,
        prompt: input.prompt,
      });
    });

  const interruptTurn: ManagerToolServiceShape["interruptTurn"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requirePresetAllows(caller, "stop-chat");
      yield* getAllowedThreadShell(caller, input.threadId);
      return yield* fileProposal(caller, {
        kind: "interrupt-turn",
        threadId: input.threadId,
      });
    });

  const respondToRequest: ManagerToolServiceShape["respondToRequest"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requirePresetAllows(caller, "answer-requests");
      yield* requireScope(caller, "threads:approve");
      yield* getAllowedThreadShell(caller, input.threadId);
      return yield* fileProposal(caller, {
        kind: "respond-to-request",
        threadId: input.threadId,
        requestId: input.requestId,
        decision: input.decision,
      });
    });

  const listProposals: ManagerToolServiceShape["listProposals"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      const proposals = yield* proposalRepository.list(
        input.status === undefined
          ? { tokenId: caller.tokenId }
          : { tokenId: caller.tokenId, status: input.status },
      );
      return { proposals };
    });

  const resolveProposal: ManagerToolServiceShape["resolveProposal"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requirePresetAllows(caller, "resolve-proposals");
      yield* requireScope(caller, "threads:approve");
      const existing = yield* proposalRepository.getById({ proposalId: input.proposalId });
      if (Option.isNone(existing)) {
        return yield* new ManagerNotFoundError({ entity: "proposal", id: input.proposalId });
      }
      const proposal = existing.value;
      // The nonce is single-use by construction: it only ever resolves a
      // pending proposal, and resolution is a one-way transition.
      if (!timingSafeStringEqual(input.nonce, proposal.nonce)) {
        return yield* new ManagerProposalResolutionError({
          proposalId: input.proposalId,
          reason: "invalid-nonce",
        });
      }
      // The resolving token must itself be allowed to touch the action's
      // target project; approve scope does not bypass the allowlist.
      const action = proposal.action;
      if (action.kind === "create-thread") {
        yield* requireProjectAllowed(caller, action.projectId);
      } else {
        yield* getAllowedThreadShell(caller, action.threadId);
      }
      const resolved = yield* approvalService.resolve({
        proposalId: input.proposalId,
        decision: input.decision,
        resolvedBy: `manager-token:${caller.tokenId}`,
      });
      return { proposal: resolved };
    });

  // Pick the (projectId, chatId, connector) a reminder should be delivered
  // to. Explicit args win; otherwise fall back to the first enabled connector
  // the caller can access — Telegram first, then Slack (unless the caller
  // pinned `connector`). Reminders are self-notifications, so this stays
  // outside the proposal/approval flow — they touch no threads and no prod.
  const resolveReminderTarget = (
    caller: ManagerCaller,
    input: {
      readonly projectId?: ProjectId | undefined;
      readonly chatId?: string | undefined;
      readonly connector?: ReminderConnectorKind | undefined;
    },
  ) =>
    Effect.gen(function* () {
      if (input.projectId !== undefined && input.chatId !== undefined) {
        yield* requireProjectAllowed(caller, input.projectId);
        return {
          projectId: input.projectId,
          chatId: input.chatId,
          connector: input.connector ?? "telegram",
        };
      }
      const candidates: Array<{
        projectId: ProjectId;
        chatId: string;
        connector: ReminderConnectorKind;
      }> = [];
      if (input.connector !== "slack") {
        const telegramConnectors = yield* connectorRepository.listByKind("telegram");
        for (const record of telegramConnectors) {
          if (!isProjectAllowed(caller, record.projectId)) continue;
          if (input.projectId !== undefined && record.projectId !== input.projectId) continue;
          const decoded = Schema.decodeUnknownExit(ManagerTelegramConnectorConfig)(record.config);
          if (decoded._tag !== "Success" || !decoded.value.enabled) continue;
          const firstChat = decoded.value.allowedChatIds[0];
          if (firstChat === undefined) continue;
          candidates.push({
            projectId: record.projectId,
            chatId: firstChat,
            connector: "telegram",
          });
        }
      }
      if (input.connector !== "telegram") {
        const slackConnectors = yield* connectorRepository.listByKind("slack");
        for (const record of slackConnectors) {
          if (!isProjectAllowed(caller, record.projectId)) continue;
          if (input.projectId !== undefined && record.projectId !== input.projectId) continue;
          const decoded = Schema.decodeUnknownExit(ManagerSlackConnectorConfig)(record.config);
          if (decoded._tag !== "Success" || !decoded.value.enabled) continue;
          const firstChannel = decoded.value.allowedChannelIds[0];
          if (firstChannel === undefined) continue;
          candidates.push({
            projectId: record.projectId,
            chatId: firstChannel,
            connector: "slack",
          });
        }
      }
      const chosen = candidates[0];
      if (chosen === undefined) {
        return yield* new ManagerInvalidRequestError({
          detail:
            "No enabled Telegram or Slack connector is available to deliver the reminder. Configure a bot for a project you can access, or pass projectId and chatId explicitly.",
        });
      }
      return {
        projectId: input.projectId ?? chosen.projectId,
        chatId: input.chatId ?? chosen.chatId,
        connector: chosen.connector,
      };
    });

  const createReminder: ManagerToolServiceShape["createReminder"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireReminderAccess(caller);

      if (input.dueAt === undefined && input.dueInSeconds === undefined) {
        return yield* new ManagerInvalidRequestError({
          detail: "Provide either dueInSeconds (relative) or dueAt (absolute ISO time).",
        });
      }
      const nowMs = Date.now();
      const dueAt =
        input.dueAt ?? new Date(nowMs + (input.dueInSeconds ?? 0) * 1_000).toISOString();
      if (new Date(dueAt).getTime() <= nowMs) {
        return yield* new ManagerInvalidRequestError({
          detail: "dueAt is in the past; pick a future time.",
        });
      }

      const target = yield* resolveReminderTarget(caller, {
        projectId: input.projectId,
        chatId: input.chatId,
        connector: input.connector,
      });

      const reminder: Reminder = {
        reminderId: crypto.randomUUID(),
        projectId: target.projectId,
        chatId: target.chatId,
        connector: target.connector,
        message: input.message,
        dueAt,
        status: "pending",
        createdAt: new Date(nowMs).toISOString(),
        createdBy: `manager-token:${caller.tokenId}`,
        deliveredAt: null,
        failureReason: null,
      };
      yield* remindersRepository.create(reminder);
      yield* Effect.logInfo("manager reminder created").pipe(
        Effect.annotateLogs({
          reminderId: reminder.reminderId,
          tokenId: caller.tokenId,
          projectId: reminder.projectId,
          dueAt,
        }),
      );
      return { reminderId: reminder.reminderId, dueAt, chatId: reminder.chatId };
    });

  const listReminders: ManagerToolServiceShape["listReminders"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      const all = yield* remindersRepository.list({
        includeInactive: input.includeInactive ?? false,
      });
      return { reminders: all.filter((reminder) => isProjectAllowed(caller, reminder.projectId)) };
    });

  const cancelReminder: ManagerToolServiceShape["cancelReminder"] = (caller, input) =>
    Effect.gen(function* () {
      yield* requireReminderAccess(caller);
      const existing = yield* remindersRepository.getById({ reminderId: input.reminderId });
      if (Option.isNone(existing)) {
        return yield* new ManagerNotFoundError({ entity: "reminder", id: input.reminderId });
      }
      yield* requireProjectAllowed(caller, existing.value.projectId);
      const cancelled = yield* remindersRepository.cancel({ reminderId: input.reminderId });
      return { cancelled };
    });

  const workStatus: ManagerToolServiceShape["workStatus"] = (caller) =>
    Effect.gen(function* () {
      yield* requireScope(caller, "threads:read");
      const nowMs = yield* Clock.currentTimeMillis;
      const me = assistantProjectOfCaller(caller);
      const snapshot = yield* projectionSnapshotQuery.getShellSnapshot();
      const projectTitle = new Map(snapshot.projects.map((project) => [project.id, project.title]));
      const byId = new Map(snapshot.threads.map((thread) => [thread.id, thread]));
      const startedBy =
        serverConfig === null
          ? new Map<string, string>()
          : yield* Effect.promise(() => readStartedChats(serverConfig.stateDir));
      const watched = push === null || me === null ? [] : yield* push.watchedBy(me);
      const pending = new Set(
        watched.filter((entry) => entry.reportPending).map((e) => e.threadId),
      );
      const watchedIds = new Set<string>(watched.map((entry) => entry.threadId));
      const visible = snapshot.threads.filter(
        (thread) =>
          isProjectAllowed(caller, thread.projectId) && !isAssistantConversationThread(thread),
      );
      const owner = (thread: OrchestrationThreadShell) =>
        owningAssistant(thread, (id) => byId.get(id as ThreadId), startedBy);
      const own: Array<WorkStatusShell> = [];
      const person: Array<WorkStatusShell> = [];
      for (const thread of visible) {
        const ownerId = owner(thread);
        if ((me !== null && ownerId === me) || watchedIds.has(thread.id)) own.push(thread);
        else if (ownerId === null) person.push(thread);
      }
      const { picked, omitted } = pickWorkStatusCandidates({ own, person, nowMs });
      const rows = yield* Effect.forEach(
        picked,
        (candidate) =>
          Effect.gen(function* () {
            const threadId = candidate.shell.id;
            const detail = yield* projectionSnapshotQuery.getThreadDetailById(threadId);
            const turns = yield* projectionTurnRepository.listByThreadId({ threadId });
            return workStatusRow(
              candidate,
              {
                projectTitle: projectTitle.get(candidate.shell.projectId) ?? "",
                turns,
                messages: Option.isSome(detail) ? detail.value.messages : [],
                activities: Option.isSome(detail) ? detail.value.activities : [],
                reportPending: pending.has(threadId),
              },
              nowMs,
            );
          }),
        { concurrency: 4 },
      );
      // Chats this assistant started on other computers (assistants D): the
      // last status the done push read there, refreshed now when still going.
      const remoteRows =
        remoteComputers === null || me === null
          ? []
          : yield* Effect.gen(function* () {
              const outgoing = (yield* remoteComputers.outgoing).filter(
                (entry) => entry.assistantProjectId === me,
              );
              const picked = new Set(
                pickRemoteWorkStatus(outgoing, nowMs).map((entry) => entry.threadId),
              );
              const mine = outgoing.filter((entry) => picked.has(entry.threadId));
              return yield* Effect.forEach(
                mine,
                (entry) =>
                  Effect.gen(function* () {
                    const live =
                      entry.state === "running" ||
                      entry.state === "idle" ||
                      entry.state === "waiting-for-you";
                    const fresh = live
                      ? yield* remoteComputers
                          .chatStatus({
                            boxId: entry.boxId,
                            computerName: entry.computerName,
                            threadId: entry.threadId,
                          })
                          .pipe(
                            Effect.timeoutOption("4 seconds"),
                            Effect.map(Option.getOrNull),
                            Effect.orElseSucceed(() => null),
                          )
                      : null;
                    if (fresh !== null) yield* remoteComputers.noteStatus(entry.threadId, fresh);
                    return remoteWorkStatusRow(
                      fresh === null
                        ? entry
                        : {
                            ...entry,
                            state: fresh.state,
                            lastMessage: fresh.lastMessage,
                            title: fresh.title || entry.title,
                            checkedAt: new Date(nowMs).toISOString(),
                          },
                      { nowMs, reportPending: pending.has(entry.threadId as ThreadId) },
                    );
                  }),
                { concurrency: 4 },
              );
            });
      const finished = finishWorkStatus([...rows, ...remoteRows], omitted);
      return {
        now: new Date(nowMs).toISOString(),
        threads: [...finished.threads],
        omitted: finished.omitted,
      };
    });

  return {
    listThreads,
    getThreadStatus,
    waitForThread,
    waitForThreads,
    readThreadDetail,
    listPendingApprovals,
    createThread,
    sendTurn,
    interruptTurn,
    respondToRequest,
    listProposals,
    resolveProposal,
    createReminder,
    listReminders,
    cancelReminder,
    workStatus,
  } satisfies ManagerToolServiceShape;
});

export const ManagerToolServiceLive = Layer.effect(ManagerToolService, makeManagerToolService).pipe(
  Layer.provide(ProjectionTurnRepositoryLive),
);
