import {
  EventId,
  ProviderDriverKind,
  ThreadId,
  TurnId,
  type ProviderRuntimeEvent,
} from "@t3tools/contracts";
import { Effect, Fiber, PubSub, Stream } from "effect";
import { describe, expect, it } from "vitest";

import {
  makePromptSuggestionStore,
  repeatsAttachmentPrompt,
  samePromptSuggestion,
} from "./promptSuggestion.ts";

const makePromptSuggestionEvent = (
  threadId: ThreadId,
  turnId: TurnId,
  text: string,
): ProviderRuntimeEvent => ({
  type: "prompt-suggestion.updated",
  eventId: EventId.make(`evt-${turnId}-${text}`),
  provider: ProviderDriverKind.make("claudeAgent"),
  createdAt: "2026-12-09T00:00:00.000Z",
  threadId,
  turnId,
  payload: { text },
});

const makeTurnStartedEvent = (threadId: ThreadId, turnId: TurnId): ProviderRuntimeEvent => ({
  type: "turn.started",
  eventId: EventId.make(`evt-start-${turnId}`),
  provider: ProviderDriverKind.make("claudeAgent"),
  createdAt: "2026-12-09T00:00:01.000Z",
  threadId,
  turnId,
  payload: {},
});

describe("repeatsAttachmentPrompt", () => {
  it("suppresses matching suggestions when the completed turn had attachments", () => {
    expect(
      repeatsAttachmentPrompt(
        { text: "Fix the bug in this screenshot", hasAttachments: true },
        "  fix the bug in this screenshot  ",
      ),
    ).toBe(true);
  });

  it("allows suggestions when the completed turn had no attachments or differs", () => {
    expect(
      repeatsAttachmentPrompt({ text: "Run the checks", hasAttachments: false }, "Run the checks"),
    ).toBe(false);
    expect(
      repeatsAttachmentPrompt(
        { text: "Fix the bug in this screenshot", hasAttachments: true },
        "Run the unit tests",
      ),
    ).toBe(false);
  });
});

describe("samePromptSuggestion", () => {
  it("compares null and turnId/text structurally", () => {
    const turnId = TurnId.make("turn-1");
    expect(samePromptSuggestion(null, null)).toBe(true);
    expect(samePromptSuggestion({ turnId, text: "Run tests" }, null)).toBe(false);
    expect(samePromptSuggestion({ turnId, text: "Run tests" }, { turnId, text: "Run tests" })).toBe(
      true,
    );
    expect(
      samePromptSuggestion({ turnId, text: "Run tests" }, { turnId, text: "Push the branch" }),
    ).toBe(false);
  });
});

describe("makePromptSuggestionStore", () => {
  it("streams suggestions per thread, clears on turn.started, and isolates other threads", async () => {
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const pubsub = yield* PubSub.unbounded<ProviderRuntimeEvent>();
          const store = yield* makePromptSuggestionStore(Stream.fromPubSub(pubsub));

          const threadA = ThreadId.make("thread-a");
          const threadB = ThreadId.make("thread-b");
          const turn1 = TurnId.make("turn-1");
          const turn2 = TurnId.make("turn-2");

          // Wait a tick for the store's subscriber fiber to attach to the PubSub.
          yield* Effect.yieldNow;

          const collectedFiber = yield* Stream.take(store.subscribe(threadA), 3).pipe(
            Stream.runCollect,
            Effect.forkChild,
          );
          yield* Effect.yieldNow;

          // Unrelated thread must not wake threadA's stream.
          yield* PubSub.publish(pubsub, makePromptSuggestionEvent(threadB, turn1, "Other thread"));
          yield* PubSub.publish(
            pubsub,
            makePromptSuggestionEvent(threadA, turn1, "Run the checks"),
          );
          yield* Effect.yieldNow;
          yield* PubSub.publish(pubsub, makeTurnStartedEvent(threadA, turn2));

          const values = Array.from(yield* Fiber.join(collectedFiber));
          expect(values).toEqual([null, { turnId: turn1, text: "Run the checks" }, null]);
        }),
      ),
    );
  });
});
