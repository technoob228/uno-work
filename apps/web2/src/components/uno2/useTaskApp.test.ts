import { describe, expect, it } from "vitest";

import { groupTasks, taskSections } from "../../uno2/taskApp.logic";
import type { BotProfile, BotTask } from "../../uno2/types";
import { type TaskAppData, tasksOfBot } from "./useTaskApp";

const NOW = Date.parse("2026-12-22T17:00:00.000Z");
const bot = (id: string) => ({ id, name: id }) as unknown as BotProfile;
const failed = (botId: string, id: string) =>
  ({
    id,
    bot_id: botId,
    title: `Task ${id}`,
    status: "failed",
    created_at: "2026-12-22T16:00:00.000Z",
    updated_at: "2026-12-22T16:10:00.000Z",
  }) as unknown as BotTask;

function dataOf(tasksByBot: Record<string, BotTask[]>): TaskAppData {
  const bots = [bot("uno"), bot("ninja")];
  const groups = groupTasks(bots, tasksByBot);
  return {
    bots,
    groups,
    tasksByBot,
    sections: taskSections(groups, { now: NOW, parked: new Set() }),
    parked: new Set(),
    later: bots.map((owner) => ({
      bot: owner,
      item: { id: `l-${owner.id}`, text: "later", done: false, at: "", notes: [] },
    })),
    loading: false,
    failed: false,
    signInNeeded: false,
    laterFailed: false,
  };
}

describe("tasksOfBot", () => {
  const data = dataOf({ uno: [failed("uno", "a"), failed("uno", "b")], ninja: [] });

  it("a new bot has nothing to review while another bot has", () => {
    expect(data.sections.now).toHaveLength(2);
    const own = tasksOfBot(data, "ninja");
    expect(own.sections.now).toHaveLength(0);
    expect(own.groups).toHaveLength(0);
    expect(own.later.map(({ item }) => item.id)).toEqual(["l-ninja"]);
  });

  it("the bot the tasks belong to keeps them all", () => {
    expect(tasksOfBot(data, "uno").sections.now).toHaveLength(2);
  });

  it("outside a bot's window nothing is left out", () => {
    expect(tasksOfBot(data, null)).toBe(data);
  });
});
