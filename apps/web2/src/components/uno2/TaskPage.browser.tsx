/**
 * A finished task shows its result first: the task of the live
 * clip, two espresso machines compared in five lines with six sources.
 */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { groupTasks } from "../../uno2/taskApp.logic";
import type { BotProfile, BotTask } from "../../uno2/types";

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
}));

const { TaskPage } = await import("./TaskPage");

const LINES = [
  "1. **Price (idealo, December 2026):** Bambino Plus from 449 €, Classic Evo from 431 €. The Evo Pro E24 is 529 to 549 €, over the limit.",
  "2. **Heating:** the Bambino has ThermoJet and is ready in about 3 s. The Gaggia has a brass boiler, 5 to 10 min.",
  "3. **Pressure and control:** PID and automatic pre-infusion, a 54 mm holder. The Gaggia has 58 mm, a 9 bar valve and no PID.",
  "4. **Milk:** automatic steam with a choice of temperature and foam. The Gaggia has a professional wand that takes skill.",
  "5. **For and against:** the Bambino is easier for a beginner, but its body is plastic. The Gaggia can be repaired and modified.",
];
const LINKS = [
  "Coffee Chronicler, 18.07.2026: https://coffeechronicler.com/gear/espresso-machines/best-under-500/",
  "Serious Eats, 2026: https://www.seriouseats.com/best-espresso-machines-5185482",
  "Cicada Coffee Bar: https://cicadacoffeebar.com/espresso-machines/budget/under-500/",
  "Espresso.us.com: https://espresso.us.com/articles/best-espresso-machines-under-500",
  "Price of the Bambino Plus: https://www.idealo.de/preisvergleich/6432324.html",
  "Price of the Gaggia Classic Evo: https://www.idealo.de/preisvergleich/202664259.html",
];
const answer = (links: readonly string[]) =>
  [
    "Two espresso machines under 500 € that reviews of 2026 praise: Sage Bambino Plus and Gaggia Classic Evo Pro.",
    LINES.join("\n"),
    `Sources:\n${links.map((link) => `- ${link}`).join("\n")}`,
    "Not checked: the prices are from search results and may change.",
  ].join("\n\n");

const show = (more: Partial<BotTask>) => {
  const bot = { id: "check", name: "Check", projects: [] } as unknown as BotProfile;
  const task = {
    id: "t1",
    bot_id: "check",
    title: "Two espresso machines under 500 €",
    status: "done",
    mode: "focused",
    only_looked: true,
    created_at: "2026-12-23T13:35:00Z",
    updated_at: "2026-12-23T13:36:00Z",
    ...more,
  } as unknown as BotTask;
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <TaskPage
        group={groupTasks([bot], { check: [task] })[0]!}
        backLabel="Tasks"
        later={null}
        onBack={() => undefined}
        onOpenPart={() => undefined}
        onOpenChat={() => undefined}
        onPark={async () => true}
      />
    </QueryClientProvider>,
  );
};
const outcome = () => document.querySelector<HTMLElement>('[data-testid="task-outcome"]')!;
const links = () => [...outcome().querySelectorAll('[data-testid="task-proof-link"]')];
const isAfter = (node: Element, before: Element) =>
  Boolean(before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING);

describe("a finished task", () => {
  it("shows the whole answer as in the chat, with many sources folded below it", async () => {
    const screen = await show({ summary: answer(LINKS) });
    await expect.element(screen.getByText("Heating:")).toBeVisible();
    const points = [...outcome().querySelectorAll("ol > li")];
    expect(points).toHaveLength(5);
    expect(points.every((point) => point.querySelector("strong"))).toBe(true);
    expect(outcome().textContent).toContain("Not checked: the prices");
    expect(outcome().textContent).not.toContain("Read all");
    // The heading went into the row: no `Sources:` with nothing under it.
    expect(outcome().textContent!.match(/Sources/g)).toHaveLength(1);
    const toggle = screen.getByTestId("task-sources-toggle");
    await expect.element(toggle).toHaveTextContent("Sources · 6");
    expect(isAfter(toggle.element(), points[4]!)).toBe(true);
    expect(links()).toHaveLength(0);
    await toggle.click();
    expect(links()).toHaveLength(6);
    expect(links()[0]!.textContent).toContain("Coffee Chronicler, 18.07.2026");
  });

  it("shows a few sources as they are, below the answer", async () => {
    const screen = await show({ summary: answer(LINKS.slice(0, 3)) });
    await expect.element(screen.getByText("Serious Eats, 2026")).toBeVisible();
    expect(screen.getByTestId("task-sources-toggle").elements()).toHaveLength(0);
    expect(links()).toHaveLength(3);
    expect(isAfter(links()[0]!, outcome().querySelector("ol")!)).toBe(true);
  });

  it("keeps pages it made in sight, however many", async () => {
    const pages = [1, 2, 3, 4].map((n) => `Page ${n}: https://shop-${n}.uno4.me`).join("\n");
    await show({ only_looked: false, summary: `Four pages are live.\n\n${pages}` });
    const made = () => document.querySelectorAll('[data-testid^="task-deliverable-"]');
    await expect.poll(() => made()).toHaveLength(4);
  });
});
