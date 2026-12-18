import { describe, expect, it } from "vitest";

import { botProjectChoices } from "./BotSettingsChoices";

describe("a bot's projects", () => {
  it("offers the person's Work projects even when the bot service knows none, each once", () => {
    expect(
      botProjectChoices({
        selected: ["uno-team"],
        workProjects: ["ninja-browser", "Uno-Team", "uno-project"],
        knowledge: [],
      }),
    ).toEqual(["uno-team", "ninja-browser", "uno-project"]);
    expect(botProjectChoices({ selected: [], workProjects: [], knowledge: [] })).toEqual([]);
  });
});
