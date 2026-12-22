import { afterEach, describe, expect, it, vi } from "vitest";

import {
  describeTaskLine,
  freshFailures,
  readSeenFailures,
  rememberSeenFailures,
} from "./taskLine.logic";
import type { BotTask } from "./types";

const NOW = Date.parse("2026-12-22T10:00:00Z");
const task = (id: string, status: BotTask["status"], extra?: Partial<BotTask>): BotTask => ({
  id,
  bot_id: "cooper",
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

describe("describeTaskLine", () => {
  it("says nothing without tasks", () => {
    expect(describeTaskLine([], [], [])).toBeNull();
  });

  it("puts what needs the person first, then failures, then the work", () => {
    const running = task("Build", "running");
    const waiting = task("Rollout", "waiting_user");
    const failed = task("Deploy", "failed");
    expect(describeTaskLine([running, waiting], [], [failed])).toEqual({
      text: "Needs your answer: Rollout",
      tone: "attention",
    });
    expect(describeTaskLine([running], [], [failed])).toEqual({
      text: "Didn't finish: Deploy",
      tone: "attention",
    });
    expect(describeTaskLine([running], [], [])).toEqual({
      text: "Working on: Build",
      tone: "quiet",
    });
    expect(describeTaskLine([running, task("Docs", "queued")], [], [])?.text).toBe(
      "Working on 2 tasks",
    );
  });

  it("leaves the bot's inner sub-tasks out", () => {
    expect(describeTaskLine([task("x", "running", { parent_task_id: "p" })], [], [])).toBeNull();
  });
});

describe("freshFailures", () => {
  it("keeps only failures of the last day the person has not seen", () => {
    const tasks = [
      task("new", "failed"),
      task("seen", "failed"),
      task("old", "failed", { updated_at: "2026-12-20T09:00:00Z" }),
      task("done", "done"),
    ];
    expect(freshFailures(tasks, new Set(["seen"]), NOW).map((item) => item.id)).toEqual(["new"]);
  });

  it("remembers what was seen, per bot", () => {
    const data = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
    });
    rememberSeenFailures("cooper", readSeenFailures("cooper"), ["a"]);
    expect([...readSeenFailures("cooper")]).toEqual(["a"]);
    expect([...readSeenFailures("mia")]).toEqual([]);
  });
});
