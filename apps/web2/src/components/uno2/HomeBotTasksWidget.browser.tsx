/**
 * The task list in a narrow right panel (a screen recording, 21.12):
 * long titles ran past the panel's edge and the panel scrolled sideways.
 */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { render } from "vitest-browser-react";

vi.mock("@tanstack/react-router", { spy: true });
vi.mock("../../uno2/humanTasksApi", { spy: true });
vi.mock("./useTaskApp", { spy: true });

import { useNavigate } from "@tanstack/react-router";
import { useHumanTasks } from "../../uno2/humanTasksApi";
import { groupTasks, taskSections } from "../../uno2/taskApp.logic";
import type { BotProfile, BotTask, HumanTaskItem } from "../../uno2/types";
import { HumanTasksList } from "./HomeBotTasksWidget";
import { useTaskApp } from "./useTaskApp";

const title = "after the sign-in the plan does not show in the limits or anywhere else in the app";
const NOW = new Date().toISOString();
const bots = [{ id: "scout", name: "Scout", emoji: "🤖" } as BotProfile];
const failed = {
  id: "t1",
  bot_id: "scout",
  title,
  status: "failed",
  summary: "",
  error: "The computer stopped answering before the check was over, so nothing changed yet",
  created_at: NOW,
  updated_at: NOW,
} as unknown as BotTask;
const daily: HumanTaskItem = {
  id: "s1",
  kind: "schedule",
  group: "recurring",
  wish: title,
  bot: { id: "scout", name: "Scout", emoji: "🤖" },
  status: "active",
  status_text: "Every day",
  how_it_worked: { bot_id: "scout", task_id: "s1" },
  schedule: { id: "s1", cron: "0 9 * * *", label: "Every day at 9:00", enabled: true },
  actions: ["close"],
  created_at: NOW,
  updated_at: NOW,
};

it("long titles stay inside a narrow panel, one line each", async () => {
  vi.mocked(useNavigate).mockReturnValue(vi.fn() as never);
  vi.mocked(useHumanTasks).mockReturnValue({
    data: { groups: { needs_you: [], in_progress: [], recurring: [daily], done_week: [] } },
    bots,
  } as never);
  const groups = groupTasks(bots, { scout: [failed] });
  vi.mocked(useTaskApp).mockReturnValue({
    bots,
    groups,
    tasksByBot: { scout: [failed] },
    sections: taskSections(groups, { now: Date.now() }),
    parked: new Set(),
    later: [],
    loading: false,
    failed: false,
    signInNeeded: false,
    laterFailed: false,
  } as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      {/* The padding is the panel's and Home's own: a row's highlight reaches into it. */}
      <div data-testid="panel" className="overflow-y-auto px-2" style={{ width: 340, height: 500 }}>
        <HumanTasksList />
      </div>
    </QueryClientProvider>,
  );
  const panel = page.getByTestId("panel");
  await expect.element(panel).toBeVisible();
  await expect.poll(() => panel.element().textContent).toContain("The computer stopped answering");
  const box = panel.element() as HTMLElement;
  expect(box.scrollWidth).toBe(box.clientWidth);
  for (const row of box.querySelectorAll("li")) {
    expect(row.getBoundingClientRect().right).toBeLessThanOrEqual(
      box.getBoundingClientRect().right,
    );
  }
});

it("without an account the list asks to sign in instead of calling it a failure", async () => {
  const navigate = vi.fn();
  vi.mocked(useNavigate).mockReturnValue(navigate as never);
  vi.mocked(useHumanTasks).mockReturnValue({
    data: { groups: { needs_you: [], in_progress: [], recurring: [], done_week: [] } },
    bots: [],
  } as never);
  vi.mocked(useTaskApp).mockReturnValue({
    bots: [],
    groups: [],
    tasksByBot: undefined,
    sections: taskSections([], { now: Date.now() }),
    parked: new Set(),
    later: [],
    loading: false,
    failed: true,
    signInNeeded: true,
    laterFailed: false,
  } as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HumanTasksList />
    </QueryClientProvider>,
  );
  const signIn = page.getByRole("button", { name: "Sign in to Uno to see your tasks" });
  await expect.element(signIn).toBeVisible();
  expect(document.body.textContent).not.toContain("Couldn't load the tasks");
  await signIn.click();
  expect(navigate).toHaveBeenCalledWith({ to: "/settings/account" });
});

it("a bot with a hundred tasks at work doesn't fill Home with them", async () => {
  vi.mocked(useNavigate).mockReturnValue(vi.fn() as never);
  vi.mocked(useHumanTasks).mockReturnValue({
    data: { groups: { needs_you: [], in_progress: [], recurring: [], done_week: [] } },
    bots,
  } as never);
  const tasks = Array.from({ length: 100 }, (_, i) => ({
    ...failed,
    id: `w${i}`,
    title: `Photo ${i}`,
    status: "running" as const,
    error: undefined,
  })) as unknown as BotTask[];
  const groups = groupTasks(bots, { scout: tasks });
  vi.mocked(useTaskApp).mockReturnValue({
    bots,
    groups,
    tasksByBot: { scout: tasks },
    sections: taskSections(groups, { now: Date.now() }),
    parked: new Set(),
    later: [],
    loading: false,
    failed: false,
    signInNeeded: false,
    laterFailed: false,
  } as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <HumanTasksList />
    </QueryClientProvider>,
  );
  const working = page.getByTestId("home-tasks-group-in-progress");
  await expect.element(working).toHaveTextContent("100");
  expect(working.element().querySelectorAll("li")).toHaveLength(5);
  await working.getByText("95 more").click();
  expect(working.element().querySelectorAll("li")).toHaveLength(100);
});
