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

import { useNavigate } from "@tanstack/react-router";
import { useHumanTasks } from "../../uno2/humanTasksApi";
import type { HumanTaskItem } from "../../uno2/types";
import { HumanTasksList } from "./HomeBotTasksWidget";

const title = "after the sign-in the plan does not show in the limits or anywhere else in the app";
const item = (id: string, kind: "task" | "schedule"): HumanTaskItem => ({
  id,
  kind,
  group: kind === "schedule" ? "recurring" : "needs_you",
  wish: title,
  bot: { id: "cooper", name: "Cooper", emoji: "🤖" },
  status: "failed",
  status_text: "Failed",
  result_line: "The computer stopped answering before the check was over, so nothing changed yet",
  how_it_worked: { bot_id: "cooper", task_id: id },
  ...(kind === "schedule"
    ? { schedule: { id, cron: "0 9 * * *", label: "Every day at 9:00", enabled: true } }
    : {}),
  actions: ["close"],
  created_at: "2026-12-22T09:00:00Z",
  updated_at: "2026-12-22T09:00:00Z",
});

it("long titles stay inside a narrow panel, readable to a second line", async () => {
  vi.mocked(useNavigate).mockReturnValue(vi.fn() as never);
  vi.mocked(useHumanTasks).mockReturnValue({
    data: {
      groups: {
        needs_you: [item("t1", "task")],
        in_progress: [],
        recurring: [item("s1", "schedule")],
        done_week: [],
      },
    },
    bots: [],
  } as never);
  render(
    <QueryClientProvider client={new QueryClient()}>
      <div data-testid="panel" className="overflow-y-auto" style={{ width: 340, height: 500 }}>
        <HumanTasksList />
      </div>
    </QueryClientProvider>,
  );
  const panel = page.getByTestId("panel");
  await expect.element(panel).toBeVisible();
  await expect.poll(() => panel.element().textContent).toContain(title);
  const box = panel.element() as HTMLElement;
  expect(box.scrollWidth).toBe(box.clientWidth);
  const titles = page.getByRole("button", { name: title, exact: true }).elements();
  expect(titles).toHaveLength(2);
  for (const element of titles) {
    // Two lines, not one cut in half.
    expect(element.getBoundingClientRect().height).toBeGreaterThan(30);
  }
});
