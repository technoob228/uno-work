import { describe, expect, it } from "vitest";

import { botPanelThreadId } from "./useBotWorkspacePanel";
import { botIdForPanel } from "./BotDocsMenu";

describe("the bot's docs inside the right panel", () => {
  it("shows them only in that bot's own panel", () => {
    expect(botIdForPanel("scout", botPanelThreadId("scout"))).toBe("scout");
    expect(botIdForPanel("scout", botPanelThreadId("uno"))).toBeNull();
    expect(botIdForPanel("scout", "thread-1")).toBeNull();
    expect(botIdForPanel(null, botPanelThreadId("scout"))).toBeNull();
  });
});
