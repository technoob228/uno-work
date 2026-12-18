import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { EventId, type OrchestrationThreadActivity } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { taskNotePath } from "../provider/taskNotes.ts";
import {
  buildContextCarry,
  contextCarryActivity,
  contextCarryPlan,
  prepareContextCarry,
} from "./contextCarry.ts";

const at = (minute: number) => `2026-12-17T10:${String(minute).padStart(2, "0")}:00.000Z`;
const activity = (
  kind: string,
  minute: number,
  payload: Record<string, unknown>,
): OrchestrationThreadActivity => ({
  id: EventId.make(`${kind}-${minute}`),
  tone: "info",
  kind,
  summary: kind,
  payload,
  turnId: null,
  createdAt: at(minute),
});
const usage = (minute: number, usedTokens: number) =>
  activity("context-window.updated", minute, { usedTokens, maxTokens: 1_048_576 });
const counterCompaction = (minute: number) =>
  activity("context-compaction", minute, {
    state: "compacted",
    beforeTokens: 520_877,
    afterTokens: 27_368,
  });

describe("contextCarryPlan", () => {
  const plan = (activities: OrchestrationThreadActivity[]) =>
    contextCarryPlan({ activities, freshSessionTokens: 200_000 });

  it("starts a fresh session once the chat passed the mark, and only once", () => {
    expect(plan([usage(1, 120_000), usage(2, 205_000)])).toEqual({
      kind: "fresh-session",
      contextTokens: 205_000,
    });
    expect(plan([usage(1, 199_000)])).toBe(null);
    // Carried at 3: the old counter is settled until the new session reports.
    expect(plan([usage(2, 205_000), activity("context.fresh-session", 3, {})])).toBe(null);
    expect(
      plan([usage(2, 205_000), activity("context.fresh-session", 3, {}), usage(4, 31_000)]),
    ).toBe(null);
  });

  it("hands the notes back after the agent squeezed its context mid-turn", () => {
    expect(plan([usage(1, 520_877), counterCompaction(2), usage(3, 27_368)])).toEqual({
      kind: "restore",
      contextTokens: 27_368,
      beforeTokens: 520_877,
      afterTokens: 27_368,
    });
    expect(
      plan([counterCompaction(2), usage(3, 27_368), activity("context.restored", 4, {})]),
    ).toBe(null);
  });

  it("leaves Claude's own compactions to Claude", () => {
    expect(
      plan([activity("context-compaction", 2, { state: "compacted", detail: { type: "system" } })]),
    ).toBe(null);
  });
});

const say = (id: string, role: "user" | "assistant", text: string, minute: number) => ({
  id,
  role,
  text,
  createdAt: at(minute),
});
const ranCommand = (minute: number) =>
  activity("tool.completed", minute, {
    itemType: "command_execution",
    status: "completed",
    detail: "x".repeat(50_000),
    data: { item: { command: "cat huge.log" } },
  });

describe("buildContextCarry", () => {
  const thread = {
    messages: [
      say("u1", "user", "Лендинг: тёмный фон, без стоковых фото, цены в евро.", 1),
      say("a1", "assistant", "Принято. Делаю на Astro.", 2),
      say("u2", "user", "Решили: Astro, не Next.js.", 3),
      say("a2", "assistant", "Сделал шапку и блок цен.", 5),
      say("now", "user", "Дальше форма заявки.", 6),
    ],
    activities: [ranCommand(4)],
  };

  it("carries every word of the person, the agent's replies and the notes, never tool output", () => {
    const carry = buildContextCarry({
      plan: { kind: "fresh-session", contextTokens: 205_000 },
      thread,
      currentMessageId: "now",
      notePath: "/state/task-notes/t1.md",
      notes: "## Requirements\n- dark background",
      budgetTokens: 131_072,
    });
    expect(carry.text).toContain("Лендинг: тёмный фон, без стоковых фото, цены в евро.");
    expect(carry.text).toContain("User: Решили: Astro, не Next.js.");
    expect(carry.text).toContain("Assistant: Сделал шапку и блок цен.");
    expect(carry.text).toContain("<task-notes>\n## Requirements\n- dark background\n</task-notes>");
    expect(carry.text).not.toContain("cat huge.log");
    expect(carry.text).not.toContain("Дальше форма заявки."); // the message being sent goes on its own
    expect(carry).toMatchObject({
      notesFound: true,
      personMessagesCarried: 2,
      personMessagesTotal: 2,
      repliesCarried: 2,
    });
  });

  it("after a compaction carries the person's words, not the replies, and asks for notes when none", () => {
    const carry = buildContextCarry({
      plan: { kind: "restore", contextTokens: 27_368, beforeTokens: 520_877, afterTokens: 27_368 },
      thread,
      currentMessageId: "now",
      notePath: "/state/task-notes/t1.md",
      notes: null,
      budgetTokens: 131_072,
    });
    expect(carry.text).toContain("Your context was compacted");
    expect(carry.text).toContain("start them in /state/task-notes/t1.md");
    expect(carry.text).toContain("User: Лендинг");
    expect(carry.text).not.toContain("Assistant:");
    expect(carry.notesFound).toBe(false);
  });

  it("puts the person first when the budget is short, and keeps the original ask", () => {
    const long = {
      messages: [
        say("u0", "user", "the original ask", 0),
        ...Array.from({ length: 50 }, (_, index) =>
          say(`r${index}`, "assistant", "reply ".repeat(200), 1 + index),
        ),
        say("u1", "user", "the latest requirement", 55),
      ],
      activities: [],
    };
    const carry = buildContextCarry({
      plan: { kind: "fresh-session", contextTokens: 205_000 },
      thread: long,
      currentMessageId: "none",
      notePath: "/n.md",
      notes: null,
      budgetTokens: 2_000,
    });
    expect(carry.text).toContain("the original ask");
    expect(carry.text).toContain("the latest requirement");
    expect(carry.repliesCarried).toBeLessThan(50);
    expect(carry.tokens).toBeLessThanOrEqual(2_000 + 50);
  });
});

describe("prepareContextCarry", () => {
  it("reads the chat's own notes from Work's data and leaves a hidden sensor", async () => {
    const stateDir = await mkdtemp(path.join(os.tmpdir(), "uno-carry-"));
    const notePath = taskNotePath(stateDir, "thread-a");
    await mkdir(path.dirname(notePath), { recursive: true });
    await writeFile(notePath, "## Decisions\n- Astro\n");
    await writeFile(taskNotePath(stateDir, "thread-b"), "another chat's notes");
    const prepared = await prepareContextCarry({
      thread: {
        id: "thread-a",
        messages: [say("u1", "user", "Use Astro.", 1)],
        activities: [usage(2, 70_000)],
      },
      currentMessageId: "now",
      stateDir,
      budgetTokens: 131_072,
      env: { UNO_WORK_CONTEXT_FRESH_SESSION_TOKENS: "60000" },
    });
    expect(prepared?.plan.kind).toBe("fresh-session");
    expect(prepared?.carry.text).toContain("- Astro");
    expect(prepared?.carry.text).not.toContain("another chat's notes");
    const sensor = contextCarryActivity({ id: "e1", createdAt: at(3), ...prepared! });
    expect(sensor).toMatchObject({
      kind: "context.fresh-session",
      payload: { contextTokens: 70_000, freshSessionTokens: 60_000, notesFound: true },
    });
  });
});
