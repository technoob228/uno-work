import { describe, expect, it } from "vitest";

import { isPanelSuppressedAt } from "./panelSuppressed";

describe("isPanelSuppressedAt", () => {
  it("has no panel on Home, Files and Settings in Work 2.0", () => {
    for (const path of ["/", "/computer", "/files", "/files/x", "/settings/ai"]) {
      expect(isPanelSuppressedAt(path, true)).toBe(true);
    }
  });

  it("keeps the panel beside bots, chats and the other screens", () => {
    for (const path of ["/bots/uno", "/env/thread", "/apps", "/computers"]) {
      expect(isPanelSuppressedAt(path, true)).toBe(false);
    }
  });

  it("only hides it in Settings in the classic app", () => {
    expect(isPanelSuppressedAt("/", false)).toBe(false);
    expect(isPanelSuppressedAt("/files", false)).toBe(false);
    expect(isPanelSuppressedAt("/settings", false)).toBe(true);
  });
});
