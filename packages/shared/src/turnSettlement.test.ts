import { TurnId } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { settleLatestTurn, settleTurnsAfterSession } from "./turnSettlement.ts";

const turn = TurnId.make("turn");

describe("settleTurnsAfterSession", () => {
  it("leaves turns alone while one starts or is about to be retried", () => {
    expect(settleTurnsAfterSession({ status: "starting", activeTurnId: null })).toBeNull();
    expect(settleTurnsAfterSession({ status: "running", activeTurnId: null })).toBeNull();
  });

  it("keeps the turn the session runs", () => {
    expect(settleTurnsAfterSession({ status: "running", activeTurnId: turn })?.except).toBe(turn);
    // An error in the middle of a turn the agent goes on with.
    expect(settleTurnsAfterSession({ status: "error", activeTurnId: turn })?.except).toBe(turn);
  });

  it("closes the rest by how the session ended", () => {
    const stateAfter = (status: "ready" | "idle" | "error" | "stopped" | "interrupted") =>
      settleTurnsAfterSession({ status, activeTurnId: null })?.state;
    expect(stateAfter("ready")).toBe("completed");
    expect(stateAfter("idle")).toBe("completed");
    expect(stateAfter("error")).toBe("error");
    expect(stateAfter("stopped")).toBe("interrupted");
    expect(stateAfter("interrupted")).toBe("interrupted");
    // An agent that was stopped runs nothing, whatever the session still names.
    expect(settleTurnsAfterSession({ status: "stopped", activeTurnId: turn })?.except).toBeNull();
  });
});

describe("settleLatestTurn", () => {
  const at = "2026-12-23T01:00:00.000Z";
  const running = {
    turnId: turn,
    state: "running" as const,
    requestedAt: "2026-12-23T00:59:00.000Z",
    startedAt: "2026-12-23T00:59:00.000Z",
    completedAt: null,
    assistantMessageId: null,
  };

  it("closes the turn the session has left, and only once", () => {
    const ended = settleLatestTurn(running, { status: "ready", activeTurnId: null, updatedAt: at });
    expect(ended).toMatchObject({ state: "completed", completedAt: at });
    const later = { status: "stopped" as const, activeTurnId: null, updatedAt: "2026-12-24" };
    expect(settleLatestTurn(ended, later)).toBe(ended);
  });

  it("keeps the turn that runs", () => {
    const session = { status: "running" as const, activeTurnId: turn, updatedAt: at };
    expect(settleLatestTurn(running, session)).toBe(running);
  });
});
