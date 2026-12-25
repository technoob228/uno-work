import { afterEach, describe, expect, it, vi } from "vitest";

import {
  BOT_TELLS_MS,
  describeTaskLine,
  freshFailures,
  freshResults,
  newsOnScreen,
  readSeen,
  rememberSeen,
  tasksOnScreen,
  untoldResults,
  workFaceState,
} from "./taskLine.logic";
import { groupTasks, needCount } from "./taskApp.logic";
import type { BotProfile, BotTask } from "./types";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const task = (id: string, status: BotTask["status"], extra?: Partial<BotTask>): BotTask => ({
  id,
  bot_id: "scout",
  title: id,
  mode: "focused",
  status,
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: "2026-12-22T09:00:00Z",
  updated_at: "2026-12-22T09:00:00Z",
  ...extra,
});

afterEach(() => vi.unstubAllGlobals());

const rows = (...tasks: BotTask[]) =>
  groupTasks([{ id: "scout", name: "Scout" } as BotProfile], { scout: tasks });

/** The line in one string: `text | more · more`, the tone in front when it is not quiet. */
const line = (...args: Parameters<typeof describeTaskLine>) => {
  const said = describeTaskLine(...args);
  if (!said) return null;
  const words = [said.text, ...(said.more.length > 0 ? [said.more.join(" · ")] : [])].join(" | ");
  return said.tone === "quiet" ? words : `${said.tone}: ${words}`;
};
const ready = (id: string) => task(id, "done", { artifact_urls: ["https://example.com/page"] });
const allow = {
  needs_you: {
    id: "access-1",
    kind: "access",
    text: "Allow commands on “demo-work”",
    since: "2026-12-22T09:00:00Z",
  },
} as Partial<BotTask>;
const paused = (text: string, reason = "limit") =>
  ({ waiting: { reason, text, until: "2026-12-22T18:00:00Z" } }) as Partial<BotTask>;

describe("describeTaskLine", () => {
  it("says nothing without tasks", () => {
    expect(describeTaskLine([], [])).toBeNull();
  });

  it("a question in one part of a job isn't lost behind the permission another part waits for", () => {
    const part: Partial<BotTask> = { burst_id: "b1", goal: "Rollout" };
    const now = rows(
      task("a", "waiting_user", { ...part, ...allow }),
      task("b", "waiting_user", { ...part, waiting_question: "Which day?" }),
    );
    expect(now).toHaveLength(1);
    expect(line(now, [])).toBe("attention: 2 things need you");
  });

  it("says the number of the panel's Needs you", () => {
    const part = (n: number, more: Partial<BotTask>) =>
      task(`p${n}`, "waiting_user", { burst_id: "b", burst_index: n, goal: "Rollout", ...more });
    const eight = Array.from({ length: 8 }, (_, n) => task(`Check ${n}`, "waiting_user", allow));
    const cases = [
      rows(...eight),
      rows(...eight, task("Rollout", "waiting_user")),
      rows(part(1, { waiting_question: "Which day?" }), part(2, { waiting_question: "Who?" })),
      rows(part(1, allow), part(2, allow), part(3, { waiting_question: "Which day?" })),
    ];
    const said = cases.map((now) => [needCount(now), line(now, [])]);
    expect(said).toEqual([
      [1, "attention: Needs you: Allow commands on “demo-work” | 8 tasks"],
      [2, "attention: 2 things need you"],
      [2, "attention: 2 things need you"],
      [2, "attention: 2 things need you"],
    ]);
  });

  it("tells another go after a fall from the first one", () => {
    const second_try = { error: "HTTP 502", at: "2026-12-22T09:30:00Z" };
    expect(line(rows(task("Build", "running", { second_try })), [])).toBe("Trying again: Build");
  });

  it("puts what needs the person first, then failures, then results, then the work", () => {
    const running = task("Build", "running");
    const failed = rows(task("Deploy", "failed"));
    const results = rows(ready("Price page"));
    expect(line(rows(running, task("Rollout", "waiting_user")), failed)).toBe(
      "attention: Needs your answer: Rollout | 1 didn't finish · 1 working",
    );
    expect(line(rows(running), failed, results)).toBe(
      "attention: Didn't finish: Deploy | 1 ready · 1 working",
    );
    expect(line(rows(running), [], results)).toBe("ready: Ready: Price page | 1 working");
    expect(line(rows(running), [])).toBe("Working on: Build");
    expect(line(rows(running, task("Docs", "queued")), [])).toBe("Working on 2 tasks");
    expect(line([], [], rows(ready("a"), ready("b")))).toBe("ready: 2 results ready");
  });

  it("names one task to open, or the list when it speaks of several", () => {
    const running = task("Build", "running");
    expect(describeTaskLine(rows(running), [])?.taskId).toBe("Build");
    expect(describeTaskLine(rows(running, task("Docs", "queued")), [])?.taskId).toBeNull();
    expect(describeTaskLine(rows(running), rows(task("Deploy", "failed")))?.taskId).toBe("Deploy");
  });

  it("opens the list when there is more news than the one it names", () => {
    const opens = (...args: Parameters<typeof describeTaskLine>) =>
      describeTaskLine(...args)?.taskId ?? "the list";
    const asked = rows(task("Rollout", "waiting_user"), task("Build", "running"));
    const failed = rows(task("Deploy", "failed"));
    const results = rows(ready("Price page"));
    // Work that goes on is no news.
    expect(opens(asked, [])).toBe("Rollout");
    expect(opens(rows(task("Build", "running")), [], results)).toBe("Price page");
    expect(opens(asked, failed)).toBe("the list");
    expect(opens(asked, [], results)).toBe("the list");
    expect(opens([], failed, results)).toBe("the list");
  });

  it("keeps a crowd short", () => {
    const thirty = Array.from({ length: 30 }, (_, index) => task(`Check ${index}`, "running"));
    expect(line(rows(...thirty), [])).toBe("Working on 30 tasks");
  });

  it("eight tasks that wait for one permission are one ask, in the service's words", () => {
    const eight = Array.from({ length: 8 }, (_, index) =>
      task(`Check ${index}`, "waiting_user", allow),
    );
    expect(line(rows(...eight, task("Map", "running")), [])).toBe(
      "attention: Needs you: Allow commands on “demo-work” | 8 tasks · 1 working",
    );
    // A question of one more task is a second thing to do.
    expect(line(rows(...eight, task("Rollout", "waiting_user")), [])).toBe(
      "attention: 2 things need you",
    );
    expect(line(rows(task("a", "waiting_user"), task("b", "waiting_user")), [])).toBe(
      "attention: 2 tasks need your answer",
    );
  });

  it("a task that waits by itself calls nobody", () => {
    const text = "Claude's limit, I go on at 18:00";
    const one = task("Reviews", "queued", paused(text));
    expect(line(rows(one), [])).toBe(`Paused: Reviews | ${text}`);
    expect(line(rows(one, task("More", "running", paused(text))), [])).toBe(
      `2 tasks paused | ${text}`,
    );
    expect(line(rows(one, task("Build", "running")), [])).toBe("Working on: Build | 1 paused");
    expect(line(rows(task("Reviews", "queued", paused("Third in line", "queue"))), [])).toBe(
      "Starting soon: Reviews | Third in line",
    );
  });

  it("fields it does not understand change nothing", () => {
    for (const strange of [null, 7, [], {}, { id: "x" }, { text: "" }, "allow"]) {
      const odd = { needs_you: strange, waiting: strange } as unknown as Partial<BotTask>;
      expect(line(rows(task("Rollout", "waiting_user", odd)), [])).toBe(
        "attention: Needs your answer: Rollout",
      );
      expect(line(rows(task("Build", "running", odd)), [])).toBe("Working on: Build");
    }
  });

  it("counts what the list shows: helpers' tasks and repeats of one request are not rows", () => {
    expect(describeTaskLine(rows(task("x", "running", { parent_task_id: "p" })), [])).toBeNull();
    const twice = rows(
      task("a", "failed", { wish: "Fix the login page" }),
      task("b", "failed", { wish: "Fix the login page", created_at: "2026-12-22T09:20:00Z" }),
    );
    expect(describeTaskLine(twice, freshFailures(twice, new Set(), NOW))?.text).toBe(
      `Didn't finish: ${twice[0]!.title}`,
    );
  });
});

describe("the number under the chat and on the Tasks tab", () => {
  const need = (id: string) => ({
    needs_you: { id, kind: "access" as const, text: "Allow", since: "2026-12-22T09:00:00Z" },
  });
  const asks = (id: string, on: string, extra?: Partial<BotTask>) =>
    task(id, "waiting_user", { ...need(on), ...extra });
  const said = (now: ReturnType<typeof rows>) => {
    const text = describeTaskLine(now, [])?.text ?? "";
    return text.startsWith("Needs you") ? 1 : Number(/^\d+(?= (?:things|tasks) need)/.exec(text)?.[0] ?? 0);
  };
  const part = { burst_id: "b", burst_title: "Rollout" };
  const helper = { parent_task_id: "Build", ...need("one") };

  it.each<[string, readonly BotTask[], number]>([
    ["one permission for three", [asks("a", "one"), asks("b", "one"), asks("c", "one")], 1],
    ["two for three", [asks("a", "one"), asks("b", "one"), asks("c", "two")], 2],
    ["questions of an older service", [task("a", "waiting_user"), task("b", "waiting_user")], 2],
    ["two parts of a job", [asks("a", "one", part), asks("b", "two", part)], 2],
    ["two parts with plain questions", ["a", "b"].map((id) => task(id, "waiting_user", part)), 2],
    ["a helper", [task("Build", "running"), task("h", "running", helper)], 1],
    ["at work, but it needs something", [task("a", "running", need("one"))], 1],
    ["nothing", [task("Build", "running"), task("w", "queued", paused("At 18:00"))], 0],
  ])("is the same: %s", (_name, tasks, count) => {
    const now = rows(...tasks);
    expect(needCount(now)).toBe(count);
    expect(said(now)).toBe(count);
  });
});

describe("results", () => {
  it("are news until opened", () => {
    const now = rows(ready("Page"), ready("Photos"), task("Build", "running"));
    expect(freshResults(now, new Set(["Page"])).map((row) => row.task.id)).toEqual(["Photos"]);
  });

  it("an answer nobody told in the chat waits for the bot's words first, then is told", () => {
    const [group] = rows(task("Prices", "done", { summary: "All the same as in May" }));
    const ends = [{ group: group!, atMs: NOW }];
    expect(untoldResults(ends, new Set(), NOW + 1_000)).toEqual([]);
    expect(untoldResults(ends, new Set(), NOW + BOT_TELLS_MS)).toEqual([group]);
    expect(untoldResults(ends, new Set(["Prices"]), NOW + BOT_TELLS_MS)).toEqual([]);
    expect(untoldResults(ends, new Set(), NOW + 25 * 3_600_000)).toEqual([]);
  });
});

describe("news in a part of the list", () => {
  it("is seen only where its row is: Done has the answers, Active the rest", () => {
    const news = rows(
      ready("Page"),
      task("Deploy", "failed"),
      task("Prices", "done", { summary: "All the same as in May" }),
    );
    const seen = (shown: Parameters<typeof newsOnScreen>[1]) =>
      newsOnScreen(news, shown).toSorted();
    expect(seen("now")).toEqual(["Deploy", "Page"]);
    expect(seen("done")).toEqual(["Prices"]);
    expect(seen("list")).toHaveLength(3);
  });
});

describe("freshFailures", () => {
  it("keeps only failures of the last day the person has not seen", () => {
    const now = rows(
      task("new", "failed"),
      task("seen", "failed"),
      task("old", "failed", { updated_at: "2026-12-20T09:00:00Z" }),
      task("done", "done"),
    );
    expect(freshFailures(now, new Set(["seen"]), NOW).map((row) => row.task.id)).toEqual(["new"]);
  });

  it("a failure is seen once its row or its page is open, also a page opened on an earlier try", () => {
    const failures = rows(
      task("third", "failed", { retry_of: "second", created_at: "2026-12-22T09:20:00Z" }),
      task("second", "failed", { retry_of: "first", created_at: "2026-12-22T09:10:00Z" }),
      task("first", "failed"),
      task("other", "failed"),
    );
    expect(newsOnScreen(failures, null)).toEqual([]);
    expect(newsOnScreen(failures, "list")).toHaveLength(2);
    expect(newsOnScreen(failures, { taskId: "first" })).toEqual(["third"]);
    expect(newsOnScreen(failures, { taskId: "other" })).toEqual(["other"]);
  });

  it("counts the report open in the panel: of this bot, and of this very try", () => {
    const report = { botId: "scout", taskId: "page" };
    const results = rows(ready("page"), ready("other"));
    expect(newsOnScreen(results, tasksOnScreen("scout", null, report))).toEqual(["page"]);
    expect(tasksOnScreen("scout", "list", report)).toBe("list");
    expect(tasksOnScreen("scout", null, { ...report, botId: "rye" })).toBeNull();
    expect(tasksOnScreen("scout", null, null)).toBeNull();
    // The person reads why the first try fell: that the second one fell too is still news.
    const tries = rows(
      task("second", "failed", { retry_of: "first", created_at: "2026-12-22T09:10:00Z" }),
      task("first", "failed"),
    );
    expect(newsOnScreen(tries, { taskId: "first", report: true })).toEqual([]);
    expect(newsOnScreen(tries, { taskId: "second", report: true })).toEqual(["second"]);
  });

  it("remembers what was seen, per bot, and forgets what runs again", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    });
    rememberSeen("failed", "scout", readSeen("failed", "scout"), ["a"]);
    expect([...readSeen("failed", "scout")]).toEqual(["a"]);
    expect([...readSeen("failed", "mia")]).toEqual([]);
    expect([...readSeen("ready", "scout")]).toEqual([]);
    rememberSeen("ready", "scout", new Set(["a", "b"]), [], ["a"]);
    expect([...readSeen("ready", "scout")]).toEqual(["b"]);
  });
});

describe("the bot's face on top of the chat", () => {
  const face = (now: ReturnType<typeof rows>, failures = rows(), results = rows()) =>
    workFaceState(now, describeTaskLine(now, failures, results));

  it("says the same as the line: at work, needs the person, something is ready, at rest", () => {
    const running = task("Build", "running");
    expect(face(rows())).toBe("rest");
    expect(face(rows(running))).toBe("working");
    expect(face(rows(running, task("Rollout", "waiting_user")))).toBe("needs_you");
    expect(face(rows(running), rows(task("Deploy", "failed")))).toBe("needs_you");
    expect(face(rows(running), rows(), rows(ready("Price page")))).toBe("done");
  });

  it("is at rest while everything waits for a limit: the person has nothing to do", () => {
    const waits = task("Build", "running", paused("Claude's limit, I go on at 18:00"));
    expect(face(rows(waits))).toBe("rest");
    expect(face(rows(waits, task("Rollout", "running")))).toBe("working");
  });
});
