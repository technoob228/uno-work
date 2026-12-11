import type { ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import {
  AUTO_OFFLOAD_MAX_CHATS,
  selectCloudWorkspaceThreadsForComputer,
  selectThreadsForAutoOffload,
  type OffloadCandidateThread,
} from "./autoOffload.logic";
import { useLifecycle } from "./store";

const NOW = Date.parse("2026-12-10T22:00:00.000Z");

function makeThread(
  id: string,
  overrides: Partial<OffloadCandidateThread> = {},
): OffloadCandidateThread {
  return {
    id: id as ThreadId,
    projectId: "proj-1" as ProjectId,
    archivedAt: null,
    updatedAt: "2026-12-10T21:55:00.000Z",
    isRunning: false,
    ...overrides,
  };
}

describe("autoOffload logic", () => {
  it("keeps autoOffloadToCloud disabled by default", () => {
    expect(useLifecycle.getState().autoOffloadToCloud).toBe(false);
  });

  it("prioritizes running chats, excludes archived/assistant/stale/already-offloaded chats, and caps batch size", () => {
    const picked = selectThreadsForAutoOffload({
      nowMs: NOW,
      alreadyOffloaded: new Set(["already"]),
      threads: [
        makeThread("archived", { archivedAt: "2026-12-10T21:59:00.000Z" }),
        makeThread("bot-chat", { projectId: "assistant-home" as ProjectId }),
        makeThread("stale", { updatedAt: "2026-12-10T10:00:00.000Z" }),
        makeThread("already", { isRunning: true }),
        makeThread("recent-1", { updatedAt: "2026-12-10T21:50:00.000Z" }),
        makeThread("recent-2", { updatedAt: "2026-12-10T21:59:00.000Z" }),
        makeThread("running-old", { updatedAt: "2026-12-10T12:00:00.000Z", isRunning: true }),
        makeThread("recent-3", { updatedAt: "2026-12-10T21:58:00.000Z" }),
      ],
    });
    expect(picked).toHaveLength(AUTO_OFFLOAD_MAX_CHATS);
    expect(picked.map((t) => t.id)).toEqual(["running-old", "recent-2", "recent-3"]);
  });

  it("selects only cloud-hosted threads whose workspace runs on the suspending computer", () => {
    const picked = selectCloudWorkspaceThreadsForComputer({
      nowMs: NOW,
      localComputerId: "mac-1",
      alreadyOffloaded: new Set(),
      projectsById: {
        "proj-mac": { id: "proj-mac" as ProjectId, computerComputerId: "mac-1" },
        "proj-other": { id: "proj-other" as ProjectId, computerComputerId: "mac-2" },
        "proj-cloud": { id: "proj-cloud" as ProjectId, computerComputerId: null },
      },
      threads: [
        makeThread("t-mac", { projectId: "proj-mac" as ProjectId, isRunning: true }),
        makeThread("t-other", { projectId: "proj-other" as ProjectId, isRunning: true }),
        makeThread("t-cloud", { projectId: "proj-cloud" as ProjectId, isRunning: true }),
      ],
    });
    expect(picked.map((t) => t.id)).toEqual(["t-mac"]);
  });
});
