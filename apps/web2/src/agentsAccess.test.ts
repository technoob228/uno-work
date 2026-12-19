import {
  CommandId,
  type EnvironmentId,
  IsoDateTime,
  ThreadId,
  TrimmedNonEmptyString,
} from "@t3tools/contracts";
import { Schema } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";

const dispatchCommandMock = vi.fn();
const readEnvironmentApiMock = vi.fn();

vi.mock("./environmentApi", () => ({
  readEnvironmentApi: (...args: unknown[]) => readEnvironmentApiMock(...args),
}));

vi.mock("./components/ui/toast", () => ({
  stackedThreadToast: (input: unknown) => input,
  toastManager: { add: vi.fn() },
}));

import {
  BOT_HANDLER_THREAD_PREFIX,
  botHandlerThreadId,
  buildSetThreadBotHandlerCommand,
  isBotThreadHandler,
  setThreadBotHandler,
} from "./agentsAccess";

/**
 * Exact structural mirror of X5 `ThreadHandlerSetCommand`
 * (`packages/contracts/src/orchestration.ts`) so any drift (such as missing
 * mandatory `handler.threadId` or empty `attachedTaskId`) fails immediately.
 */
const X5ThreadHandlerSetCommandSchema = Schema.Struct({
  type: Schema.Literal("thread.handler.set"),
  commandId: CommandId,
  threadId: ThreadId,
  handler: Schema.NullOr(
    Schema.Struct({
      threadId: ThreadId,
      kind: Schema.Literals(["chat", "assistant", "bot"]),
      title: Schema.optional(Schema.NullOr(Schema.String)),
      note: Schema.optional(Schema.NullOr(Schema.String)),
      botId: Schema.optional(TrimmedNonEmptyString),
      mode: Schema.optional(Schema.Literals(["takeover", "drain_and_close"])),
      pausedByHuman: Schema.optional(Schema.Boolean),
      pausedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
      attachedTaskId: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
      label: Schema.optional(Schema.NullOr(Schema.String)),
    }),
  ),
  reason: Schema.optional(Schema.Literals(["taken-back", "handler-gone", "bot-released"])),
  createdAt: IsoDateTime,
});

const decodeX5Command = Schema.decodeUnknownSync(X5ThreadHandlerSetCommandSchema);

describe("agentsAccess — setThreadBotHandler (Contract B / X5)", () => {
  beforeEach(() => {
    dispatchCommandMock.mockReset();
    dispatchCommandMock.mockResolvedValue(undefined);
    readEnvironmentApiMock.mockReset();
    readEnvironmentApiMock.mockReturnValue({
      orchestration: {
        dispatchCommand: dispatchCommandMock,
      },
    });
  });

  it("sends mandatory handler.threadId='bot:<botId>' and title for takeover", async () => {
    const ok = await setThreadBotHandler({
      environmentId: "env-395" as EnvironmentId,
      threadId: "thread-1" as ThreadId,
      handler: {
        kind: "bot",
        botId: " bot-payments ",
        mode: "takeover",
        pausedByHuman: false,
        attachedTaskId: "task-10",
        label: "Billing Bot",
      },
      silent: true,
    });

    expect(ok).toBe(true);
    expect(dispatchCommandMock).toHaveBeenCalledTimes(1);
    const sent = dispatchCommandMock.mock.calls[0]![0];
    const decoded = decodeX5Command(sent);

    expect(decoded.type).toBe("thread.handler.set");
    expect(decoded.threadId).toBe("thread-1");
    expect(decoded.handler).toEqual({
      threadId: `${BOT_HANDLER_THREAD_PREFIX}bot-payments`,
      kind: "bot",
      title: "Billing Bot",
      botId: "bot-payments",
      mode: "takeover",
      pausedByHuman: false,
      attachedTaskId: "task-10",
      label: "Billing Bot",
    });
  });

  it("sends mandatory handler.threadId='bot:<botId>' for drain_and_close and falls back title to botId", async () => {
    const ok = await setThreadBotHandler({
      environmentId: "env-395" as EnvironmentId,
      threadId: "thread-2" as ThreadId,
      handler: {
        kind: "bot",
        botId: "bot-ops",
        mode: "drain_and_close",
        attachedTaskId: "   ",
      },
      silent: true,
    });

    expect(ok).toBe(true);
    const decoded = decodeX5Command(dispatchCommandMock.mock.calls[0]![0]);
    expect(decoded.handler).toEqual({
      threadId: botHandlerThreadId("bot-ops"),
      kind: "bot",
      title: "bot-ops",
      botId: "bot-ops",
      mode: "drain_and_close",
      pausedByHuman: false,
    });
  });

  it("sends mandatory handler.threadId='bot:<botId>' when resuming paused bot («Вернуть боту»)", async () => {
    const ok = await setThreadBotHandler({
      environmentId: "env-395" as EnvironmentId,
      threadId: "thread-3" as ThreadId,
      handler: {
        kind: "bot",
        botId: "bot-main",
        mode: "takeover",
        pausedByHuman: false,
        pausedAt: null,
        attachedTaskId: "task-42",
        label: "Uno",
      },
      silent: true,
    });

    expect(ok).toBe(true);
    const decoded = decodeX5Command(dispatchCommandMock.mock.calls[0]![0]);
    expect(decoded.handler).toMatchObject({
      threadId: "bot:bot-main",
      kind: "bot",
      title: "Uno",
      botId: "bot-main",
      mode: "takeover",
      pausedByHuman: false,
      pausedAt: null,
      attachedTaskId: "task-42",
      label: "Uno",
    });
  });

  it("sends handler: null with reason='taken-back' when returning chat to human («Вернуть себе»)", async () => {
    const ok = await setThreadBotHandler({
      environmentId: "env-395" as EnvironmentId,
      threadId: "thread-4" as ThreadId,
      handler: null,
      silent: true,
    });

    expect(ok).toBe(true);
    const decoded = decodeX5Command(dispatchCommandMock.mock.calls[0]![0]);
    expect(decoded.handler).toBeNull();
    expect(decoded.reason).toBe("taken-back");
  });

  it("refuses blank botId without dispatching invalid command", async () => {
    expect(() =>
      buildSetThreadBotHandlerCommand({
        threadId: "thread-5" as ThreadId,
        handler: {
          kind: "bot",
          botId: "   ",
          mode: "takeover",
        },
      }),
    ).toThrow(/botId/i);

    const ok = await setThreadBotHandler({
      environmentId: "env-395" as EnvironmentId,
      threadId: "thread-5" as ThreadId,
      handler: {
        kind: "bot",
        botId: "   ",
        mode: "takeover",
      },
      silent: true,
    });

    expect(ok).toBe(false);
    expect(dispatchCommandMock).not.toHaveBeenCalled();
    expect(isBotThreadHandler({ kind: "bot", botId: "   ", mode: "takeover" })).toBe(false);
    expect(isBotThreadHandler({ kind: "bot", botId: "bot-1", mode: "takeover" })).toBe(true);
  });
});
