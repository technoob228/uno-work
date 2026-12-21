import { mkdir, writeFile } from "node:fs/promises";
import * as path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  acquireCrossProcessInstallLock,
  agentsDueForAutoUpdate,
  AUTO_UPDATE_DRIVERS,
  CROSS_PROCESS_LOCK_DIR,
  isAutoUpdatePaused,
  releaseCrossProcessInstallLock,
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

// server and server2 (Work 2.0) can share one global npm-managed CLI on one
// machine — this is the cross-process mutex that stops them both installing
// the same driver at once (HarnessSetupService's own lock is per-process).
describe("acquireCrossProcessInstallLock / releaseCrossProcessInstallLock", () => {
  afterEach(async () => {
    await Promise.all(
      (["claudeAgent", "codex", "gemini", "grok"] as const).map((driver) =>
        releaseCrossProcessInstallLock(driver),
      ),
    );
  });

  it("a second attempt for the same driver fails while the first holds it", async () => {
    await expect(acquireCrossProcessInstallLock("claudeAgent")).resolves.toBe(true);
    await expect(acquireCrossProcessInstallLock("claudeAgent")).resolves.toBe(false);
  });

  it("releasing lets the next attempt succeed", async () => {
    await acquireCrossProcessInstallLock("codex");
    await releaseCrossProcessInstallLock("codex");
    await expect(acquireCrossProcessInstallLock("codex")).resolves.toBe(true);
  });

  it("different drivers never block each other", async () => {
    await expect(acquireCrossProcessInstallLock("gemini")).resolves.toBe(true);
    await expect(acquireCrossProcessInstallLock("grok")).resolves.toBe(true);
  });

  it("reclaims a lock left by a process that is no longer running", async () => {
    const dir = path.join(CROSS_PROCESS_LOCK_DIR, "claudeAgent");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "owner.json"),
      JSON.stringify({ pid: 999_999_999, startedAt: Date.now() }),
    );
    await expect(acquireCrossProcessInstallLock("claudeAgent")).resolves.toBe(true);
  });

  it("does not reclaim a fresh lock held by a process that is still alive", async () => {
    const dir = path.join(CROSS_PROCESS_LOCK_DIR, "claudeAgent");
    await mkdir(dir, { recursive: true });
    await writeFile(
      path.join(dir, "owner.json"),
      JSON.stringify({ pid: process.pid, startedAt: Date.now() }),
    );
    await expect(acquireCrossProcessInstallLock("claudeAgent")).resolves.toBe(false);
  });
});
