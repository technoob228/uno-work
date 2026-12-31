/**
 * The receiving side of "an assistant starts a chat on another computer"
 * (assistants D, 28.10): what this daemon does when the daemon of another
 * computer of the same account, paired as an owner through the console,
 * calls
 *
 * - `POST /api/manager/remote-chats`          — start a chat here and its first turn;
 * - `GET  /api/manager/remote-chats/:threadId` — one status line of such a chat;
 * - `POST /api/manager/remote-chats/:threadId/messages` — the chat that started
 *   it writes into it again, by the rules of a chat here (`agentDeliveryBlock`);
 * - `GET  /api/manager/started-by`            — chats here an assistant started
 *   (this computer's assistants, and other computers' through the ledger),
 *   for the sidebar's "started by <name>".
 *
 * Rules:
 * - the chat lands in a project of THIS computer: by `projectId`, by `cwd`,
 *   or the project used last; never an assistant's own workspace;
 * - it runs in at most the caller's `runtimeMode` (absent: Ask mode) and
 *   never wider than the project's chats already run;
 * - the turn carries a system origin (`remote-chat`), so no local watcher
 *   mistakes it for the person;
 * - status is readable only for chats that arrived this way.
 *
 * Handlers return `{ status, body }`; the HTTP layer is a thin adapter.
 *
 * @module remoteComputers/remoteChatHost
 */
import * as os from "node:os";

import {
  ASSISTANT_PROJECT_ID,
  CommandId,
  isAssistantProjectId,
  type ManagerRemoteChatCreateInput,
  type ManagerRemoteChatMessageInput,
  type ManagerRemoteChatResult,
  type ManagerRemoteChatStatus,
  type ManagerStartedByEntry,
  MessageId,
  type ModelSelection,
  type OrchestrationMessage,
  type OrchestrationProjectShell,
  type OrchestrationThreadShell,
  ProjectId,
  type RuntimeMode,
  type ServerProvider,
  ThreadId,
} from "@t3tools/contracts";
import { parseUnoWorkNote } from "@t3tools/shared/secretRequestCopy";
import { Effect, Option } from "effect";
import * as crypto from "node:crypto";

import {
  AGENTS_CLOSED_MESSAGE,
  defaultTitleFromText,
  deriveAgentThreadStatus,
  HUMAN_ACTIVE_MESSAGE,
  isClosedToAgents,
  lastAssistantMessage,
  normalizeWorkspacePath,
  resolveProviderModelSelection,
  TARGET_BUSY_MESSAGE,
} from "../agentThreads/logic.ts";
import { makeRegisterFolder } from "../agentThreads/registerFolder.ts";
import { owningAssistant } from "../assistants/localAssistantStore.ts";
import { selectAutoBootstrapModelSelection } from "../provider/autoBootstrapModelSelection.ts";
import { clipMiddle, isAssistantConversationThread } from "../manager/assistantPush.ts";
import type { AssistantPushServiceShape } from "../manager/Services/AssistantPush.ts";
import { selectionNotReadyMessage } from "../manager/personRouting.ts";
import { workStatusState } from "../manager/workStatus.ts";
import { systemCommandOrigin } from "../orchestration/commandOrigin.ts";
import {
  capRuntimeMode,
  inheritProjectThreadModes,
  isRuntimeModeWider,
} from "../orchestration/projectThreadModes.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { IncomingRemoteChat } from "./remoteChatStore.ts";

/** Component of the system origin every remote chat command carries. */
export const REMOTE_CHAT_ORIGIN_COMPONENT = "remote-chat";
/**
 * How much of the last answer a status carries: the computer that asked can
 * read nothing else of the chat, so its beginning and its end both go
 * (`clipMiddle`). Was 600 from the start, which cut the conclusion (10.11).
 */
export const REMOTE_CHAT_LAST_MESSAGE_CHARS = 4_000;
const MAX_TEXT_CHARS = 20_000;
const MAX_TITLE_CHARS = 120;
/** Enough to tell the starting chat's messages from the person's: only the newest are asked about. */
const MAX_KEPT_MESSAGE_IDS = 200;

export interface RemoteChatHostReply {
  readonly status: number;
  readonly body: unknown;
}

export interface RemoteChatHostDeps {
  readonly engine: Pick<OrchestrationEngineShape, "dispatch">;
  readonly projections: Pick<
    ProjectionSnapshotQueryShape,
    | "getShellSnapshot"
    | "getThreadShellById"
    | "getThreadDetailById"
    | "getProjectShellById"
    | "getActiveProjectByWorkspaceRoot"
    | "getFirstActiveThreadIdByProjectId"
  >;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  /** The access the person set for new chats of a project; null: unreadable. */
  readonly newChatRuntimeMode?: (projectId: ProjectId) => Effect.Effect<RuntimeMode | null>;
  /** Settings `harnessUnoCredits`: harnesses allowed to run on Uno credits here. */
  readonly getHarnessUnoCredits?: Effect.Effect<Readonly<Record<string, boolean>>>;
  readonly incoming: {
    readonly record: (entry: IncomingRemoteChat) => Effect.Effect<void>;
    readonly list: Effect.Effect<ReadonlyArray<IncomingRemoteChat>>;
  };
  /**
   * How a chat's turn stands by the push's own probe (it knows a turn that
   * never started and an answer still landing). Absent: the shell's status.
   */
  readonly outcomeOf?: AssistantPushServiceShape["outcomeOf"];
  /** Which assistant of this computer started which chat (`create_thread` ledger). */
  readonly startedChats: Effect.Effect<ReadonlyMap<string, string>>;
  /** An assistant's name as the person sees it (team name, else its project title). */
  readonly assistantName: (projectId: string, projectTitle: string) => Effect.Effect<string>;
  readonly home?: string;
  readonly nowMs?: () => number;
}

const fail = (status: number, error: string, message: string): RemoteChatHostReply => ({
  status,
  body: { ok: false, error, message },
});

const expandHome = (raw: string, home: string) =>
  raw === "~" ? home : raw.startsWith("~/") ? `${home}${raw.slice(1)}` : raw;

/** The project a chat without `projectId` / `cwd` lands in: the person's project used last. */
export function defaultProjectFor(
  projects: ReadonlyArray<Pick<OrchestrationProjectShell, "id" | "updatedAt">>,
  threads: ReadonlyArray<Pick<OrchestrationThreadShell, "projectId" | "updatedAt" | "archivedAt">>,
): ProjectId | null {
  const lastUse = new Map<string, string>();
  for (const thread of threads) {
    if (thread.archivedAt !== null) continue;
    const seen = lastUse.get(thread.projectId);
    if (seen === undefined || thread.updatedAt > seen)
      lastUse.set(thread.projectId, thread.updatedAt);
  }
  const candidates = projects
    .filter((project) => !isAssistantProjectId(project.id))
    .map((project) => ({
      id: project.id,
      at: lastUse.get(project.id) ?? project.updatedAt,
    }))
    .toSorted((a, b) => b.at.localeCompare(a.at));
  return candidates[0]?.id ?? null;
}

/**
 * What a project without a default AI runs on: what its newest chat ran on,
 * else the newest chat of this computer (the person's last pick).
 */
export function lastUsedModel(
  threads: ReadonlyArray<
    Pick<OrchestrationThreadShell, "projectId" | "updatedAt" | "archivedAt" | "modelSelection">
  >,
  projectId: string,
): ModelSelection | null {
  const live = threads
    .filter((thread) => thread.archivedAt === null && !isAssistantProjectId(thread.projectId))
    .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  return (
    live.find((thread) => thread.projectId === projectId)?.modelSelection ??
    live[0]?.modelSelection ??
    null
  );
}

/** `ManagerWorkStatusState` → the remote status word the caller reads. */
export function remoteStateWord(state: ReturnType<typeof workStatusState>): string {
  switch (state) {
    case "needs_you":
      return "waiting-for-you";
    default:
      return state;
  }
}

/** Verdicts of the push's probe as the words of {@link remoteStateWord}. */
const STATE_OF_VERDICT = {
  completed: "done",
  error: "failed",
  interrupted: "stopped",
  needs_user: "waiting-for-you",
  idle: "idle",
} as const;

/** The person wrote it there: not the starting chat, another agent or Uno Work itself. */
export const isPersonsMessage = (
  message: Pick<OrchestrationMessage, "id" | "role" | "text" | "sentByThreadId" | "createdAt">,
  entry: IncomingRemoteChat,
): boolean =>
  message.role === "user" &&
  (message.sentByThreadId ?? null) === null &&
  !(entry.messageIds ?? []).includes(message.id) &&
  // The first message of a chat started before ids were kept.
  message.createdAt !== entry.startedAt &&
  parseUnoWorkNote(message.text) === null;

const isReply = (value: unknown): value is RemoteChatHostReply =>
  typeof value === "object" && value !== null && "status" in value && "body" in value;

export function makeRemoteChatHost(deps: RemoteChatHostDeps) {
  const home = deps.home ?? os.homedir();
  const nowMs = deps.nowMs ?? (() => Date.now());

  /**
   * The home folder's project ("Home folder", where New chat starts on a new
   * computer), created now when this computer has none — a fresh computer
   * has no projects, and a chat sent here must still start (live 28.10).
   */
  const homeProject = Effect.gen(function* () {
    const root = normalizeWorkspacePath(home);
    const existing = yield* deps.projections.getActiveProjectByWorkspaceRoot(root);
    if (Option.isSome(existing) && !isAssistantProjectId(existing.value.id)) {
      const shell = yield* deps.projections.getProjectShellById(existing.value.id);
      if (Option.isSome(shell)) return shell.value;
    }
    const selection = selectAutoBootstrapModelSelection(yield* deps.getProviders);
    if (selection === null) {
      return fail(
        409,
        "no_ai",
        "No AI is ready on this computer yet. Sign in to Uno there (or set up an agent in Settings → Agents).",
      );
    }
    const projectId = ProjectId.make(crypto.randomUUID());
    yield* deps.engine.dispatch(
      {
        type: "project.create",
        commandId: CommandId.make(`remote-chat:project:${crypto.randomUUID()}`),
        projectId,
        title: "Home folder",
        workspaceRoot: root,
        defaultModelSelection: selection,
        createdAt: new Date(nowMs()).toISOString(),
      },
      { origin: systemCommandOrigin(REMOTE_CHAT_ORIGIN_COMPONENT, "home folder") },
    );
    for (let tries = 0; tries < 50; tries += 1) {
      const shell = yield* deps.projections.getProjectShellById(projectId);
      if (Option.isSome(shell)) return shell.value;
      yield* Effect.sleep("100 millis");
    }
    return fail(500, "internal_error", "This computer couldn't open its home folder.");
  });

  const registerFolder = makeRegisterFolder({
    engine: deps.engine,
    projections: deps.projections,
    defaultModelSelection: deps.getProviders.pipe(Effect.map(selectAutoBootstrapModelSelection)),
    home,
    nowMs,
  });

  const resolveProject = (input: ManagerRemoteChatCreateInput) =>
    Effect.gen(function* () {
      if (input.projectId !== undefined && input.projectId.trim().length > 0) {
        const id = ProjectId.make(input.projectId.trim());
        if (isAssistantProjectId(id)) {
          return fail(
            403,
            "project_not_allowed",
            "An assistant's own folder can't take chats from another computer.",
          );
        }
        const found = yield* deps.projections.getProjectShellById(id);
        return Option.isSome(found)
          ? found.value
          : fail(
              404,
              "project_not_found",
              `There is no project "${input.projectId}" on this computer.`,
            );
      }
      if (input.cwd !== undefined && input.cwd.trim().length > 0) {
        const root = normalizeWorkspacePath(expandHome(input.cwd.trim(), home));
        const found = yield* deps.projections.getActiveProjectByWorkspaceRoot(root);
        // The folder is here but no project yet: it becomes one (the
        // person's ~/projects/<x> never added to Uno Work). Not here at all:
        // the chat starts in this computer's home folder — like New chat on a
        // new machine — and can clone or create what it needs there.
        if (Option.isNone(found)) {
          const registered = yield* registerFolder(root);
          return registered ?? (yield* homeProject);
        }
        if (isAssistantProjectId(found.value.id)) {
          return yield* homeProject;
        }
        const shell = yield* deps.projections.getProjectShellById(found.value.id);
        return Option.isSome(shell)
          ? shell.value
          : fail(
              404,
              "project_not_found",
              `There is no project at ${input.cwd.trim()} on this computer.`,
            );
      }
      const snapshot = yield* deps.projections.getShellSnapshot();
      const id = defaultProjectFor(snapshot.projects, snapshot.threads);
      const project = id === null ? undefined : snapshot.projects.find((entry) => entry.id === id);
      return project ?? (yield* homeProject);
    });

  const resolveModel = (input: ManagerRemoteChatCreateInput, project: OrchestrationProjectShell) =>
    Effect.gen(function* () {
      const provider = input.provider?.trim();
      const model = input.model?.trim();
      const providers = yield* deps.getProviders;
      const uno = deps.getHarnessUnoCredits === undefined ? {} : yield* deps.getHarnessUnoCredits;
      const notReady = (selection: ModelSelection) =>
        selectionNotReadyMessage(selection, providers, uno);
      if (provider !== undefined && provider.length > 0) {
        const resolved = resolveProviderModelSelection({
          provider,
          model: model !== undefined && model.length > 0 ? model : undefined,
          providers,
        });
        if (!resolved.ok) return fail(400, "invalid_provider", resolved.message);
        // Asked for by name and signed out here: said now, not by a chat that
        // dies on its first turn (30.11, Codex with a revoked sign-in).
        const reason = notReady(resolved.selection);
        return reason === null ? resolved.selection : fail(409, "harness_not_ready", reason);
      }
      const base =
        project.defaultModelSelection ??
        lastUsedModel((yield* deps.projections.getShellSnapshot()).threads, project.id);
      if (base === null) {
        return fail(
          400,
          "model_required",
          'This computer has no default AI for that project — pass "provider" (e.g. "claudeAgent", "codex", "uno").',
        );
      }
      const reason = notReady(base);
      if (reason === null) {
        return model !== undefined && model.length > 0
          ? ({ instanceId: base.instanceId, model } satisfies ModelSelection)
          : base;
      }
      // Nobody named the harness and the default one can't start here: the
      // one that can takes the chat. A named model belongs to its harness.
      const ready = selectAutoBootstrapModelSelection(
        providers.filter(
          (entry) => notReady({ instanceId: entry.instanceId, model: base.model }) === null,
        ),
      );
      if (ready === null || (model !== undefined && model.length > 0)) {
        return fail(409, "harness_not_ready", reason);
      }
      yield* Effect.logInfo("remote chat: default harness not ready, using another").pipe(
        Effect.annotateLogs({ from: base.instanceId, to: ready.instanceId }),
      );
      return ready;
    });

  /**
   * `options.threadId`: the new chat's id, chosen by the caller (a chat
   * started at a cloud chat's request is held to the rules before its first
   * turn: chatRequests/).
   */
  const create = (
    input: ManagerRemoteChatCreateInput,
    options?: { readonly threadId?: ThreadId },
  ): Effect.Effect<RemoteChatHostReply> =>
    Effect.gen(function* () {
      const text = input.text.trim();
      if (text.length === 0 || text.length > MAX_TEXT_CHARS) {
        return fail(400, "invalid_payload", `"text" is 1–${MAX_TEXT_CHARS} characters.`);
      }
      const project = yield* resolveProject(input);
      if (isReply(project)) return project;
      const modelSelection = yield* resolveModel(input, project);
      if (isReply(modelSelection)) return modelSelection;
      const inherited = yield* inheritProjectThreadModes(deps.projections, project.id);
      // The person's own setting for new chats here; an assistant's project
      // keeps the mode of its chats (its preset). Never wider than the chat that asked.
      const own =
        deps.newChatRuntimeMode === undefined || isAssistantProjectId(project.id)
          ? null
          : yield* deps.newChatRuntimeMode(project.id);
      const runtimeMode = capRuntimeMode(
        own ?? inherited.runtimeMode,
        input.runtimeMode ?? "approval-required",
      );
      const title = (input.title?.trim() || defaultTitleFromText(text)).slice(0, MAX_TITLE_CHARS);
      const threadId = options?.threadId ?? ThreadId.make(crypto.randomUUID());
      const createdAt = new Date(nowMs()).toISOString();
      const origin = systemCommandOrigin(
        REMOTE_CHAT_ORIGIN_COMPONENT,
        `${input.startedBy.assistantName} on ${input.startedBy.fromComputerName}`,
      );
      yield* deps.engine.dispatch(
        {
          type: "thread.create",
          commandId: CommandId.make(`remote-chat:create:${crypto.randomUUID()}`),
          threadId,
          projectId: project.id,
          title,
          modelSelection,
          runtimeMode,
          interactionMode: inherited.interactionMode,
          branch: null,
          worktreePath: null,
          createdAt,
        },
        { origin },
      );
      const messageId = MessageId.make(crypto.randomUUID());
      yield* deps.incoming.record({
        messageIds: [messageId],
        threadId,
        assistantName: input.startedBy.assistantName,
        assistantProjectId: input.startedBy.assistantProjectId,
        fromComputerName: input.startedBy.fromComputerName,
        fromBoxId: input.startedBy.fromBoxId,
        fromThreadId: input.startedBy.fromThreadId,
        startedAt: createdAt,
        ...(input.startedBy.apps !== undefined ? { apps: input.startedBy.apps } : {}),
        ...(input.startedBy.preset !== undefined ? { preset: input.startedBy.preset } : {}),
      });
      yield* deps.engine.dispatch(
        {
          type: "thread.turn.start",
          commandId: CommandId.make(`remote-chat:turn:${crypto.randomUUID()}`),
          threadId,
          message: {
            messageId,
            role: "user",
            text,
            attachments: [],
          },
          runtimeMode,
          interactionMode: inherited.interactionMode,
          createdAt,
        },
        { origin },
      );
      yield* Effect.logInfo("remote chat started here").pipe(
        Effect.annotateLogs({
          threadId,
          projectId: project.id,
          from: input.startedBy.fromComputerName,
          assistant: input.startedBy.assistantName,
          runtimeMode,
        }),
      );
      return {
        status: 200,
        body: { threadId, projectId: project.id, title } satisfies ManagerRemoteChatResult,
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("remote chat: start failed", { cause }).pipe(
          Effect.as(fail(500, "internal_error", "This computer couldn't start the chat.")),
        ),
      ),
    );

  const status = (rawThreadId: string): Effect.Effect<RemoteChatHostReply> =>
    Effect.gen(function* () {
      const id = rawThreadId.trim();
      const incoming = yield* deps.incoming.list;
      const entry = incoming.find((candidate) => candidate.threadId === id);
      if (id.length === 0 || entry === undefined) {
        return fail(404, "thread_not_found", "No such chat started from another computer here.");
      }
      const threadId = ThreadId.make(id);
      const shell = yield* deps.projections.getThreadShellById(threadId);
      if (Option.isNone(shell)) {
        return fail(404, "thread_not_found", "That chat is gone from this computer.");
      }
      const latest = shell.value.latestTurn;
      const turns = latest === null ? [] : [latest];
      const detail = yield* deps.projections.getThreadDetailById(threadId);
      // The whole answer, then its beginning and end: `lastAssistantText` is
      // a 600-character preview from the start, and the conclusion is at the end.
      const last = Option.isSome(detail) ? lastAssistantMessage(detail.value.messages) : null;
      const outcome =
        deps.outcomeOf === undefined || shell.value.archivedAt !== null
          ? null
          : yield* deps.outcomeOf(threadId);
      const verdict = outcome?.settled?.verdict ?? null;
      const state =
        shell.value.archivedAt !== null
          ? "stopped"
          : outcome === null
            ? remoteStateWord(workStatusState(shell.value, turns))
            : verdict === null
              ? "running"
              : STATE_OF_VERDICT[verdict.status];
      const newestAsk = Option.isSome(detail)
        ? detail.value.messages.findLast((message) => message.role === "user")
        : undefined;
      const turn = verdict?.turn ?? latest;
      return {
        status: 200,
        body: {
          threadId,
          title: shell.value.title,
          state,
          lastMessage: last === null ? null : clipMiddle(last, REMOTE_CHAT_LAST_MESSAGE_CHARS),
          updatedAt: shell.value.updatedAt,
          turnId: turn?.turnId ?? null,
          turnEndedAt: turn?.completedAt ?? null,
          error: verdict?.error ?? null,
          ...(verdict?.notStarted === true ? { notStarted: true } : {}),
          ...((shell.value.backgroundWork ?? null) !== null || outcome?.stillWorking === true
            ? { stillWorking: true }
            : {}),
          ...(newestAsk !== undefined && isPersonsMessage(newestAsk, entry)
            ? { byPerson: true }
            : {}),
          // Such a chat is never an agent's by itself (`isOpenToBot`): what the person did there says it.
          taken:
            isClosedToAgents(shell.value) ||
            (shell.value.handler ?? null) !== null ||
            Option.isNone(detail) ||
            detail.value.messages.some((message) => isPersonsMessage(message, entry)),
        } satisfies ManagerRemoteChatStatus,
      };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("remote chat: status failed", { cause }).pipe(
          Effect.as(fail(500, "internal_error", "This computer couldn't read the chat.")),
        ),
      ),
    );

  /**
   * The chat that started this one writes into it again. As a parent here:
   * even mid-turn while nobody else wrote there, else when it is free; never
   * into a chat closed to agents, waiting for the person, or allowed more
   * than the writer.
   */
  const message = (
    rawThreadId: string,
    input: ManagerRemoteChatMessageInput,
  ): Effect.Effect<RemoteChatHostReply> =>
    Effect.gen(function* () {
      const text = input.text.trim();
      if (text.length === 0 || text.length > MAX_TEXT_CHARS) {
        return fail(400, "invalid_payload", `"text" is 1–${MAX_TEXT_CHARS} characters.`);
      }
      const id = rawThreadId.trim();
      const entry = (yield* deps.incoming.list).find((candidate) => candidate.threadId === id);
      const shell =
        entry === undefined || entry.fromThreadId !== input.fromThreadId
          ? Option.none<OrchestrationThreadShell>()
          : yield* deps.projections.getThreadShellById(ThreadId.make(id));
      if (entry === undefined || Option.isNone(shell) || shell.value.archivedAt !== null) {
        return fail(404, "thread_not_found", "That chat is gone from this computer.");
      }
      const target = shell.value;
      if (isClosedToAgents(target)) return fail(409, "agents_closed", AGENTS_CLOSED_MESSAGE);
      const status = deriveAgentThreadStatus(target);
      if (status === "waiting") return fail(409, "human_active", HUMAN_ACTIVE_MESSAGE);
      if (status === "running") {
        const detail = yield* deps.projections.getThreadDetailById(target.id);
        const personWrote =
          Option.isNone(detail) ||
          detail.value.messages.some((candidate) => isPersonsMessage(candidate, entry));
        if (personWrote) return fail(409, "target_busy", TARGET_BUSY_MESSAGE);
      }
      if (isRuntimeModeWider(target.runtimeMode, input.runtimeMode)) {
        return fail(
          403,
          "runtime_mode_escalation",
          `That chat runs in "${target.runtimeMode}", wider than yours ("${input.runtimeMode}"): only the person may write there.`,
        );
      }
      const messageId = MessageId.make(crypto.randomUUID());
      // Before the turn: a status read in between must not take it for the person's.
      yield* deps.incoming.record({
        ...entry,
        messageIds: [...(entry.messageIds ?? []), messageId].slice(-MAX_KEPT_MESSAGE_IDS),
      });
      yield* deps.engine.dispatch(
        {
          type: "thread.turn.start",
          commandId: CommandId.make(`remote-chat:turn:${crypto.randomUUID()}`),
          threadId: target.id,
          message: { messageId, role: "user", text, attachments: [] },
          runtimeMode: target.runtimeMode,
          interactionMode: target.interactionMode,
          createdAt: new Date(nowMs()).toISOString(),
        },
        {
          origin: systemCommandOrigin(
            REMOTE_CHAT_ORIGIN_COMPONENT,
            `${entry.assistantName} on ${entry.fromComputerName}`,
          ),
        },
      );
      return { status: 200, body: { ok: true, threadId: target.id } };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("remote chat: message failed", { cause }).pipe(
          Effect.as(fail(500, "internal_error", "This computer couldn't take the message.")),
        ),
      ),
    );

  const startedBy = (): Effect.Effect<RemoteChatHostReply> =>
    Effect.gen(function* () {
      const snapshot = yield* deps.projections.getShellSnapshot();
      const byId = new Map(snapshot.threads.map((thread) => [thread.id as string, thread]));
      const projectTitle = new Map(snapshot.projects.map((p) => [p.id as string, p.title]));
      const ledger = yield* deps.startedChats;
      const names = new Map<string, string>();
      const nameOf = (projectId: string) =>
        Effect.gen(function* () {
          const known = names.get(projectId);
          if (known !== undefined) return known;
          const name = yield* deps.assistantName(projectId, projectTitle.get(projectId) ?? "");
          names.set(projectId, name);
          return name;
        });
      const items: Array<ManagerStartedByEntry> = [];
      for (const thread of snapshot.threads) {
        if (thread.archivedAt !== null || isAssistantConversationThread(thread)) continue;
        const owner = owningAssistant(thread, (id) => byId.get(id), ledger);
        if (owner === null) continue;
        items.push({
          threadId: thread.id,
          assistantName: yield* nameOf(owner),
          assistantProjectId: owner,
          local: true,
          fromComputerName: null,
          fromBoxId: null,
          startedAt: thread.createdAt,
        });
      }
      const listed = new Set(items.map((item) => item.threadId as string));
      for (const entry of yield* deps.incoming.list) {
        const thread = byId.get(entry.threadId);
        if (thread === undefined || thread.archivedAt !== null || listed.has(entry.threadId)) {
          continue;
        }
        items.push({
          threadId: ThreadId.make(entry.threadId),
          assistantName: entry.assistantName,
          assistantProjectId: entry.assistantProjectId,
          local: false,
          fromComputerName: entry.fromComputerName,
          fromBoxId: entry.fromBoxId,
          startedAt: entry.startedAt,
        });
      }
      items.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
      return { status: 200, body: { items } };
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError("started-by list failed", { cause }).pipe(
          Effect.as(fail(500, "internal_error", "Couldn't list the chats assistants started.")),
        ),
      ),
    );

  return { create, status, message, startedBy };
}

/** An assistant's name as the person sees it — the same rule as `memberName` (assistantTeam.ts). */
export const assistantDisplayName = (
  projectId: string,
  projectTitle: string,
  teamName: string | null,
): string =>
  teamName?.trim() ||
  (projectId === ASSISTANT_PROJECT_ID ? "Uno" : projectTitle.trim() || "Assistant");
