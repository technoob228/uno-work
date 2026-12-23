import { ManagerTokenId, ProjectId, ThreadId } from "@t3tools/contracts";
import { parseUnoWorkNote } from "@t3tools/shared/secretRequestCopy";
import { Effect, Fiber, Layer, Option } from "effect";
import { describe, expect, it } from "vitest";

import { resultOfChatTurn, resultOfTurn } from "../automations/eventLoop.ts";
import { ConnectorNotifyService } from "../manager/Services/ConnectorNotify.ts";
import type { ManagerCaller } from "../manager/Services/ManagerToolService.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProjectionTurnRepository } from "../persistence/Services/ProjectionTurns.ts";
import {
  connectorMcpTool,
  runUnoWorkTool,
  UNO_WORK_TOOLS,
  type UnoWorkToolDeps,
} from "../unoWork/tools.ts";
import {
  AssistantScheduledTurns,
  SCHEDULED_THREAD_TITLE,
  canHoldOutsideText,
  isNoReply,
  makeAssistantScheduledTurns,
  wrapScheduledPrompt,
} from "./scheduledTurn.ts";

const caller = (label: string): ManagerCaller => ({
  tokenId: ManagerTokenId.make("tok-1"),
  scopes: ["threads:read", "threads:write"],
  projectAllowlist: "all",
  budget: null,
  autoApprove: true,
  label,
});

const MAIN = ThreadId.make("thread-main");

interface World {
  readonly dispatched: Array<Record<string, unknown>>;
  readonly sent: Array<{ chats: number; text: string }>;
  readonly resolveInputs: Array<Record<string, unknown>>;
  reply: string | null;
  /** The turn (`turn-1`) runs on until somebody stops it; `open` — unanswered requests of the chat. */
  readonly running?: { readonly open: ReadonlyArray<OpenRequest> };
}

interface OpenRequest {
  readonly kind: "approval.requested" | "user-input.requested";
  readonly requestId: string;
  readonly turnId: string | null;
}

function makeLayer(
  world: World,
  options: { mainChat: boolean; projectId: string; chatProjectId?: string },
) {
  let requestedAt: string | null = null;
  let requestedMessageId: string | null = null;
  const isRunning = () =>
    world.running !== undefined &&
    requestedAt !== null &&
    !world.dispatched.some((command) => command.type === "thread.turn.interrupt");
  const session = () =>
    isRunning()
      ? { status: "running", activeTurnId: "turn-1", updatedAt: requestedAt }
      : { status: "ready", activeTurnId: null, updatedAt: requestedAt };
  const open = () => (isRunning() ? (world.running?.open ?? []) : []);
  const threads = options.mainChat
    ? [
        {
          id: MAIN,
          projectId: ProjectId.make(options.chatProjectId ?? "assistant-home"),
          modelSelection: { instanceId: "codex", model: "gpt-5" },
          title: "Uno",
          assistantRole: "chat",
          archivedAt: null,
          runtimeMode: "full-access",
          interactionMode: "default",
        },
      ]
    : [];
  return Layer.effect(AssistantScheduledTurns, makeAssistantScheduledTurns({ pollMs: 1 })).pipe(
    Layer.provide(
      Layer.mock(ProjectionSnapshotQuery)({
        getShellSnapshot: () =>
          Effect.succeed({
            threads,
            projects: [{ id: ProjectId.make(options.projectId) }],
          } as never),
        getThreadShellById: (threadId) =>
          Effect.sync(() => {
            const thread = threads.find((one) => one.id === threadId);
            return thread === undefined
              ? Option.none()
              : Option.some({
                  ...thread,
                  session: session(),
                  hasPendingApprovals: open().some((one) => one.kind === "approval.requested"),
                  hasPendingUserInput: open().some((one) => one.kind === "user-input.requested"),
                } as never);
          }),
        getThreadDetailById: () =>
          Effect.sync(() =>
            Option.some({
              session: session(),
              activities: open().map(({ kind, requestId, turnId }) => ({
                id: `activity-${requestId}`,
                tone: "info",
                kind,
                summary: "Waiting",
                payload: { requestId, questions: [{ id: "answer", question: "Which one?" }] },
                turnId,
                createdAt: "2026-01-01T00:00:00.000Z",
              })),
              messages:
                requestedAt !== null && world.reply !== null
                  ? [
                      {
                        id: "answer-1",
                        role: "assistant",
                        text: world.reply,
                        turnId: "turn-1",
                        streaming: false,
                        createdAt: new Date(Date.parse(requestedAt) + 10).toISOString(),
                        updatedAt: new Date(Date.parse(requestedAt) + 10).toISOString(),
                      },
                    ]
                  : [],
            } as never),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectionTurnRepository)({
        listByThreadId: () =>
          Effect.sync(() =>
            requestedAt === null
              ? []
              : ([
                  {
                    turnId: "turn-1",
                    pendingMessageId: requestedMessageId,
                    state: isRunning() ? "running" : "completed",
                    requestedAt,
                    completedAt: isRunning() ? null : requestedAt,
                  },
                ] as never),
          ),
      }),
    ),
    Layer.provide(
      Layer.mock(OrchestrationEngineService)({
        dispatch: (command) =>
          Effect.sync(() => {
            world.dispatched.push(command as never);
            if ((command as { type: string }).type === "thread.turn.start") {
              requestedAt = (command as { createdAt: string }).createdAt;
              requestedMessageId = (command as { message: { messageId: string } }).message
                .messageId;
            }
            return { sequence: world.dispatched.length };
          }),
      }),
    ),
    Layer.provide(
      Layer.mock(ConnectorNotifyService)({
        resolveChats: (input) =>
          Effect.sync(() => {
            world.resolveInputs.push(input as never);
            return [
              {
                kind: "telegram",
                connectorProjectId: ProjectId.make("assistant-home"),
                chatId: "100",
                notifyOnComplete: false,
                via: "assistant",
              },
            ];
          }),
        sendToChats: (chats, text) =>
          Effect.sync(() => {
            world.sent.push({ chats: chats.length, text });
            return { delivered: chats.length, chats: [] };
          }),
      }),
    ),
  );
}

const runTurn = (
  world: World,
  options: { mainChat: boolean; projectId: string },
  label: string,
  timeoutSec = 30,
) =>
  Effect.runPromise(
    Effect.result(
      Effect.gen(function* () {
        const turns = yield* AssistantScheduledTurns;
        return yield* turns.run(caller(label), {
          prompt: "Collect mentions",
          name: "Digest",
          timeoutSec,
        });
      }).pipe(Effect.provide(makeLayer(world, options))),
    ),
  );

const freshWorld = (reply: string | null): World => ({
  dispatched: [],
  sent: [],
  resolveInputs: [],
  reply,
});

describe("scheduled assistant turn", () => {
  it("frames the prompt and recognises NO_REPLY", () => {
    const text = wrapScheduledPrompt({ name: "Digest", prompt: "Collect mentions" });
    expect(text).toContain('Scheduled task "Digest"');
    expect(text).toContain("NO_REPLY");
    expect(text.endsWith("Collect mentions")).toBe(true);
    expect(isNoReply(" no_reply. ")).toBe(true);
    expect(isNoReply("No reply needed, all good")).toBe(false);
  });

  it("the client shows the prompt as a scheduled-task line, not the person's message", () => {
    expect(
      parseUnoWorkNote(wrapScheduledPrompt({ name: "Digest", prompt: "Collect mentions" })),
    ).toEqual({ kind: "scheduled-task", text: "Scheduled task “Digest”: Collect mentions" });
  });

  it("runs in the main conversation and delivers the answer to the person's chats", async () => {
    const world = freshWorld("3 new mentions, draft is in Notion.");
    const result = await runTurn(
      world,
      { mainChat: true, projectId: "assistant-home" },
      "assistant:assistant-home",
    );
    expect(result).toMatchObject({
      _tag: "Success",
      success: { status: "delivered", threadId: MAIN, delivered: 1 },
    });
    const start = world.dispatched.find((command) => command.type === "thread.turn.start");
    expect(start?.threadId).toBe(MAIN);
    expect(start?.runtimeMode).toBe("full-access");
    expect(world.dispatched.some((command) => command.type === "thread.create")).toBe(false);
    expect(world.sent).toEqual([
      { chats: 1, text: "⏰ Digest\n\n3 new mentions, draft is in Notion." },
    ]);
    expect(world.resolveInputs[0]).toMatchObject({
      includeSlack: true,
      includeAssistantFallback: true,
    });
  });

  it("the CLI's answer is the status only; an event turn also returns the answer (automations)", async () => {
    const world = freshWorld("Reviewed PR #12: two nits.");
    const cli = await runTurn(
      world,
      { mainChat: true, projectId: "assistant-home" },
      "assistant:assistant-home",
    );
    expect(cli._tag === "Success" && "reply" in cli.success).toBe(false);
    const event = await Effect.runPromise(
      Effect.gen(function* () {
        const turns = yield* AssistantScheduledTurns;
        return yield* turns.runEvent({
          projectId: ProjectId.make("assistant-home"),
          prompt: "[Automation …]",
          header: "⚙️ Review PRs\n\n",
          threadTitle: "Automations",
          source: "automation",
          timeoutSec: 30,
        });
      }).pipe(
        Effect.provide(
          makeLayer(freshWorld("Reviewed PR #12: two nits."), {
            mainChat: true,
            projectId: "assistant-home",
          }),
        ),
      ),
    );
    expect(event).toMatchObject({ status: "delivered", reply: "Reviewed PR #12: two nits." });
  });

  describe("a stranger's text (a form, a webhook)", () => {
    const inChat = (world: World, ask: boolean, marks: string[], chatProjectId = "p-work") =>
      Effect.runPromise(
        Effect.gen(function* () {
          const turns = yield* AssistantScheduledTurns;
          return yield* turns.runInChat!({
            target: { kind: "chat", threadId: MAIN },
            prompt: "[Automation …]",
            timeoutSec: 30,
            reason: "automation 7",
            ...(ask ? { ask: true, onThread: (id) => Effect.sync(() => void marks.push(id)) } : {}),
          });
        }).pipe(
          Effect.provide(
            makeLayer(world, { mainChat: true, projectId: "assistant-home", chatProjectId }),
          ),
        ),
      );

    it("puts a Full access chat in Ask before the turn, marked first", async () => {
      const world = freshWorld("Read it.");
      const marks: string[] = [];
      await inChat(world, true, marks);
      expect(marks).toEqual([MAIN]);
      expect(world.dispatched.map((command) => command.type)).toEqual([
        "thread.runtime-mode.set",
        "thread.turn.start",
      ]);
      expect(world.dispatched[0]).toMatchObject({
        threadId: MAIN,
        runtimeMode: "approval-required",
      });
    });

    it("leaves a chat alone when no stranger's text is in it", async () => {
      const world = freshWorld("Done.");
      await inChat(world, false, []);
      expect(world.dispatched.map((command) => command.type)).toEqual(["thread.turn.start"]);
    });

    it("refuses a chat that can't ask: an assistant's, or on Hermes", () => {
      const codex = { instanceId: "codex" };
      expect(canHoldOutsideText("p-work", codex)).toBe(true);
      expect(canHoldOutsideText("p-work", { instanceId: "claudeAgent" })).toBe(true);
      expect(canHoldOutsideText("assistant-home", codex)).toBe(false);
      expect(canHoldOutsideText("assistant-ada", codex)).toBe(false);
      expect(canHoldOutsideText("p-work", { instanceId: "hermes" })).toBe(false);
    });

    it("an assistant's chat gets no turn", async () => {
      const world = freshWorld("Read it.");
      await expect(inChat(world, true, [], "assistant-home")).rejects.toThrow();
      expect(world.dispatched).toEqual([]);
    });
  });

  it("stays silent on NO_REPLY", async () => {
    const world = freshWorld("NO_REPLY");
    const result = await runTurn(
      world,
      { mainChat: true, projectId: "assistant-home" },
      "assistant:assistant-home",
    );
    expect(result).toMatchObject({ _tag: "Success", success: { status: "no_reply" } });
    expect(world.sent).toEqual([]);
  });

  describe("the time is up and nobody is there", () => {
    const MAIN_CHAT = { mainChat: true, projectId: "assistant-home" };
    const interrupts = (world: World) =>
      world.dispatched.filter((command) => command.type === "thread.turn.interrupt");
    const ALLOW: OpenRequest = {
      kind: "approval.requested",
      requestId: "allow-1",
      turnId: "turn-1",
    };

    it.each<OpenRequest>([ALLOW, { ...ALLOW, kind: "user-input.requested" }])(
      "a turn that waits for the person ($kind) is stopped, so the next run gets the chat",
      async (request) => {
        const world: World = { ...freshWorld(null), running: { open: [request] } };
        const result = await runTurn(world, MAIN_CHAT, "assistant:assistant-home", 0.05);
        expect(result).toMatchObject({ _tag: "Success", success: { status: "timeout" } });
        expect(interrupts(world)).toMatchObject([{ threadId: MAIN, turnId: "turn-1" }]);
      },
    );

    it("so is an automation's turn in a chat", async () => {
      const world: World = { ...freshWorld(null), running: { open: [ALLOW] } };
      const result = await Effect.runPromise(
        Effect.gen(function* () {
          const turns = yield* AssistantScheduledTurns;
          return yield* turns.runInChat!({
            target: { kind: "chat", threadId: MAIN },
            prompt: "[Automation …]",
            timeoutSec: 0.05,
            reason: "automation 7",
          });
        }).pipe(Effect.provide(makeLayer(world, { ...MAIN_CHAT, chatProjectId: "p-work" }))),
      );
      expect(result.status).toBe("timeout");
      expect(interrupts(world)).toHaveLength(1);
    });

    // A question card (`ask_user`) never holds a turn: its answer is the next message.
    it.each<{ readonly what: string; readonly open: ReadonlyArray<OpenRequest> }>([
      { what: "nothing open", open: [] },
      { what: "an Allow left by a dead turn", open: [{ ...ALLOW, turnId: "turn-0" }] },
      { what: "an Allow of no turn", open: [{ ...ALLOW, turnId: null }] },
      {
        what: "an old question card",
        open: [{ kind: "user-input.requested", requestId: "uno-ask:1", turnId: "turn-0" }],
      },
      {
        what: "a question card of this turn",
        open: [{ kind: "user-input.requested", requestId: "uno-ask:2", turnId: "turn-1" }],
      },
    ])("a turn that still works goes on, as before: $what", async ({ open }) => {
      const world: World = { ...freshWorld(null), running: { open } };
      const result = await runTurn(world, MAIN_CHAT, "assistant:assistant-home", 0.05);
      expect(result).toMatchObject({ _tag: "Success", success: { status: "timeout" } });
      expect(interrupts(world)).toEqual([]);
    });
  });

  it("gives another assistant its own Scheduled tasks thread", async () => {
    const world = freshWorld("ok");
    const result = await runTurn(
      world,
      { mainChat: false, projectId: "assistant-liza" },
      "assistant:assistant-liza",
    );
    expect(result._tag).toBe("Success");
    const create = world.dispatched.find((command) => command.type === "thread.create");
    expect(create).toMatchObject({
      projectId: "assistant-liza",
      title: SCHEDULED_THREAD_TITLE,
      runtimeMode: "full-access",
    });
  });

  it("refuses a token that is not an assistant's", async () => {
    const world = freshWorld("ok");
    const result = await runTurn(world, { mainChat: true, projectId: "assistant-home" }, "ci-bot");
    expect(result).toMatchObject({ _tag: "Failure", failure: { status: 403 } });
    expect(world.dispatched).toEqual([]);
  });

  describe("automation run with unsent email", () => {
    const mailSendTool = UNO_WORK_TOOLS.find((tool) => tool.name === "mail_send")!;

    const mailDeps = (options: {
      readonly threadId: string;
      readonly runtimeMode?: "approval-required" | "full-access";
      readonly approval?: "approved" | "denied" | "timeout" | "queued";
      readonly consoleReply?: { readonly status: number; readonly body: unknown };
    }): UnoWorkToolDeps =>
      ({
        caller: {
          threadId: options.threadId,
          threadTitle: "Automation chat",
          runtimeMode: options.runtimeMode ?? "approval-required",
          cwd: "/tmp",
        },
        home: "/tmp",
        manifestDir: "/tmp",
        pluginsDir: "/tmp",
        requestApproval: () => Effect.succeed(options.approval ?? "queued"),
        console: {
          request: () =>
            Effect.succeed(options.consoleReply ?? { status: 200, body: { id: "m-1" } }),
        },
      }) as unknown as UnoWorkToolDeps;

    const runChatWithTools = async (
      reply: string,
      onTurnStart: (threadId: string) => Effect.Effect<void>,
    ) => {
      const world = freshWorld(reply);
      const baseLayer = makeLayer(world, {
        mainChat: true,
        projectId: "assistant-home",
        chatProjectId: "p-work",
      });
      const turn = await Effect.runPromise(
        Effect.gen(function* () {
          const turns = yield* AssistantScheduledTurns;
          const running = yield* turns
            .runInChat!({
              target: { kind: "chat", threadId: MAIN },
              prompt: "[Automation …]",
              timeoutSec: 30,
              reason: "automation 7",
            })
            .pipe(Effect.forkChild);
          // Let the turn dispatch, then run the tool call as the agent would during the turn.
          for (
            let i = 0;
            i < 50 && !world.dispatched.some((c) => c.type === "thread.turn.start");
            i += 1
          ) {
            yield* Effect.sleep("1 millis");
          }
          yield* onTurnStart(MAIN);
          return yield* Fiber.join(running);
        }).pipe(Effect.provide(baseLayer)),
      );
      return resultOfChatTurn({ ok: true, result: turn });
    };

    it("reports failed (not done) when mail_send is waiting for Allow", async () => {
      const report = await runChatWithTools("Waiting for your Allow to send the email.", (id) =>
        runUnoWorkTool(mailSendTool, mailDeps({ threadId: id, approval: "queued" }), {
          to: ["user@example.com"],
          subject: "Digest",
          text: "Hello",
        }).pipe(Effect.ignore),
      );
      expect(report.state).toBe("failed");
      expect(report.reason).toMatch(/allow/i);
      expect(report.reason).toContain("user@example.com");
    });

    it("reports failed (not done) when mail_send is declined", async () => {
      const report = await runChatWithTools("You declined sending the email.", (id) =>
        runUnoWorkTool(mailSendTool, mailDeps({ threadId: id, approval: "denied" }), {
          to: ["user@example.com"],
          subject: "Digest",
          text: "Hello",
        }).pipe(Effect.ignore),
      );
      expect(report.state).toBe("failed");
      expect(report.reason).toMatch(/declined/i);
      expect(report.reason).toContain("user@example.com");
    });

    it("reports failed (not done) when mail_send errors", async () => {
      const report = await runChatWithTools("Could not send the email.", (id) =>
        runUnoWorkTool(
          mailSendTool,
          mailDeps({
            threadId: id,
            runtimeMode: "full-access",
            consoleReply: { status: 429, body: { message: "Daily send limit reached." } },
          }),
          { to: ["user@example.com"], subject: "Digest", text: "Hello" },
        ).pipe(Effect.ignore),
      );
      expect(report.state).toBe("failed");
      expect(report.reason).toContain("Daily send limit reached.");
    });

    it("reports done when mail_send fails once and then succeeds on retry in the same turn", async () => {
      const report = await runChatWithTools("Sent the email.", (id) =>
        Effect.gen(function* () {
          yield* runUnoWorkTool(
            mailSendTool,
            mailDeps({
              threadId: id,
              runtimeMode: "full-access",
              consoleReply: { status: 500, body: { message: "Temporary error" } },
            }),
            { to: ["user@example.com"], subject: "Digest", text: "Hello" },
          ).pipe(Effect.ignore);
          yield* runUnoWorkTool(
            mailSendTool,
            mailDeps({
              threadId: id,
              runtimeMode: "full-access",
              consoleReply: { status: 200, body: { id: "m-2" } },
            }),
            { to: ["user@example.com"], subject: "Digest", text: "Hello" },
          ).pipe(Effect.ignore);
        }),
      );
      expect(report.state).toBe("done");
    });

    it("reports failed (not done) when gmail_send connector tool fails", async () => {
      const gmailSend = connectorMcpTool({
        name: "gmail_send",
        provider: "gmail",
        providerName: "Gmail",
        description: "Send email",
        inputSchema: { type: "object", properties: { to: { type: "string" } } },
      });
      const report = await runChatWithTools("Gmail failed.", (id) =>
        gmailSend
          .run(
            {
              ...mailDeps({ threadId: id, runtimeMode: "full-access" }),
              connectors: {
                call: () =>
                  Effect.succeed({
                    isError: true,
                    content: [{ type: "text", text: "Gmail quota exceeded." }],
                  }),
              },
            },
            { to: "user@example.com" },
          )
          .pipe(Effect.ignore),
      );
      expect(report.state).toBe("failed");
      expect(report.reason).toContain("Gmail quota exceeded.");
    });

    it("reports failed (not done) for an assistant automation event when mail_send waits for Allow", async () => {
      const world = freshWorld("Waiting for your Allow to send the email.");
      const baseLayer = makeLayer(world, {
        mainChat: true,
        projectId: "assistant-home",
      });
      const turn = await Effect.runPromise(
        Effect.gen(function* () {
          const turns = yield* AssistantScheduledTurns;
          const running = yield* turns
            .runEvent({
              projectId: ProjectId.make("assistant-home"),
              prompt: "[Automation …]",
              header: "⚙️ Daily report\n\n",
              threadTitle: "Automations",
              source: "automation",
              timeoutSec: 30,
            })
            .pipe(Effect.forkChild);
          for (
            let i = 0;
            i < 50 && !world.dispatched.some((c) => c.type === "thread.turn.start");
            i += 1
          ) {
            yield* Effect.sleep("1 millis");
          }
          yield* runUnoWorkTool(mailSendTool, mailDeps({ threadId: MAIN, approval: "queued" }), {
            to: ["user@example.com"],
            subject: "Daily report",
            text: "Hello",
          }).pipe(Effect.ignore);
          return yield* Fiber.join(running);
        }).pipe(Effect.provide(baseLayer)),
      );
      const report = resultOfTurn({ ok: true, result: turn });
      expect(report.state).toBe("failed");
      expect(report.reason).toMatch(/allow/i);
    });
  });
});
