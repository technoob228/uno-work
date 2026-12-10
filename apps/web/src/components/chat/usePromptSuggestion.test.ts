import { TurnId, type OrchestrationLatestTurn } from "@t3tools/contracts";
import { describe, expect, it } from "vitest";

import { offeredPromptSuggestion, promptSuggestionToAccept } from "./usePromptSuggestion";

const makeTurn = (
  turnId: string,
  state: OrchestrationLatestTurn["state"],
): OrchestrationLatestTurn => ({
  turnId: TurnId.make(turnId),
  state,
  requestedAt: "2026-12-09T00:00:00.000Z",
  startedAt: "2026-12-09T00:00:01.000Z",
  completedAt: state === "completed" ? "2026-12-09T00:00:05.000Z" : null,
  assistantMessageId: null,
});

describe("offeredPromptSuggestion", () => {
  it("offers the suggestion only for the latest completed turn", () => {
    const turnId = TurnId.make("turn-1");
    const suggestion = { turnId, text: "Run the checks" };

    expect(offeredPromptSuggestion(suggestion, makeTurn("turn-1", "completed"))).toEqual(
      suggestion,
    );
    expect(offeredPromptSuggestion(suggestion, makeTurn("turn-1", "running"))).toBeNull();
    expect(offeredPromptSuggestion(suggestion, makeTurn("turn-1", "error"))).toBeNull();
    expect(offeredPromptSuggestion(suggestion, makeTurn("turn-2", "completed"))).toBeNull();
    expect(offeredPromptSuggestion(suggestion, null)).toBeNull();
    expect(offeredPromptSuggestion(null, makeTurn("turn-1", "completed"))).toBeNull();
  });
});

describe("promptSuggestionToAccept", () => {
  it("accepts only when the draft is empty", () => {
    expect(promptSuggestionToAccept("Run the checks", "")).toBe("Run the checks");
    expect(promptSuggestionToAccept("Run the checks", "a")).toBeNull();
    expect(promptSuggestionToAccept(null, "")).toBeNull();
  });
});
