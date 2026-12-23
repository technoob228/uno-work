import type { BridgeToolApprovalRequestEvent, EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("react", () => ({
  useSyncExternalStore: (_subscribe: unknown, getSnapshot: () => unknown) => getSnapshot(),
}));

import {
  addToolApproval,
  markEnvironmentToolApprovalsExpired,
  markToolApprovalExpired,
  removeToolApproval,
  useToolApprovals,
} from "./toolApprovalStore";

const ENV_A = "env-a" as EnvironmentId;
const ENV_B = "env-b" as EnvironmentId;

const approvalEvent = (
  requestId: string,
  responseToken: string,
  sequence = 1,
): BridgeToolApprovalRequestEvent => ({
  version: 1,
  type: "toolApprovalRequest",
  sequence,
  requestId,
  responseToken,
  tool: "mail_send",
  title: "Send an email to team@example.com",
  sensitive: false,
  context: { threadId: "thread-1" },
});

afterEach(() => {
  for (const entry of useToolApprovals()) {
    removeToolApproval(entry.event.requestId);
  }
});

describe("toolApprovalStore across server restarts", () => {
  it("replaces a stale responseToken when a restarted server restores the same requestId", () => {
    addToolApproval({ event: approvalEvent("req-1", "old-token", 5), environmentId: ENV_A });
    addToolApproval({ event: approvalEvent("req-1", "new-token", 1), environmentId: ENV_A });

    const entries = useToolApprovals();
    expect(entries).toHaveLength(1);
    expect(entries[0]?.event.responseToken).toBe("new-token");
  });

  it("marks unconfirmed approvals for a reconnected environment as expired without touching others", () => {
    addToolApproval({ event: approvalEvent("req-lost", "tok-1", 1), environmentId: ENV_A });
    addToolApproval({ event: approvalEvent("req-kept", "tok-2", 2), environmentId: ENV_A });
    addToolApproval({ event: approvalEvent("req-other", "tok-3", 1), environmentId: ENV_B });

    markEnvironmentToolApprovalsExpired(ENV_A, new Set(["req-kept"]));

    const byId = new Map(useToolApprovals().map((entry) => [entry.event.requestId, entry]));
    expect(byId.get("req-lost")?.expired).toBe(true);
    expect(byId.get("req-kept")?.expired).not.toBe(true);
    expect(byId.get("req-other")?.expired).not.toBe(true);

    // A late restore with a fresh token brings the card back to active.
    addToolApproval({ event: approvalEvent("req-lost", "fresh-tok", 1), environmentId: ENV_A });
    const restored = useToolApprovals().find((e) => e.event.requestId === "req-lost");
    expect(restored?.expired).not.toBe(true);
    expect(restored?.event.responseToken).toBe("fresh-tok");
  });

  it("marks a single approval as expired on 404 without removing it silently", () => {
    addToolApproval({ event: approvalEvent("req-404", "tok-1", 1), environmentId: ENV_A });
    markToolApprovalExpired("req-404");

    const entry = useToolApprovals().find((e) => e.event.requestId === "req-404");
    expect(entry).toBeDefined();
    expect(entry?.expired).toBe(true);
  });
});
