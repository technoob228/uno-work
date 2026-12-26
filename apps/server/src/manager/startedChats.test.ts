import { type OrchestrationThreadShell, ThreadId, TurnId } from "@t3tools/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import type { OutgoingRemoteChat } from "../remoteComputers/remoteChatStore.ts";
import { EMPTY_PUSH_STATE, type PushWatch } from "./assistantPush.ts";
import { makeEndedAtLimit, readStartedChats } from "./startedChats.ts";

const NOW_MS = Date.parse("2026-12-26T09:00:00.000Z");
const minutesAgo = (minutes: number) => new Date(NOW_MS - minutes * 60_000).toISOString();
const CHILD = ThreadId.make("child");
/** As Claude Code ends such a step: done, with this as the whole answer. */
const CLAUDE_AT_LIMIT = "You've hit your limit · resets 3pm (Europe/Lisbon)";

const watch: PushWatch = {
  threadId: CHILD,
  assistantProjectId: "",
  conversationThreadId: "root",
  via: null,
  since: minutesAgo(60),
  startedAt: minutesAgo(60),
  chat: true,
  toldAt: minutesAgo(5),
};

const read = (input: {
  readonly shell?: OrchestrationThreadShell;
  readonly entry?: Partial<OutgoingRemoteChat>;
  readonly endedAtLimit?: Parameters<typeof readStartedChats>[0]["endedAtLimit"];
}) =>
  Effect.runPromise(
    readStartedChats({
      state: {
        ...EMPTY_PUSH_STATE,
        watches: [input.entry ? { ...watch, remote: { boxId: 7, computerName: "Studio" } } : watch],
      },
      threadId: ThreadId.make("root"),
      nowMs: NOW_MS,
      shellOf: () => Effect.succeed(input.shell ?? null),
      endedAtLimit: input.endedAtLimit ?? (() => Effect.succeed(false)),
      outgoing: Effect.succeed([
        {
          threadId: CHILD,
          title: "Photos",
          lastMessage: null,
          ...input.entry,
        } as OutgoingRemoteChat,
      ]),
    }),
  );
const stands = (state: string) => ({
  works: false,
  stands: [{ chat: CHILD, chat_title: "Photos", state }],
});
const over = { works: false, stands: [] };

const shell = (more: Partial<OrchestrationThreadShell> = {}) =>
  ({
    id: CHILD,
    title: "Photos",
    controller: "agent",
    archivedAt: null,
    session: { status: "ready", lastError: null, updatedAt: minutesAgo(10) },
    latestTurn: {
      turnId: TurnId.make("turn-1"),
      state: "completed",
      completedAt: minutesAgo(10),
    },
    latestUserMessageAt: minutesAgo(20),
    ...more,
  }) as OrchestrationThreadShell;

describe("a chat that one has started, at its limit", () => {
  const answered = (text: string) => {
    const asked: Array<string> = [];
    const endedAtLimit = makeEndedAtLimit({
      getThreadDetailById: (id: ThreadId) => {
        asked.push(id);
        return Effect.succeed(Option.some({ messages: [{ role: "assistant", text }] } as never));
      },
    });
    return { asked, endedAtLimit };
  };

  it("says so as its last answer: it stands, and is read once for each step", async () => {
    const { asked, endedAtLimit } = answered(CLAUDE_AT_LIMIT);
    expect(await read({ shell: shell(), endedAtLimit })).toEqual(stands("limit"));
    expect(await read({ shell: shell(), endedAtLimit })).toEqual(stands("limit"));
    expect(asked).toHaveLength(1);
    const next = { ...shell().latestTurn!, turnId: TurnId.make("turn-2") };
    await read({ shell: shell({ latestTurn: next }), endedAtLimit });
    expect(asked).toHaveLength(2);
  });

  it("an answer that is the work itself: it is done", async () => {
    const { endedAtLimit } = answered("The photos are ready.");
    expect(await read({ shell: shell(), endedAtLimit })).toEqual(over);
  });

  it("the person has it: nothing of it is looked at", async () => {
    const { asked, endedAtLimit } = answered(CLAUDE_AT_LIMIT);
    expect(await read({ shell: shell({ controller: "human" }), endedAtLimit })).toEqual(over);
    expect(asked).toEqual([]);
  });

  it("on another computer: by its last answer, or by why it failed", async () => {
    const entry = { state: "done", lastMessage: CLAUDE_AT_LIMIT };
    expect(await read({ entry })).toEqual(stands("limit"));
    const failed = {
      state: "failed",
      lastMessage: "Two are ready.",
      error: "You've hit your usage limit.",
    };
    expect(await read({ entry: failed })).toEqual(stands("limit"));
    expect(await read({ entry: { ...failed, error: "The disk is full" } })).toEqual(
      stands("failed"),
    );
    expect(await read({ entry: { state: "done", lastMessage: "The photos are ready." } })).toEqual(
      over,
    );
    // Sent on: it works.
    expect((await read({ entry: { ...entry, state: "running" } })).stands).toEqual([]);
  });
});
