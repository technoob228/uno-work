import { beforeEach, describe, expect, it } from "vitest";

import { useBotReviewPanelStore } from "../../uno2/botReviewPanelStore";
import { createPreviewPaneStore, type PreviewFile } from "./PreviewPaneContext";

const page: PreviewFile = { id: "p", name: "pricing.html", kind: "html", content: "<p>29</p>" };
const target = { projectKey: "bot:uno", threadId: "bot:uno" };
const pane = () =>
  createPreviewPaneStore({ newTabsGo: "chat", markAgentTabs: true, panelIsSheet: false });

describe("opening something while Tasks lie over the panel", () => {
  beforeEach(() => {
    useBotReviewPanelStore.getState().reset();
    useBotReviewPanelStore.getState().openTask({ botId: "uno", taskId: "t1" });
  });

  it("a file the person opens is seen at once: Tasks step aside", () => {
    pane().actions.openFile(page);
    expect(useBotReviewPanelStore.getState().open).toBe(false);
  });

  it("so does a page the person opens", () => {
    pane().actions.openUrl("https://example.com");
    expect(useBotReviewPanelStore.getState().open).toBe(false);
  });

  it("what a bot opens by itself never takes the task away from the person", () => {
    const { actions } = pane();
    actions.openFileForTarget(target, "chat", page, "agent");
    actions.openUrlForTarget(target, "chat", "https://example.com", "agent");
    expect(useBotReviewPanelStore.getState().task).toEqual({ botId: "uno", taskId: "t1" });
  });
});
