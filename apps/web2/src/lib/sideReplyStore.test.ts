import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  dispatchMidTurnSideReply,
  useSideReplyStore,
  type SideReplyResponse,
} from "./sideReplyStore";

function makeResponse(overrides: Partial<SideReplyResponse> = {}): SideReplyResponse {
  return {
    action: "answer",
    reply: "Идут тесты.",
    badge: "По ходу · работа продолжается",
    enqueueText: null,
    needsMainWork: false,
    factsSummary: {
      currentStep: "Running vitest",
      modifiedFilesCount: 2,
      hasActiveGoal: false,
    },
    model: "deepseek/deepseek-v3.2",
    fallback: false,
    ...overrides,
  };
}

describe("dispatchMidTurnSideReply", () => {
  const threadKey = "env-1:thread-1";

  beforeEach(() => {
    useSideReplyStore.getState().clearThread(threadKey);
  });

  it("handles branch 1 (answer): shows reply with badge and does not enqueue or stop", async () => {
    const onEnqueue = vi.fn();
    const onStop = vi.fn();

    await dispatchMidTurnSideReply({
      threadKey,
      text: "Как дела?",
      request: async () => makeResponse(),
      onEnqueue,
      onStop,
    });

    expect(onEnqueue).not.toHaveBeenCalled();
    expect(onStop).not.toHaveBeenCalled();
    const entries = useSideReplyStore.getState().entriesByThreadKey[threadKey] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      status: "resolved",
      action: "answer",
      reply: "Идут тесты.",
      badge: "По ходу · работа продолжается",
    });
  });

  it("handles branch 2 (enqueue): shows confirmation badge and enqueues exact text", async () => {
    const onEnqueue = vi.fn();
    const onStop = vi.fn();

    await dispatchMidTurnSideReply({
      threadKey,
      text: "Добавь ещё лог ошибок",
      request: async () =>
        makeResponse({
          action: "enqueue",
          reply: "Поставил в очередь — добавлю после текущего шага.",
          badge: "В очереди · возьму после текущего шага",
          enqueueText: "Добавь ещё лог ошибок",
        }),
      onEnqueue,
      onStop,
    });

    expect(onEnqueue).toHaveBeenCalledWith("Добавь ещё лог ошибок");
    expect(onStop).not.toHaveBeenCalled();
    const entries = useSideReplyStore.getState().entriesByThreadKey[threadKey] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.action).toBe("enqueue");
  });

  it("handles branch 3 (stop): resolves with stop badge and calls onStop", async () => {
    const onEnqueue = vi.fn();
    const onStop = vi.fn();

    await dispatchMidTurnSideReply({
      threadKey,
      text: "стоп",
      request: async () =>
        makeResponse({
          action: "stop",
          reply: "Останавливаю текущий ход.",
          badge: "Останавливаю ход",
        }),
      onEnqueue,
      onStop,
    });

    expect(onEnqueue).not.toHaveBeenCalled();
    expect(onStop).toHaveBeenCalledTimes(1);
    const entries = useSideReplyStore.getState().entriesByThreadKey[threadKey] ?? [];
    expect(entries).toHaveLength(1);
    expect(entries[0]?.action).toBe("stop");
  });

  it("falls back silently to Up next queue on network/server failure or fallback flag", async () => {
    const onEnqueue = vi.fn();
    const onStop = vi.fn();

    await dispatchMidTurnSideReply({
      threadKey,
      text: "Поправь заголовок",
      request: async () => {
        throw new Error("503");
      },
      onEnqueue,
      onStop,
    });

    expect(onEnqueue).toHaveBeenCalledWith("Поправь заголовок");
    expect(onStop).not.toHaveBeenCalled();
    expect(useSideReplyStore.getState().entriesByThreadKey[threadKey]).toBeUndefined();

    await dispatchMidTurnSideReply({
      threadKey,
      text: "Ещё одна правка",
      request: async () =>
        makeResponse({
          action: "enqueue",
          enqueueText: "Ещё одна правка",
          fallback: true,
        }),
      onEnqueue,
      onStop,
    });
    expect(onEnqueue).toHaveBeenCalledWith("Ещё одна правка");
    expect(useSideReplyStore.getState().entriesByThreadKey[threadKey]).toBeUndefined();
  });
});
