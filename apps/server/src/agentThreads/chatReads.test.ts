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

describe("reading another chat's text takes its letters mark", () => {
  const reading = (
    answers: Record<string, string>,
    carry: AgentThreadsDeps["carryLetters"] = () => Effect.void,
  ) => {
    const carried: string[] = [];
    const threads = new Map([
      [CALLER as string, shell(CALLER)],
      [CHILD as string, shell(CHILD, { spawnedByThreadId: CALLER })],
      ["quiet", shell("quiet" as ThreadId, { spawnedByThreadId: CALLER })],
    ]);
    const { handlers } = stage({
      projections: {
        getThreadShellById: (id: string) => Effect.succeed(Option.fromNullishOr(threads.get(id))),
        getShellSnapshot: () => Effect.succeed({ threads: [...threads.values()] }),
        getThreadDetailById: (id: string) =>
          Effect.succeed(
            Option.some({
              ...threads.get(id),
              messages:
                answers[id] === undefined
                  ? []
                  : [{ role: "assistant", text: answers[id], createdAt: T0 }],
            } as unknown as OrchestrationThread),
          ),
      },
      carryLetters: (from: string, to: string) =>
        Effect.sync(() => void carried.push(`${from}→${to}`)).pipe(
          Effect.andThen(carry?.(from, to) ?? Effect.void),
        ),
    } as unknown as Partial<AgentThreadsDeps>);
    return { handlers, carried };
  };

  it("chat_status: the reader gets the mark of the chat whose messages it reads", async () => {
    const { handlers, carried } = reading({ [CHILD]: "Sent the invoice." });
    const reply = await Effect.runPromise(handlers.getThread(caller, input));
    expect(reply.status).toBe(200);
    expect(carried).toEqual([`${CHILD}→${CALLER}`]);
  });

  it("chat_status of a chat with no messages passes nothing", async () => {
    const { handlers, carried } = reading({});
    expect((await Effect.runPromise(handlers.getThread(caller, input))).status).toBe(200);
    expect(carried).toEqual([]);
  });

  it("chat_status: the mark can't be saved, so the text isn't shown", async () => {
    const { handlers } = reading({ [CHILD]: "Sent the invoice." }, () =>
      Effect.die(new Error("ENOSPC")),
    );
    const reply = await Effect.runPromise(handlers.getThread(caller, input));
    expect(reply).toMatchObject({ status: 500, body: { error: "letters_mark_failed" } });
    expect(JSON.stringify(reply.body)).not.toContain("Sent the invoice.");
  });

  it("chats_list: only a chat whose last answer is shown passes its mark", async () => {
    const { handlers, carried } = reading({ [CHILD]: "Sent the invoice." });
    const reply = await Effect.runPromise(handlers.listThreads(caller, { scope: null }));
    expect(reply.status).toBe(200);
    expect(carried).toEqual([`${CHILD}→${CALLER}`]);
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
