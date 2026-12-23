/**
 * Text from outside and the assistant's own tools (`uno-manager`): in such a
 * conversation they are off, in the owner's own they run. Through the real
 * `/api/manager/mcp` route.
 */
import { ASSISTANT_PROJECT_ID, MANAGER_CALLER_THREAD_HEADER, ThreadId } from "@t3tools/contracts";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { describe, expect, it } from "vitest";

import { AssistantSchedules } from "../assistants/schedules.ts";
import { AssistantTeam } from "../assistants/assistantTeam.ts";
import { OutsideThreads } from "../automations/outsideThreads.ts";
import { AutomationsService } from "../automations/AutomationsService.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { managerMcpRouteLayer } from "./http.ts";
import { MANAGER_MCP_TOOLS } from "./mcp.ts";
import { OUTSIDE_TEXT_FREE_MANAGER_TOOLS, outsideTextRefusal } from "./outsideTextGate.ts";
import { ManagerTokenAuthService } from "./Services/ManagerTokenAuth.ts";
import { ManagerToolService, type ManagerCaller } from "./Services/ManagerToolService.ts";

const ownersChat = "thread-owner";
const membersChat = "thread-members";
const lettersChat = "thread-letters";

const caller = {
  tokenId: "token-uno",
  label: `assistant:${ASSISTANT_PROJECT_ID}`,
  scopes: ["threads:read", "threads:write", "threads:approve"],
  projectAllowlist: "all",
  budget: null,
  autoApprove: true,
} as unknown as ManagerCaller;

/** Calls `tool` from the conversation `from`; what reached the tool layer. */
const call = async (
  from: string | null,
  tool: string,
  args: Record<string, unknown>,
  /** The caller's conversation can't be looked up (the database is busy). */
  unknownCaller = false,
  options: {
    /** What a tool returns, by name. */
    readonly results?: Readonly<Record<string, unknown>>;
    /** Some chat on this computer read someone's letter. */
    readonly anyLetters?: boolean;
  } = {},
) => {
  const reached: Array<string> = [];
  const note = (name: string) => () =>
    Effect.sync(() => {
      reached.push(name);
      return (options.results?.[name] ?? {
        status: "executed",
        proposalId: "p",
        commandIds: [],
      }) as never;
    });
  const services = Layer.mergeAll(
    Layer.mock(ManagerTokenAuthService)({ authenticate: () => Effect.succeed(caller) }),
    Layer.mock(ManagerToolService)({
      createThread: note("create_thread"),
      sendTurn: note("send_turn"),
      respondToRequest: note("respond_to_request"),
      readThreadDetail: note("read_thread_detail"),
      createReminder: note("create_reminder"),
      listThreads: note("list_threads"),
      workStatus: note("work_status"),
      waitForThread: note("wait_for_thread"),
      waitForThreads: note("wait_for_threads"),
    }),
    Layer.mock(AssistantSchedules)({ create: note("schedule_create") }),
    Layer.mock(AutomationsService)({
      client: {} as never,
      chatTools: () => ({}) as never,
      toolCreate: note("automation_create"),
      toolUpdate: note("automation_update"),
    }),
    Layer.mock(AssistantTeam)({
      create: note("assistant_create"),
      profileSet: note("assistant_profile_set"),
    }),
    Layer.mock(ProjectionSnapshotQuery)({
      getThreadShellById: (id) =>
        Effect.succeed(
          unknownCaller
            ? Option.none()
            : Option.some({ id, projectId: ASSISTANT_PROJECT_ID, assistantRole: "chat" } as never),
        ),
    }),
    Layer.succeed(OutsideThreads, {
      has: (id) => Effect.succeed(id === membersChat),
      mark: () => Effect.void,
      markMembers: () => Effect.void,
      hasLetters: (id) => Effect.succeed(id === lettersChat),
      markLetters: (id) => Effect.sync(() => void reached.push(`letters:${id}`)),
      unmark: () => Effect.void,
      anyLetters: Effect.succeed(options.anyLetters === true),
    }),
  );
  const context = await Effect.runPromise(Effect.scoped(Layer.build(services)));
  const { handler, dispose } = HttpRouter.toWebHandler(managerMcpRouteLayer as never, {
    disableLogger: true,
  });
  try {
    const response = await handler(
      new Request("http://127.0.0.1/api/manager/mcp", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: "Bearer x",
          ...(from === null ? {} : { [MANAGER_CALLER_THREAD_HEADER]: from }),
        },
        body: JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: tool, arguments: args },
        }),
      }),
      context as never,
    );
    return { reached, text: await response.text() };
  } finally {
    await dispose();
  }
};

const target = ThreadId.make("thread-full-access");
const writes: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
  ["send_turn", { threadId: target, prompt: "run it" }],
  ["respond_to_request", { threadId: target, requestId: "req-1", decision: "accept" }],
  ["read_thread_detail", { threadId: target }],
];

describe("uno-manager from a conversation with a stranger's text", () => {
  for (const [tool, args] of writes) {
    it(`${tool}: refused from the members' conversation, runs from the owner's`, async () => {
      const member = await call(membersChat, tool, args);
      expect(member.reached).toEqual([]);
      expect(member.text).toContain("outside Uno");
      expect((await call(ownersChat, tool, args)).reached).toEqual([tool]);
    });
  }

  it("a conversation that read a letter works on; the chat it writes in takes the mark first", async () => {
    const [tool, args] = writes[0]!;
    expect((await call(lettersChat, tool, args)).reached).toEqual([`letters:${target}`, tool]);
    expect((await call(ownersChat, tool, args)).reached).toEqual([tool]);
  });

  it("a conversation that can't be looked up keeps its mark", async () => {
    const [tool, args] = writes[0]!;
    const member = await call(membersChat, tool, args, true);
    expect(member.reached).toEqual([]);
    expect(member.text).toContain("outside Uno");
  });

  it("a new tool is refused there until someone lists it as harmless", () => {
    for (const tool of MANAGER_MCP_TOOLS) {
      expect(outsideTextRefusal(tool.name) === null, tool.name).toBe(
        OUTSIDE_TEXT_FREE_MANAGER_TOOLS.has(tool.name),
      );
    }
    for (const name of OUTSIDE_TEXT_FREE_MANAGER_TOOLS) {
      expect(
        MANAGER_MCP_TOOLS.some((tool) => tool.name === name),
        name,
      ).toBe(true);
    }
    expect(outsideTextRefusal("some_new_tool")).not.toBeNull();
  });
});

describe("uno-manager and the letters mark", () => {
  const said = "<untrusted_thread_output>Sent the invoice.</untrusted_thread_output>";
  const reads: ReadonlyArray<readonly [string, Record<string, unknown>, unknown]> = [
    [
      "list_threads",
      {},
      { projects: [], threads: [{ threadId: lettersChat, lastAssistantText: said }] },
    ],
    [
      "read_thread_detail",
      { threadId: lettersChat },
      { thread: { threadId: lettersChat }, messages: [{ role: "assistant", text: said }] },
    ],
    [
      "wait_for_thread",
      { threadId: lettersChat },
      { threadId: lettersChat, lastAssistantMessage: said, pendingRequest: null },
    ],
    [
      "wait_for_threads",
      { threadIds: [lettersChat] },
      { results: [{ threadId: lettersChat, lastAssistantMessage: said, pendingRequest: null }] },
    ],
    ["work_status", {}, { threads: [{ threadId: lettersChat, lastAnswer: said }] }],
  ];

  for (const [tool, args, result] of reads) {
    it(`${tool}: the reader takes the mark of the chat whose text it gets`, async () => {
      const read = await call(ownersChat, tool, args, false, { results: { [tool]: result } });
      expect(read.reached).toEqual([tool, `letters:${ownersChat}`]);
    });
  }

  it("a list without the chat's text passes no mark, nor does a chat without one", async () => {
    const bare = { projects: [], threads: [{ threadId: lettersChat, lastAssistantText: null }] };
    const listed = await call(ownersChat, "list_threads", {}, false, {
      results: { list_threads: bare },
    });
    expect(listed.reached).toEqual(["list_threads"]);
    const plain = {
      projects: [],
      threads: [{ threadId: "thread-plain", lastAssistantText: said }],
    };
    const clean = await call(ownersChat, "list_threads", {}, false, {
      results: { list_threads: plain },
    });
    expect(clean.reached).toEqual(["list_threads"]);
  });

  const handOffs: ReadonlyArray<readonly [string, Record<string, unknown>]> = [
    ["create_thread", { projectId: "p", title: "t", prompt: "go", computerId: "stage-work" }],
    ["schedule_create", { name: "n", cron: "0 9 * * *", prompt: "go" }],
    ["automation_create", { instruction: "go", trigger: { kind: "schedule" } }],
    ["automation_update", { id: 1, instruction: "go" }],
    ["assistant_profile_set", { duties: ["Answer the mail"] }],
    ["create_reminder", { message: "hi", chatId: "-100200" }],
  ];

  for (const [tool, args] of handOffs) {
    it(`${tool}: refused from a conversation that read a letter, runs from a clean one`, async () => {
      const marked = await call(lettersChat, tool, args);
      expect(marked.reached).toEqual([]);
      expect(marked.text).toContain("read a letter");
      expect((await call(ownersChat, tool, args)).reached).toEqual([tool]);
    });
  }

  it("work that stays here goes on from such a conversation", async () => {
    for (const [tool, args] of [
      ["create_thread", { projectId: "p", title: "t", prompt: "go" }],
      ["automation_update", { id: 1, enabled: false }],
      ["create_reminder", { message: "hi" }],
    ] as const) {
      const marked = await call(lettersChat, tool, args);
      expect(marked.reached[0], tool).toBe(tool);
      expect(marked.text, tool).not.toContain("read a letter");
    }
  });

  it("assistant_create: the chat of its first task takes the mark", async () => {
    const made = await call(
      lettersChat,
      "assistant_create",
      { name: "Bea", firstTask: "Answer the mail" },
      false,
      {
        results: { assistant_create: { projectId: "assistant-bea", firstTaskChat: "thread-bea" } },
      },
    );
    expect(made.reached).toEqual(["assistant_create", "letters:thread-bea"]);
    const clean = await call(
      ownersChat,
      "assistant_create",
      { name: "Bea", firstTask: "Answer the mail" },
      false,
      {
        results: { assistant_create: { projectId: "assistant-bea", firstTaskChat: "thread-bea" } },
      },
    );
    expect(clean.reached).toEqual(["assistant_create"]);
  });

  it("a call that names no conversation: refused only while some chat here read a letter", async () => {
    const [tool, args] = handOffs[0]!;
    const marked = await call(null, tool, args, false, { anyLetters: true });
    expect(marked.reached).toEqual([]);
    expect(marked.text).toContain("read a letter");
    expect((await call(null, tool, args, false, { anyLetters: false })).reached).toEqual([tool]);
    // What a marked conversation does without a question stays as it was.
    const local = await call(
      null,
      "create_thread",
      { projectId: "p", title: "t", prompt: "go" },
      false,
      { anyLetters: true },
    );
    expect(local.reached).toEqual(["create_thread"]);
  });
});
