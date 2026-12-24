import { describe, expect, it } from "vitest";

import { messageDigest, taskNeed, taskWait, wordsBesideDigest } from "./botTaskSignals";
import type { BotMessage, BotTask } from "./types";

const task = (more: object) => ({ id: "t", status: "running", ...more }) as unknown as BotTask;
const message = (digest: unknown) => ({ id: "m", digest }) as unknown as BotMessage;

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

describe("the summary in one message", () => {
  const items = [
    { task_id: "a", title: "Price page", state: "done", line: "12 loaves" },
    { task_id: "b", title: "Letter", state: "failed" },
    { task_id: "c", title: "Opening day", state: "needs_you", line: "Friday or now?" },
  ];

  it("reads rows and leaves out what it can't", () => {
    const rows = messageDigest(
      message({
        updated_at: "x",
        items: [
          ...items,
          null,
          { title: "no id" },
          { task_id: "d", title: "New", state: "dreaming" },
        ],
      }),
    );
    expect(rows.map(({ taskId, state, line }) => [taskId, state, line])).toEqual([
      ["a", "done", "12 loaves"],
      ["b", "failed", ""],
      ["c", "needs_you", "Friday or now?"],
      ["d", null, ""],
    ]);
    for (const odd of [undefined, null, "text", { items: "x" }, []]) {
      expect(messageDigest(message(odd))).toEqual([]);
    }
  });

  it("does not say twice what the rows say, and loses nothing else", () => {
    const rows = messageDigest(message({ items }));
    const text = [
      "Two things are ready.",
      "",
      "- **Done:** Price page. 12 loaves",
      "- **Didn't work out:** «Letter»",
      "- Opening day: Friday or now?",
      "- One more thing about the oven",
      "",
      "Shall I go on with the Letter tomorrow?",
    ].join("\n");
    expect(wordsBesideDigest(text, rows)).toBe(
      [
        "Two things are ready.",
        "",
        "- One more thing about the oven",
        "",
        "Shall I go on with the Letter tomorrow?",
      ].join("\n"),
    );
    expect(wordsBesideDigest(text, [])).toBe(text);
  });
});
