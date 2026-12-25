import { describe, expect, it } from "vitest";

import type { BotMessage, BotStreamResponse, BotTask } from "./types";
import { asTalkHasThem, streamRefetchMs } from "./useUno2Data";

const task = (id: string) => ({ id, status: "running" }) as BotTask;
const stream = (created_at: string, active: BotTask[] = []) =>
  ({
    messages: [{ created_at } as BotMessage],
    active_tasks: active,
  }) as unknown as BotStreamResponse;

describe("how often the talk is asked for", () => {
  const now = Date.parse("2026-12-23T02:00:00Z");
  it("stays live for a while after the last line: the bot may add a word of its own", () => {
    expect(streamRefetchMs(stream("2026-12-23T01:59:00Z"), false, now)).toBe(5_000);
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z"), false, now)).toBe(30_000);
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z", [task("a")]), false, now)).toBe(5_000);
    expect(streamRefetchMs({ messages: [], active_tasks: [] } as never, false, now)).toBe(30_000);
    expect(streamRefetchMs(undefined, false, now)).toBe(30_000);
  });

  it("is quick right after a line while work goes on: what the chat asks for comes next", () => {
    const busy = [task("a")];
    expect(streamRefetchMs(stream("2026-12-23T01:59:50Z", busy), false, now)).toBe(2_000);
    expect(streamRefetchMs(stream("2026-12-23T01:59:30Z", busy), false, now)).toBe(5_000);
    expect(streamRefetchMs(stream("2026-12-23T01:59:50Z"), false, now)).toBe(5_000);
    // The clocks of the window and the service may be far apart.
    expect(streamRefetchMs(stream("2026-12-23T03:00:00Z", busy), false, now)).toBe(5_000);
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
