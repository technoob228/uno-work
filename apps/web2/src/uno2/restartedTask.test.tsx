import { describe, expect, it, vi } from "vitest";

import type { BotMessage, BotStreamResponse, BotTask } from "./types";
import { streamRefetchMs } from "./useUno2Data";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));
vi.mock("../components/sidebar/SidebarShowButton", () => ({ SidebarShowButton: () => null }));

const { latestAttempt } = await import("../components/uno2/FluidBotView");

const task = (id: string, retry_of?: string) =>
  ({ id, status: "running", ...(retry_of ? { retry_of } : {}) }) as BotTask;
const stream = (created_at: string, active: BotTask[] = []) =>
  ({
    messages: [{ created_at } as BotMessage],
    active_tasks: active,
  }) as unknown as BotStreamResponse;

describe("a task the bot started again", () => {
  it("is shown as the attempt that goes on now", () => {
    const tasks = new Map(
      [task("third", "second"), task("other"), task("second", "first"), task("first")].map(
        (item) => [item.id, item] as const,
      ),
    );
    expect(latestAttempt("first", tasks)).toBe("third");
    expect(latestAttempt("other", tasks)).toBe("other");
  });
});

describe("how often the talk is asked for", () => {
  const now = Date.parse("2026-12-23T02:00:00Z");
  it("stays live for a while after the last line: the bot may add a word of its own", () => {
    expect(streamRefetchMs(stream("2026-12-23T01:59:00Z"), false, now)).toBe(5_000);
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z"), false, now)).toBe(30_000);
    expect(streamRefetchMs(stream("2026-12-23T01:50:00Z", [task("a")]), false, now)).toBe(5_000);
    expect(streamRefetchMs({ messages: [], active_tasks: [] } as never, false, now)).toBe(30_000);
    expect(streamRefetchMs(undefined, false, now)).toBe(30_000);
  });
});
