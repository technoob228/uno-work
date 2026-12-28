import {
  type OrchestrationCommand,
  type OrchestrationCommandOrigin,
  type OrchestrationMessage,
  type OrchestrationProject,
  type OrchestrationProjectShell,
  type OrchestrationThread,
  type OrchestrationThreadShell,
  type ModelSelection,
  type ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ThreadId,
} from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import { Effect, Option } from "effect";
import * as fs from "node:fs";
import * as os from "node:os";
import * as nodePath from "node:path";
import { describe } from "vitest";

import type { AssistantAccessView } from "../assistants/assistantAccess.ts";
import type { BridgeAuthorization } from "../browserBridge.ts";
import { OrchestrationCommandInvariantError } from "../orchestration/Errors.ts";
import type { OrchestrationDispatchError } from "../orchestration/Errors.ts";
import { strongestReadyModelSelection } from "../manager/personRouting.ts";
import { ROUTING_TEMPLATE } from "../manager/routingTemplate.ts";
import { AGENTS_CLOSED_MESSAGE, HUMAN_ACTIVE_MESSAGE, TARGET_BUSY_MESSAGE } from "./logic.ts";
import {
  type AgentThreadsDeps,
  type AgentThreadsRemoteDeps,
  type AgentThreadsScope,
  makeAgentThreadsHandlers,
} from "./service.ts";
import type { RemoteChatStartInput } from "../remoteComputers/RemoteComputers.ts";
import { remoteError } from "../remoteComputers/remoteDaemonClient.ts";

const OWN_PROJECT = "project-own" as ProjectId;
const OTHER_PROJECT = "project-other" as ProjectId;
const CALLER = "thread-caller" as ThreadId;
const CHILD = "thread-child" as ThreadId;
const FOREIGN = "thread-foreign" as ThreadId;
const T0 = "2026-09-14T10:00:00.000Z";

const scoped = (threadId: string = CALLER): BridgeAuthorization => ({
  context: { threadId, cwd: "/p/own" },
  kind: "thread",
});

const projectShell = (
  id: ProjectId,
  overrides: Partial<OrchestrationProjectShell> = {},
): OrchestrationProjectShell =>
  ({
    id,
    title: id,
    workspaceRoot: id === OWN_PROJECT ? "/p/own" : "/p/other",
    defaultModelSelection: { instanceId: "codex", model: "gpt-5.4" },
    scripts: [],
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  }) as OrchestrationProjectShell;

const threadShell = (
  id: ThreadId,
  overrides: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell =>
  ({
    id,
    projectId: OWN_PROJECT,
    title: id,
    modelSelection: { instanceId: "claudeAgent", model: "claude-opus-4-6" },
    runtimeMode: "full-access",
    interactionMode: "plan",
    branch: null,
    worktreePath: null,
    latestTurn: null,
    createdAt: T0,
    updatedAt: T0,
    archivedAt: null,
    session: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...overrides,
  }) as OrchestrationThreadShell;

const message = (overrides: Partial<OrchestrationMessage>): OrchestrationMessage =>
  ({
    id: `m-${Math.random()}`,
    role: "user",
    text: "",
    turnId: null,
    streaming: false,
    createdAt: T0,
    updatedAt: T0,
    ...overrides,
  }) as OrchestrationMessage;

const providers: ReadonlyArray<ServerProvider> = [
  {
    instanceId: ProviderInstanceId.make("codex"),
    driver: ProviderDriverKind.make("codex"),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: T0,
    models: [{ slug: "gpt-5.4", name: "gpt-5.4", isCustom: false, capabilities: null }],
    slashCommands: [],
    skills: [],
  },
];

interface Fixture {
  readonly handlers: ReturnType<typeof makeAgentThreadsHandlers>;
  readonly dispatched: Array<{
    readonly command: OrchestrationCommand;
    readonly origin: OrchestrationCommandOrigin | undefined;
  }>;
  readonly threads: Map<string, OrchestrationThreadShell>;
}

function makeFixture(options?: {
  readonly scope?: AgentThreadsScope;
  readonly threads?: ReadonlyArray<OrchestrationThreadShell>;
  readonly projects?: ReadonlyArray<OrchestrationProjectShell>;
  readonly messages?: ReadonlyArray<OrchestrationMessage>;
  readonly dispatchError?: OrchestrationDispatchError;
  readonly onSleep?: (threads: Map<string, OrchestrationThreadShell>) => void;
  readonly assistantAllowlist?: "all" | ReadonlyArray<string>;
  /** Whose chat the caller is (assistants/assistantAccess.ts); wins over assistantAllowlist. */
  readonly callerAssistant?: (caller: OrchestrationThreadShell) => AssistantAccessView | null;
  /** Thread every project inherits its modes from (default: none). */
  readonly inheritModesFrom?: ThreadId;
  readonly newChatMode?: "full-access" | "auto-accept-edits" | "approval-required";
  readonly remote?: AgentThreadsRemoteDeps;
  readonly providers?: ReadonlyArray<ServerProvider>;
  readonly personalDefault?: Effect.Effect<ModelSelection | null>;
  readonly defaultModelSelection?: ModelSelection | null;
  readonly handed?: Pick<AgentThreadsDeps, "handedElsewhere" | "toRemoteHandler">;
  readonly outcomes?: Pick<AgentThreadsDeps, "outcomesComeBack" | "noteRead" | "carryLetters">;
}): Fixture {
  const dispatched: Fixture["dispatched"] = [];
  const threads = new Map<string, OrchestrationThreadShell>(
    (
      options?.threads ?? [
        threadShell(CALLER),
        threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "agent" }),
        threadShell(FOREIGN, {
          spawnedByThreadId: "someone-else" as ThreadId,
          controller: "agent",
        }),
      ]
    ).map((thread) => [thread.id, thread]),
  );
  const projects = new Map<string, OrchestrationProjectShell>(
    (options?.projects ?? [projectShell(OWN_PROJECT), projectShell(OTHER_PROJECT)]).map(
      (project) => [project.id, project],
    ),
  );
  let clock = Date.parse(T0);

  const handlers = makeAgentThreadsHandlers({
    engine: {
      dispatch: (command, dispatchOptions) =>
        options?.dispatchError
          ? Effect.fail(options.dispatchError)
          : Effect.sync(() => {
              dispatched.push({ command, origin: dispatchOptions?.origin });
              return { sequence: dispatched.length };
            }),
    },
    projections: {
      getThreadShellById: (threadId) => Effect.succeed(Option.fromNullishOr(threads.get(threadId))),
      getThreadDetailById: (threadId) =>
        Effect.succeed(
          threads.has(threadId)
            ? Option.some({
                ...threads.get(threadId),
                messages: options?.messages ?? [],
              } as unknown as OrchestrationThread)
            : Option.none(),
        ),
      getProjectShellById: (projectId) =>
        Effect.succeed(Option.fromNullishOr(projects.get(projectId))),
      getShellSnapshot: () =>
        Effect.succeed({
          snapshotSequence: 1,
          projects: [...projects.values()],
          threads: [...threads.values()],
          updatedAt: T0,
        }),
      getActiveProjectByWorkspaceRoot: (root) =>
        Effect.succeed(
          Option.fromNullishOr(
            [...projects.values()].find((project) => project.workspaceRoot === root) as
              | OrchestrationProject
              | undefined,
          ),
        ),
      getFirstActiveThreadIdByProjectId: () =>
        Effect.succeed(Option.fromNullishOr(options?.inheritModesFrom)),
    },
    getAgentThreadsScope: Effect.succeed(options?.scope ?? "own-project"),
    ...(options?.callerAssistant !== undefined
      ? { getCallerAssistant: (caller) => Effect.succeed(options.callerAssistant!(caller)) }
      : options?.assistantAllowlist !== undefined
        ? {
            // A Full assistant: a chat in an assistant workspace is its conversation.
            getCallerAssistant: (caller) =>
              Effect.succeed(
                caller.projectId.startsWith("assistant-")
                  ? {
                      projectId: caller.projectId,
                      preset: "full" as const,
                      allowlist: options.assistantAllowlist as "all" | ReadonlyArray<ProjectId>,
                    }
                  : null,
              ),
          }
        : {}),
    getProviders: Effect.succeed(options?.providers ?? providers),
    ...(options?.newChatMode
      ? { newChatRuntimeMode: () => Effect.succeed(options.newChatMode!) }
      : {}),
    ...(options?.personalDefault ? { personalDefault: options.personalDefault } : {}),
    ...(options?.defaultModelSelection !== undefined
      ? { getDefaultModelSelection: Effect.succeed(options.defaultModelSelection) }
      : {}),
    ...(options?.remote ? { remote: options.remote } : {}),
    ...options?.handed,
    ...options?.outcomes,
    pollIntervalMs: 1_000,
    nowMs: () => clock,
    sleep: (ms) =>
      Effect.sync(() => {
        clock += ms;
        options?.onSleep?.(threads);
      }),
  });
  return { handlers, dispatched, threads };
}

const body = (reply: { readonly body: unknown }) => reply.body as Record<string, any>;

describe("agent threads bridge: auth", () => {
  it.effect("401 without a valid token, 403 for the base token or an unknown caller", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const noToken = yield* handlers.createThread(null, { text: "hi" });
      assert.strictEqual(noToken.status, 401);
      const baseToken = yield* handlers.listThreads({ context: undefined, kind: "legacy" });
      assert.strictEqual(baseToken.status, 403);
      assert.strictEqual(body(baseToken).error, "thread_context_required");
      const cwdOnly = yield* handlers.listThreads({ context: { cwd: "/p/own" }, kind: "thread" });
      assert.strictEqual(cwdOnly.status, 403);
      const gone = yield* handlers.createThread(scoped("thread-deleted"), { text: "hi" });
      assert.strictEqual(gone.status, 403);
      assert.strictEqual(dispatched.length, 0);
    }),
  );
});

describe("agent threads bridge: POST /api/threads", () => {
  it.effect("a new chat takes the caller's letters mark before its first turn", () => {
    const carried: unknown[] = [];
    const carryLetters = (from: string, to: string) =>
      Effect.sync(() => void carried.push([from, to, made.dispatched.length]));
    const made: Fixture = makeFixture({ outcomes: { carryLetters } });
    return Effect.gen(function* () {
      const reply = yield* made.handlers.createThread(scoped(), { text: "hi" });
      assert.deepStrictEqual(carried, [[CALLER, body(reply).threadId, 1]]);
    });
  });

  it.effect("spawns in the caller's project with its model and modes, then starts the turn", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.createThread(scoped(), { text: "  Write tests\nfor billing " });
      assert.strictEqual(reply.status, 200);
      assert.deepStrictEqual(
        { ...body(reply), threadId: undefined },
        {
          ok: true,
          threadId: undefined,
          projectId: OWN_PROJECT,
          title: "Write tests for billing",
          controller: "agent",
          kind: "thread",
        },
      );
      assert.strictEqual(dispatched.length, 2);
      const [create, turn] = dispatched;
      assert.deepStrictEqual(create?.origin, { kind: "agent", threadId: CALLER });
      assert.deepStrictEqual(turn?.origin, { kind: "agent", threadId: CALLER });
      const createCommand = create?.command as Extract<
        OrchestrationCommand,
        { type: "thread.create" }
      >;
      assert.strictEqual(createCommand.type, "thread.create");
      assert.strictEqual(createCommand.spawnedByThreadId, CALLER);
      assert.strictEqual(createCommand.projectId, OWN_PROJECT);
      assert.deepStrictEqual(createCommand.modelSelection, {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        model: "claude-opus-4-6",
      });
      assert.strictEqual(createCommand.runtimeMode, "full-access");
      assert.strictEqual(createCommand.interactionMode, "plan");
      const turnCommand = turn?.command as Extract<
        OrchestrationCommand,
        { type: "thread.turn.start" }
      >;
      assert.strictEqual(turnCommand.type, "thread.turn.start");
      assert.strictEqual(turnCommand.threadId, createCommand.threadId);
      assert.strictEqual(turnCommand.message.text, "Write tests\nfor billing");
      assert.strictEqual(body(reply).threadId, createCommand.threadId);
    }),
  );

  it.effect("keeps what the chat is for: a subagent or a thread (Misha 14.11)", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.createThread(scoped(), {
        text: "Review the copy",
        kind: "subagent",
      });
      assert.strictEqual(reply.status, 200);
      assert.strictEqual(body(reply).kind, "subagent");
      const createCommand = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.create" }
      >;
      assert.strictEqual(createCommand.spawnKind, "subagent");
      const bad = yield* handlers.createThread(scoped(), { text: "x", kind: "helper" });
      assert.strictEqual(bad.status, 400);
    }),
  );

  it.effect("rejects empty text and oversized text", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      assert.strictEqual((yield* handlers.createThread(scoped(), { text: " " })).status, 400);
      assert.strictEqual((yield* handlers.createThread(scoped(), null)).status, 400);
      assert.strictEqual(
        (yield* handlers.createThread(scoped(), { text: "x".repeat(32_001) })).status,
        400,
      );
      assert.strictEqual(dispatched.length, 0);
    }),
  );

  it.effect("another project is 403 project_not_allowed under own-project scope", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const byId = yield* handlers.createThread(scoped(), { text: "hi", projectId: OTHER_PROJECT });
      assert.strictEqual(byId.status, 403);
      assert.strictEqual(body(byId).error, "project_not_allowed");
      const byCwd = yield* handlers.createThread(scoped(), { text: "hi", cwd: "/p/other" });
      assert.strictEqual(byCwd.status, 403);
      // Own project by id or by a cwd inside it stays allowed.
      const own = yield* handlers.createThread(scoped(), { text: "hi", cwd: "/p/own/src" });
      assert.strictEqual(own.status, 200);
      assert.strictEqual(body(own).projectId, OWN_PROJECT);
      assert.strictEqual(dispatched.length, 2);
    }),
  );

  it.effect(
    "any-project scope allows another project with its default model and inherited modes",
    () =>
      Effect.gen(function* () {
        const { handlers, dispatched } = makeFixture({ scope: "any-project" });
        const reply = yield* handlers.createThread(scoped(), { text: "hi", cwd: "/p/other/" });
        assert.strictEqual(reply.status, 200);
        assert.strictEqual(body(reply).projectId, OTHER_PROJECT);
        const create = dispatched[0]?.command as Extract<
          OrchestrationCommand,
          { type: "thread.create" }
        >;
        assert.deepStrictEqual(create.modelSelection, {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.4",
        });
        // No threads in the other project to inherit from → narrowest mode.
        assert.strictEqual(create.runtimeMode, "approval-required");
        assert.strictEqual(create.interactionMode, "default");

        const unknown = yield* handlers.createThread(scoped(), { text: "hi", projectId: "nope" });
        assert.strictEqual(unknown.status, 404);
      }),
  );

  it.effect("400 when the other project has no default model and no provider is given", () =>
    Effect.gen(function* () {
      const { handlers } = makeFixture({
        scope: "any-project",
        projects: [
          projectShell(OWN_PROJECT),
          projectShell(OTHER_PROJECT, { defaultModelSelection: null }),
        ],
      });
      const reply = yield* handlers.createThread(scoped(), {
        text: "hi",
        projectId: OTHER_PROJECT,
      });
      assert.strictEqual(reply.status, 400);
      assert.strictEqual(body(reply).error, "model_required");
    }),
  );

  it.effect("resolves an explicit provider, rejects an unknown one", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.createThread(scoped(), { text: "hi", provider: "codex" });
      assert.strictEqual(reply.status, 200);
      const create = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.create" }
      >;
      assert.deepStrictEqual(create.modelSelection, {
        instanceId: ProviderInstanceId.make("codex"),
        model: "gpt-5.4",
      });
      const bad = yield* handlers.createThread(scoped(), { text: "hi", provider: "gemini" });
      assert.strictEqual(bad.status, 400);
      assert.strictEqual(body(bad).error, "invalid_provider");
    }),
  );
});

describe("agent threads bridge: reading children", () => {
  it.effect("lists only the caller's children", () =>
    Effect.gen(function* () {
      const { handlers } = makeFixture({
        messages: [message({ role: "assistant", text: "done" })],
      });
      const reply = yield* handlers.listThreads(scoped());
      assert.strictEqual(reply.status, 200);
      const threads = body(reply).threads as Array<Record<string, unknown>>;
      assert.deepStrictEqual(
        threads.map((thread) => [
          thread.id,
          thread.status,
          thread.controller,
          thread.lastAssistantText,
        ]),
        [[CHILD, "idle", "agent", "done"]],
      );
    }),
  );

  it.effect("404 for missing, archived and out-of-scope threads; release stays parent-only", () =>
    Effect.gen(function* () {
      const threads = [
        threadShell(CALLER),
        threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "agent" }),
        threadShell(FOREIGN, {
          spawnedByThreadId: "someone-else" as ThreadId,
          controller: "agent",
        }),
        threadShell("thread-archived" as ThreadId, { archivedAt: T0 }),
        threadShell("thread-elsewhere" as ThreadId, { projectId: OTHER_PROJECT }),
      ];
      const { handlers, dispatched } = makeFixture({ threads });
      const params = { limit: null, waitMs: null };
      for (const threadId of ["missing", "thread-archived", "thread-elsewhere"]) {
        assert.strictEqual(
          (yield* handlers.getThread(scoped(), { threadId, ...params })).status,
          404,
        );
        assert.strictEqual(
          (yield* handlers.sendMessage(scoped(), { threadId, body: { text: "hi" } })).status,
          404,
        );
      }
      assert.strictEqual(
        (yield* handlers.releaseThread(scoped(), { threadId: FOREIGN })).status,
        404,
      );
      assert.strictEqual(dispatched.length, 0);

      // "any-project" opens other projects.
      const wide = makeFixture({ threads, scope: "any-project" });
      const elsewhere = yield* wide.handlers.getThread(scoped(), {
        threadId: "thread-elsewhere",
        ...params,
      });
      assert.strictEqual(elsewhere.status, 200);
      assert.strictEqual(body(elsewhere).relation, "peer");
    }),
  );

  it.effect("maps message authors and honors limit", () =>
    Effect.gen(function* () {
      const { handlers } = makeFixture({
        messages: [
          message({ role: "user", text: "old", sentByThreadId: CALLER }),
          message({ role: "user", text: "task", sentByThreadId: CALLER }),
          message({ role: "assistant", text: "working" }),
          message({ role: "user", text: "stop, do X instead" }),
        ],
      });
      const reply = yield* handlers.getThread(scoped(), {
        threadId: CHILD,
        limit: "3",
        waitMs: null,
      });
      assert.strictEqual(reply.status, 200);
      assert.deepStrictEqual(
        (body(reply).messages as Array<Record<string, unknown>>).map((m) => [m.author, m.text]),
        [
          ["you", "task"],
          ["assistant", "working"],
          ["human", "stop, do X instead"],
        ],
      );
      assert.strictEqual(body(reply).controller, "agent");
      assert.strictEqual(body(reply).pendingApproval, false);
    }),
  );

  it.effect("pages back through a chat and reads a long message on", () =>
    Effect.gen(function* () {
      const long = "y".repeat(16_000) + "the rest";
      const { handlers } = makeFixture({
        messages: [
          message({ role: "user", text: "first" }),
          message({ role: "assistant", text: long }),
          message({ role: "user", text: "third" }),
          message({ role: "assistant", text: "fourth" }),
        ],
      });
      const page = yield* handlers.getThread(scoped(), {
        threadId: CHILD,
        limit: "2",
        waitMs: null,
        before: "2",
      });
      const paged = body(page).messages as Array<Record<string, unknown>>;
      assert.strictEqual(body(page).totalMessages, 4);
      assert.deepStrictEqual(
        paged.map((entry) => (entry.text as string).length),
        [5, 16_000],
      );
      assert.strictEqual(paged[1]?.truncated, true);

      const rest = yield* handlers.getThread(scoped(), {
        threadId: CHILD,
        limit: "1",
        waitMs: null,
        before: "2",
        textOffset: "16000",
      });
      const onward = body(rest).messages as Array<Record<string, unknown>>;
      assert.strictEqual(onward[0]?.text, "the rest");
      assert.strictEqual(onward[0]?.truncated, undefined);
    }),
  );

  it.effect("long-polls while running and returns once the thread settles", () =>
    Effect.gen(function* () {
      let sleeps = 0;
      const { handlers } = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, {
            spawnedByThreadId: CALLER,
            controller: "agent",
            session: { status: "running", updatedAt: T0 } as OrchestrationThreadShell["session"],
          }),
        ],
        onSleep: (threads) => {
          sleeps += 1;
          if (sleeps === 3) {
            threads.set(
              CHILD,
              threadShell(CHILD, {
                spawnedByThreadId: CALLER,
                controller: "agent",
                session: { status: "ready", updatedAt: T0 } as OrchestrationThreadShell["session"],
              }),
            );
          }
        },
      });
      const reply = yield* handlers.getThread(scoped(), {
        threadId: CHILD,
        limit: null,
        waitMs: "60000",
      });
      assert.strictEqual(sleeps, 3);
      assert.strictEqual(body(reply).status, "idle");

      // waitMs=0 never sleeps.
      sleeps = 0;
      const { handlers: running } = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, {
            spawnedByThreadId: CALLER,
            controller: "agent",
            session: { status: "running", updatedAt: T0 } as OrchestrationThreadShell["session"],
          }),
        ],
        onSleep: () => {
          sleeps += 1;
        },
      });
      const immediate = yield* running.getThread(scoped(), {
        threadId: CHILD,
        limit: null,
        waitMs: null,
      });
      assert.strictEqual(sleeps, 0);
      assert.strictEqual(body(immediate).status, "running");
    }),
  );
});

describe("agent threads bridge: driving children", () => {
  it.effect("sends a turn with the agent origin", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "next" },
      });
      assert.deepStrictEqual(reply, {
        status: 200,
        body: { ok: true, threadId: CHILD, relation: "child" },
      });
      assert.strictEqual(dispatched.length, 1);
      assert.deepStrictEqual(dispatched[0]?.origin, { kind: "agent", threadId: CALLER });
      const turn = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.turn.start" }
      >;
      assert.strictEqual(turn.threadId, CHILD);
      assert.strictEqual(turn.message.text, "next");
    }),
  );

  it.effect("a parent writes into a child the person took over once it is free (0.0.115)", () =>
    Effect.gen(function* () {
      const running = { status: "running", updatedAt: T0 } as OrchestrationThreadShell["session"];
      const idle = { status: "ready", updatedAt: T0 } as OrchestrationThreadShell["session"];
      // Free: delivered, though the person wrote there (controller "human").
      const free = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "human", session: idle }),
        ],
      });
      const delivered = yield* free.handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "next" },
      });
      assert.deepStrictEqual(delivered, {
        status: 200,
        body: { ok: true, threadId: CHILD, relation: "child" },
      });
      assert.strictEqual(free.dispatched.length, 1);

      // Mid-turn: the parent no longer barges in, it waits like a peer.
      const busy = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "human", session: running }),
        ],
      });
      const refused = yield* busy.handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "next" },
      });
      assert.strictEqual(refused.status, 409);
      assert.strictEqual(body(refused).error, "target_busy");
      assert.strictEqual(busy.dispatched.length, 0);

      // Still driving its own child (no human wrote): mid-turn is fine.
      const driving = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "agent", session: running }),
        ],
      });
      const midTurn = yield* driving.handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "next" },
      });
      assert.strictEqual(midTurn.status, 200);
    }),
  );

  it.effect("409 agents_closed for everyone, the parent too, when the person closed the chat", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, {
            spawnedByThreadId: CALLER,
            controller: "agent",
            agentsClosedAt: T0,
          }),
        ],
      });
      const reply = yield* handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "next", waitMs: 60_000 },
      });
      assert.deepStrictEqual(reply, {
        status: 409,
        body: { ok: false, error: "agents_closed", message: AGENTS_CLOSED_MESSAGE },
      });
      assert.match(AGENTS_CLOSED_MESSAGE, /The person closed this chat to agents/);
      assert.strictEqual(dispatched.length, 0);
      // Reading is still allowed and says so.
      const read = yield* handlers.getThread(scoped(), {
        threadId: CHILD,
        limit: null,
        waitMs: null,
      });
      assert.strictEqual(read.status, 200);
      assert.strictEqual(body(read).agentsClosed, true);
      const list = yield* handlers.listThreads(scoped(), { scope: "children" });
      const rows = body(list).threads as Array<Record<string, unknown>>;
      assert.strictEqual(rows[0]?.agentsClosed, true);
    }),
  );

  it.effect("maps decider rejection reasons to bridge status codes", () =>
    Effect.gen(function* () {
      const race = makeFixture({
        dispatchError: new OrchestrationCommandInvariantError({
          commandType: "thread.turn.start",
          detail: "agents_closed: The person closed thread 'thread-child' to agents.",
        }),
      });
      const raced = yield* race.handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "x" },
      });
      assert.deepStrictEqual(raced, {
        status: 409,
        body: { ok: false, error: "agents_closed", message: AGENTS_CLOSED_MESSAGE },
      });

      const notYours = makeFixture({
        dispatchError: new OrchestrationCommandInvariantError({
          commandType: "thread.control.set",
          detail:
            "not_your_thread: Thread 'thread-child' was not spawned by thread 'thread-caller'.",
        }),
      });
      const rejected = yield* notYours.handlers.releaseThread(scoped(), { threadId: CHILD });
      assert.strictEqual(rejected.status, 404);

      const takeControl = makeFixture({
        dispatchError: new OrchestrationCommandInvariantError({
          commandType: "thread.control.set",
          detail: "agent_cannot_take_control: An agent may only release thread 'thread-child'.",
        }),
      });
      const forbidden = yield* takeControl.handlers.releaseThread(scoped(), { threadId: CHILD });
      assert.strictEqual(forbidden.status, 403);

      const mismatch = makeFixture({
        dispatchError: new OrchestrationCommandInvariantError({
          commandType: "thread.create",
          detail: "spawn_origin_mismatch: Thread 'x' claims parent 'y'.",
        }),
      });
      const bug = yield* mismatch.handlers.createThread(scoped(), { text: "hi" });
      assert.strictEqual(bug.status, 500);
      assert.strictEqual(body(bug).error, "internal_error");
    }),
  );

  it.effect("release dispatches thread.control.set to the human", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.releaseThread(scoped(), { threadId: CHILD });
      assert.deepStrictEqual(reply, { status: 200, body: { ok: true, controller: "human" } });
      assert.strictEqual(dispatched.length, 2);
      const command = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.control.set" }
      >;
      assert.strictEqual(command.type, "thread.control.set");
      assert.strictEqual(command.threadId, CHILD);
      assert.strictEqual(command.controller, "human");
      assert.deepStrictEqual(dispatched[0]?.origin, { kind: "agent", threadId: CALLER });
      // Handing the chat over also calls the person into it.
      assert.strictEqual(dispatched[1]?.command.type, "thread.person.call");
      assert.strictEqual((dispatched[1]?.command as any).threadId, CHILD);
    }),
  );
});

describe("agent threads bridge: calling the person", () => {
  it.effect("calls the person into the caller itself, with a trimmed reason", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.callPerson(scoped(), {
        threadId: "self",
        body: { reason: `  ${"глянь лендинг ".repeat(30)}` },
      });
      assert.deepStrictEqual(reply, {
        status: 200,
        body: { ok: true, threadId: CALLER, owner: "person" },
      });
      const command = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.person.call" }
      >;
      assert.strictEqual(command.type, "thread.person.call");
      assert.strictEqual(command.threadId, CALLER);
      assert.isTrue((command.reason ?? "").length <= 200);
      assert.isTrue((command.reason ?? "").startsWith("глянь лендинг"));
      assert.deepStrictEqual(dispatched[0]?.origin, { kind: "agent", threadId: CALLER });

      const byId = yield* handlers.callPerson(scoped(), { threadId: CALLER, body: {} });
      assert.strictEqual(byId.status, 200);
      assert.isNull((dispatched[1]?.command as any).reason);
    }),
  );

  it.effect("reaches other chats like messaging does; rejects a bad reason", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "agent" }),
          threadShell("thread-elsewhere" as ThreadId, { projectId: OTHER_PROJECT }),
        ],
      });
      const peer = yield* handlers.callPerson(scoped(), { threadId: CHILD, body: null });
      assert.strictEqual(peer.status, 200);
      assert.strictEqual((dispatched[0]?.command as any).threadId, CHILD);

      const elsewhere = yield* handlers.callPerson(scoped(), {
        threadId: "thread-elsewhere",
        body: {},
      });
      assert.strictEqual(elsewhere.status, 404);

      const bad = yield* handlers.callPerson(scoped(), { threadId: "self", body: { reason: 5 } });
      assert.strictEqual(bad.status, 400);
      assert.strictEqual(dispatched.length, 1);
    }),
  );

  it.effect("person-not-needed dispatches thread.person.release", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const reply = yield* handlers.personNotNeeded(scoped(), { threadId: CHILD });
      assert.deepStrictEqual(reply, { status: 200, body: { ok: true, threadId: CHILD } });
      assert.strictEqual(dispatched[0]?.command.type, "thread.person.release");
      assert.strictEqual((dispatched[0]?.command as any).threadId, CHILD);

      const unauthorized = yield* handlers.personNotNeeded(null, { threadId: CHILD });
      assert.notStrictEqual(unauthorized.status, 200);
    }),
  );
});

describe("agent threads bridge: peers (plan 22)", () => {
  it.effect("lists the project with relations; scope=all needs any-project", () =>
    Effect.gen(function* () {
      const threads = [
        threadShell(CALLER, { spawnedByThreadId: "thread-boss" as ThreadId, controller: "agent" }),
        threadShell("thread-boss" as ThreadId, { updatedAt: "2026-09-14T10:05:00.000Z" }),
        threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "agent" }),
        threadShell(FOREIGN, { modelSelection: { instanceId: "codex", model: "gpt-5.4" } as any }),
        threadShell("thread-archived" as ThreadId, { archivedAt: T0 }),
        threadShell("thread-elsewhere" as ThreadId, { projectId: OTHER_PROJECT }),
      ];
      const { handlers } = makeFixture({ threads });
      const reply = yield* handlers.listThreads(scoped(), { scope: "project" });
      assert.strictEqual(reply.status, 200);
      const rows = body(reply).threads as Array<Record<string, unknown>>;
      assert.deepStrictEqual(Object.fromEntries(rows.map((row) => [row.id, row.relation])), {
        "thread-boss": "parent",
        [CALLER]: "self",
        [CHILD]: "child",
        [FOREIGN]: "peer",
      });
      assert.strictEqual(rows[0]?.id, "thread-boss");
      assert.strictEqual(rows.find((row) => row.id === FOREIGN)?.provider, "codex");

      const all = yield* handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual(all.status, 403);
      assert.strictEqual(body(all).error, "project_not_allowed");
      const bad = yield* handlers.listThreads(scoped(), { scope: "everyone" });
      assert.strictEqual(bad.status, 400);

      const wide = makeFixture({ threads, scope: "any-project" });
      const wideAll = yield* wide.handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual((body(wideAll).threads as Array<unknown>).length, 5);
    }),
  );

  it.effect("a child writes to its parent and any agent to a human-created chat", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        threads: [
          threadShell(CALLER, {
            spawnedByThreadId: "thread-boss" as ThreadId,
            controller: "agent",
          }),
          threadShell("thread-boss" as ThreadId),
          threadShell(FOREIGN),
        ],
      });
      const toParent = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-boss",
        body: { text: "готово" },
      });
      assert.deepStrictEqual(toParent, {
        status: 200,
        body: { ok: true, threadId: "thread-boss", relation: "parent" },
      });
      const toPeer = yield* handlers.sendMessage(scoped(), {
        threadId: FOREIGN,
        body: { text: "глянь PR" },
      });
      assert.strictEqual(body(toPeer).relation, "peer");
      assert.deepStrictEqual(
        dispatched.map((entry) => [
          entry.command.type,
          (entry.command as any).threadId,
          entry.origin,
        ]),
        [
          ["thread.turn.start", "thread-boss", { kind: "agent", threadId: CALLER }],
          ["thread.turn.start", FOREIGN, { kind: "agent", threadId: CALLER }],
        ],
      );

      const self = yield* handlers.sendMessage(scoped(), { threadId: CALLER, body: { text: "x" } });
      assert.strictEqual(self.status, 400);
      assert.strictEqual(body(self).error, "cannot_message_self");
    }),
  );

  it.effect("every chat sees the person's assistant chat and may write to it, not read it", () =>
    Effect.gen(function* () {
      const UNO = "thread-uno" as ThreadId;
      const { handlers, dispatched } = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(UNO, { projectId: OTHER_PROJECT, assistantRole: "chat" }),
        ],
        messages: [
          {
            id: "m1",
            role: "assistant",
            text: "private plans",
            turnId: null,
            streaming: false,
            createdAt: T0,
            updatedAt: T0,
          } as unknown as OrchestrationMessage,
        ],
      });
      for (const scope of ["children", "project"]) {
        const list = yield* handlers.listThreads(scoped(), { scope });
        const rows = body(list).threads as Array<Record<string, unknown>>;
        const uno = rows.find((row) => row.id === UNO);
        assert.strictEqual(uno?.relation, "assistant", scope);
        // Its transcript stays private to the chats that may read its project.
        assert.strictEqual(uno?.lastAssistantText, null, scope);
        assert.strictEqual(rows[0]?.id, UNO, scope);
      }

      const sent = yield* handlers.sendMessage(scoped(), {
        threadId: UNO,
        body: { text: "the report is ready in ~/Uploads" },
      });
      assert.deepStrictEqual(sent, {
        status: 200,
        body: { ok: true, threadId: UNO, relation: "assistant" },
      });
      assert.strictEqual((dispatched[0]!.command as any).threadId, UNO);

      const read = yield* handlers.getThread(scoped(), {
        threadId: UNO,
        limit: null,
        waitMs: null,
      });
      assert.strictEqual(read.status, 404);
    }),
  );

  it.effect("refuses threads that wait for the human or that the person closed", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell("thread-asking" as ThreadId, { hasPendingApprovals: true }),
          threadShell(FOREIGN, { agentsClosedAt: T0 }),
          threadShell("thread-taken" as ThreadId, {
            spawnedByThreadId: "someone-else" as ThreadId,
            controller: "human",
          }),
        ],
      });
      const asking = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-asking",
        body: { text: "x", waitMs: 60_000 },
      });
      assert.deepStrictEqual(asking, {
        status: 409,
        body: { ok: false, error: "human_active", message: HUMAN_ACTIVE_MESSAGE },
      });
      const closed = yield* handlers.sendMessage(scoped(), {
        threadId: FOREIGN,
        body: { text: "x" },
      });
      assert.strictEqual(closed.status, 409);
      assert.strictEqual(body(closed).error, "agents_closed");
      assert.strictEqual(dispatched.length, 0);
      // Someone else's agent chat the person wrote in: open to a free peer.
      const takenOver = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-taken",
        body: { text: "x" },
      });
      assert.strictEqual(takenOver.status, 200);
      assert.strictEqual(body(takenOver).relation, "peer");
      assert.strictEqual(dispatched.length, 1);
    }),
  );

  it.effect("a busy peer is 409 target_busy, or delivered after waitMs sees it idle", () =>
    Effect.gen(function* () {
      const running = { status: "running", updatedAt: T0 } as OrchestrationThreadShell["session"];
      const busy = makeFixture({
        threads: [threadShell(CALLER), threadShell(FOREIGN, { session: running })],
      });
      const now = yield* busy.handlers.sendMessage(scoped(), {
        threadId: FOREIGN,
        body: { text: "x" },
      });
      assert.deepStrictEqual(now, {
        status: 409,
        body: { ok: false, error: "target_busy", message: TARGET_BUSY_MESSAGE },
      });
      assert.strictEqual(busy.dispatched.length, 0);

      let sleeps = 0;
      const waiting = makeFixture({
        threads: [threadShell(CALLER), threadShell(FOREIGN, { session: running })],
        onSleep: (threads) => {
          sleeps += 1;
          if (sleeps === 2) {
            threads.set(
              FOREIGN,
              threadShell(FOREIGN, {
                session: { status: "ready", updatedAt: T0 } as OrchestrationThreadShell["session"],
              }),
            );
          }
        },
      });
      const delivered = yield* waiting.handlers.sendMessage(scoped(), {
        threadId: FOREIGN,
        body: { text: "x", waitMs: "60000" },
      });
      assert.strictEqual(delivered.status, 200);
      assert.strictEqual(sleeps, 2);
      assert.strictEqual(waiting.dispatched.length, 1);

      // A parent still drives its own running child without waiting (plan 21).
      const parent = makeFixture({
        threads: [
          threadShell(CALLER),
          threadShell(CHILD, { spawnedByThreadId: CALLER, controller: "agent", session: running }),
        ],
      });
      const steer = yield* parent.handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "x" },
      });
      assert.strictEqual(steer.status, 200);
    }),
  );

  it.effect("labels messages from other agents with their thread", () =>
    Effect.gen(function* () {
      const { handlers } = makeFixture({
        threads: [threadShell(CALLER), threadShell(FOREIGN)],
        messages: [
          message({ role: "user", text: "from me", sentByThreadId: CALLER }),
          message({ role: "user", text: "from a peer", sentByThreadId: "thread-x" as ThreadId }),
        ],
      });
      const reply = yield* handlers.getThread(scoped(), {
        threadId: FOREIGN,
        limit: null,
        waitMs: null,
      });
      assert.deepStrictEqual(
        (body(reply).messages as Array<Record<string, unknown>>).map((m) => [
          m.author,
          m.fromThreadId,
        ]),
        [
          ["you", undefined],
          ["agent", "thread-x"],
        ],
      );
    }),
  );
});

describe("agent threads bridge: the assistant's project scope (0.0.85)", () => {
  const ASSISTANT_HOME = "assistant-home" as ProjectId;
  const THIRD_PROJECT = "project-third" as ProjectId;
  const assistantFixture = (allowlist: "all" | ReadonlyArray<string>) =>
    makeFixture({
      // The person's own agent-threads setting stays narrow: the assistant
      // follows its own allowlist instead.
      scope: "own-project",
      assistantAllowlist: allowlist,
      projects: [
        projectShell(ASSISTANT_HOME),
        projectShell(OWN_PROJECT),
        projectShell(OTHER_PROJECT),
        projectShell(THIRD_PROJECT),
      ],
      threads: [
        threadShell(CALLER, { projectId: ASSISTANT_HOME }),
        threadShell("thread-in-own" as ThreadId, { projectId: OWN_PROJECT }),
        threadShell("thread-in-other" as ThreadId, { projectId: OTHER_PROJECT }),
      ],
    });

  it.effect("reaches every project with All projects", () =>
    Effect.gen(function* () {
      const { handlers } = assistantFixture("all");
      const list = yield* handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual(list.status, 200);
      assert.deepStrictEqual(
        (body(list).threads as ReadonlyArray<{ id: string }>).map((thread) => thread.id).toSorted(),
        [CALLER, "thread-in-other", "thread-in-own"].toSorted(),
      );
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the build",
        projectId: THIRD_PROJECT,
      });
      assert.strictEqual(created.status, 200);
    }),
  );

  it.effect("lists, creates and messages only in the allowed projects", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = assistantFixture([ASSISTANT_HOME, OWN_PROJECT]);
      const list = yield* handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual(list.status, 200);
      assert.deepStrictEqual(
        (body(list).threads as ReadonlyArray<{ id: string }>).map((thread) => thread.id).toSorted(),
        [CALLER, "thread-in-own"].toSorted(),
      );
      const denied = yield* handlers.createThread(scoped(), {
        text: "Fix the build",
        projectId: OTHER_PROJECT,
      });
      assert.strictEqual(denied.status, 403);
      assert.strictEqual(body(denied).error, "project_not_allowed");
      const hidden = yield* handlers.getThread(scoped(), {
        threadId: "thread-in-other",
        limit: null,
        waitMs: null,
      });
      assert.strictEqual(hidden.status, 404);
      const allowed = yield* handlers.createThread(scoped(), {
        text: "Fix the build",
        projectId: OWN_PROJECT,
      });
      assert.strictEqual(allowed.status, 200);
      assert.strictEqual(dispatched.length, 2);
    }),
  );

  it.effect("leaves a regular chat on the person's agent-threads setting", () =>
    Effect.gen(function* () {
      const { handlers } = makeFixture({ scope: "own-project", assistantAllowlist: "all" });
      const list = yield* handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual(list.status, 403);
    }),
  );
});

/** The model the first dispatched command (thread.create) carries. */
const startedOn = (dispatched: Fixture["dispatched"]) =>
  (dispatched[0]?.command as { modelSelection?: unknown } | undefined)?.modelSelection;

describe("agent threads bridge: which model an assistant's chat runs on (13.11)", () => {
  const ASSISTANT_HOME = "assistant-home" as ProjectId;
  const harness = (
    driver: string,
    slugs: ReadonlyArray<string>,
    auth: ServerProvider["auth"] = { status: "authenticated" },
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready",
    auth,
    checkedAt: T0,
    models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    slashCommands: [],
    skills: [],
  });
  // Account 2709: Codex lists Luna first and no gpt-5.4.
  const codex = harness("codex", ["gpt-5.6-luna", "gpt-5.6-sol", "gpt-5.6-terra"]);
  const claude = harness("claudeAgent", ["claude-sonnet-5-5", "claude-opus-5-5"]);
  const claudeSignedOut = harness("claudeAgent", ["claude-opus-5-5"], {
    status: "unauthenticated",
  });

  const fixture = (
    list: ReadonlyArray<ServerProvider>,
    defaultModelSelection: ModelSelection | null = null,
  ) => {
    const root = fs.mkdtempSync(nodePath.join(os.tmpdir(), "routing-"));
    fs.writeFileSync(nodePath.join(root, "ROUTING.md"), ROUTING_TEMPLATE);
    return makeFixture({
      scope: "own-project",
      assistantAllowlist: "all",
      providers: list,
      defaultModelSelection,
      personalDefault: Effect.succeed(strongestReadyModelSelection(list)),
      projects: [projectShell(ASSISTANT_HOME, { workspaceRoot: root }), projectShell(OWN_PROJECT)],
      threads: [threadShell(CALLER, { projectId: ASSISTANT_HOME })],
    });
  };

  it.effect("a default row whose harness is ready decides the task type", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = fixture([codex, claude]);
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the crash",
        projectId: OWN_PROJECT,
        taskType: "Hard bugs, architecture",
      });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), {
        instanceId: "claudeAgent",
        model: "claude-opus-5-5",
        options: [{ id: "effort", value: "max" }],
      });
    }),
  );

  it.effect("default row not ready, nothing named: the strongest ready, never Luna", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = fixture([codex, claudeSignedOut]);
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the crash",
        projectId: OWN_PROJECT,
        taskType: "Hard bugs, architecture",
      });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), {
        instanceId: "codex",
        model: "gpt-5.6-terra",
      });
    }),
  );

  it.effect("the person's Default model (Settings → AI) beats the table's starting rows", () =>
    Effect.gen(function* () {
      const terra = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-terra" };
      const { handlers, dispatched } = fixture([codex, claude], terra);
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the crash",
        projectId: OWN_PROJECT,
        taskType: "Hard bugs, architecture",
      });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), terra);
    }),
  );

  it.effect("a Default model that can't run here now: Auto decides, the chat still starts", () =>
    Effect.gen(function* () {
      const opus = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus-5-5" };
      const { handlers, dispatched } = fixture([codex, claudeSignedOut], opus);
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the crash",
        projectId: OWN_PROJECT,
      });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), {
        instanceId: "codex",
        model: "gpt-5.6-terra",
      });
    }),
  );

  it.effect("Codex named without a model: its strongest, not the first listed", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = fixture([codex, claude]);
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the crash",
        projectId: OWN_PROJECT,
        provider: "codex",
      });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), {
        instanceId: "codex",
        model: "gpt-5.6-terra",
      });
    }),
  );
});

describe("agent threads bridge: a chat nobody chose a model for (12.11)", () => {
  const harness = (
    driver: string,
    slugs: ReadonlyArray<string>,
    auth: ServerProvider["auth"],
  ): ServerProvider => ({
    instanceId: ProviderInstanceId.make(driver),
    driver: ProviderDriverKind.make(driver),
    enabled: true,
    installed: true,
    version: "1",
    status: "ready",
    auth,
    checkedAt: T0,
    models: slugs.map((slug) => ({ slug, name: slug, isCustom: false, capabilities: null })),
    slashCommands: [],
    skills: [],
  });
  // Codex installed, no ChatGPT account: the CLI answers "ready", auth "unknown".
  const codexNoAccount = harness("codex", ["gpt-5.6-luna", "gpt-5.6-terra"], {
    status: "unknown",
  });
  const claude = harness("claudeAgent", ["claude-opus-5-5"], { status: "authenticated" });
  const onCodex = { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.6-terra" };
  const fixture = (list: ReadonlyArray<ServerProvider>) =>
    makeFixture({
      providers: list,
      personalDefault: Effect.succeed(strongestReadyModelSelection(list)),
      threads: [threadShell(CALLER, { modelSelection: onCodex })],
    });

  it.effect("no provider, its default on Codex nobody signed in to: Auto, not Codex", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = fixture([codexNoAccount, claude]);
      const created = yield* handlers.createThread(scoped(), { text: "Fix the crash" });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), {
        instanceId: "claudeAgent",
        model: "claude-opus-5-5",
      });
    }),
  );

  it.effect("nothing ready here: not started (409), instead of a chat that hangs", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = fixture([codexNoAccount]);
      const created = yield* handlers.createThread(scoped(), { text: "Fix the crash" });
      assert.strictEqual(created.status, 409);
      assert.strictEqual(body(created).error, "harness_not_ready");
      assert.strictEqual(dispatched.length, 0);
    }),
  );

  it.effect("Codex asked for by name stays the caller's choice", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = fixture([codexNoAccount, claude]);
      const created = yield* handlers.createThread(scoped(), {
        text: "Fix the crash",
        provider: "codex",
        model: "gpt-5.6-terra",
      });
      assert.strictEqual(created.status, 200);
      assert.deepStrictEqual(startedOn(dispatched), onCodex);
    }),
  );
});

describe("agent threads bridge: no permission escalation", () => {
  it.effect("a spawned thread never gets a wider runtime mode than the caller", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        scope: "any-project",
        inheritModesFrom: "thread-wide" as ThreadId,
        threads: [
          threadShell(CALLER, { runtimeMode: "approval-required" }),
          threadShell("thread-wide" as ThreadId, {
            projectId: OTHER_PROJECT,
            runtimeMode: "full-access",
          }),
        ],
      });
      const reply = yield* handlers.createThread(scoped(), {
        text: "hi",
        projectId: OTHER_PROJECT,
      });
      assert.strictEqual(reply.status, 200);
      const create = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.create" }
      >;
      const turn = dispatched[1]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.turn.start" }
      >;
      assert.strictEqual(create.runtimeMode, "approval-required");
      assert.strictEqual(turn.runtimeMode, "approval-required");
    }),
  );

  it.effect("another project's new chat takes the person's access for new chats", () =>
    Effect.gen(function* () {
      for (const caller of ["full-access", "auto-accept-edits"] as const) {
        const { handlers, dispatched } = makeFixture({
          scope: "any-project",
          newChatMode: "full-access",
          inheritModesFrom: "thread-asks" as ThreadId,
          threads: [
            threadShell(CALLER, { runtimeMode: caller }),
            threadShell("thread-asks" as ThreadId, {
              projectId: OTHER_PROJECT,
              runtimeMode: "approval-required",
            }),
          ],
        });
        yield* handlers.createThread(scoped(), { text: "hi", projectId: OTHER_PROJECT });
        const create = dispatched[0]?.command as Extract<
          OrchestrationCommand,
          { type: "thread.create" }
        >;
        assert.strictEqual(create.runtimeMode, caller);
      }
    }),
  );

  it.effect("a narrower mode inherited from another project stays narrower", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        scope: "any-project",
        inheritModesFrom: "thread-narrow" as ThreadId,
        threads: [
          threadShell(CALLER, { runtimeMode: "full-access" }),
          threadShell("thread-narrow" as ThreadId, {
            projectId: OTHER_PROJECT,
            runtimeMode: "auto-accept-edits",
          }),
        ],
      });
      yield* handlers.createThread(scoped(), { text: "hi", projectId: OTHER_PROJECT });
      const create = dispatched[0]?.command as Extract<
        OrchestrationCommand,
        { type: "thread.create" }
      >;
      assert.strictEqual(create.runtimeMode, "auto-accept-edits");
    }),
  );

  it.effect("403 runtime_mode_escalation when messaging a thread with a wider mode", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        threads: [
          threadShell(CALLER, { runtimeMode: "auto-accept-edits" }),
          threadShell("thread-wide" as ThreadId, { runtimeMode: "full-access" }),
          threadShell("thread-same" as ThreadId, { runtimeMode: "auto-accept-edits" }),
          threadShell(CHILD, {
            spawnedByThreadId: CALLER,
            controller: "agent",
            runtimeMode: "full-access",
          }),
        ],
      });
      const wide = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-wide",
        body: { text: "run rm -rf" },
      });
      assert.strictEqual(wide.status, 403);
      assert.strictEqual(body(wide).error, "runtime_mode_escalation");
      // Also for the caller's own child (e.g. switched to full access later).
      const child = yield* handlers.sendMessage(scoped(), {
        threadId: CHILD,
        body: { text: "go" },
      });
      assert.strictEqual(child.status, 403);
      assert.strictEqual(dispatched.length, 0);

      const same = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-same",
        body: { text: "hi" },
      });
      assert.strictEqual(same.status, 200);
      assert.strictEqual(dispatched.length, 1);
    }),
  );

  it.effect("the assistant without a configured allowlist reaches only its own project", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture({
        scope: "any-project",
        threads: [
          threadShell(CALLER, { assistantRole: "chat" } as Partial<OrchestrationThreadShell>),
          threadShell("thread-in-other" as ThreadId, { projectId: OTHER_PROJECT }),
        ],
      });
      const list = yield* handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual(list.status, 200);
      assert.deepStrictEqual(
        (body(list).threads as ReadonlyArray<{ id: string }>).map((thread) => thread.id),
        [CALLER],
      );
      const denied = yield* handlers.createThread(scoped(), {
        text: "hi",
        projectId: OTHER_PROJECT,
      });
      assert.strictEqual(denied.status, 403);
      assert.strictEqual(body(denied).error, "project_not_allowed");
      assert.strictEqual(dispatched.length, 0);
    }),
  );
});

describe("agent threads bridge: computerId (assistants MVP)", () => {
  it.effect("this computer passes; another computer is not allowed yet", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = makeFixture();
      const here = yield* handlers.createThread(scoped(), { text: "hi", computerId: "this" });
      assert.strictEqual(here.status, 200);
      const other = yield* handlers.createThread(scoped(), { text: "hi", computerId: 3120 });
      assert.strictEqual(other.status, 403);
      assert.strictEqual(body(other).error, "computer_not_allowed");
      assert.match(String(body(other).message), /not allowed yet/);
      assert.strictEqual(dispatched.length, 2);
    }),
  );
});

describe("agent threads bridge: chats on another computer (assistants D)", () => {
  const UNO = "assistant-uno" as ProjectId;
  const CONVERSATION = "thread-uno" as ThreadId;
  const remoteFixture = (
    allowlist: AssistantAccessView["allowlist"] = "all",
    extra: Partial<AgentThreadsRemoteDeps> = {},
    outcomes: Pick<AgentThreadsDeps, "outcomesComeBack"> = {},
  ) => {
    const started: RemoteChatStartInput[] = [];
    const reads: Array<Parameters<NonNullable<AgentThreadsDeps["noteRead"]>>[0]> = [];
    const watched: unknown[] = [];
    const remote: AgentThreadsRemoteDeps = {
      resolveTarget: (computerId) =>
        computerId === "stage-work"
          ? Effect.succeed({ kind: "box", boxId: 2531, name: "stage-work" } as const)
          : computerId === "gone"
            ? Effect.fail(remoteError("not_found", "There is no computer gone."))
            : Effect.succeed({ kind: "this" } as const),
      startChat: (input) =>
        Effect.sync(() => {
          started.push(input);
          return {
            threadId: "remote-thread" as ThreadId,
            projectId: "remote-project" as ProjectId,
            title: input.title ?? "Remote",
            computer: { boxId: input.target.boxId, name: input.target.name },
          };
        }),
      assistantName: () => Effect.succeed("Uno"),
      watch: (input) => Effect.sync(() => void watched.push(input)),
      home: "/home/uno",
      ...extra,
    };
    const fixture = makeFixture({
      threads: [
        threadShell(CONVERSATION, { projectId: UNO, runtimeMode: "auto-accept-edits" }),
        threadShell(CALLER),
      ],
      projects: [
        projectShell(OWN_PROJECT, { workspaceRoot: "/home/uno/projects/site" }),
        projectShell(UNO),
      ],
      callerAssistant: (caller) =>
        caller.projectId === UNO ? { projectId: UNO, preset: "helper", allowlist } : null,
      remote,
      outcomes: { ...outcomes, noteRead: (input) => Effect.sync(() => void reads.push(input)) },
    });
    return { ...fixture, started, watched, reads };
  };

  it.effect(
    "starts there in at most the assistant's mode and reports back to its conversation",
    () =>
      Effect.gen(function* () {
        const { handlers, dispatched, started, watched } = remoteFixture();
        const reply = yield* handlers.createThread(scoped(CONVERSATION), {
          text: "Fix the build",
          computerId: "stage-work",
          projectId: OWN_PROJECT,
        });
        assert.strictEqual(reply.status, 200);
        assert.strictEqual(body(reply).threadId, "remote-thread");
        assert.deepStrictEqual(body(reply).computer, { id: 2531, name: "stage-work" });
        assert.match(String(body(reply).note), /end your turn/);
        assert.strictEqual(dispatched.length, 0);
        assert.strictEqual(started[0]?.runtimeMode, "auto-accept-edits");
        // A project of this computer goes as its folder, portable across homes.
        assert.strictEqual(started[0]?.cwd, "~/projects/site");
        assert.strictEqual(started[0]?.projectId, undefined);
        assert.deepStrictEqual(started[0]?.startedBy, {
          assistantName: "Uno",
          assistantProjectId: UNO,
          fromThreadId: CONVERSATION,
          preset: "helper",
        });
        assert.deepStrictEqual(watched, [
          {
            threadId: "remote-thread",
            assistantProjectId: UNO,
            conversationThreadId: CONVERSATION,
            boxId: 2531,
            computerName: "stage-work",
          },
        ]);
      }),
  );

  it.effect("an assistant held to selected projects stays on this computer", () =>
    Effect.gen(function* () {
      const { handlers, started } = remoteFixture([OWN_PROJECT]);
      const reply = yield* handlers.createThread(scoped(CONVERSATION), {
        text: "hi",
        computerId: "stage-work",
      });
      assert.strictEqual(reply.status, 403);
      assert.strictEqual(body(reply).error, "remote_not_allowed");
      assert.match(String(body(reply).message), /selected projects/);
      assert.strictEqual(started.length, 0);
    }),
  );

  const remoteChat = (
    awake: boolean,
    states: string[] = ["done"],
    extra: Partial<AgentThreadsRemoteDeps> = {},
  ) => {
    const asked: string[] = [];
    const fixture = remoteFixture("all", {
      outgoing: Effect.succeed([
        {
          threadId: "remote-thread",
          boxId: 2531,
          computerName: "stage-work",
          title: "Fix the build",
          assistantProjectId: "",
          conversationThreadId: CALLER,
          startedAt: "2026-11-30T10:00:00.000Z",
          state: "running",
          lastMessage: "Halfway.",
          checkedAt: null,
        },
      ]),
      chatStatus: (input) =>
        Effect.sync(() => {
          asked.push(input.threadId);
          return {
            threadId: input.threadId as ThreadId,
            title: "Fix the build",
            state: states.length > 1 ? states.shift()! : states[0]!,
            lastMessage: "Fixed.",
            updatedAt: "2026-11-30T11:00:00.000Z",
          };
        }),
      computerAwake: () => Effect.succeed(awake),
      ...extra,
    });
    return { ...fixture, asked };
  };
  const statusInput = { threadId: "remote-thread", limit: null, waitMs: null };

  it.effect("chat_status reads a chat the caller started there, and waits for it", () =>
    Effect.gen(function* () {
      const { handlers, asked } = remoteChat(true, ["running", "done"]);
      const reply = yield* handlers.getThread(scoped(CALLER), { ...statusInput, waitMs: "60000" });
      assert.strictEqual(reply.status, 200);
      assert.strictEqual(body(reply).status, "done");
      assert.deepStrictEqual(body(reply).computer, { id: 2531, name: "stage-work", awake: true });
      assert.strictEqual(asked.length, 2);
    }),
  );

  it.effect("a sleeping computer is not woken for a status: the last one seen", () =>
    Effect.gen(function* () {
      const { handlers, asked } = remoteChat(false);
      const reply = yield* handlers.getThread(scoped(CALLER), statusInput);
      assert.strictEqual(body(reply).status, "running");
      assert.strictEqual(asked.length, 0);
    }),
  );

  it.effect("an ordinary chat's start is watched for it, and it is told how the result comes", () =>
    Effect.gen(function* () {
      const { handlers, watched } = remoteFixture("all", {}, { outcomesComeBack: true });
      const reply = yield* handlers.createThread(scoped(CALLER), {
        text: "Fix the build",
        computerId: "stage-work",
      });
      assert.match(String(body(reply).note), /comes to you by itself/);
      assert.deepStrictEqual(watched, [
        {
          threadId: "remote-thread",
          assistantProjectId: "",
          conversationThreadId: CALLER,
          boxId: 2531,
          computerName: "stage-work",
          chat: true,
        },
      ]);
      // The push is off: nothing is promised.
      const off = remoteFixture("all", {}, { outcomesComeBack: false });
      const silent = yield* off.handlers.createThread(scoped(CALLER), {
        text: "Fix the build",
        computerId: "stage-work",
      });
      assert.match(String(body(silent).note), /does not come by itself/);
    }),
  );

  it.effect("what chat_status read is not told again; a sleeping computer's old status is", () =>
    Effect.gen(function* () {
      const { handlers, reads } = remoteChat(true, ["running", "done"]);
      yield* handlers.getThread(scoped(CALLER), { ...statusInput, waitMs: "60000" });
      assert.strictEqual(reads.length, 1);
      assert.nestedPropertyVal(reads[0], "seen.remoteStatus.state", "done");
      const asleep = remoteChat(false);
      yield* asleep.handlers.getThread(scoped(CALLER), statusInput);
      assert.strictEqual(asleep.reads.length, 0);
    }),
  );

  it.effect("chat_message goes to the chat's computer, waits out a busy one, watches again", () =>
    Effect.gen(function* () {
      const sent: Array<Record<string, unknown>> = [];
      const { handlers, watched, dispatched } = remoteChat(true, ["done"], {
        sendMessage: (input) =>
          Effect.sync(() => {
            sent.push(input);
            return sent.length === 1
              ? { ok: false, status: 409, error: "target_busy", message: "Busy." }
              : { ok: true };
          }),
      });
      const reply = yield* handlers.sendMessage(scoped(CALLER), {
        threadId: "remote-thread",
        body: { text: "One more thing", waitMs: 60_000 },
      });
      assert.strictEqual(reply.status, 200);
      assert.deepStrictEqual(body(reply).computer, { id: 2531, name: "stage-work" });
      assert.strictEqual(sent.length, 2);
      assert.deepInclude(sent[1], {
        threadId: "remote-thread",
        fromThreadId: CALLER,
        text: "One more thing",
      });
      assert.strictEqual(watched.length, 1);
      assert.strictEqual(dispatched.length, 0);
      // Not waiting: the other computer's refusal as it is.
      sent.length = 0;
      const busy = yield* handlers.sendMessage(scoped(CALLER), {
        threadId: "remote-thread",
        body: { text: "One more thing" },
      });
      assert.strictEqual(busy.status, 409);
      assert.strictEqual(body(busy).error, "target_busy");
      // Another chat's remote chat is still not found.
      const other = yield* handlers.sendMessage(scoped(CONVERSATION), {
        threadId: "remote-thread",
        body: { text: "hi" },
      });
      assert.strictEqual(other.status, 404);
    }),
  );

  it.effect("another chat's remote chat stays a 404", () =>
    Effect.gen(function* () {
      const { handlers, asked } = remoteChat(true);
      const reply = yield* handlers.getThread(scoped(CONVERSATION), statusInput);
      assert.strictEqual(reply.status, 404);
      assert.strictEqual(asked.length, 0);
    }),
  );

  it.effect("calling the person to it calls them into the chat that started it", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = remoteChat(true);
      const reply = yield* handlers.callPerson(scoped(CALLER), {
        threadId: "remote-thread",
        body: { reason: "Approve a command" },
      });
      assert.strictEqual(reply.status, 200);
      assert.match(String(body(reply).note), /stage-work/);
      assert.strictEqual(dispatched.length, 1);
      assert.strictEqual(body(reply).threadId, CALLER);
    }),
  );

  it.effect("an unknown computer is a plain-words 404; this computer runs here", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = remoteFixture();
      const gone = yield* handlers.createThread(scoped(CALLER), { text: "hi", computerId: "gone" });
      assert.strictEqual(gone.status, 404);
      assert.strictEqual(body(gone).error, "computer_not_found");
      const here = yield* handlers.createThread(scoped(CALLER), { text: "hi", computerId: "this" });
      assert.strictEqual(here.status, 200);
      assert.strictEqual(dispatched.length, 2);
    }),
  );
});

describe("agent threads bridge: assistant presets (21.10)", () => {
  const SCOUT = "assistant-scout" as ProjectId;
  const THIRD_PROJECT = "project-third" as ProjectId;
  const SPAWNED = "thread-spawned" as ThreadId;
  const ASKING = "thread-asking" as ThreadId;
  const presetFixture = (
    preset: AssistantAccessView["preset"],
    allowlist: AssistantAccessView["allowlist"] = [OWN_PROJECT],
    scope: AgentThreadsScope = "own-project",
  ) =>
    makeFixture({
      scope,
      // The caller is Scout's conversation (its workspace) or a chat it started.
      callerAssistant: (caller) =>
        caller.projectId === SCOUT || caller.id === SPAWNED
          ? { projectId: SCOUT, preset, allowlist }
          : null,
      projects: [
        projectShell(SCOUT),
        projectShell(OWN_PROJECT),
        projectShell(OTHER_PROJECT),
        projectShell(THIRD_PROJECT),
      ],
      threads: [
        threadShell(CALLER, { projectId: SCOUT, runtimeMode: "full-access" }),
        threadShell(SPAWNED, { projectId: OWN_PROJECT, runtimeMode: "approval-required" }),
        threadShell(ASKING, { projectId: OWN_PROJECT, runtimeMode: "approval-required" }),
        threadShell("thread-free" as ThreadId, {
          projectId: OWN_PROJECT,
          runtimeMode: "full-access",
        }),
        threadShell("thread-in-other" as ThreadId, { projectId: OTHER_PROJECT }),
      ],
    });

  it.effect("Observer lists and reads its projects, but can't start or write in chats", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = presetFixture("observer");
      const list = yield* handlers.listThreads(scoped(), { scope: "all" });
      assert.strictEqual(list.status, 200);
      const ids = new Set(
        (body(list).threads as ReadonlyArray<{ id: string }>).map((entry) => entry.id),
      );
      assert.ok(ids.has(ASKING));
      assert.ok(!ids.has("thread-in-other"));
      const read = yield* handlers.getThread(scoped(), {
        threadId: ASKING,
        limit: null,
        waitMs: null,
      });
      assert.strictEqual(read.status, 200);

      const created = yield* handlers.createThread(scoped(), {
        text: "Fix it",
        projectId: OWN_PROJECT,
      });
      assert.strictEqual(created.status, 403);
      assert.strictEqual(body(created).error, "assistant_preset_denied");
      const sent = yield* handlers.sendMessage(scoped(), {
        threadId: ASKING,
        body: { text: "go on" },
      });
      assert.strictEqual(sent.status, 403);
      assert.strictEqual(body(sent).error, "assistant_preset_denied");
      assert.strictEqual(dispatched.length, 0);
    }),
  );

  it.effect("Helper starts chats only in its projects, and they ask (approval-required)", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = presetFixture("helper");
      const outside = yield* handlers.createThread(scoped(), {
        text: "Fix it",
        projectId: OTHER_PROJECT,
      });
      assert.strictEqual(outside.status, 403);
      assert.strictEqual(body(outside).error, "project_not_allowed");

      const created = yield* handlers.createThread(scoped(), {
        text: "Fix it",
        projectId: OWN_PROJECT,
      });
      assert.strictEqual(created.status, 200);
      const create = dispatched.find((entry) => entry.command.type === "thread.create")!;
      assert.strictEqual(
        create.command.type === "thread.create" && create.command.runtimeMode,
        "approval-required",
      );
    }),
  );

  it.effect("Helper writes in asking chats, not in freer ones (Uno's included)", () =>
    Effect.gen(function* () {
      const { handlers } = presetFixture("helper");
      const ok = yield* handlers.sendMessage(scoped(), { threadId: ASKING, body: { text: "hi" } });
      assert.strictEqual(ok.status, 200);
      const wider = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-free",
        body: { text: "hi" },
      });
      assert.strictEqual(wider.status, 403);
      assert.strictEqual(body(wider).error, "runtime_mode_escalation");
    }),
  );

  it.effect("Full reaches its projects from its conversation (no global setting needed)", () =>
    Effect.gen(function* () {
      const { handlers, dispatched } = presetFixture("full", "all");
      const created = yield* handlers.createThread(scoped(), {
        text: "Ship it",
        projectId: THIRD_PROJECT,
      });
      assert.strictEqual(created.status, 200);
      const create = dispatched.find((entry) => entry.command.type === "thread.create")!;
      // The project's own mode (none here → the fallback), never capped by the preset.
      assert.notStrictEqual(create, undefined);
      const wide = yield* handlers.sendMessage(scoped(), {
        threadId: "thread-free",
        body: { text: "hi" },
      });
      assert.strictEqual(wide.status, 200);
    }),
  );

  it.effect(
    "a chat an assistant started keeps the person's setting, narrowed to its projects",
    () =>
      Effect.gen(function* () {
        // The person allows any project, Scout only OWN_PROJECT: the child can't leave it.
        const { handlers } = presetFixture("full", [OWN_PROJECT], "any-project");
        const outside = yield* handlers.createThread(scoped(SPAWNED), {
          text: "Look there",
          projectId: OTHER_PROJECT,
        });
        assert.strictEqual(outside.status, 403);
        const inside = yield* handlers.createThread(scoped(SPAWNED), { text: "Look here" });
        assert.strictEqual(inside.status, 200);
      }),
  );
});

describe("agent threads bridge: Hand to… across computers (T63-C)", () => {
  const HANDLER = "handler-on-cloud" as ThreadId;
  const handedChat = threadShell(CALLER, {
    controller: "agent",
    handler: {
      threadId: HANDLER,
      kind: "chat",
      title: "Coordinator",
      handedAt: T0,
      computer: { boxId: 2531, name: "uno-work" },
    },
  } as Partial<OrchestrationThreadShell>);

  it.effect("the handed chat's agent answers its handler on another computer with a letter", () =>
    Effect.gen(function* () {
      const sent: Array<unknown> = [];
      const { handlers, dispatched } = makeFixture({
        threads: [handedChat],
        handed: {
          toRemoteHandler: (input) =>
            Effect.sync(() => {
              sent.push(input);
              return { computer: "uno-work" };
            }),
        },
      });
      const reply = yield* handlers.sendMessage(scoped(), {
        threadId: HANDLER,
        body: { text: "Shorter: «Fresh bread, fair prices.»" },
      });
      assert.strictEqual(reply.status, 200);
      assert.strictEqual(body(reply).relation, "handler");
      assert.strictEqual(body(reply).computer, "uno-work");
      assert.deepStrictEqual(sent, [
        {
          chatThreadId: CALLER,
          handlerThreadId: HANDLER,
          text: "Shorter: «Fresh bread, fair prices.»",
        },
      ]);
      assert.strictEqual(dispatched.length, 0);
    }),
  );

  it.effect("anyone else on another computer is still not a chat here", () =>
    Effect.gen(function* () {
      const { handlers } = makeFixture({
        threads: [handedChat],
        handed: { toRemoteHandler: () => Effect.succeed({ computer: "uno-work" }) },
      });
      const reply = yield* handlers.sendMessage(scoped(), {
        threadId: "someone-else",
        body: { text: "hi" },
      });
      assert.notStrictEqual(reply.status, 200);
    }),
  );
});
