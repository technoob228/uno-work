import { describe, expect, it } from "vitest";

import type { BotBurst, BotLiveReply, BotMessage, BotStreamResponse, BotTask } from "./types";
import {
  ACTIVE_TASK_POLL_MS,
  asTalkHasThem,
  didWorkingTaskFinish,
  FAST_STREAM_POLL_MS,
  LIVE_REPLY_POLL_MS,
  streamRefetchMs,
  TASK_JUST_FINISHED_WINDOW_MS,
} from "./useUno2Data";

const task = (id: string, status: BotTask["status"] = "running") =>
  ({ id, status }) as BotTask;
const burst = (id: string, status: BotBurst["status"] = "running") =>
  ({ id, status }) as BotBurst;
const stream = (
  created_at: string,
  active: BotTask[] = [],
  extra?: Partial<Pick<BotStreamResponse, "live_reply" | "live_interim" | "bursts">>,
) =>
  ({
    messages: [{ created_at } as BotMessage],
    active_tasks: active,
    ...extra,
  }) as unknown as BotStreamResponse;

describe("how often the talk is asked for", () => {
  const now = Date.parse("2026-12-23T02:00:00Z");

  it("stays live after the last line and backs off to 30s when idle", () => {
    expect(streamRefetchMs(stream("2026-12-23T01:59:00Z"), false, now)).toBe(5_000);
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z"), false, now)).toBe(30_000);
    expect(streamRefetchMs({ messages: [], active_tasks: [] } as never, false, now)).toBe(30_000);
    expect(streamRefetchMs(undefined, false, now)).toBe(30_000);
  });

  it("polls adaptively: 500ms on live_reply, 1000ms–1500ms while working/just finished, paused when hidden", () => {
    const busy = [task("a", "running")];
    const waiting = [task("w", "waiting_user")];
    const freshLive: BotLiveReply = {
      text: "Проверил логи — всё чисто.",
      updated_at: "2026-12-23T01:59:59Z",
      run_id: "live_1",
      task_id: "a",
    };
    const staleLive: BotLiveReply = {
      text: "Устаревший поток",
      updated_at: "2026-12-23T01:58:00Z", // 120s old (> 90s TTL)
      run_id: "live_old",
    };

    // Active fresh live_reply polls at 500ms even if last message is old.
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z", [], { live_reply: freshLive }), false, now)).toBe(
      LIVE_REPLY_POLL_MS,
    );
    // Stale live_reply (>90s) is ignored and backs off to idle 30s.
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z", [], { live_reply: staleLive }), false, now)).toBe(
      30_000,
    );

    // Active running task polls every 1500ms, and 1000ms right after a line.
    expect(streamRefetchMs(stream("2026-12-23T01:59:50Z", busy), false, now)).toBe(FAST_STREAM_POLL_MS);
    expect(streamRefetchMs(stream("2026-12-23T01:59:30Z", busy), false, now)).toBe(ACTIVE_TASK_POLL_MS);
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z", busy), false, now)).toBe(ACTIVE_TASK_POLL_MS);
    // Clock skew still keeps active task at 1500ms.
    expect(streamRefetchMs(stream("2026-12-23T03:00:00Z", busy), false, now)).toBe(ACTIVE_TASK_POLL_MS);

    // Waiting-for-user tasks don't burn fast polling after the 20s follow-up window.
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z", waiting), false, now)).toBe(5_000);
    expect(streamRefetchMs(stream("2026-12-23T01:59:50Z", waiting), false, now)).toBe(2_000);

    // Right after a background task finishes (even when last message is >2min old), poll every 1000ms
    // during the wake window so live_reply is caught on its first words, then back off to 30s.
    const idleStream = stream("2026-12-23T01:50:00Z");
    expect(
      streamRefetchMs(idleStream, false, now, { taskFinishedAtMs: now - 3_000, visible: true }),
    ).toBe(FAST_STREAM_POLL_MS);
    expect(
      streamRefetchMs(idleStream, false, now, {
        taskFinishedAtMs: now - TASK_JUST_FINISHED_WINDOW_MS - 1,
        visible: true,
      }),
    ).toBe(30_000);

    // When tab/view is hidden, polling pauses completely (false) — zero background CPU burn.
    expect(
      streamRefetchMs(stream("2026-12-23T01:59:59Z", busy, { live_reply: freshLive }), true, now, {
        taskFinishedAtMs: now - 1_000,
        visible: false,
      }),
    ).toBe(false);
  });

  it("detects when a working task or burst finishes between stream snapshots", () => {
    const running = stream("2026-12-23T01:50:00Z", [task("t1", "running")]);
    const done = stream("2026-12-23T01:50:00Z", []);
    const waiting = stream("2026-12-23T01:50:00Z", [task("t1", "waiting_user")]);
    expect(didWorkingTaskFinish(running, done)).toBe(true);
    expect(didWorkingTaskFinish(running, waiting)).toBe(true);
    expect(didWorkingTaskFinish(running, running)).toBe(false);
    expect(didWorkingTaskFinish(done, done)).toBe(false);
    expect(didWorkingTaskFinish(undefined, done)).toBe(false);

    const runningBurst = stream("2026-12-23T01:50:00Z", [], { bursts: [burst("b1", "running")] });
    const doneBurst = stream("2026-12-23T01:50:00Z", [], { bursts: [] });
    expect(didWorkingTaskFinish(runningBurst, doneBurst)).toBe(true);
  });
});

describe("a line of the talk that comes before the list of the tasks it speaks of", () => {
  const waits = { id: "a", status: "waiting_user", waiting_question: "Run it?" } as BotTask;

  it("finds its task waiting already, so its card is open from the first moment", () => {
    const [asked] = asTalkHasThem([task("a")], [waits]);
    expect(asked).toEqual(waits);
  });

  it("leaves the others as they were, and adds none", () => {
    const list = [task("b"), task("a")];
    expect(asTalkHasThem(list, [waits, task("c")])).toEqual([list[0], waits]);
  });
});
