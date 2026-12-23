import { describe, expect, it } from "vitest";

import { findTaskGroup, groupKey, groupTasks } from "../../uno2/taskApp.logic";
import type { BotMessage, BotProfile, BotTask } from "../../uno2/types";
import { isAnswerInWords, isTaskReport, messageTasks } from "./TaskReport";

const bot = { id: "uno", name: "Uno" } as BotProfile;
const task = (id: string, status: BotTask["status"], extra: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "uno",
  title: `Task ${id}`,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: status === "done" ? "Five prices are in the table" : "",
  created_at: "2026-12-22T09:00:00Z",
  updated_at: "2026-12-22T09:00:00Z",
  ...extra,
});
const message = (id: string, sender: BotMessage["sender"], ...task_ids: string[]): BotMessage =>
  ({
    id,
    seq: 1,
    sender,
    text: "words",
    created_at: "2026-12-22T09:00:00Z",
    task_ids,
  }) as BotMessage;

function chat(messages: readonly BotMessage[], tasks: readonly BotTask[]) {
  const groups = groupTasks([bot], { uno: tasks });
  const groupOf = (id: string) => findTaskGroup(groups, "uno", id);
  const lastMessageOf = new Map(
    messages.flatMap((msg) =>
      (msg.task_ids ?? []).flatMap((id) => {
        const group = groupOf(id);
        return group ? [[groupKey(group), msg.id] as const] : [];
      }),
    ),
  );
  return messages.map((msg) => ({
    report: isTaskReport(msg, groupOf),
    shows: messageTasks(msg, { groupOf, lastMessageOf }).map((group) => group.task.id),
  }));
}

describe("a task in the conversation", () => {
  it("the engine's report of its end is a card, the bot's own words stay words", () => {
    const said = [message("m1", "bot", "a"), message("m2", "system", "a")];
    expect(chat(said, [task("a", "done")])).toEqual([
      { report: false, shows: [] },
      { report: true, shows: ["a"] },
    ]);
  });

  it("a failure it got over is shown once, by the try that came after it", () => {
    const said = [
      message("m1", "bot", "a"),
      message("m2", "system", "a"),
      message("m3", "system", "b"),
    ];
    const tasks = [
      task("a", "failed"),
      task("b", "done", { retry_of: "a", created_at: "2026-12-22T09:10:00Z" }),
    ];
    expect(chat(said, tasks)).toEqual([
      { report: false, shows: [] },
      { report: true, shows: [] },
      { report: true, shows: ["b"] },
    ]);
  });

  it("a lone answer in words is read whole in the chat, also while it is being redone", () => {
    const groupOf = (tasks: BotTask[]) => (id: string) =>
      findTaskGroup(groupTasks([bot], { uno: tasks }), "uno", id);
    const said = message("m", "system", "a");
    const words = task("a", "done");
    expect(isAnswerInWords(said, groupOf([words]))).toBe(true);
    const again = task("b", "running", { retry_of: "a", created_at: "2026-12-22T09:10:00Z" });
    expect(isAnswerInWords(said, groupOf([words, again]))).toBe(true);
    // The bot tells it in its own words, there is a page to open, or it fell: a card.
    expect(isAnswerInWords({ ...said, text: "" }, groupOf([words]))).toBe(false);
    const page = task("a", "done", { summary: "Live: https://demo.uno4.me/plan" });
    expect(isAnswerInWords(said, groupOf([page]))).toBe(false);
    expect(isAnswerInWords(said, groupOf([task("a", "failed")]))).toBe(false);
  });

  it("a scheduled run, a task still at work and one nobody knows keep their words", () => {
    const said = [
      message("m1", "system", "daily"),
      message("m2", "system", "runs"),
      message("m3", "system", "gone"),
    ];
    const tasks = [task("daily", "done", { schedule_id: "s" }), task("runs", "running")];
    expect(chat(said, tasks).map(({ report }) => report)).toEqual([false, false, false]);
  });
});
