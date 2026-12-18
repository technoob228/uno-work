import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import type { BotDoc } from "../../uno2/types";
import { applySavedBotDoc, botDocDownloadName } from "./BotDocPreview";
import { getPreviewBucketState, openTab, updatePanelView, updateTab } from "./previewPanelState";
import { chatScopeKey } from "./previewTabScopes";
import { botDocTabId, isBotDocTab, makeBotDocFile, type PreviewFile } from "./PreviewPaneContext";
import { canEditFile } from "./previewFileUtils";

const doc = (patch: Partial<BotDoc> = {}): BotDoc => ({
  id: "doc_launch_plan",
  bot_id: "cooper",
  title: "Launch Plan.md",
  kind: "markdown",
  content: "# Launch",
  version: 2,
  updated_by: "bot",
  created_at: "2026-12-10T00:00:00Z",
  updated_at: "2026-12-10T00:00:00Z",
  ...patch,
});

const bot = { projectKey: "bot:cooper", threadId: "bot:cooper" };

describe("bot doc tabs", () => {
  it("make one tab per doc with the kind the panel knows", () => {
    const tab = makeBotDocFile(doc());
    expect(tab.id).toBe(botDocTabId("cooper", "doc_launch_plan"));
    expect(tab.kind).toBe("md");
    expect(isBotDocTab(tab)).toBe(true);
    expect(tab.botDoc).toMatchObject({ botId: "cooper", docId: "doc_launch_plan", version: 2 });
    expect(makeBotDocFile(doc({ kind: "html" })).kind).toBe("html");
    expect(makeBotDocFile(doc({ kind: "csv" })).kind).toBe("csv");
    const code = makeBotDocFile(doc({ kind: "code", language: "sql" }));
    expect(code.kind).toBe("text");
    expect(code.botDoc?.language).toBe("sql");
  });

  it("edit without a computer; a computer's file still needs one", () => {
    expect(canEditFile(makeBotDocFile(doc()), null)).toBe(true);
    expect(canEditFile(makeBotDocFile(doc({ kind: "csv" })), null)).toBe(true);
    expect(canEditFile(makeBotDocFile(doc({ kind: "code" })), null)).toBe(true);
    const onComputer: PreviewFile = {
      id: "f",
      name: "notes.md",
      kind: "md",
      content: "",
      path: "/home/me/notes.md",
    };
    expect(canEditFile(onComputer, null)).toBe(false);
    expect(canEditFile(onComputer, "env-1" as EnvironmentId)).toBe(true);
  });

  it("show the bot's new version when it opens again — unless the person is editing", () => {
    const first = openTab({}, bot, "chat", makeBotDocFile(doc()), "person");
    const newer = makeBotDocFile(doc({ version: 3, content: "# Launch v3" }));
    const refreshed = openTab(first, bot, "chat", newer, "agent");
    const files = getPreviewBucketState(refreshed, chatScopeKey("bot:cooper")).files;
    expect(files).toHaveLength(1);
    expect(files[0]).toMatchObject({ content: "# Launch v3", botDoc: { version: 3 } });

    const editing = updatePanelView(first, bot, (view) => ({
      ...view,
      editingFileId: newer.id,
    }));
    const kept = openTab(editing, bot, "chat", newer, "agent");
    expect(getPreviewBucketState(kept, chatScopeKey("bot:cooper")).files[0]).toMatchObject({
      content: "# Launch",
      botDoc: { version: 2 },
    });
  });

  it("take the saved version in place", () => {
    const tab = makeBotDocFile(doc());
    const states = openTab({}, bot, "chat", tab, "person");
    const saved = doc({ version: 3, content: "# Edited", updated_by: "user" });
    const next = updateTab(states, bot, tab.id, (prev) => applySavedBotDoc(prev, saved));
    expect(getPreviewBucketState(next, chatScopeKey("bot:cooper")).files[0]).toMatchObject({
      id: tab.id,
      content: "# Edited",
      botDoc: { version: 3, updatedBy: "user" },
    });
  });

  it("download with a sensible file name", () => {
    expect(botDocDownloadName("Launch Plan.md", { docKind: "markdown" })).toBe("Launch Plan.md");
    expect(botDocDownloadName("Rollout metrics", { docKind: "csv" })).toBe("Rollout metrics.csv");
    expect(botDocDownloadName("Query", { docKind: "code", language: "typescript" })).toBe(
      "Query.ts",
    );
    expect(botDocDownloadName("a/b", { docKind: "html" })).toBe("a-b.html");
  });
});
