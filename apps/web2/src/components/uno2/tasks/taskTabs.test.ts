import { describe, expect, it } from "vitest";

import type { BotDoc, BotTask } from "../../../uno2/types";
import { makeAppFile, makeBotDocFile } from "../../preview/PreviewPaneContext";
import {
  isReportTab,
  isTaskResultTab,
  pageTab,
  reportPlaceOf,
  reportTab,
  storedFileOf,
  storedFileTab,
  taskOfTab,
  taskTabContext,
} from "./taskTabs";

const task = (id: string, extra: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "scout",
  title: `Task ${id}`,
  mode: "focused",
  status: "done",
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: "2026-12-24T17:00:00Z",
  updated_at: "2026-12-24T18:00:00Z",
  ...extra,
});
const doc = (id: string) =>
  makeBotDocFile({
    id,
    bot_id: "scout",
    title: "Letter",
    kind: "markdown",
    content: "# Letter",
    version: 1,
    updated_by: "bot",
    created_at: "2026-12-24T17:00:00Z",
    updated_at: "2026-12-24T18:00:00Z",
  } satisfies BotDoc);

const SITE = "https://preview.shop.example/pricing";
const CSV = "/v1/artifacts/scout/files/price%20list.csv";

describe("tabs of a task's results", () => {
  it("one tab per thing, and the tab knows what it is", () => {
    const report = reportTab({ botId: "a:b", taskId: "t/1" }, "What was done");
    expect(reportPlaceOf(report)).toEqual({ botId: "a:b", taskId: "t/1" });
    expect(report).toMatchObject({ name: "What was done", kind: "md" });
    const file = storedFileTab(CSV, "");
    expect(file).toMatchObject({ name: "price list.csv", kind: "csv" });
    expect(storedFileOf(file)).toEqual({ url: CSV, fileName: "price list.csv" });
    expect([report, file, pageTab(SITE, "Preview"), doc("d")].map(isTaskResultTab)).toEqual([
      true,
      true,
      false,
      false,
    ]);
    expect(reportPlaceOf(file)).toBeNull();
    expect(storedFileOf(report)).toBeNull();
  });

  it("two pages of one site are two tabs", () => {
    const one = pageTab(SITE, "Preview");
    const two = pageTab("https://preview.shop.example/menu", "Menu");
    expect(one.kind).toBe("app");
    expect(one.url).toBe(SITE);
    expect(one.id).not.toBe(two.id);
  });
});

describe("taskOfTab: whose result is on screen", () => {
  const tasks = [
    task("old", {
      updated_at: "2026-12-23T18:00:00Z",
      deliverables: [{ id: "d", kind: "site", title: "Preview", url: SITE }],
    }),
    task("prices", {
      deliverables: [
        { id: "d1", kind: "site", title: "Preview", url: SITE },
        { id: "d2", kind: "file", title: "Prices", url: CSV },
      ],
      report: { title: "What was done", doc_id: "doc_9", updated_at: "2026-12-24T18:00:00Z" },
    }),
    task("letter", {
      deliverables: [{ id: "l", kind: "file", title: "Letter", doc_id: "doc_letter" }],
    }),
    task("before", {
      result: "Done: https://old.example/x",
      artifact_urls: ["/v1/artifacts/a.md"],
    }),
  ];
  const of = (tab: Parameters<typeof taskOfTab>[0]) => taskOfTab(tab, tasks)?.id ?? null;

  it("by address, by doc, by report; the newest when several made it", () => {
    expect(of(pageTab(SITE, "Preview"))).toBe("prices");
    expect(of(storedFileTab(CSV, "Prices"))).toBe("prices");
    expect(of(doc("doc_9"))).toBe("prices");
    expect(of(doc("doc_letter"))).toBe("letter");
    expect(of(reportTab({ botId: "scout", taskId: "letter" }, "Report"))).toBe("letter");
  });

  it("an older task is found by what its words name", () => {
    expect(of(storedFileTab("/v1/artifacts/a.md", ""))).toBe("before");
    expect(of(makeAppFile({ url: "https://old.example/x", name: "Page" }))).toBe("before");
  });

  it("something nobody made here belongs to no task", () => {
    expect(of(pageTab("https://news.example/", "News"))).toBeNull();
    expect(of(doc("doc_other"))).toBeNull();
    expect(of(reportTab({ botId: "scout", taskId: "gone" }, "Report"))).toBeNull();
    expect(
      of({ id: "/home/a.md", name: "a.md", kind: "md", content: "", path: "/home/a.md" }),
    ).toBe(null);
  });
});

it("a report is one wherever it is kept, a file of the same task isn't", () => {
  const at = "2026-12-24T18:00:00Z";
  const site = { id: "s", kind: "site", title: "Preview", url: SITE } as const;
  const byDoc = task("a", {
    report: { title: "R", doc_id: "d1", updated_at: at },
    deliverables: [site],
  });
  const byPage = task("b", { report: { title: "R", url: `${SITE}/report`, updated_at: at } });
  const tasks = [byDoc, byPage];
  expect(isReportTab(doc("d1"), tasks)).toBe(true);
  expect(isReportTab(pageTab(`${SITE}/report`, "R"), tasks)).toBe(true);
  expect(isReportTab(reportTab({ botId: "scout", taskId: "gone" }, "R"), tasks)).toBe(true);
  expect(isReportTab(pageTab(SITE, "Preview"), tasks)).toBe(false);
  expect(isReportTab(doc("d2"), tasks)).toBe(false);
});

describe("taskTabContext: what the bot is told", () => {
  it("a report is its task", () => {
    const tab = reportTab({ botId: "scout", taskId: "vat" }, "VAT for November");
    expect(taskTabContext(tab, "vat", null)).toEqual({
      source: "task",
      task_id: "vat",
      title: "VAT for November",
    });
  });

  it("a file and a page go by address, with their task and the words in them", () => {
    expect(taskTabContext(storedFileTab(CSV, "Prices"), "prices", "Item,Price")).toEqual({
      source: "url",
      url: CSV,
      title: "Prices",
      task_id: "prices",
      content_excerpt: "Item,Price",
    });
    expect(taskTabContext(pageTab(SITE, "Preview"), undefined, null)).toEqual({
      source: "url",
      url: SITE,
      title: "Preview",
    });
  });

  it("the rest isn't its business", () => {
    expect(taskTabContext(doc("d"), "t", null)).toBeUndefined();
    expect(taskTabContext(makeAppFile({ url: SITE, name: "Shop" }), "t", null)).toBeUndefined();
  });
});
