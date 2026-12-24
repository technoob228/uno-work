import { describe, expect, it } from "vitest";

import type { BotPanelAction, BotTask } from "../../../uno2/types";
import { shownByBot } from "./openForBot";
import { reportPlaceOf, storedFileOf } from "./taskTabs";

const open = (more: Partial<BotPanelAction>): BotPanelAction => ({
  action: "open",
  title: "Pricing page: what was done",
  ...more,
});
const task = (report?: BotTask["report"]) =>
  ({ id: "t1", bot_id: "scout", title: "Pricing page", ...(report ? { report } : {}) }) as BotTask;
const AT = "2026-12-24T18:00:00Z";

describe("shownByBot: what the bot opens by itself", () => {
  it("a doc, a page, a stored file", () => {
    expect(shownByBot(open({ doc_id: "doc_9", url: "https://a.example" }), "scout")).toEqual({
      type: "doc",
      docId: "doc_9",
      title: "Pricing page: what was done",
    });
    expect(shownByBot(open({ url: "https://a.example/x", title: "Shop" }), "scout")).toMatchObject({
      type: "tab",
      tab: { kind: "app", url: "https://a.example/x", name: "Shop" },
    });
    const file = shownByBot(open({ url: "/v1/artifacts/scout/files/a.csv", title: "" }), "scout");
    expect(file).toMatchObject({ type: "tab", tab: { name: "a.csv", kind: "csv" } });
    expect(file?.type === "tab" && storedFileOf(file.tab)?.url).toBe(
      "/v1/artifacts/scout/files/a.csv",
    );
  });

  it("a page of the bot's own computer still opens", () => {
    expect(shownByBot(open({ url: "http://localhost:3000/" }), "scout")).toMatchObject({
      type: "tab",
      tab: { url: "http://localhost:3000/" },
    });
  });

  it("a task's card, and its report wherever it is kept", () => {
    expect(shownByBot(open({ kind: "task", task_id: "t1", title: "" }), "scout", task())).toEqual({
      type: "card",
      taskId: "t1",
      title: "Pricing page",
    });
    const report = open({ kind: "report", task_id: "t1" });
    expect(
      shownByBot(report, "scout", task({ title: "R", doc_id: "d", updated_at: AT })),
    ).toMatchObject({ type: "doc", docId: "d" });
    expect(
      shownByBot(report, "scout", task({ title: "R", url: "https://a.example/r", updated_at: AT })),
    ).toMatchObject({ type: "tab", tab: { url: "https://a.example/r" } });
    // Its words are only in the full form, and the task may not be in the list yet.
    for (const known of [task({ title: "R", updated_at: AT }), undefined]) {
      const shown = shownByBot(report, "scout", known);
      expect(shown?.type === "tab" && reportPlaceOf(shown.tab)).toEqual({
        botId: "scout",
        taskId: "t1",
      });
    }
  });

  it.each([
    ["nothing", undefined],
    ["no address", open({})],
    ["a script", open({ url: "javascript:alert(1)" })],
    ["a plain http page", open({ url: "http://a.example/" })],
    ["another host in disguise", open({ url: "//evil.example/x" })],
    ["a task without its id", open({ kind: "task" })],
    ["another action", { ...open({ doc_id: "d" }), action: "close" } as never],
  ])("%s opens nothing", (_, action) => {
    expect(shownByBot(action, "scout")).toBeNull();
  });
});
