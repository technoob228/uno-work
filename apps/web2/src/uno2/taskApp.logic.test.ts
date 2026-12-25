import { describe, expect, it } from "vitest";

import {
  askingTasks,
  canAccept,
  failureReason,
  fileLabel,
  findTaskGroup,
  groupLabel,
  groupTasks,
  knownAs,
  needCount,
  resultLead,
  taskOutcome,
  taskPillLabel,
  taskSections,
  taskTitle,
  tryingAgain,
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
const PAGE = { result: "The page is live: https://demo.uno4.me/plan" };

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
  });

  it("an answer in words was read in the chat: nothing to accept", () => {
    const [group] = groups(task("a", "done", { result: "Three chats today: A, B and C." }));
    expect(group!.outcome).toMatchObject({ state: "answered" });
    expect(canAccept(group!)).toBe(false);
    expect(groupLabel(group!, false)).toBe("Done");
  });

  it("a file the words only name is a result too", () => {
    const outcome = taskOutcome(task("a", "done", { result: "Письмо готово: shop/letter.md." }));
    expect(outcome.state).toBe("ready");
    const words = "Версия 2.0 вышла вчера, см. п. 3.md5 нет.";
    expect(taskOutcome(task("a", "done", { result: words })).state).toBe("answered");
  });

  it("an address in a quick look is a source; from real work it is the page made", () => {
    const result = "Neighbours charge 20 a month: https://example.com/pricing";
    expect(taskOutcome(task("a", "done", { mode: "micro", result })).state).toBe("answered");
    expect(taskOutcome(task("a", "done", { result })).state).toBe("ready");
    const shot = { mode: "micro" as const, artifact_urls: ["/v1/artifacts/uno/shots/a.png"] };
    expect(taskOutcome(task("a", "done", { result, ...shot })).state).toBe("ready");
  });

  it("a task that only looked: the files and pages in its words are what it read", () => {
    const result =
      "Chats of today: the plan is in docs/delivery-plan.md, the page is https://example.com";
    expect(taskOutcome(task("a", "done", { only_looked: true, result })).state).toBe("answered");
    expect(taskOutcome(task("a", "done", { result })).state).toBe("ready");
  });

  it("the heading of a list of addresses goes with them, other words stay", () => {
    const links = "- Shop A: https://a.example/x\n- https://b.example/y";
    const words = (result: string) => taskOutcome(task("a", "done", { result })).text;
    expect(words(`Take A.\n\nИсточники:\n${links}\n\nNot checked: stock.`)).toBe(
      "Take A.\n\nNot checked: stock.",
    );
    expect(words(`Take A.\n\n**Sources:**\n\n${links}`)).toBe("Take A.");
    expect(words(`Take A.\n\nSources:\nthe shop's own page`)).toBe(
      "Take A.\n\nSources:\nthe shop's own page",
    );
  });

  it("a failure says why, and can't be accepted", () => {
    const [group] = groups(task("a", "failed", { error: "The site didn't answer." }));
    expect(group!.outcome).toMatchObject({ state: "failed", text: "The site didn't answer." });
    expect(canAccept(group!)).toBe(false);
  });
});

describe("a running task", () => {
  const step = (current_action: string) =>
    taskOutcome(
      task("a", "running", {
        live_snapshot: { phase: "working", step: 1, current_action, updated_at: ago(0) },
      }),
    ).text;
  it.each([
    "Step 1/8: analyzing next action",
    "Dispatched claude (opus, high) on computer:142",
    "Read apps/web2/src/app.ts",
  ])("«%s» is for the log, not for a person", (words) => expect(step(words)).toBeNull());
  it("says what it is doing in its own words", () => {
    expect(step("Checking the page on a phone")).toBe("Checking the page on a phone");
  });
});

describe("resultLead", () => {
  it("shows a short result whole", () => {
    expect(resultLead("Two fixes are in.")).toEqual({ lead: "Two fixes are in.", rest: "" });
  });

  it("leads with the first sentence and keeps the rest", () => {
    const paragraph = resultLead(`Fixed.\n\n${"detail ".repeat(80)}`);
    expect(paragraph.lead).toBe("Fixed.");
    expect(paragraph.rest).toMatch(/^detail detail/);
    const { lead, rest } = resultLead(`First thing works. ${"And more ".repeat(60)}`);
    expect(lead).toBe("First thing works.");
    expect(rest).toMatch(/^And more/);
  });
});

describe("taskTitle: what it is about, not the raw request", () => {
  const RAW =
    "слушай а можешь посмотреть почему у нас сайт стал открываться медленно, вчера же нормально было, и сделай с этим что-нибудь";

  it("a short title of the bot wins over the raw words", () => {
    expect(taskTitle(task("a", "running", { title: "Скорость сайта", wish: RAW }))).toBe(
      "Скорость сайта",
    );
  });

  it("raw words are cut to one short thought", () => {
    const title = taskTitle(task("a", "running", { title: RAW, wish: RAW }));
    expect(title.length).toBeLessThanOrEqual(61);
    expect(RAW.toLowerCase()).toContain(title.replace(/…$/, "").toLowerCase());
  });
});

describe("failureReason: plain words, never a code", () => {
  it.each([
    "NATIVE_HARNESS_HEARTBEAT_TIMEOUT",
    "STEP_BUDGET_EXCEEDED",
    "Native harness dispatch HTTP 502",
  ])("%s is put in words", (error) => {
    const reason = failureReason(task("a", "failed", { error }));
    expect(reason).toBeTruthy();
    expect(reason).not.toMatch(/[A-Z]{3,}_|HTTP|harness/i);
  });

  it("the bot's own explanation stays as it is", () => {
    expect(failureReason(task("a", "failed", { error: "The site didn't answer." }))).toBe(
      "The site didn't answer.",
    );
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

  it("one request sent twice within the hour is one row, and the answered one leads", () => {
    const wish = "Make the site faster";
    const list = groups(
      task("second", "failed", { wish, title: "Site speed", created_at: ago(1) }),
      task("first", "done", {
        wish,
        title: "Faster site",
        result: "It loads in one second now",
        created_at: ago(1.5),
      }),
    );
    expect(list.map((group) => group.task.id)).toEqual(["first"]);
    expect(list[0]!.attempts.map((t) => t.id)).toEqual(["second"]);
  });

  it("several jobs from one message stay apart, and so do two short yeses", () => {
    const wish = "Fix the site and send the letter";
    const near = new Date(NOW - 3_600_000 + 20_000).toISOString();
    expect(
      groups(
        task("letter", "done", { wish, title: "The letter", result: "Sent", created_at: near }),
        task("site", "failed", { wish, title: "The site", created_at: ago(1) }),
      ),
    ).toHaveLength(2);
    expect(
      groups(
        task("b", "done", { wish: "Давай", title: "Logo", result: "Here", created_at: ago(1) }),
        task("a", "failed", { wish: "давай", title: "Prices", created_at: ago(1.5) }),
      ),
    ).toHaveLength(2);
  });

  it("says a task is being tried again", () => {
    const failed = task("old", "failed", { wish: "Send the letter", created_at: ago(3) });
    const [again] = groups(
      failed,
      task("new", "running", { wish: "Send the letter", retry_of: "old", created_at: ago(1) }),
    );
    expect(tryingAgain(again!)?.fell).toBe(true);
    expect(groupLabel(again!, false)).toBe("Trying again");
  });

  it("a task that goes on by itself after a fall is no failure for the person", () => {
    const second_try = { error: "claude exited with code 137", at: ago(1) };
    const own = groups(task("a", "running", { second_try, summary: "Не вышло с первого раза" }));
    expect(own[0]!.outcome).toMatchObject({ state: "working" });
    expect(groupLabel(own[0]!, false)).toBe("Trying again");
    expect(tryingAgain(own[0]!)?.reason).toBe("The program doing the work closed before the end.");

    // The bot has started it anew while the old one is still called running.
    const anew = groups(
      task("b", "running", { retry_of: "a", created_at: ago(1) }),
      task("a", "running", { second_try }),
    );
    expect(anew.map((group) => group.task.id)).toEqual(["b"]);
    expect(groupLabel(anew[0]!, false)).toBe("Trying again");
    expect(tryingAgain(anew[0]!)?.reason).toBe("The program doing the work closed before the end.");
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
    expect(taskPillLabel(now)).toBe("1 working · 1 needs you");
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

describe("what hidden work needs from the person is asked by the task they know", () => {
  const need = (id: string) =>
    ({ id, kind: "answer", text: `Question ${id}?`, since: ago(1) }) as const;
  const asks = (id: string, parent: string, needId = id) =>
    task(id, "waiting_user", { parent_task_id: parent, needs_you: need(needId) });
  const asked = (group: ReturnType<typeof groups>[number]) => askingTasks(group).map(({ id }) => id);

  it("however deep it was started; the list still has the one task", () => {
    const list = groups(
      task("shop", "running"),
      task("page", "running", { parent_task_id: "shop" }),
      asks("photo", "page"),
    );
    expect(list.map((group) => group.task.id)).toEqual(["shop"]);
    expect(asked(list[0]!)).toEqual(["photo"]);
    expect(needCount(list)).toBe(1);
    expect(taskPillLabel(list)).toBe("1 working · 1 needs you");
    const [photo] = askingTasks(list[0]!);
    expect(knownAs(list[0]!, photo!)).toEqual({ id: "shop", title: "Task shop" });
  });

  it("many helpers on one thing are one task that waits, and so is the task itself", () => {
    const [group] = groups(task("shop", "running"), asks("a", "shop", "x"), asks("b", "shop", "x"));
    expect(asked(group!)).toEqual(["a"]);
    const [same] = groups(
      task("shop", "waiting_user", { needs_you: need("x") }),
      asks("a", "shop", "x"),
      asks("b", "shop", "y"),
    );
    expect(asked(same!)).toEqual(["shop", "b"]);
  });

  it("a part of a job has helpers too", () => {
    const burst = { burst_id: "b", burst_title: "Two pages" };
    const [group] = groups(
      task("one", "running", { ...burst, burst_index: 0 }),
      task("two", "running", { ...burst, burst_index: 1 }),
      asks("photo", "two"),
    );
    expect(asked(group!)).toEqual(["photo"]);
    expect(knownAs(group!, askingTasks(group!)[0]!).title).toBe("Two pages");
  });

  it("without a task at work to ask for it, it has a row of its own", () => {
    const list = groups(
      task("over", "done", { ...PAGE, closed_at: ago(1) }),
      asks("late", "over"),
      asks("lost", "nowhere"),
      asks("a", "b"),
      asks("b", "a"),
      task("quiet", "waiting_user", { silent: true, needs_you: need("quiet") }),
    );
    const own = list.filter(({ outcome }) => outcome.state === "waiting");
    expect(own.map((group) => group.task.id).toSorted()).toEqual(["a", "b", "late", "lost", "quiet"]);
    expect(taskSections(list, { now: NOW }).now).toHaveLength(5);
  });

  it("an older service asks for its helpers in the chat: their question stays out of the list", () => {
    const list = groups(
      task("shop", "running"),
      task("photo", "waiting_user", { parent_task_id: "shop", waiting_question: "Which one?" }),
    );
    expect(list).toHaveLength(1);
    expect(needCount(list)).toBe(0);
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
        task("res", "done", PAGE),
        task("ask", "waiting_user", { waiting_question: "Which one?" }),
      ]).now,
    ).toEqual(["ask", "res", "fail", "run"]);
  });

  it("an answer in words goes straight to Done and is never «for you»", () => {
    const tasks = [task("digest", "done", { result: "Three chats today." }), task("empty", "done")];
    expect(sort(tasks)).toEqual({ now: [], later: [], done: ["digest", "empty"] });
    const parts = { burst_id: "b", burst_title: "Two looks", result: "All good" };
    expect(sort([task("p1", "done", parts), task("p2", "done", parts)]).now).toEqual([]);
    const page = task("p2", "done", { ...parts, ...PAGE });
    expect(sort([task("p1", "done", parts), page]).now).toHaveLength(1);
  });

  it("an unseen result or failure that got old waits in Later instead of vanishing", () => {
    const old = { updated_at: ago(24 * 20) };
    expect(
      sort([
        task("res", "done", { ...PAGE, ...old }),
        task("fail", "failed", old),
        task("ask", "waiting_user", old),
      ]),
    ).toEqual({ now: ["ask"], later: ["res", "fail"], done: [] });
  });

  it("parked goes to Later, accepted to Done", () => {
    expect(
      sort(
        [task("parked", "failed"), task("accepted", "done", { ...PAGE, closed_at: ago(0) })],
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
    expect(label(task("page", "done", PAGE))).toBe("1 to look at");
    expect(label(task("words", "done", { result: "Three chats today." }))).toBeNull();
    expect(label(task("a", "running"), task("b", "failed"))).toBe("1 working · 1 to look at");
  });

  it("work that stands until its time isn't going on", () => {
    const waiting = { reason: "limit", text: "Claude is at its limit" } as const;
    expect(label(task("a", "running"), task("b", "queued", { waiting }))).toBe("1 working");
    expect(label(task("b", "queued", { waiting }))).toBe("1 paused");
    // A job in parts goes on while any of its parts does.
    const part = { burst_id: "b", burst_title: "Two checks" };
    const parts = [task("p1", "queued", { ...part, waiting }), task("p2", "running", part)];
    expect(label(...parts)).toBe("1 working");
    expect(groupLabel(groups(...parts)[0]!, false)).toBe("Working on it");
    const [stands] = groups(task("p1", "queued", { ...part, waiting }), task("p2", "failed", part));
    expect(groupLabel(stands!, false)).toBe("Waits for the limit");
  });

  it("what the bot can't do without the person goes before a result to look at", () => {
    const ask = { waiting_question: "Send it?" };
    expect(label(task("page", "done", PAGE), task("a", "waiting_user", ask))).toBe("1 needs you");
    expect(label(task("a", "waiting_user", ask), task("b", "waiting_user", ask))).toBe(
      "2 need you",
    );
  });
});
