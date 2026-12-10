import { describe, expect, it } from "vitest";

import { settingsOwnerLine, settingsPageScope } from "./settingsPageScope";

describe("settingsPageScope", () => {
  it("lets the person pick project and computer on scoped pages", () => {
    expect(settingsPageScope("/settings/ai")).toEqual({ kind: "scoped" });
    expect(settingsPageScope("/settings/environment/env-1/general")).toEqual({ kind: "scoped" });
  });

  it("offers a computer picker on per-computer pages", () => {
    expect(settingsPageScope("/settings/computer")).toEqual({ kind: "computer" });
    expect(settingsPageScope("/settings/assistants-phone")).toEqual({ kind: "computer" });
    expect(settingsPageScope("/settings/environment/env-1/providers")).toEqual({
      kind: "computer",
    });
    expect(settingsPageScope("/settings/environment/env-1/diagnostics")).toEqual({
      kind: "computer",
    });
  });

  it("names the owner clearly on account, workspace and device pages", () => {
    expect(settingsPageScope("/settings/account")).toEqual({ kind: "owned", owner: "account" });
    expect(settingsPageScope("/settings/connectors")).toEqual({
      kind: "owned",
      owner: "connectors",
    });
    expect(settingsPageScope("/settings/security")).toEqual({ kind: "owned", owner: "security" });
    expect(settingsPageScope("/settings/workspace")).toEqual({
      kind: "owned",
      owner: "all-computers",
    });
    expect(settingsPageScope("/settings/my-computer")).toEqual({
      kind: "owned",
      owner: "my-computer",
    });
    expect(settingsPageScope("/settings/computer-access")).toEqual({
      kind: "owned",
      owner: "computer-access",
    });
    expect(settingsPageScope("/settings/app/general")).toEqual({ kind: "owned", owner: "device" });
    expect(settingsPageScope("/settings/keyboard")).toEqual({ kind: "owned", owner: "device" });
  });

  it("returns null for unknown non-settings paths", () => {
    expect(settingsPageScope("/my-uno")).toBeNull();
  });

  it("explains ownership in plain words", () => {
    expect(settingsOwnerLine("this-computer", "Mainbook")).toBe(
      "These settings apply to Mainbook.",
    );
    expect(settingsOwnerLine("account", "Mainbook")).toContain("Uno account");
    expect(settingsOwnerLine("connectors", "Mainbook")).toContain("every computer");
    expect(settingsOwnerLine("connectors", "Mainbook")).toContain("Mainbook");
  });
});
