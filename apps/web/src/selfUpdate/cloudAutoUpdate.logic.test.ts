import type { EnvironmentId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  type AutoUpdateCloudCandidate,
  autoUpdateAttemptKey,
  CLOUD_AUTO_UPDATE_COOLDOWN_MS,
  CLOUD_AUTO_UPDATE_STORAGE_KEY,
  CLOUD_SELF_UPDATE_SINCE,
  isChatBusy,
  isPersonQuiet,
  PERSON_QUIET_MS,
  pickCloudsToAutoUpdate,
  readAutoUpdateAttempts,
  recordAutoUpdateAttempt,
  shouldAutoUpdateCloud,
} from "./cloudAutoUpdate.logic";
import type { SelfUpdateStatus } from "./selfUpdate";

const NOW = Date.parse("2026-12-23T12:00:00Z");
const envId = (id: string) => id as EnvironmentId;

const baseStatus = (patch: Partial<SelfUpdateStatus> = {}): SelfUpdateStatus => ({
  supported: true,
  canUpdate: true,
  currentVersion: "0.0.235",
  latestVersion: "0.0.236",
  available: true,
  state: "idle",
  step: null,
  error: null,
  fromVersion: null,
  toVersion: null,
  rolledBack: false,
  startedAt: null,
  finishedAt: null,
  workingAgents: 0,
  waiting: null,
  ...patch,
});

const candidate = (
  patch: Partial<AutoUpdateCloudCandidate> = {},
  statusPatch: Partial<SelfUpdateStatus> = {},
): AutoUpdateCloudCandidate => ({
  id: "box:1",
  environmentId: envId("env-1"),
  own: true,
  archived: false,
  online: true,
  busy: false,
  status: baseStatus(statusPatch),
  ...patch,
});

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
  };
}

describe("shouldAutoUpdateCloud", () => {
  it("picks an online own cloud below 0.0.236 with a newer version on offer", () => {
    expect(CLOUD_SELF_UPDATE_SINCE).toBe("0.0.236");
    expect(shouldAutoUpdateCloud(candidate(), { now: NOW, attempts: {} })).toEqual({
      id: "box:1",
      environmentId: envId("env-1"),
      targetVersion: "0.0.236",
    });
  });

  it("leaves a cloud where something works alone", () => {
    expect(shouldAutoUpdateCloud(candidate({ busy: true }), { now: NOW, attempts: {} })).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({}, { workingAgents: 3 }), { now: NOW, attempts: {} }),
    ).toBeNull();
  });

  it("skips clouds at 0.0.236 or newer because they update themselves on the server", () => {
    for (const currentVersion of ["0.0.236", "0.0.237", "0.1.0"]) {
      expect(
        shouldAutoUpdateCloud(candidate({}, { currentVersion, latestVersion: "0.1.1" }), {
          now: NOW,
          attempts: {},
        }),
      ).toBeNull();
    }
  });

  it("asks an older Uno Work that can't count its agents: the app's own chats say it is quiet", () => {
    const { workingAgents: _omit, ...legacy } = baseStatus({ currentVersion: "0.0.180" });
    expect(
      shouldAutoUpdateCloud(candidate({ status: legacy }), { now: NOW, attempts: {} }),
    ).not.toBeNull();
  });

  it("never wakes sleeping clouds, never touches archived, non-owned, or unsupported ones", () => {
    expect(
      shouldAutoUpdateCloud(candidate({ online: false }), { now: NOW, attempts: {} }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({ archived: true }), { now: NOW, attempts: {} }),
    ).toBeNull();
    expect(shouldAutoUpdateCloud(candidate({ own: false }), { now: NOW, attempts: {} })).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({}, { canUpdate: false }), { now: NOW, attempts: {} }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({}, { supported: false }), { now: NOW, attempts: {} }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({ status: null }), { now: NOW, attempts: {} }),
    ).toBeNull();
  });

  it("skips when no newer version is on offer, version is unknown, or an update already runs or waits", () => {
    expect(
      shouldAutoUpdateCloud(candidate({}, { available: false }), { now: NOW, attempts: {} }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({}, { latestVersion: null }), { now: NOW, attempts: {} }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(
        candidate({}, { currentVersion: "0.0.235", latestVersion: "0.0.235" }),
        {
          now: NOW,
          attempts: {},
        },
      ),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({}, { currentVersion: "nightly" }), {
        now: NOW,
        attempts: {},
      }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(candidate({}, { state: "updating", step: "Downloading" }), {
        now: NOW,
        attempts: {},
      }),
    ).toBeNull();
    expect(
      shouldAutoUpdateCloud(
        candidate(
          {},
          {
            waiting: {
              requestedAt: "2026-12-23T11:50:00Z",
              deadlineAt: "2026-12-23T12:20:00Z",
            },
          },
        ),
        { now: NOW, attempts: {} },
      ),
    ).toBeNull();
  });

  it("does not repeat when the last update to the same version failed, but tries a newer release", () => {
    expect(
      shouldAutoUpdateCloud(
        candidate(
          {},
          {
            state: "failed",
            toVersion: "0.0.236",
            latestVersion: "0.0.236",
            error: "didn't start",
          },
        ),
        { now: NOW, attempts: {} },
      ),
    ).toBeNull();

    // Failed without ever starting on the host: don't hammer it either.
    expect(
      shouldAutoUpdateCloud(
        candidate({}, { state: "failed", toVersion: null, latestVersion: "0.0.236" }),
        { now: NOW, attempts: {} },
      ),
    ).toBeNull();

    // A newer release came out after an earlier version failed: allowed.
    expect(
      shouldAutoUpdateCloud(
        candidate(
          {},
          {
            state: "failed",
            toVersion: "0.0.235",
            currentVersion: "0.0.234",
            latestVersion: "0.0.236",
          },
        ),
        { now: NOW, attempts: {} },
      ),
    ).toEqual({
      id: "box:1",
      environmentId: envId("env-1"),
      targetVersion: "0.0.236",
    });
  });

  it("enforces a 24h cooldown per computer and target version", () => {
    const key = autoUpdateAttemptKey("box:1", "0.0.236");
    expect(key).toBe("box:1:0.0.236");

    // Asked 23 hours ago for the same version -> skip.
    expect(
      shouldAutoUpdateCloud(candidate(), {
        now: NOW,
        attempts: { [key]: NOW - CLOUD_AUTO_UPDATE_COOLDOWN_MS + 60_000 },
      }),
    ).toBeNull();

    // Asked 24 hours ago -> allowed again.
    expect(
      shouldAutoUpdateCloud(candidate(), {
        now: NOW,
        attempts: { [key]: NOW - CLOUD_AUTO_UPDATE_COOLDOWN_MS },
      }),
    ).toEqual({ id: "box:1", environmentId: envId("env-1"), targetVersion: "0.0.236" });

    // A newer version arrived within 24 hours -> allowed (key carries the version).
    expect(
      shouldAutoUpdateCloud(candidate({}, { latestVersion: "0.0.237" }), {
        now: NOW,
        attempts: { [key]: NOW - 60_000 },
      }),
    ).toEqual({ id: "box:1", environmentId: envId("env-1"), targetVersion: "0.0.237" });

    // Another computer -> allowed.
    expect(
      shouldAutoUpdateCloud(candidate({ id: "box:2", environmentId: envId("env-2") }), {
        now: NOW,
        attempts: { [key]: NOW - 60_000 },
      }),
    ).toEqual({ id: "box:2", environmentId: envId("env-2"), targetVersion: "0.0.236" });
  });
});

describe("a quiet moment", () => {
  const session = (status: string, orchestrationStatus: string) =>
    ({ status, orchestrationStatus }) as never;
  const chat = {
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    session: session("ready", "ready"),
    backgroundWork: null,
  };

  it("a chat is busy while it works, asks the person, or left something running", () => {
    expect(isChatBusy(chat)).toBe(false);
    expect(isChatBusy({ ...chat, session: null })).toBe(false);
    expect(isChatBusy({ ...chat, session: session("running", "running") })).toBe(true);
    expect(isChatBusy({ ...chat, session: session("ready", "starting") })).toBe(true);
    expect(isChatBusy({ ...chat, hasPendingApprovals: true })).toBe(true);
    expect(isChatBusy({ ...chat, hasPendingUserInput: true })).toBe(true);
    expect(
      isChatBusy({ ...chat, backgroundWork: { count: 1, since: "2026-12-23T11:00:00Z" } }),
    ).toBe(true);
  });

  it("the person is quiet after a few minutes without input, counted from the opening too", () => {
    const openedAt = NOW;
    expect(isPersonQuiet({ now: NOW + PERSON_QUIET_MS - 1, openedAt, lastInputAt: null })).toBe(
      false,
    );
    expect(isPersonQuiet({ now: NOW + PERSON_QUIET_MS, openedAt, lastInputAt: null })).toBe(true);
    expect(isPersonQuiet({ now: NOW + PERSON_QUIET_MS, openedAt, lastInputAt: NOW + 1_000 })).toBe(
      false,
    );
  });
});

describe("pickCloudsToAutoUpdate and localStorage persistence", () => {
  it("picks every eligible online own cloud once and records versioned attempts in localStorage", () => {
    const storage = memoryStorage();
    const list = [
      candidate({ id: "box:1", environmentId: envId("env-1") }),
      candidate(
        { id: "box:2", environmentId: envId("env-2") },
        { currentVersion: "0.0.236", latestVersion: "0.0.237" },
      ),
      candidate(
        { id: "box:3", environmentId: envId("env-3") },
        { currentVersion: "0.0.230", latestVersion: "0.0.236" },
      ),
      candidate({ id: "box:4", environmentId: envId("env-4"), online: false }),
    ];

    const first = pickCloudsToAutoUpdate(list, {
      now: NOW,
      attempts: readAutoUpdateAttempts(storage),
    });
    expect(first).toEqual([
      { id: "box:1", environmentId: envId("env-1"), targetVersion: "0.0.236" },
      { id: "box:3", environmentId: envId("env-3"), targetVersion: "0.0.236" },
    ]);

    for (const pick of first) {
      recordAutoUpdateAttempt(pick.id, pick.targetVersion, NOW, storage);
    }
    expect(storage.data.has(CLOUD_AUTO_UPDATE_STORAGE_KEY)).toBe(true);
    expect(readAutoUpdateAttempts(storage)).toEqual({
      "box:1:0.0.236": NOW,
      "box:3:0.0.236": NOW,
    });

    // Reopening the app an hour later asks neither again.
    expect(
      pickCloudsToAutoUpdate(list, {
        now: NOW + 60 * 60_000,
        attempts: readAutoUpdateAttempts(storage),
      }),
    ).toEqual([]);
  });

  it("handles corrupt or unavailable storage safely", () => {
    const broken = {
      getItem: () => "{not-json",
      setItem: () => {
        throw new Error("quota");
      },
    };
    expect(readAutoUpdateAttempts(broken)).toEqual({});
    expect(() => recordAutoUpdateAttempt("box:1", "0.0.236", NOW, broken)).not.toThrow();
    expect(readAutoUpdateAttempts(null)).toEqual({});
  });
});
