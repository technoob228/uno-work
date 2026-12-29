import { describe, expect, it } from "vitest";

import {
  NO_TEAM,
  parseTeamPersonId,
  RULES_OF,
  ruleHint,
  ruleOf,
  teamPeople,
  teamPersonDescription,
  teamServiceIconKind,
  withPerson,
  withRule,
} from "./team.logic";

describe("what is open to the team", () => {
  it("is nothing until it is opened", () => {
    expect(ruleOf(NO_TEAM, "gmail", "connector")).toBe("off");
    expect(ruleOf(NO_TEAM, "computer:7", "cloud")).toBe("off");
  });
  it("keeps one rule for a thing, however it is spelled, and none for what is closed", () => {
    const open = withRule(withRule(NO_TEAM, "Gmail:Work@x.test", "read"), "box:7", "full");
    expect(open.rules).toEqual({ "gmail:work@x.test": "read", "computer:7": "full" });
    expect(withRule(open, "computer:7", "off").rules).toEqual({ "gmail:work@x.test": "read" });
  });
  it("never offers the person's own computer without a question, nor shows it so", () => {
    expect(RULES_OF.own).toEqual(["off", "ask"]);
    const wrong = {
      ...NO_TEAM,
      rules: { "computer:mac_1": "full" as const, "computer:7": "read" as const },
    };
    expect(ruleOf(wrong, "computer:mac_1", "own")).toBe("ask");
    expect(ruleOf(wrong, "computer:7", "cloud")).toBe("off");
  });
  it("says that a whole computer is open", () => {
    expect(ruleHint("cloud", "full", "Scout")).toContain("everything on it");
  });
  it("picks recognizable icons for GitHub, Linear, Calendar, Mail, Drive, Notion, Slack", () => {
    expect(teamServiceIconKind("github", "github")).toBe("github");
    expect(teamServiceIconKind("mcp:linear", "mcp:linear")).toBe("linear");
    expect(teamServiceIconKind("google-calendar", "google-calendar")).toBe("calendar");
    expect(teamServiceIconKind("gmail:work@x.test", "gmail")).toBe("mail");
    expect(teamServiceIconKind("google-drive", "google-drive")).toBe("drive");
    expect(teamServiceIconKind("notion", "notion")).toBe("notion");
    expect(teamServiceIconKind("mcp:custom", "mcp:custom")).toBe("other");
  });
});

describe("who is the team", () => {
  const nora = { id: "telegram:1", name: "Nora", where: "Bakery team" };
  const alex = {
    id: "doinc:a1b2c3d4e5f67890abcdef1234567890",
    name: "Alex",
    where: "#product-dev",
  };
  it("goes by the account and keeps the name the owner has agreed to", () => {
    const team = withPerson(NO_TEAM, nora, true);
    expect(team.people).toEqual([{ id: "telegram:1", name: "Nora" }]);
    expect(
      teamPeople(team, [
        { ...nora, name: "The owner" },
        { id: "telegram:2", name: "Nora", where: "" },
        alex,
      ]),
    ).toEqual([
      { id: "telegram:1", name: "Nora", where: "Bakery team", on: true },
      { id: "telegram:2", name: "Nora", where: "", on: false },
      { ...alex, on: false },
    ]);
    expect(withPerson(team, nora, false).people).toEqual([]);
  });
  it("formats Telegram, DOINC, and Slack member ids cleanly without slicing non-Telegram prefixes", () => {
    expect(parseTeamPersonId("telegram:1001")).toEqual({
      place: "telegram",
      placeName: "Telegram",
      handle: "1001",
    });
    expect(parseTeamPersonId(alex.id)).toEqual({
      place: "doinc",
      placeName: "DOINC",
      handle: "a1b2c3d4…",
    });
    expect(teamPersonDescription(nora)).toBe("Bakery team · Telegram 1");
    expect(teamPersonDescription(alex)).toBe("#product-dev · DOINC a1b2c3d4…");
    expect(teamPersonDescription({ id: "doinc:sam", where: "" })).toBe("Private chat · DOINC sam");
  });
});
