import { describe, expect, it } from "vitest";

import {
  acceptLine,
  canAccept,
  fileLabel,
  findTaskGroup,
  groupTasks,
  resultLead,
  taskOutcome,
  taskPillLabel,
  taskSections,
} from "./taskApp.logic";
import type { BotProfile, BotTask } from "./types";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();
const bot = { id: "uno", name: "Uno", emoji: "🟣" } as BotProfile;

const task = (id: string, status: BotTask["status"], extra: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "uno",
  title: `Task ${id}`,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: ago(2),
  updated_at: ago(1),
  ...extra,
});
const groups = (...tasks: BotTask[]) => groupTasks([bot], { uno: tasks });

describe("taskOutcome: what came out of a task", () => {
  it.each(["Completed", "Done.", "готово", "✅", "bash -lc 'git push'"])(
    "«%s» is not a result: nothing to accept",
    (words) => {
      const [group] = groups(task("a", "done", { summary: words }));
      expect(group!.outcome).toMatchObject({ state: "no_proof", text: null });
      expect(canAccept(group!)).toBe(false);
    },
  );

  it("repeating the request back is not a result either", () => {
    const t = task("a", "done", { title: "Fix the login page", summary: "Fix the login page." });
    expect(taskOutcome(t).state).toBe("no_proof");
  });

  it("words, a page and a picture are; the bot's own trace files are not", () => {
    const outcome = taskOutcome(
      task("a", "done", {
        result: "The page is live: https://demo.uno4.me/plan.",
        artifact_urls: [
          "/v1/artifacts/uno/shots/after.png",
          "/v1/artifacts/uno/traces/a.json",
          "/v1/artifacts/uno/files/price%20list.csv",
          "javascript:alert(1)",
        ],
      }),
    );
    expect(outcome).toMatchObject({
      state: "ready",
      links: ["https://demo.uno4.me/plan"],
      images: ["/v1/artifacts/uno/shots/after.png"],
      files: ["/v1/artifacts/uno/files/price%20list.csv"],
    });
    expect(fileLabel(outcome.files[0]!)).toBe("price list.csv");
    expect(acceptLine(outcome)).toContain("the page, picture and file above");
  });

  it("a failure says why, and can't be accepted", () => {
    const [group] = groups(task("a", "failed", { error: "The site didn't answer." }));
    expect(group!.outcome).toMatchObject({ state: "failed", text: "The site didn't answer." });
    expect(canAccept(group!)).toBe(false);
  });
});

describe("resultLead", () => {
  it("shows a short result whole", () => {
    expect(resultLead("Two fixes are in.")).toEqual({ lead: "Two fixes are in.", more: false });
  });

  it("cuts a long one at a paragraph, else at a sentence", () => {
    expect(resultLead(`Fixed.\n\n${"detail ".repeat(80)}`)).toEqual({ lead: "Fixed.", more: true });
    const { lead, more } = resultLead(`First thing works. ${"and more ".repeat(60)}`);
    expect(lead).toBe("First thing works.");
    expect(more).toBe(true);
  });
});

describe("groupTasks", () => {
  it("folds failed attempts at one wish into its newest try", () => {
    const list = groups(
      task("new", "running", { wish: "Fix the login", created_at: ago(1), retry_of: "old" }),
      task("old", "failed", { title: "fix the login!", created_at: ago(3) }),
      task("older", "failed", { wish: "Fix the login", created_at: ago(5) }),
    );
    expect(list).toHaveLength(1);
    expect(list[0]!.task.id).toBe("new");
    expect(list[0]!.attempts.map((t) => t.id)).toEqual(["old", "older"]);
    expect(findTaskGroup(list, "uno", "older")).toBe(list[0]);
  });

  it("a run that still asks or works is not folded into a newer one", () => {
    const daily = { schedule_id: "s", wish: "Morning report" };
    const list = groups(
      task("today", "done", { ...daily, result: "All good", created_at: ago(1) }),
      task("asks", "waiting_user", { ...daily, waiting_question: "Send it?", created_at: ago(25) }),
      task("runs", "running", { ...daily, created_at: ago(26) }),
      task("old", "done", { ...daily, created_at: ago(49) }),
    );
    expect(list.map((group) => group.task.id)).toEqual(["today", "asks", "runs"]);
    expect(list[0]!.attempts.map((t) => t.id)).toEqual(["old"]);
    const { now } = taskSections(list, { now: NOW });
    expect(now.map((group) => group.task.id)).toContain("asks");
    expect(taskPillLabel(now)).toBe("1 working · 2 for you");
  });

  it("a link to a helper's task opens it, though the list doesn't show it", () => {
    const tasks = [task("p", "running"), task("child", "done", { parent_task_id: "p" })];
    const list = groups(...tasks);
    const all = { bots: [bot], tasksByBot: { uno: tasks } };
    expect(list.map((group) => group.task.id)).toEqual(["p"]);
    expect(findTaskGroup(list, "uno", "child", all)?.task.id).toBe("child");
    expect(findTaskGroup(list, "uno", "p", all)).toBe(list[0]);
    expect(findTaskGroup(list, "uno", "gone", all)).toBeNull();
  });

  it("shows a parallel job as one row and hides helpers' tasks", () => {
    const part = { burst_id: "b", burst_title: "Six checks" };
    const list = groups(
      task("p1", "done", { ...part, result: "All good here" }),
      task("p2", "failed", part),
      task("child", "done", { parent_task_id: "p1" }),
    );
    expect(list).toHaveLength(1);
    expect(list[0]!.title).toBe("Six checks");
    expect(list[0]!.outcome.text).toBe("1 of 2 parts done, 1 didn't finish");
  });
});

describe("taskSections: what matters now, and nothing lost", () => {
  const sort = (tasks: BotTask[], parked: string[] = []) => {
    const sections = taskSections(groups(...tasks), { now: NOW, parked: new Set(parked) });
    const ids = (list: typeof sections.now) => list.map((group) => group.task.id);
    return { now: ids(sections.now), later: ids(sections.later), done: ids(sections.done) };
  };

  it("puts questions first, then results, failures and running work", () => {
    expect(
      sort([
        task("run", "running"),
        task("fail", "failed"),
        task("res", "done", { result: "Report is ready" }),
        task("ask", "waiting_user", { waiting_question: "Which one?" }),
        task("empty", "done"),
      ]).now,
    ).toEqual(["ask", "res", "fail", "run", "empty"]);
  });

  it("an unseen result or failure that got old waits in Later instead of vanishing", () => {
    const old = { updated_at: ago(24 * 20) };
    expect(
      sort([
        task("res", "done", { result: "Report is ready", ...old }),
        task("fail", "failed", old),
        task("ask", "waiting_user", old),
      ]),
    ).toEqual({ now: ["ask"], later: ["res", "fail"], done: [] });
  });

  it("parked goes to Later, accepted to Done", () => {
    expect(
      sort(
        [
          task("parked", "failed"),
          task("accepted", "done", { result: "Report is ready", closed_at: ago(0) }),
        ],
        ["parked"],
      ),
    ).toEqual({ now: [], later: ["parked"], done: ["accepted"] });
  });
});

describe("taskPillLabel", () => {
  const label = (...tasks: BotTask[]) =>
    taskPillLabel(taskSections(groups(...tasks), { now: NOW }).now);
  it("counts work and what waits for the person; silent otherwise", () => {
    expect(label()).toBeNull();
    expect(label(task("empty", "done"))).toBeNull();
    expect(label(task("a", "running"), task("b", "failed"))).toBe("1 working · 1 for you");
  });
});
