import { describe, expect, it } from "vitest";

import { BRAIN_APP_COMMANDS, directiveFromToolCall, jarvisToolsFor } from "./jarvisProtocol.ts";

describe("registry commands for the quick bar's brain", () => {
  it("offers the app's own commands when routing, not when planning on the Mac", () => {
    const route = jarvisToolsFor("route", { canControlMac: true, hasBots: true }).map(
      (tool) => tool.function.name,
    );
    expect(route).toContain("app_nav_open");
    expect(route).toContain("app_doc_new");
    expect(route).not.toContain("app_doc_insert");
    expect(route).not.toContain("app_mac_run");
    const plan = jarvisToolsFor("plan", { canControlMac: true, hasBots: true }).map(
      (tool) => tool.function.name,
    );
    expect(plan.some((name) => name.startsWith("app_"))).toBe(false);
  });

  it("turns an app_* call into a command for the Uno Work window", () => {
    expect(
      directiveFromToolCall("app_nav_open", '{"place":"board"}', { defaultBotId: "b" }),
    ).toEqual({ kind: "app_command", id: "nav.open", args: { place: "board" } });
    expect(directiveFromToolCall("app_doc_insert", "{}", { defaultBotId: "b" })).toBeNull();
    expect(directiveFromToolCall("app_no_such", "{}", { defaultBotId: "b" })).toBeNull();
  });
});

describe("the brain and undo", () => {
  it("never gets the app-wide undo (it would take back an unrelated last action)", () => {
    expect(BRAIN_APP_COMMANDS).not.toContain("app.undo");
  });
});
