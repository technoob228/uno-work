import { describe, expect, it } from "vitest";

import type { SidebarThreadSummary } from "../../../types";
import { finishedBefore } from "./pickupFinished";
import type { PickupPlan } from "./pickupPlan";

const NOW = "2026-12-24T12:00:00.000Z";

const chat = (id: string, patch: Partial<SidebarThreadSummary> = {}) =>
  ({
    id,
    environmentId: "cloud",
    projectId: "project-1",
    title: id,
    interactionMode: "default",
    session: null,
    createdAt: "2026-12-23T08:00:00.000Z",
    archivedAt: null,
    latestTurn: {
      turnId: `turn-${id}`,
      state: "completed",
      requestedAt: "2026-12-23T08:00:00.000Z",
      startedAt: "2026-12-23T08:00:00.000Z",
      completedAt: "2026-12-23T09:00:00.000Z",
      assistantMessageId: null,
    },
    latestUserMessageAt: "2026-12-23T08:00:00.000Z",
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...patch,
  }) as unknown as SidebarThreadSummary;

const PLAN = {
  bots: [{ chats: [{ key: "cloud:asks" }, { key: "cloud:kept" }] }],
  projects: [],
  plansWaiting: 0,
} as unknown as PickupPlan;

describe("chats that had finished before the press", () => {
  it("stop asking for a look", () => {
    expect(finishedBefore([chat("done")], PLAN, NOW).map((one) => one.id)).toEqual(["done"]);
  });

  it("not those the bots take, or that stay with the person, or that wait for an answer", () => {
    const others = [
      chat("asks"),
      chat("kept"),
      chat("led", { handler: { kind: "bot", botId: "shop" } } as never),
      chat("allow", { hasPendingApprovals: true }),
      chat("seen", { readAt: "2026-12-23T10:00:00.000Z" }),
      chat("archived", { archivedAt: "2026-12-23T10:00:00.000Z" }),
    ];
    expect(finishedBefore(others, PLAN, NOW)).toEqual([]);
  });
});
