import { afterEach, describe, expect, it, vi } from "vitest";

import {
  describeTaskLine,
  failuresOnScreen,
  freshFailures,
  readSeenFailures,
  rememberSeenFailures,
} from "./taskLine.logic";
import { groupTasks } from "./taskApp.logic";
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

describe("describeTaskLine", () => {
  it("says nothing without tasks", () => {
    expect(describeTaskLine([], [])).toBeNull();
  });

  it("counts things to do, not the tasks that stand on them, as the list does", () => {
    const need = (id: string) => ({
      needs_you: { id, kind: "access" as const, text: "Allow", since: "2026-12-22T09:00:00Z" },
    });
    const wait = (id: string, on: string) => task(id, "waiting_user", need(on));
    const text = (...tasks: BotTask[]) => describeTaskLine(rows(...tasks), [])?.text;
    expect(text(wait("a", "one"), wait("b", "one"), wait("c", "one"))).toBe("1 thing needs you");
    expect(text(wait("a", "one"), wait("b", "one"), wait("c", "two"))).toBe("2 things need you");
    expect(text(wait("a", "one"), wait("b", "two"))).toBe("2 tasks need your answer");
  });

  it("doesn't call what waits its time work", () => {
    const limit = (id: string) =>
      task(id, "queued", { waiting: { reason: "limit", text: "Goes on at 18:00" } });
    const text = (...tasks: BotTask[]) => describeTaskLine(rows(...tasks), [])?.text;
    expect(text(limit("Letter"), task("Build", "running"))).toBe("Working on: Build");
    expect(text(limit("Letter"))).toBe("Waits for the limit: Letter");
    expect(text(limit("Letter"), limit("Menu"))).toBe("2 tasks are paused");
  });

  it("tells another go after a fall from the first one", () => {
    const second_try = { error: "HTTP 502", at: "2026-12-22T09:30:00Z" };
    expect(describeTaskLine(rows(task("Build", "running", { second_try })), [])).toEqual({
      text: "Trying again: Build",
      tone: "quiet",
    });
  });

  it("puts what needs the person first, then failures, then the work", () => {
    const running = task("Build", "running");
    const failed = rows(task("Deploy", "failed"));
    expect(describeTaskLine(rows(running, task("Rollout", "waiting_user")), failed)).toEqual({
      text: "Needs your answer: Rollout",
      tone: "attention",
    });
    expect(describeTaskLine(rows(running), failed)).toEqual({
      text: "Didn't finish: Deploy",
      tone: "attention",
    });
    expect(describeTaskLine(rows(running), [])).toEqual({
      text: "Working on: Build",
      tone: "quiet",
    });
    expect(describeTaskLine(rows(running, task("Docs", "queued")), [])?.text).toBe(
      "Working on 2 tasks",
    );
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
    expect(failuresOnScreen(failures, null)).toEqual([]);
    expect(failuresOnScreen(failures, "list")).toHaveLength(2);
    expect(failuresOnScreen(failures, { taskId: "first" })).toEqual(["third"]);
    expect(failuresOnScreen(failures, { taskId: "other" })).toEqual(["other"]);
  });

  it("remembers what was seen, per bot", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    });
    rememberSeenFailures("scout", readSeenFailures("scout"), ["a"]);
    expect([...readSeenFailures("scout")]).toEqual(["a"]);
    expect([...readSeenFailures("mia")]).toEqual([]);
  });
});
