import { describe, expect, it } from "vitest";

import { askingTasks, groupLabel, groupTasks, needCount, taskPillLabel } from "./taskApp.logic";
import {
  artifactsOf,
  cardWords,
  firstOf,
  makerOf,
  namedRuns,
  needRows,
  rowLine,
  rowMakers,
  rowModel,
  rowsInSight,
  sameWords,
  streamSummary,
  workMark,
  workStreams,
} from "./taskBoard.logic";
import { runsOf } from "./taskWork.logic";
import type { BotProfile, BotTask, NeedsYou, TaskRun } from "./types";

const NOW = Date.parse("2026-12-24T18:00:00Z");
const ago = (minutes: number) => new Date(NOW - minutes * 60_000).toISOString();
const scout = { id: "scout", name: "Scout", emoji: "" } as BotProfile;
const nova = { id: "nova", name: "Nova", emoji: "" } as BotProfile;

const task = (id: string, extra: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "scout",
  title: `Task ${id}`,
  mode: "focused",
  status: "running",
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: ago(60),
  updated_at: ago(10),
  ...extra,
});
const groups = (...tasks: BotTask[]) => groupTasks([scout], { scout: tasks });
const only = (extra: Partial<BotTask>) => groups(task("t", extra))[0]!;

const allow = (id: string, extra: Partial<NeedsYou> = {}): NeedsYou => ({
  id,
  kind: "access",
  text: "Allow running commands on “demo-work”",
  detail: "It runs commands and changes files in one folder.",
  since: ago(25),
  action: { type: "press_card", card_id: id, label: "Allow", value: "allow_access" },
  ...extra,
});
const asks = (id: string, needs_you: NeedsYou, extra: Partial<BotTask> = {}) =>
  task(id, { status: "waiting_user", needs_you, ...extra });
const run = (extra: Partial<TaskRun> = {}): TaskRun => ({
  id: "r1",
  status: "running",
  model: "claude-opus-5-6",
  started_at: ago(5),
  ...extra,
});
const shop = { id: "project:shop", title: "Online shop" };
const books = { id: "project:books", title: "Bookkeeping" };

describe("needRows: one row for one thing to do", () => {
  it("eight tasks behind one Allow are one row with all eight in it", () => {
    const eight = Array.from({ length: 8 }, (_, i) =>
      asks(`t${i}`, allow("access-a_1"), { created_at: ago(60 + i) }),
    );
    const rows = needRows(groups(...eight));
    expect(rows).toHaveLength(1);
    expect(rows[0]!.tasks).toHaveLength(8);
    // The longest waiting first.
    expect(rows[0]!.tasks[0]!.task.id).toBe("t7");
    expect(needCount(groups(...eight))).toBe(1);
    expect(taskPillLabel(groups(...eight))).toBe("1 needs you");
  });

  it("what holds up the most work comes first, then what waits longest", () => {
    const rows = needRows(
      groups(
        asks("a", allow("new", { since: ago(1) })),
        asks("b", allow("old", { since: ago(90) })),
        asks("c", allow("many")),
        asks("d", allow("many")),
      ),
    );
    expect(rows.map((row) => row.need.id)).toEqual(["many", "old", "new"]);
  });

  it("the same id with two bots is two things to do: each has its own card", () => {
    const list = groupTasks([scout, nova], {
      scout: [asks("a", allow("access-a_1"))],
      nova: [asks("b", allow("access-a_1"), { bot_id: "nova" })],
    });
    expect(needRows(list).map((row) => row.bot.id)).toEqual(["nova", "scout"]);
    expect(needCount(list)).toBe(2);
  });

  it("the newest words about it hold", () => {
    const rows = needRows(
      groups(
        asks("a", allow("x", { text: "Allow commands", since: ago(30) })),
        asks("b", allow("x", { text: "Allow commands on spare-1", since: ago(3) })),
      ),
    );
    expect(rows[0]!.need.text).toBe("Allow commands on spare-1");
  });

  it("a task that waits by itself and a finished one are not here", () => {
    const waiting = { reason: "limit", text: "Goes on at 18:00" } as const;
    expect(
      needRows(
        groups(
          task("a", { status: "queued", waiting }),
          task("b", { status: "done", needs_you: allow("x") }),
          task("c"),
        ),
      ),
    ).toEqual([]);
  });

  it("every part of a parallel job that asks is counted", () => {
    const part = { burst_id: "b", burst_title: "Four checks" };
    const list = groups(
      asks("p1", allow("one"), part),
      asks("p2", allow("one"), part),
      asks("p3", allow("two"), part),
      task("p4", part),
    );
    expect(list).toHaveLength(1);
    expect(askingTasks(list[0]!).map(({ id }) => id)).toEqual(["p1", "p2", "p3"]);
    expect(needRows(list).map((row) => [row.need.id, row.tasks.length])).toEqual([
      ["one", 2],
      ["two", 1],
    ]);
  });

  it("an older service's question is a row of its own", () => {
    const old = { status: "waiting_user", waiting_question: "Send it?" } as const;
    const rows = needRows(groups(task("a", old), task("b", old)));
    expect(rows.map((row) => row.need.text)).toEqual(["Send it?", "Send it?"]);
  });
});

describe("workStreams: the work by its directions", () => {
  it("goes by id, the last asked for first, «Other» at the end", () => {
    const streams = workStreams(
      groups(
        task("lonely", { created_at: ago(1) }),
        task("a", { workstream: shop, created_at: ago(50) }),
        task("b", { workstream: books, created_at: ago(20) }),
        task("c", { workstream: { ...shop, title: "The shop" }, created_at: ago(40) }),
      ),
    );
    expect(streams.map(({ id, title, groups: list }) => [id, title, list.length])).toEqual([
      ["project:books", "Bookkeeping", 1],
      // Renamed on the way: the newest task's name.
      ["project:shop", "The shop", 2],
      ["", null, 1],
    ]);
  });

  it("two directions with one name stay two", () => {
    const twin = { ...books, id: "project:books-2" };
    expect(
      workStreams(groups(task("a", { workstream: books }), task("b", { workstream: twin }))),
    ).toHaveLength(2);
  });

  it("work that moves on doesn't move the rows", () => {
    const at = (updated: number) =>
      workStreams(
        groups(
          task("a", { workstream: shop, created_at: ago(50), updated_at: ago(updated) }),
          task("b", { workstream: shop, created_at: ago(40), updated_at: ago(30) }),
        ),
      )[0]!.groups.map((group) => group.task.id);
    expect(at(45)).toEqual(["b", "a"]);
    expect(at(0)).toEqual(["b", "a"]);
  });

  it("a direction without a name, or not a direction at all, is «Other»", () => {
    const odd = [{ id: "x" }, { title: "x" }, "shop", null, 5].map((workstream, i) =>
      task(`o${i}`, { workstream: workstream as never }),
    );
    expect(workStreams(groups(...odd)).map(({ title }) => title)).toEqual([null]);
    expect(workStreams([])).toEqual([]);
  });

  it("a parallel job stands in the direction of its parts", () => {
    const part = { burst_id: "b", burst_title: "Checks" };
    const list = groups(task("p1", part), task("p2", { ...part, workstream: shop }));
    expect(workStreams(list).map(({ title }) => title)).toEqual(["Online shop"]);
  });

  it("says where a direction stands", () => {
    const waiting = { reason: "limit", text: "Goes on at 18:00" } as const;
    expect(
      streamSummary(
        groups(
          task("a"),
          task("b"),
          task("c", { status: "queued", waiting }),
          task("d", { status: "done", result: "Page: https://a.example/x" }),
          task("e", { status: "failed", error: "The ad was never published" }),
        ),
      ),
    ).toBe("2 working · 1 paused · 1 ready · 1 didn't finish");
    // What waits for the person is in Needs you; its direction still counts it.
    expect(streamSummary(groups(asks("a", allow("x")), asks("b", allow("x")), task("c")))).toBe(
      "1 working · 2 waiting",
    );
  });
});

describe("rowsInSight: a long direction doesn't push the others away", () => {
  const work = (count: number, done: readonly number[] = []) =>
    groups(
      ...Array.from({ length: count }, (_, i) =>
        task(`w${i}`, {
          created_at: ago(i),
          ...(done.includes(i)
            ? {
                status: "done",
                headline: "Ready",
                deliverables: [{ id: "d", kind: "site", title: "Page", url: "https://a.example/" }],
              }
            : {}),
        }),
      ),
    );
  const ids = (rows: ReturnType<typeof work>) => rows.map((row) => row.task.id);

  it("a short one is seen whole: a row or two is never hidden to save a line", () => {
    expect(rowsInSight(work(8))).toHaveLength(8);
    expect(rowsInSight(work(9))).toHaveLength(6);
  });

  it("shows the newest work in the list's own order", () => {
    expect(ids(rowsInSight(work(100)))).toEqual(["w0", "w1", "w2", "w3", "w4", "w5"]);
  });

  it("what there is to look at is in sight, however old, and rows keep their order", () => {
    const seen = ["w0", "w1", "w2", "w3", "w40", "w99"];
    expect(ids(rowsInSight(work(100, [3, 40, 99])))).toEqual(seen);
  });

  it("many results don't hide that work goes on; without any work they take all the room", () => {
    const results = Array.from({ length: 50 }, (_, i) => i + 40);
    const seen = ["w0", "w1", "w40", "w41", "w42", "w43"];
    expect(ids(rowsInSight(work(100, results)))).toEqual(seen);
    const over = Array.from({ length: 50 }, (_, i) => i);
    expect(ids(rowsInSight(work(50, over)))).toEqual(["w0", "w1", "w2", "w3", "w4", "w5"]);
  });

  it("a question and what didn't work out go before the results", () => {
    const rows = work(
      40,
      Array.from({ length: 40 }, (_, i) => i),
    );
    const odd = groups(
      task("fell", { status: "failed", error: "No photo", created_at: ago(90) }),
      asks("ask", allow("x"), { created_at: ago(95) }),
    );
    expect(ids(rowsInSight([...rows, ...odd]))).toEqual(["w0", "w1", "w2", "w3", "fell", "ask"]);
  });
});

describe("firstOf", () => {
  it("shows the start of a long list, never hiding a row or two", () => {
    const rows = Array.from({ length: 20 }, (_, i) => i);
    expect(firstOf(rows, 4)).toEqual([0, 1, 2, 3]);
    const short = rows.slice(0, 6);
    expect(firstOf(short, 4)).toBe(short);
    expect(firstOf([])).toEqual([]);
  });
});

describe("one row", () => {
  it("shows the model at work, and the last one when nobody works", () => {
    expect(rowModel(only({ runs: [run()] }))).toEqual({
      name: "Opus 5.6",
      maker: "claude",
      now: true,
    });
    const over = only({ status: "done", runs: [run({ status: "done", model: "gpt-6-sol" })] });
    expect(rowModel(over)).toEqual({ name: "GPT-6 Sol", maker: "openai", now: false });
    expect(rowModel(only({}))).toBeNull();
  });

  it("of a parallel job: the part that is going on", () => {
    const part = { burst_id: "b", burst_title: "Checks" };
    const [group] = groups(
      task("p1", { ...part, runs: [run({ model: "gemini-4-neon" })] }),
      task("p2", { ...part, status: "done", runs: [run({ status: "done" })] }),
    );
    expect(rowModel(group!)).toMatchObject({ name: "Neon", now: true });
  });

  it("of a parallel job: a picture for each maker, those nobody knows left out", () => {
    const part = { burst_id: "b", burst_title: "Checks" };
    const job = (...models: (string | null)[]) =>
      groups(
        ...models.map((model, index) =>
          task(`p${index}`, { ...part, ...(model ? { runs: [run({ model })] } : {}) }),
        ),
      )[0]!;
    expect(rowMakers(job("claude-opus-5-6", "gemini-4-neon", "claude-fable-5"))).toHaveLength(2);
    expect(new Set(rowMakers(job("claude-opus-5-6", null)))).toEqual(new Set(["claude"]));
    expect(rowMakers(job(null, null))).toEqual([null]);
    expect(rowMakers(only({ runs: [run({ model: "gpt-6-sol" })] }))).toEqual(["openai"]);
  });

  it("marks where the work stands", () => {
    const waiting = { reason: "computer", text: "The computer sleeps" } as const;
    expect(workMark(only({}))).toBe("working");
    expect(workMark(only({ waiting }))).toBe("paused");
    expect(workMark(only({ status: "waiting_user", needs_you: allow("x") }))).toBe("needs");
    expect(workMark(only({ status: "done", result: "Page: https://a.example/x" }))).toBe("ready");
    expect(workMark(only({ status: "failed" }))).toBe("failed");
    expect(workMark(only({ status: "cancelled" }))).toBe("off");
  });

  it("says what came of it in the service's own words, without marks", () => {
    const done = { status: "done", result: "**The page** is live, see `price.html`" } as const;
    expect(rowLine(only({ ...done, headline: "The page is ready" }))).toBe("The page is ready");
    expect(rowLine(only(done))).toBe("The page is live, see price.html");
    expect(rowLine(only({ status: "cancelled" }))).toBeNull();
  });

  it("while it waits it says for what, not how it stood before", () => {
    const waiting = { reason: "limit", text: "Claude is at its limit, goes on at 18:00" } as const;
    const paused = only({ status: "queued", waiting, headline: "Half of the letters are ready" });
    expect(rowLine(paused)).toBe(waiting.text);
    expect(groupLabel(paused, false)).toBe("Waits for the limit");
    const asking = only({ status: "waiting_user", needs_you: allow("x"), headline: "Waits" });
    expect(rowLine(asking)).toBe("Allow running commands on “demo-work”");
    expect(groupLabel(asking, false)).toBe("Needs your OK");
  });

  it("a state nobody knows is work that goes on, in its own words", () => {
    const odd = only({ status: "hibernating" as never, headline: "Sleeps through the winter" });
    expect(odd.outcome).toMatchObject({ state: "working", text: "Sleeps through the winter" });
    expect(rowLine(odd)).toBe("Sleeps through the winter");
  });
});

describe("one card", () => {
  const pr = "https://github.com/example/shop/pull/12";

  it("lists what was handed over; an older task lists what its words name", () => {
    const fresh = only({
      status: "done",
      deliverables: [{ id: "d1", kind: "pr", title: "Pricing page", url: pr }],
      artifact_urls: ["/v1/artifacts/scout/files/run.log"],
    });
    expect(artifactsOf(fresh).map(({ kind, title }) => [kind, title])).toEqual([
      ["pr", "Pricing page"],
    ]);
    const old = only({
      status: "done",
      result: `Ready: ${pr}`,
      artifact_urls: ["/v1/artifacts/scout/files/price%20list.csv", "javascript:alert(1)"],
    });
    expect(artifactsOf(old).map(({ kind, title, target }) => [kind, title, target?.type])).toEqual([
      ["pr", "github.com/example/shop/pull/12", "page"],
      ["file", "price list.csv", "file"],
    ]);
  });

  it("the parts of a parallel job keep their own reports", () => {
    const part = { burst_id: "b", burst_title: "Checks", status: "done" } as const;
    const report = { title: "Report", updated_at: ago(1) };
    const site = { id: "d", kind: "site", title: "Preview", url: "https://a.example/x" } as const;
    const [group] = groups(
      task("p1", { ...part, report, deliverables: [site] }),
      task("p2", { ...part, report, deliverables: [site] }),
    );
    const things = artifactsOf(group!);
    expect(things.map(({ id }) => id)).toEqual(["p1:d", "p1:report", "p2:report"]);
    // Each opens as the work of its own part: the report asked for is that part's.
    expect(things.map((thing) => makerOf(group!, thing).id)).toEqual(["p1", "p1", "p2"]);
    const single = only({ status: "done", report });
    expect(makerOf(single, artifactsOf(single)[0]!).id).toBe("t");
  });

  it("says the outcome once", () => {
    const words = (result: string, headline?: string) =>
      cardWords(only({ status: "done", result, ...(headline ? { headline } : {}) }));
    const headline = { lead: "The page is ready", leadIsPlain: true };
    expect(words("The page is ready. It has 14 prices.", "The page is ready")).toEqual({
      ...headline,
      rest: "It has 14 prices.",
    });
    expect(words("The page is ready.", "The page is ready")).toEqual({ ...headline, rest: null });
    // The words say more than the headline: they stay whole.
    expect(words("All 14 prices match.", "The page is ready")).toEqual({
      ...headline,
      rest: "All 14 prices match.",
    });
    // Without a headline it is the start of the words, with their Markdown.
    expect(words("The **page** is ready. It has 14 prices.")).toEqual({
      lead: "The **page** is ready.",
      leadIsPlain: false,
      rest: "It has 14 prices.",
    });
  });

  it("knows the same words by their letters", () => {
    expect(sameWords("Nothing to compare it with", "**Nothing** to compare it with.")).toBe(true);
    expect(sameWords("Nothing to compare", "Nothing to compare it with")).toBe(false);
  });

  it("names whose go it was when several tasks stand together", () => {
    const runs = runsOf(task("a", { runs: [run({ part: "Draft" }), run({ id: "r2" })] }));
    expect(namedRuns([{ title: "Letter", runs }]).map(({ part }) => part)).toEqual(["Draft", null]);
    expect(
      namedRuns([
        { title: "Letter", runs },
        { title: "Letter", runs },
      ]).map(({ id, part }) => [id, part]),
    ).toEqual([
      // Two parts may have one name: a go is still told from the other.
      ["0:r1", "Letter · Draft"],
      ["0:r2", "Letter"],
      ["1:r1", "Letter · Draft"],
      ["1:r2", "Letter"],
    ]);
  });
});
