/**
 * What `chat_status` tells the push about, and who may write into a chat on
 * another computer (the rest of the bridge: service.test.ts).
 */
import type {
  OrchestrationThread,
  OrchestrationThreadShell,
  ProjectId,
  ThreadId,
} from "@t3tools/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { AssistantAccessView } from "../assistants/assistantAccess.ts";
import type { ChatOutcomeSeen, ChatReadInput } from "../manager/chatReads.ts";
import { type AgentThreadsDeps, makeAgentThreadsHandlers } from "./service.ts";

const T0 = "2026-12-21T10:00:00.000Z";
const CALLER = "caller" as ThreadId;
const CHILD = "child" as ThreadId;
const caller = { context: { threadId: CALLER, cwd: "/p" }, kind: "thread" } as const;

const shell = (id: ThreadId, extra: Record<string, unknown> = {}) =>
  ({
    id,
    projectId: "project-shop",
    title: id,
    modelSelection: { instanceId: "claudeAgent", model: "claude-opus-5-6" },
    runtimeMode: "full-access",
    interactionMode: "default",
    latestTurn: null,
    session: null,
    archivedAt: null,
    updatedAt: T0,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...extra,
  }) as unknown as OrchestrationThreadShell;

const stage = (extra: Partial<AgentThreadsDeps> = {}) => {
  const threads = new Map([
    [CALLER as string, shell(CALLER)],
    [CHILD as string, shell(CHILD, { spawnedByThreadId: CALLER })],
  ]);
  const notes: ChatReadInput[] = [];
  const order: string[] = [];
  const settled = { verdict: { status: "completed" } } as unknown as ChatOutcomeSeen["settled"];
  const handlers = makeAgentThreadsHandlers({
    projections: {
      getThreadShellById: (id: string) => Effect.succeed(Option.fromNullishOr(threads.get(id))),
      getThreadDetailById: (id: string) =>
        Effect.sync(() => {
          order.push("messages");
          return Option.some({
            ...threads.get(id),
            messages: [],
          } as unknown as OrchestrationThread);
        }),
    },
    getAgentThreadsScope: Effect.succeed("own-project"),
    outcomeOf: () =>
      Effect.sync(() => {
        order.push("outcome");
        return { at: T0, settled, stillWorking: false };
      }),
    noteRead: (input: ChatReadInput) => Effect.sync(() => void notes.push(input)),
    ...extra,
  } as unknown as AgentThreadsDeps);
  return { handlers, threads, notes, order };
};
const input = { threadId: CHILD, limit: null, waitMs: null };

describe("chat_status and the push", () => {
  it("notes the outcome as it stood before the messages were read", async () => {
    const { handlers, notes, order } = stage();
    await Effect.runPromise(handlers.getThread(caller, input));
    expect(order).toEqual(["outcome", "messages"]);
    expect(notes).toMatchObject([
      { threadId: CHILD, conversationThreadId: CALLER, seen: { at: T0 } },
    ]);
  });

  it('a caller told "running" has seen no outcome, whatever happens next', async () => {
    const { handlers, threads, notes } = stage();
    threads.set(
      CHILD,
      shell(CHILD, {
        spawnedByThreadId: CALLER,
        session: { status: "running", activeTurnId: "turn-1", updatedAt: T0 },
      }),
    );
    const reply = await Effect.runPromise(handlers.getThread(caller, input));
    expect(reply.body).toMatchObject({ status: "running" });
    expect(notes).toEqual([]);
  });
});

describe("chat_message from a chat that read someone's letter", () => {
  const messaging = (carryLetters: AgentThreadsDeps["carryLetters"]) => {
    const order: string[] = [];
    const { handlers } = stage({
      engine: { dispatch: () => Effect.sync(() => ({ sequence: order.push("turn") })) },
      carryLetters: (from, to) =>
        Effect.sync(() => void order.push(`${from}→${to}`)).pipe(
          Effect.andThen(carryLetters?.(from, to) ?? Effect.void),
        ),
    } as Partial<AgentThreadsDeps>);
    const send = Effect.runPromise(
      handlers.sendMessage(caller, { threadId: CHILD, body: { text: "hi" } }),
    );
    return send.then((reply) => ({ reply, order }));
  };

  it("the chat gets the mark before the text", async () => {
    const { reply, order } = await messaging(undefined);
    expect(reply.status).toBe(200);
    expect(order).toEqual([`${CALLER}→${CHILD}`, "turn"]);
  });

  it("the mark can't be saved: the text isn't passed on", async () => {
    const { reply, order } = await messaging(() => Effect.die(new Error("ENOSPC")));
    expect(reply).toMatchObject({ status: 500, body: { error: "letters_mark_failed" } });
    expect(order).not.toContain("turn");
  });
});

describe("chat_message into a chat on another computer", () => {
  const remote = (allowlist: AssistantAccessView["allowlist"]) => {
    const sent: unknown[] = [];
    const { handlers } = stage({
      getCallerAssistant: () =>
        Effect.succeed({
          projectId: "assistant-uno" as ProjectId,
          preset: "full",
          allowlist,
        } as AssistantAccessView),
      remote: {
        assistantName: () => Effect.succeed("Uno"),
        outgoing: Effect.succeed([
          {
            threadId: "there",
            boxId: 395,
            computerName: "uno-work",
            title: "Fix",
            assistantProjectId: "",
            conversationThreadId: CALLER,
            startedAt: T0,
            state: "running",
            lastMessage: null,
            checkedAt: null,
          },
        ]),
        sendMessage: (message: unknown) =>
          Effect.sync(() => {
            sent.push(message);
            return { ok: true };
          }),
        watch: () => Effect.void,
      } as unknown as NonNullable<AgentThreadsDeps["remote"]>,
    });
    const say = () =>
      Effect.runPromise(
        handlers.sendMessage(caller, { threadId: "there", body: { text: "One more thing" } }),
      );
    return { say, sent };
  };

  it("an assistant held to selected projects can't; one with every project can", async () => {
    const held = remote(["project-shop" as ProjectId]);
    const refused = await held.say();
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ error: "remote_not_allowed" });
    expect(JSON.stringify(refused.body)).toContain("can't write into chats on uno-work");
    expect(held.sent).toEqual([]);
    const free = remote("all");
    expect((await free.say()).status).toBe(200);
    expect(free.sent).toHaveLength(1);
  });
});
