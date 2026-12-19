import {
  CheckpointRef,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  THREAD_GOAL_ACTIVITY_KIND,
  ThreadId,
  TurnId,
  type OrchestrationThread,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vitest";

import { handleSideReplyRequest } from "./http.ts";
import {
  buildSideReplyFacts,
  isExplicitStopIntent,
  parseGitPorcelainPaths,
  runSideReply,
  type SideReplyModelClient,
  type SideReplyModelInput,
} from "./sideReplyLogic.ts";

function makeRunningThread(overrides: Partial<OrchestrationThread> = {}): OrchestrationThread {
  const now = "2026-12-19T20:00:00.000Z";
  return {
    id: ThreadId.make("thread-1"),
    projectId: ProjectId.make("proj-1"),
    title: "Add Stripe checkout webhooks",
    modelSelection: {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-sonnet-4-6",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    session: {
      threadId: ThreadId.make("thread-1"),
      status: "running",
      providerName: "claudeAgent",
      runtimeMode: "full-access",
      activeTurnId: TurnId.make("turn-2"),
      lastError: null,
      updatedAt: now,
    },
    latestTurn: {
      turnId: TurnId.make("turn-2"),
      state: "running",
      requestedAt: now,
      startedAt: now,
      completedAt: null,
      assistantMessageId: null,
    },
    branch: "feat/stripe-webhooks",
    worktreePath: "/tmp/worktree",
    createdAt: now,
    updatedAt: now,
    pinnedAt: null,
    archivedAt: null,
    deletedAt: null,
    messages: [
      {
        id: MessageId.make("m-1"),
        role: "user",
        text: "Implement Stripe webhook verification and unit tests.",
        turnId: TurnId.make("turn-1"),
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: MessageId.make("m-2"),
        role: "assistant",
        text: "I added signature verification to webhook.ts. Next I will write tests.",
        turnId: TurnId.make("turn-1"),
        streaming: false,
        createdAt: now,
        updatedAt: now,
      },
    ],
    proposedPlans: [],
    activities: [
      {
        id: EventId.make("act-goal"),
        tone: "info",
        kind: THREAD_GOAL_ACTIVITY_KIND,
        summary: "Goal active",
        payload: {
          status: "active",
          goal: "Finish Stripe webhook handler with green tests",
          turnsUsed: 1,
          maxTurns: 5,
        },
        turnId: null,
        createdAt: now,
      },
      {
        id: EventId.make("act-1"),
        tone: "tool",
        kind: "tool.started",
        summary: "Running vitest on billing/webhook.test.ts",
        payload: {
          title: "Bash",
          detail: "bun run test src/billing/webhook.test.ts",
          filePath: "src/billing/webhook.test.ts",
        },
        turnId: TurnId.make("turn-2"),
        createdAt: now,
      },
    ],
    checkpoints: [
      {
        turnId: TurnId.make("turn-1"),
        checkpointTurnCount: 1,
        checkpointRef: CheckpointRef.make("cp-1"),
        status: "ready",
        files: [{ path: "src/billing/webhook.ts", kind: "modified", additions: 42, deletions: 3 }],
        assistantMessageId: MessageId.make("m-2"),
        completedAt: now,
      },
    ],
    ...overrides,
  };
}

describe("sideReplyLogic", () => {
  it("branch 1 (answer): answers progress question from facts without enqueueing", async () => {
    const captured: SideReplyModelInput[] = [];
    const stubModel: SideReplyModelClient = async (input) => {
      captured.push(input);
      return {
        model: "deepseek/deepseek-v3.2",
        text: JSON.stringify({
          action: "answer",
          reply:
            "Сейчас прогоняю тесты в src/billing/webhook.test.ts; до этого обновил src/billing/webhook.ts и src/billing/routes.ts.",
          needsMainWork: false,
        }),
      };
    };

    const result = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "Как дела, что сейчас делается?",
      gitChangedFiles: ["src/billing/routes.ts"],
      callModel: stubModel,
    });

    expect(result.action).toBe("answer");
    expect(result.enqueueText).toBeNull();
    expect(result.needsMainWork).toBe(false);
    expect(result.fallback).toBe(false);
    expect(result.badge).toBe("По ходу · работа продолжается");
    expect(result.factsSummary).toEqual({
      currentStep:
        "Running vitest on billing/webhook.test.ts: bun run test src/billing/webhook.test.ts",
      modifiedFilesCount: 3,
      hasActiveGoal: true,
    });
    expect(captured).toHaveLength(1);
    expect(captured[0]?.userPrompt).toContain("src/billing/webhook.ts");
    expect(captured[0]?.userPrompt).toContain("src/billing/routes.ts");
    expect(captured[0]?.userPrompt).toContain("Finish Stripe webhook handler with green tests");
  });

  it("branch 2 (enqueue): queues a new request / course correction with exact original text", async () => {
    const stubModel: SideReplyModelClient = async () => ({
      model: "deepseek/deepseek-v3.2",
      text: JSON.stringify({
        action: "enqueue",
        reply: "Принял — добавлю проверку idempotency key сразу после текущего прогона тестов.",
        needsMainWork: false,
      }),
    });

    const rawMsg = "  Добавь ещё проверку idempotency key в webhook.ts  ";
    const result = await runSideReply({
      thread: makeRunningThread(),
      userMessage: rawMsg,
      callModel: stubModel,
    });

    expect(result.action).toBe("enqueue");
    expect(result.enqueueText).toBe(rawMsg.trim());
    expect(result.badge).toBe("В очереди · возьму после текущего шага");
    expect(result.fallback).toBe(false);
  });

  it("branch 2b (no unqueued promises): promotes answer+needsMainWork=true to enqueue", async () => {
    const stubModel: SideReplyModelClient = async () => ({
      model: "deepseek/deepseek-v3.2",
      text: JSON.stringify({
        action: "answer",
        reply:
          "Чтобы проверить таймаут клиента, нужно открыть config.ts — передал в основную работу.",
        needsMainWork: true,
      }),
    });

    const result = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "Какой там сейчас таймаут в config.ts?",
      callModel: stubModel,
    });

    expect(result.action).toBe("enqueue");
    expect(result.needsMainWork).toBe(true);
    expect(result.enqueueText).toBe("Какой там сейчас таймаут в config.ts?");
    expect(result.badge).toBe("В очереди · возьму после текущего шага");
  });

  it("branch 3 (stop): fast-paths explicit stop commands without calling the model", async () => {
    const stubModel = vi.fn<SideReplyModelClient>();

    const ru = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "стоп!",
      callModel: stubModel,
    });
    expect(ru.action).toBe("stop");
    expect(ru.enqueueText).toBeNull();
    expect(ru.badge).toBe("Останавливаю ход");
    expect(stubModel).not.toHaveBeenCalled();

    const en = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "cancel now",
      callModel: stubModel,
    });
    expect(en.action).toBe("stop");
    expect(en.badge).toBe("Stopping turn");
    expect(stubModel).not.toHaveBeenCalled();
  });

  it("branch 3b (stop): respects negation and lets the model classify nuanced stop phrases", async () => {
    expect(isExplicitStopIntent("не останавливай, просто добавь тест")).toBe(false);
    expect(isExplicitStopIntent("don't stop, also update docs")).toBe(false);

    const stubModel: SideReplyModelClient = async () => ({
      model: "deepseek/deepseek-v3.2",
      text: '```json\n{"action":"stop","reply":"Останавливаю задачу по твоей просьбе.","needsMainWork":false}\n```',
    });

    const result = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "Слушай, мы пошли не туда, пожалуйста останови текущую задачу прямо сейчас",
      callModel: stubModel,
    });
    expect(result.action).toBe("stop");
    expect(result.enqueueText).toBeNull();
  });

  it("redacts secrets from transcript, goal, activities, and user message before calling the model", async () => {
    const captured: SideReplyModelInput[] = [];
    const stubModel: SideReplyModelClient = async (input) => {
      captured.push(input);
      return {
        model: "deepseek/deepseek-v3.2",
        text: JSON.stringify({
          action: "answer",
          reply: "Секреты скрыты, работа идёт.",
          needsMainWork: false,
        }),
      };
    };

    const fakeUnoKey = ["unollm", "secret1234567890abcdef"].join("_");
    const fakeAnthropicKey = ["sk", "ant", "api03", "1234567890abcdefghij"].join("-");
    const fakeGhToken = ["ghp", "1234567890abcdefghij1234567890"].join("_");
    const fakeDbPass = ["super", "secret", "pass"].join("");
    const fakePwd = ["mySuper", "Password123"].join("");

    const thread = makeRunningThread({
      messages: [
        {
          id: MessageId.make("m-sec"),
          role: "user",
          text: `Use ${fakeUnoKey} and ${fakeAnthropicKey} and postgres://admin:${fakeDbPass}@db.internal:5432/app`,
          turnId: TurnId.make("turn-1"),
          streaming: false,
          createdAt: "2026-12-19T20:00:00.000Z",
          updatedAt: "2026-12-19T20:00:00.000Z",
        },
      ],
    });

    await runSideReply({
      thread,
      userMessage: `Проверь токен ${fakeGhToken} и password=${fakePwd}`,
      callModel: stubModel,
    });

    const prompt = captured[0]?.userPrompt ?? "";
    expect(prompt).not.toContain(fakeUnoKey);
    expect(prompt).not.toContain(fakeAnthropicKey);
    expect(prompt).not.toContain(fakeDbPass);
    expect(prompt).not.toContain(fakeGhToken);
    expect(prompt).not.toContain(fakePwd);
    expect(prompt).toContain("[redacted]");
  });

  it("degrades safely to enqueue when the model throws or returns malformed JSON", async () => {
    const failingModel: SideReplyModelClient = async () => {
      throw new Error("gateway timeout");
    };
    const res1 = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "Also update README",
      callModel: failingModel,
    });
    expect(res1.action).toBe("enqueue");
    expect(res1.fallback).toBe(true);
    expect(res1.enqueueText).toBe("Also update README");

    const badJsonModel: SideReplyModelClient = async () => ({
      model: "deepseek/deepseek-v3.2",
      text: "not json at all",
    });
    const res2 = await runSideReply({
      thread: makeRunningThread(),
      userMessage: "Check metrics",
      callModel: badJsonModel,
    });
    expect(res2.action).toBe("enqueue");
    expect(res2.fallback).toBe(true);
    expect(res2.enqueueText).toBe("Check metrics");
  });

  it("parses git porcelain paths and extracts open approvals/questions in facts", () => {
    const paths = parseGitPorcelainPaths(
      " M apps/server2/src/a.ts\n?? apps/web2/src/b.tsx\nR  old.ts -> new.ts\n",
    );
    expect(paths).toEqual(["apps/server2/src/a.ts", "apps/web2/src/b.tsx", "new.ts"]);

    const facts = buildSideReplyFacts({
      thread: makeRunningThread({
        activities: [
          {
            id: EventId.make("a-1"),
            tone: "approval",
            kind: "approval.requested",
            summary: "Command approval",
            payload: { requestId: "req-1", detail: "git push origin" },
            turnId: TurnId.make("turn-2"),
            createdAt: "2026-12-19T20:00:00.000Z",
          },
        ],
      }),
    });
    expect(facts.pendingApprovals).toEqual(["Command approval: git push origin"]);
  });
});

describe("handleSideReplyRequest (HTTP contract)", () => {
  it("validates empty message (400), missing thread (404), idle thread (409), and running thread (200)", async () => {
    const idleThread = makeRunningThread({
      session: {
        threadId: ThreadId.make("thread-1"),
        status: "ready",
        providerName: "codex",
        runtimeMode: "full-access",
        activeTurnId: null,
        lastError: null,
        updatedAt: "2026-12-19T20:00:00.000Z",
      },
      latestTurn: {
        turnId: TurnId.make("turn-1"),
        state: "completed",
        requestedAt: "2026-12-19T20:00:00.000Z",
        startedAt: "2026-12-19T20:00:00.000Z",
        completedAt: "2026-12-19T20:01:00.000Z",
        assistantMessageId: MessageId.make("m-2"),
      },
    });

    const empty = await handleSideReplyRequest(
      "thread-1",
      { message: "   " },
      { loadThread: async () => null, resolveModelClient: async () => null },
    );
    expect(empty.status).toBe(400);

    const missing = await handleSideReplyRequest(
      "missing",
      { message: "status?" },
      { loadThread: async () => null, resolveModelClient: async () => null },
    );
    expect(missing.status).toBe(404);

    const idle = await handleSideReplyRequest(
      "thread-1",
      { message: "status?" },
      {
        loadThread: async () => ({ thread: idleThread, workspaceCwd: null }),
        resolveModelClient: async () => null,
      },
    );
    expect(idle.status).toBe(409);

    const ok = await handleSideReplyRequest(
      "thread-1",
      { message: "What's happening?" },
      {
        loadThread: async () => ({ thread: makeRunningThread(), workspaceCwd: null }),
        readGitChangedFiles: async () => ["src/extra.ts"],
        resolveModelClient: async () => async () => ({
          model: "stub-fast",
          text: JSON.stringify({
            action: "answer",
            reply: "Running webhook tests now.",
            needsMainWork: false,
          }),
        }),
      },
    );
    expect(ok.status).toBe(200);
    expect("action" in ok.body && ok.body.action).toBe("answer");
  });
});
