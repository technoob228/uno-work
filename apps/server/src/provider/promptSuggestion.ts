/**
 * Prompt suggestions — shared prompt-filtering helpers, Codex sample prompt,
 * and an unpersisted in-memory store for each thread's latest predicted next prompt.
 *
 * Adapted from upstream T3 Code (#28047, #37292, #46759).
 *
 * @module provider/promptSuggestion
 */
import type {
  OrchestrationPromptSuggestion,
  ProviderRuntimeEvent,
  ThreadId,
} from "@t3tools/contracts";
import { Context, Effect, Layer, Stream, SubscriptionRef } from "effect";

import { ProviderService } from "./Services/ProviderService.ts";

/** Suggestions outlive their sessions, so keep only the most recently updated threads. */
const MAX_PROMPT_SUGGESTIONS = 256;

export const CODEX_PROMPT_SUGGESTION_PROMPT =
  "Predict the next message the user will send in this conversation. Reply with only that message, written as the user would type it, in under 20 words. Do not use tools. If there is no clear next step, reply with nothing.";

export interface CompletedTurnPromptSummary {
  readonly text: string;
  readonly hasAttachments: boolean;
}

/**
 * Accepting a suggestion inserts only text, so repeating a turn's prompt that
 * originally carried attachments would drop those attachments.
 */
export function repeatsAttachmentPrompt(
  turn: CompletedTurnPromptSummary,
  suggestion: string,
): boolean {
  return turn.hasAttachments && turn.text.trim().toLowerCase() === suggestion.trim().toLowerCase();
}

export function samePromptSuggestion(
  left: OrchestrationPromptSuggestion,
  right: OrchestrationPromptSuggestion,
): boolean {
  if (left === right) return true;
  if (left === null || right === null) return false;
  return left.turnId === right.turnId && left.text === right.text;
}

export interface PromptSuggestionStoreShape {
  /** The thread's latest predicted next prompt, then each replacement. */
  readonly subscribe: (threadId: ThreadId) => Stream.Stream<OrchestrationPromptSuggestion>;
}

export class PromptSuggestionStore extends Context.Service<
  PromptSuggestionStore,
  PromptSuggestionStoreShape
>()("t3/provider/PromptSuggestionStore") {}

export const makePromptSuggestionStore = (
  events: Stream.Stream<ProviderRuntimeEvent>,
): Effect.Effect<PromptSuggestionStoreShape, never, import("effect/Scope").Scope> =>
  Effect.gen(function* () {
    const store = yield* SubscriptionRef.make<
      ReadonlyMap<ThreadId, NonNullable<OrchestrationPromptSuggestion>>
    >(new Map());

    yield* Stream.runForEach(events, (event) => {
      if (event.type === "prompt-suggestion.updated" && event.turnId !== undefined) {
        const turnId = event.turnId;
        const text = event.payload.text.trim();
        if (text.length === 0) return Effect.void;
        return SubscriptionRef.update(store, (current) => {
          const next = new Map(current);
          next.delete(event.threadId);
          next.set(event.threadId, { turnId, text });
          for (const threadId of next.keys()) {
            if (next.size <= MAX_PROMPT_SUGGESTIONS) break;
            next.delete(threadId);
          }
          return next;
        });
      }
      if (event.type === "turn.started") {
        return SubscriptionRef.update(store, (current) => {
          if (!current.has(event.threadId)) return current;
          const next = new Map(current);
          next.delete(event.threadId);
          return next;
        });
      }
      return Effect.void;
    }).pipe(Effect.forkScoped);

    const subscribe: PromptSuggestionStoreShape["subscribe"] = (threadId) =>
      SubscriptionRef.changes(store).pipe(
        Stream.map((entries) => entries.get(threadId) ?? null),
        Stream.changesWith(samePromptSuggestion),
      );

    return { subscribe };
  });

export const PromptSuggestionStoreLive = Layer.effect(
  PromptSuggestionStore,
  Effect.gen(function* () {
    const providerService = yield* ProviderService;
    return yield* makePromptSuggestionStore(providerService.streamEvents);
  }),
);
