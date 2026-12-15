import { describe, expect, it } from "vitest";

import type { BotProfile, BotTask } from "../../uno2/types";
import { homeTaskRows } from "./HomeBotTasksWidget";

const bot = (id: string) => ({ id, name: id }) as BotProfile;
const task = (id: string, status: BotTask["status"], updated: string) =>
  ({ id, title: id, status, updated_at: updated }) as BotTask;

describe("Home's Tasks", () => {
  it("lists what's going on: needs you first, then working, then up next; never done", () => {
    const rows = homeTaskRows([bot("a"), bot("b")], {
      a: [
        task("run-old", "running", "2026-12-15T10:00:00Z"),
        task("done", "done", "2026-12-15T12:00:00Z"),
      ],
      b: [
        task("next", "queued", "2026-12-15T12:00:00Z"),
        task("ask", "waiting_user", "2026-12-15T09:00:00Z"),
        task("run-new", "running", "2026-12-15T11:00:00Z"),
      ],
    });
    expect(rows.map((row) => row.task.id)).toEqual(["ask", "run-new", "run-old", "next"]);
    expect(rows[0]!.bot.id).toBe("b");
    expect(homeTaskRows([bot("a")], undefined)).toEqual([]);
  });
});
