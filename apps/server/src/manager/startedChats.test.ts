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
  readonly watch?: Partial<PushWatch>;
  readonly lastTurnAt?: string;
  readonly nowMs?: number;
  readonly endedAtLimit?: Parameters<typeof readStartedChats>[0]["endedAtLimit"];
}) =>
  Effect.runPromise(
    readStartedChats({
      state: {
        ...EMPTY_PUSH_STATE,
        watches: [
          {
            ...watch,
            ...(input.entry ? { remote: { boxId: 7, computerName: "Studio" } } : {}),
            ...input.watch,
          },
        ],
      },
      threadId: ThreadId.make("root"),
      lastTurnAt: input.lastTurnAt ?? minutesAgo(30),
      nowMs: input.nowMs ?? NOW_MS,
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
    const { asked, endedAtLimit } = answered("The photos are ready.");
    expect(await read({ shell: shell(), endedAtLimit })).toEqual(over);
    // Asked a moment later nothing new is read; then once more, for good.
    for (const after of [1_000, 2_000, 60_000]) {
      await read({ shell: shell(), endedAtLimit, nowMs: NOW_MS + after });
    }
    expect(asked).toHaveLength(2);
  });

  it("asked a moment before its last words: the limit is heard all the same", async () => {
    const texts = ["Two are ready.", CLAUDE_AT_LIMIT];
    const endedAtLimit = makeEndedAtLimit({
      getThreadDetailById: () =>
        Effect.sync(() =>
          Option.some({ messages: [{ role: "assistant", text: texts.shift() }] } as never),
        ),
    });
    expect(await read({ shell: shell(), endedAtLimit })).toEqual(over);
    for (const after of [2_000, 60_000]) {
      expect(await read({ shell: shell(), endedAtLimit, nowMs: NOW_MS + after })).toEqual(
        stands("limit"),
      );
    }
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

describe("a chat that one has started, fallen", () => {
  const fell = (minutes: number) =>
    shell({
      session: { status: "error", lastError: "The disk is full", updatedAt: minutesAgo(minutes) },
      latestTurn: {
        turnId: TurnId.make("turn-1"),
        state: "error",
        completedAt: minutesAgo(minutes),
      },
    } as never);
  const told = { failureToldAt: minutesAgo(15) };

  it("the first has worked on since it was told: it did without", async () => {
    const lastTurnAt = minutesAgo(14);
    expect(await read({ shell: fell(20), watch: told, lastTurnAt })).toEqual(over);
    const entry = { state: "failed", error: "The disk is full" };
    const watch = { ...told, restAt: minutesAgo(10) };
    expect(await read({ entry, watch, lastTurnAt })).toEqual(over);
  });

  it("the first doesn't know, or it fell again since: it stands", async () => {
    const lastTurnAt = minutesAgo(14);
    expect(await read({ shell: fell(20), lastTurnAt })).toEqual(stands("failed"));
    expect(await read({ shell: fell(20), watch: told })).toEqual(stands("failed"));
    expect(await read({ shell: fell(5), watch: told, lastTurnAt })).toEqual(stands("failed"));
    // It has run there since.
    const entry = { state: "failed", error: "The disk is full" };
    expect(await read({ entry, watch: told, lastTurnAt })).toEqual(stands("failed"));
  });

  it("at its limit it stands whatever the first knows: it can be sent on", async () => {
    const atLimit = { ...fell(20), session: { ...fell(20).session!, lastError: CLAUDE_AT_LIMIT } };
    expect(await read({ shell: atLimit, watch: told, lastTurnAt: minutesAgo(14) })).toEqual(
      stands("limit"),
    );
  });
});

describe("a chat that one has started on another computer", () => {
  it("the person there has it: its name goes nowhere", async () => {
    for (const state of ["waiting-for-you", "failed"]) {
      expect((await read({ entry: { state } })).stands).toHaveLength(1);
      expect(await read({ entry: { state, taken: true } })).toEqual(over);
    }
  });
});
