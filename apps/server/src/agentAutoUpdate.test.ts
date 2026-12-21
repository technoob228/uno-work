import { describe, expect, it } from "vitest";

import {
  agentsDueForAutoUpdate,
  AUTO_UPDATE_DRIVERS,
  isAutoUpdatePaused,
  type AutoUpdateBlockedEntry,
} from "./agentAutoUpdate.ts";

describe("AUTO_UPDATE_DRIVERS", () => {
  it("never includes OpenCode — it is pinned", () => {
    expect(AUTO_UPDATE_DRIVERS).not.toContain("opencode");
    expect(AUTO_UPDATE_DRIVERS).toContain("claudeAgent");
    expect(AUTO_UPDATE_DRIVERS).toContain("codex");
    expect(AUTO_UPDATE_DRIVERS).toContain("gemini");
    expect(AUTO_UPDATE_DRIVERS).toContain("grok");
  });
});

describe("isAutoUpdatePaused", () => {
  const now = Date.parse("2026-12-21T12:00:00.000Z");

  it("is not paused with no history", () => {
    expect(isAutoUpdatePaused(undefined, "2.1.354", now)).toBe(false);
  });

  it("is paused while the failure's cooldown has not passed, whatever the target", () => {
    const blocked: AutoUpdateBlockedEntry = {
      version: "2.1.354",
      pausedUntil: new Date(now + 60_000).toISOString(),
    };
    expect(isAutoUpdatePaused(blocked, "2.1.360", now)).toBe(true);
  });

  it("once the cooldown passes, only the exact version that failed stays blocked", () => {
    const blocked: AutoUpdateBlockedEntry = {
      version: "2.1.354",
      pausedUntil: new Date(now - 1_000).toISOString(),
    };
    expect(isAutoUpdatePaused(blocked, "2.1.354", now)).toBe(true);
    expect(isAutoUpdatePaused(blocked, "2.1.360", now)).toBe(false);
  });
});

describe("agentsDueForAutoUpdate", () => {
  const now = Date.parse("2026-12-21T12:00:00.000Z");

  it("picks only installed, managed, behind drivers that aren't sitting out a failure", () => {
    const due = agentsDueForAutoUpdate({
      statuses: [
        { driver: "claudeAgent", managed: true, behind: true, target: "2.1.354" },
        { driver: "codex", managed: true, behind: false, target: "2.1.300" },
        { driver: "gemini", managed: false, behind: true, target: "0.80.0" },
      ],
      blocked: {},
      now,
    });
    expect(due).toEqual(["claudeAgent"]);
  });

  it("leaves OpenCode alone even if agentUpdateStatuses marked it behind", () => {
    const due = agentsDueForAutoUpdate({
      statuses: [{ driver: "opencode", managed: true, behind: true, target: "1.18.32" }],
      blocked: {},
      now,
    });
    expect(due).toEqual([]);
  });

  it("skips a driver still sitting out its last failure", () => {
    const due = agentsDueForAutoUpdate({
      statuses: [{ driver: "claudeAgent", managed: true, behind: true, target: "2.1.354" }],
      blocked: {
        claudeAgent: { version: "2.1.354", pausedUntil: new Date(now + 60_000).toISOString() },
      },
      now,
    });
    expect(due).toEqual([]);
  });

  it("tries again once npm moves past the version that failed", () => {
    const due = agentsDueForAutoUpdate({
      statuses: [{ driver: "claudeAgent", managed: true, behind: true, target: "2.1.360" }],
      blocked: {
        claudeAgent: { version: "2.1.354", pausedUntil: new Date(now - 1_000).toISOString() },
      },
      now,
    });
    expect(due).toEqual(["claudeAgent"]);
  });
});
