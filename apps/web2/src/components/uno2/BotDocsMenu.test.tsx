import { describe, expect, it } from "vitest";

import { botPanelThreadId } from "./useBotWorkspacePanel";
import { botIdForPanel } from "./BotDocsMenu";

describe("the bot's docs inside the right panel", () => {
  it("shows them only in that bot's own panel", () => {
    expect(botIdForPanel("cooper", botPanelThreadId("cooper"))).toBe("cooper");
    expect(botIdForPanel("cooper", botPanelThreadId("uno"))).toBeNull();
    expect(botIdForPanel("cooper", "thread-1")).toBeNull();
    expect(botIdForPanel(null, botPanelThreadId("cooper"))).toBeNull();
  });
});
