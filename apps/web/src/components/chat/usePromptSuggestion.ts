import type {
  EnvironmentId,
  OrchestrationLatestTurn,
  OrchestrationPromptSuggestion,
  TurnId,
} from "@t3tools/contracts";
import { useCallback, useEffect, useState, useSyncExternalStore } from "react";

import { readEnvironmentApi } from "../../environmentApi";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime";
import { useEnvironmentSettings } from "../../environments/settings/serverSettings";
import type { Thread } from "../../types";

// Dismissed suggestions, keyed by environment and turn, shared by every mounted composer and kept
// across remounts. Turn ids can repeat across environments.
let dismissedKeys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();
const subscribeDismissed = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
const readDismissed = () => dismissedKeys;
const dismissKey = (environmentId: EnvironmentId, turnId: TurnId) =>
  `${environmentId}\u0000${turnId}`;

/** Reset dismissed prompt suggestions (for tests). */
export function resetDismissedPromptSuggestionsForTest(): void {
  dismissedKeys = new Set();
  for (const listener of listeners) listener();
}

/**
 * The suggestion while the turn that produced it is still the thread's latest completed turn.
 */
export function offeredPromptSuggestion(
  suggestion: OrchestrationPromptSuggestion | undefined,
  latestTurn: OrchestrationLatestTurn | null | undefined,
): NonNullable<OrchestrationPromptSuggestion> | null {
  return suggestion &&
    latestTurn != null &&
    latestTurn.turnId === suggestion.turnId &&
    latestTurn.state === "completed"
    ? suggestion
    : null;
}

/**
 * The suggestion to insert when Tab, Right Arrow, or the hint accepts it. The hint unmounts a
 * render after typing starts, so a late accept must not prepend the suggestion to a draft that
 * already has text.
 */
export function promptSuggestionToAccept(suggestion: string | null, draft: string): string | null {
  return draft.length === 0 ? suggestion : null;
}

/**
 * The provider's predicted next prompt, while the turn that produced it is the thread's latest
 * completed turn and Escape has not dismissed it.
 */
export function usePromptSuggestion(
  environmentId: EnvironmentId | null,
  thread: Pick<Thread, "id" | "latestTurn"> | undefined,
): { readonly suggestion: string | null; readonly dismiss: () => void } {
  // Older servers decode the missing setting as false, so true also proves the RPC method exists.
  const enabled = useEnvironmentSettings(environmentId)?.promptSuggestionsEnabled === true;
  const savedConnectionState = useSavedEnvironmentRuntimeStore((state) =>
    environmentId ? state.byId[environmentId]?.connectionState : undefined,
  );
  const threadId = thread?.id ?? null;
  const hasLatestTurn = thread?.latestTurn != null;
  const [rawSuggestion, setRawSuggestion] = useState<OrchestrationPromptSuggestion>(null);

  useEffect(() => {
    if (!enabled || !environmentId || !threadId || !hasLatestTurn) {
      setRawSuggestion(null);
      return;
    }
    const subscribe = readEnvironmentApi(environmentId)?.orchestration.subscribePromptSuggestion;
    if (!subscribe) {
      setRawSuggestion(null);
      return;
    }
    let active = true;
    setRawSuggestion(null);
    const unsubscribe = subscribe({ threadId }, (next) => {
      if (active) setRawSuggestion(next);
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [enabled, environmentId, hasLatestTurn, savedConnectionState, threadId]);

  const dismissed = useSyncExternalStore(subscribeDismissed, readDismissed);
  const offered = enabled ? offeredPromptSuggestion(rawSuggestion, thread?.latestTurn) : null;
  const dismiss = useCallback(() => {
    if (!environmentId || offered === null) return;
    dismissedKeys = new Set(dismissedKeys).add(dismissKey(environmentId, offered.turnId));
    for (const listener of listeners) listener();
  }, [environmentId, offered]);

  return {
    suggestion:
      environmentId && offered && !dismissed.has(dismissKey(environmentId, offered.turnId))
        ? offered.text
        : null,
    dismiss,
  };
}
