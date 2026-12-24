import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useContext } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { groupTasks } from "../../uno2/taskApp.logic";
import type { BotProfile, BotTask } from "../../uno2/types";
import { BotProjectsContext } from "./botProjectsContext";
import { TaskPage } from "./TaskPage";

// The words of a bot turn a file name into a link by the projects they are given.
vi.mock("./BotMessageContent", () => ({
  BotMessageContent: (props: { readonly text: string }) => (
    <p data-projects={useContext(BotProjectsContext).join(",")}>{props.text}</p>
  ),
}));
vi.mock("./useTaskApp", () => ({ useTaskPageActions: () => ({}) }));
vi.mock("../../uno2/useUno2Computers", () => ({ useConnectedComputers: () => [] }));

describe("a file named in a task's result", () => {
  it("is looked for in the task's own project, then in the other projects of its bot", () => {
    const bot = { id: "uno", name: "Uno", projects: ["garden-blog", "aurora-shop"] } as unknown as BotProfile;
    const task = {
      id: "t1",
      bot_id: "uno",
      title: "Pricing page",
      project: "aurora-shop",
      status: "done",
      summary: "The pricing page is ready: site/pricing.html. Monthly goes first.",
      created_at: "2026-12-23T00:00:00Z",
      updated_at: "2026-12-23T00:00:00Z",
    } as unknown as BotTask;
    const group = groupTasks([bot], { uno: [task] })[0]!;
    const html = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <TaskPage
          group={group}
          backLabel="Tasks"
          later={null}
          onBack={() => {}}
          onOpenPart={() => {}}
          onPark={async () => true}
        />
      </QueryClientProvider>,
    );
    expect(html).toContain("site/pricing.html");
    expect(html).toContain('data-projects="aurora-shop,garden-blog"');
  });
});
