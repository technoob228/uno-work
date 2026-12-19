import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { starterPromptsFor } from "./BotComposer";
import {
  ALL_BOT_PROJECTS_WILDCARD,
  botProjectChoices,
  isAllBotProjectsSelected,
  ProjectChips,
  selectAllBotProjects,
  specificBotProjects,
  toggleBotProject,
} from "./BotSettingsChoices";

function renderChips(selected: readonly string[]): string {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: queryClient },
      createElement(ProjectChips, {
        selected,
        onChange: () => undefined,
        testIdPrefix: "bot-project",
      }),
    ),
  );
}

describe("a bot's projects (D1 wildcard contract)", () => {
  it("offers the person's Work projects even when the bot service knows none, each once, excluding '*'", () => {
    expect(
      botProjectChoices({
        selected: ["*", "uno-team"],
        workProjects: ["ninja-browser", "Uno-Team", "uno-project"],
        knowledge: ["*"],
      }),
    ).toEqual(["uno-team", "ninja-browser", "uno-project"]);
    expect(botProjectChoices({ selected: [], workProjects: [], knowledge: [] })).toEqual([]);
  });

  it("maps 'All projects' to explicit ['*'] and treats [] as 0 projects (fail-closed D1)", () => {
    expect(ALL_BOT_PROJECTS_WILDCARD).toBe("*");
    expect(selectAllBotProjects()).toEqual(["*"]);
    expect(isAllBotProjectsSelected(["*"])).toBe(true);
    expect(isAllBotProjectsSelected([])).toBe(false);
    expect(isAllBotProjectsSelected(["uno-project"])).toBe(false);

    // Narrowing from All projects drops "*" and selects only the picked project
    expect(toggleBotProject(["*"], "uno-project")).toEqual(["uno-project"]);
    // Adding a second project keeps both
    expect(toggleBotProject(["uno-project"], "fishcode")).toEqual(["uno-project", "fishcode"]);
    // Unchecking the last specific project yields [] (0 projects), NEVER ["*"]
    expect(toggleBotProject(["uno-project"], "uno-project")).toEqual([]);
    // Specific helper excludes "*" so secrets rows / dropdowns never render "*"
    expect(specificBotProjects(["*", "alpha"])).toEqual(["alpha"]);
    expect(specificBotProjects(["*"])).toEqual([]);

    // Rendered ProjectChips reflects ["*"] as All projects ON and [] as All projects OFF
    const htmlAll = renderChips(["*"]);
    expect(htmlAll).toMatch(/aria-pressed="true"[^>]*data-testid="bot-project-all"/);
    expect(htmlAll).not.toContain('data-testid="bot-project-*"');

    const htmlNone = renderChips([]);
    expect(htmlNone).toMatch(/aria-pressed="false"[^>]*data-testid="bot-project-all"/);
  });

  it("never interpolates '*' into bot starter prompts when All projects is selected", () => {
    const prompts = starterPromptsFor({ id: "uno", name: "Uno", projects: ["*"] });
    expect(prompts.join("\n")).not.toContain("*");
    expect(prompts[1]).toBe("Summarize what you did today");
  });
});
