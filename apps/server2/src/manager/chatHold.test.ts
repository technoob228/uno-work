import type { OrchestrationEvent, OrchestrationThreadShell } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  SESSION_REAPER_ORIGIN_COMPONENT,
  systemCommandOrigin,
} from "../orchestration/commandOrigin.ts";
import {
  batchTurnId,
  dueBatches,
  EMPTY_PUSH_STATE,
  markBatchSent,
  markSending,
  type PushNotice,
  type PushState,
} from "./assistantPush.ts";
import {
  CHAT_SELF_TURNS_MAX,
  countSelfTurn,
  holdReason,
  noteHoldEvent,
  noteStarterAsk,
} from "./chatHold.ts";

const T0 = Date.parse("2026-12-21T10:00:00.000Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

const shell = (extra: Partial<OrchestrationThreadShell> = {}) =>
  ({ id: "parent", latestPersonMessageAt: at(0), ...extra }) as OrchestrationThreadShell;
const turn = (state: string, minutes: number) =>
  ({ turnId: `turn-${minutes}`, state, requestedAt: at(minutes) }) as never;
const reason = (input: {
  shell?: OrchestrationThreadShell;
  turns?: ReadonlyArray<never>;
  state?: PushState;
  planLimited?: boolean;
  now?: number;
}) =>
  holdReason({
    shell: input.shell ?? shell(),
    turns: input.turns ?? [turn("completed", 0)],
    hold: input.state?.hold,
    planLimited: input.planLimited ?? false,
    nowMs: T0 + (input.now ?? 60) * 60_000,
  });
const event = (type: string, payload: Record<string, unknown>, origin?: unknown) =>
  ({
    type,
    payload: { threadId: "parent", ...payload },
    metadata: origin === undefined ? {} : { origin },
  }) as unknown as OrchestrationEvent;
const merged = systemCommandOrigin("thread-pull-requests", "pull request merged");

describe("what holds an outcome back", () => {
  it("nothing, for a chat that ended its turn to wait", () => {
    expect(reason({})).toBeNull();
    expect(reason({ shell: shell({ settledOverride: "active" }) })).toBeNull();
  });

  it("Stop: until the person writes; another agent's turn there doesn't lift it", () => {
    expect(reason({ turns: [turn("completed", 0), turn("interrupted", 3)] })).toBe("stopped");
    const stopped = noteHoldEvent(
      EMPTY_PUSH_STATE,
      event("thread.turn-interrupt-requested", { createdAt: at(3) }),
    );
    const agentsTurn = [turn("interrupted", 1), turn("completed", 5)];
    expect(reason({ state: stopped, turns: agentsTurn })).toBe("stopped");
    expect(
      reason({
        state: stopped,
        shell: shell({ latestPersonMessageAt: at(6) }),
        turns: [...agentsTurn, turn("completed", 6)],
      }),
    ).toBeNull();
    // Uno Work's own interrupts are not the person's Stop.
    const own = event("thread.turn-interrupt-requested", { createdAt: at(3) }, merged);
    expect(noteHoldEvent(EMPTY_PUSH_STATE, own)).toBe(EMPTY_PUSH_STATE);
  });

  it("marked done or put off by the person; done after a merge holds nothing", () => {
    const settled = shell({ settledOverride: "settled", settledAt: at(4) });
    expect(reason({ shell: settled })).toBe("settled");
    expect(reason({ shell: shell({ snoozedUntil: at(600) }) })).toBe("snoozed");
    const byMerge = noteHoldEvent(
      EMPTY_PUSH_STATE,
      event("thread.settled", { settledAt: at(4) }, merged),
    );
    expect(reason({ shell: settled, state: byMerge })).toBeNull();
    // The person presses Done on it too: now it is theirs (same `settledAt`).
    const thenTheirs = noteHoldEvent(byMerge, event("thread.settled", { settledAt: at(4) }));
    expect(reason({ shell: settled, state: thenTheirs })).toBe("settled");
  });

  it("put off: until that time, not longer (no event says that it passed)", () => {
    const until = shell({ snoozedUntil: at(30) });
    expect(reason({ shell: until, now: 29 })).toBe("snoozed");
    expect(reason({ shell: until, now: 31 })).toBeNull();
  });

  it("a hung turn that Uno Work stopped by itself is not a Stop; the person's own still is", () => {
    const reaped = noteHoldEvent(
      EMPTY_PUSH_STATE,
      event(
        "thread.turn-interrupt-requested",
        { createdAt: at(3), turnId: "turn-3" },
        systemCommandOrigin(SESSION_REAPER_ORIGIN_COMPONENT, "turn timed out"),
      ),
    );
    expect(reason({ state: reaped, turns: [turn("interrupted", 3)] })).toBeNull();
    // They stop a later turn, or pressed Stop on the hung one before.
    expect(reason({ state: reaped, turns: [turn("interrupted", 9)] })).toBe("stopped");
    const theirs = noteHoldEvent(
      reaped,
      event("thread.turn-interrupt-requested", { createdAt: at(2), turnId: "turn-3" }),
    );
    expect(reason({ state: theirs, turns: [turn("interrupted", 3)] })).toBe("stopped");
  });

  it("the chat that started this one leads it: its message lifts Stop and counts anew", () => {
    let state = noteHoldEvent(
      EMPTY_PUSH_STATE,
      event("thread.turn-interrupt-requested", { createdAt: at(3) }),
    );
    expect(reason({ state })).toBe("stopped");
    state = noteStarterAsk(state, "parent", at(5));
    expect(reason({ state })).toBeNull();
    for (let count = 0; count < CHAT_SELF_TURNS_MAX; count += 1) {
      state = countSelfTurn(state, shell());
    }
    expect(reason({ state })).toBe("self-turns");
    expect(reason({ state: noteStarterAsk(state, "another", at(50)) })).toBe("self-turns");
    state = noteStarterAsk(state, "parent", at(50));
    expect(reason({ state })).toBeNull();
    expect(countSelfTurn(state, shell()).hold?.selfTurns["parent"]?.count).toBe(1);
  });

  it("its plan's limit", () => {
    expect(reason({ planLimited: true })).toBe("plan-limit");
  });

  it("30 turns on others' outcomes since the person's message; their message counts anew", () => {
    let state = EMPTY_PUSH_STATE;
    for (let count = 0; count < CHAT_SELF_TURNS_MAX; count += 1) {
      expect(reason({ state })).toBeNull();
      state = countSelfTurn(state, shell());
    }
    expect(CHAT_SELF_TURNS_MAX).toBe(30);
    expect(reason({ state })).toBe("self-turns");
    const wrote = shell({ latestPersonMessageAt: at(90) });
    expect(reason({ state, shell: wrote })).toBeNull();
    expect(countSelfTurn(state, wrote).hold?.selfTurns["parent"]?.count).toBe(1);
  });
});

describe("a turn that started right before a crash", () => {
  const notice = (key: string, minutes: number): PushNotice => ({
    key,
    threadId: key,
    title: key,
    project: null,
    outcome: "completed",
    assistantProjectId: "",
    conversationThreadId: "parent",
    via: null,
    elapsedMs: null,
    changedFiles: null,
    excerpt: null,
    request: null,
    error: null,
    chat: true,
    at: at(minutes),
  });
  const now = T0 + 10 * 60_000;

  it("is asked for again under the same id, without what came since", () => {
    const before: PushState = { ...EMPTY_PUSH_STATE, outbox: [notice("a", 1), notice("b", 2)] };
    const batch = dueBatches(before, now)[0]!;
    const crashed = markSending(before, "parent", batch);
    const restarted = { ...crashed, outbox: [...crashed.outbox, notice("c", 9)] };
    const again = dueBatches(restarted, now)[0]!;
    expect(again.notices.map((entry) => entry.key)).toEqual(["a", "b"]);
    expect(batchTurnId(again)).toBe(batchTurnId(batch));
    const sent = markBatchSent(restarted, again, now);
    expect(sent.sending).toEqual({});
    expect(batchTurnId(dueBatches(sent, now)[0]!)).not.toBe(batchTurnId(batch));
  });

  it("the same question asked again later is another turn", () => {
    const id = (minutes: number) =>
      batchTurnId(dueBatches({ ...EMPTY_PUSH_STATE, outbox: [notice("asks", minutes)] }, now)[0]!);
    expect(id(1)).not.toBe(id(2));
  });
});
