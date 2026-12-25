import { ASSISTANT_PROJECT_ID } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import type { SidebarThreadSummary } from "../../../types";
import { chatsForBots } from "./pickupOffer";

const NOW = Date.parse("2026-12-24T12:00:00Z");
const daysAgo = (days: number) => new Date(NOW - days * 86_400_000).toISOString();

const chat = (days: number, more: Partial<SidebarThreadSummary> = {}): SidebarThreadSummary =>
  ({
    id: "c",
    environmentId: "env",
    projectId: "p",
    title: "Chat",
    interactionMode: "default",
    session: null,
    createdAt: daysAgo(60),
    updatedAt: daysAgo(days),
    archivedAt: null,
    pinnedAt: null,
    latestTurn: null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
    ...more,
  }) as SidebarThreadSummary;

const asks = { hasPendingApprovals: true };

describe("the line that offers open chats to the bots", () => {
  it("shows while something waits, goes on or has just broken off", () => {
    expect(chatsForBots([chat(1, asks)], NOW)).toBe(true);
    const session = { status: "error", orchestrationStatus: "error", lastError: "boom" };
    const failed = { session: session as unknown as SidebarThreadSummary["session"] };
    expect(chatsForBots([chat(1, failed)], NOW)).toBe(true);
    expect(chatsForBots([chat(5, failed)], NOW)).toBe(false);
    expect(chatsForBots([chat(1)], NOW)).toBe(false);
    expect(chatsForBots([chat(30, asks)], NOW)).toBe(false);
  });

  it("not for chats of agents and assistants, and not once a bot leads one", () => {
    expect(chatsForBots([chat(1, { ...asks, startedBy: "agent" })], NOW)).toBe(false);
    expect(chatsForBots([chat(1, { ...asks, projectId: ASSISTANT_PROJECT_ID })], NOW)).toBe(false);
    const handler = { threadId: "bot:shop", kind: "bot", botId: "shop", handedAt: daysAgo(1) };
    const led = chat(1, { handler: handler as unknown as SidebarThreadSummary["handler"] });
    expect(chatsForBots([chat(1, asks), led], NOW)).toBe(false);
  });
});
