/**
 * Text from outside and the assistant's own tools (`uno-manager`): in such a
 * conversation they are off, in the owner's own they run. Through the real
 * `/api/manager/mcp` route.
 */
import { ASSISTANT_PROJECT_ID, MANAGER_CALLER_THREAD_HEADER, ThreadId } from "@t3tools/contracts";
import { Effect, Layer, Option } from "effect";
import { HttpRouter } from "effect/unstable/http";
import { describe, expect, it } from "vitest";

import { OutsideThreads } from "../automations/outsideThreads.ts";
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
) => {
  const reached: Array<string> = [];
  const note = (name: string) => () =>
    Effect.sync(() => {
      reached.push(name);
      return { status: "executed", proposalId: "p", commandIds: [] } as never;
    });
  const services = Layer.mergeAll(
    Layer.mock(ManagerTokenAuthService)({ authenticate: () => Effect.succeed(caller) }),
    Layer.mock(ManagerToolService)({
      createThread: note("create_thread"),
      sendTurn: note("send_turn"),
      respondToRequest: note("respond_to_request"),
      readThreadDetail: note("read_thread_detail"),
      createReminder: note("create_reminder"),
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
