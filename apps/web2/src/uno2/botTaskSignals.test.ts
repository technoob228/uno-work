import { describe, expect, it } from "vitest";

import { taskNeed, taskWait } from "./botTaskSignals";
import type { BotTask } from "./types";

const task = (more: object) => ({ id: "t", status: "running", ...more }) as unknown as BotTask;

describe("what a task needs or waits for", () => {
  it("is read in one line, whatever the service puts there", () => {
    const needs_you = { id: "a", kind: "something new", text: " Allow\ncommands " };
    expect(taskNeed(task({ needs_you }))).toEqual({ id: "a", text: "Allow commands" });
    expect(taskNeed(task({}))).toBeNull();
    expect(taskNeed(task({ needs_you: { ...needs_you, text: 5 } }))).toBeNull();
    expect(
      taskNeed(task({ needs_you: { ...needs_you, text: "a".repeat(400) } }))?.text,
    ).toHaveLength(160);
  });

  it("a need is never a wait", () => {
    const waiting = { reason: "limit", text: "Until 18:00" };
    expect(taskWait(task({ waiting }))).toEqual({ reason: "limit", text: "Until 18:00" });
    expect(taskWait(task({ waiting, needs_you: { id: "a", text: "Allow" } }))).toBeNull();
    expect(taskWait(task({ waiting: "limit" }))).toBeNull();
  });
});
