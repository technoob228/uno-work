/**
 * Who leads a chat that another one started: a message of that chat there
 * counts as the person's for what holds an outcome back (`chatHold.ts`).
 *
 * @module manager/chatStarter
 */
import type { OrchestrationCommandOrigin, OrchestrationThreadShell } from "@t3tools/contracts";
import { Effect } from "effect";

import { readStartedChats } from "../assistants/localAssistantStore.ts";
import { REMOTE_CHAT_ORIGIN_COMPONENT } from "../remoteComputers/remoteChatHost.ts";

/** Was a turn asked for by the very chat (or assistant) that started this one? */
export const makeIsStarter =
  (deps: {
    /** The assistant a manager token belongs to. */
    readonly assistantOfToken: (tokenId: string) => Effect.Effect<string | null>;
    /** Null: a wiring without one (tests). */
    readonly stateDir: string | null;
  }) =>
  (target: OrchestrationThreadShell | null, origin: OrchestrationCommandOrigin | undefined) =>
    Effect.gen(function* () {
      if (target === null) return false;
      if (origin?.kind === "agent") return (target.spawnedByThreadId ?? null) === origin.threadId;
      // From another computer only the chat that started it gets through (remoteChatHost.ts).
      if (origin?.kind === "system") return origin.component === REMOTE_CHAT_ORIGIN_COMPONENT;
      const { stateDir } = deps;
      if (origin?.kind !== "manager" || stateDir === null) return false;
      const assistant = yield* deps.assistantOfToken(origin.tokenId);
      if (assistant === null) return false;
      const started = yield* Effect.promise(() => readStartedChats(stateDir));
      return started.get(target.id) === assistant;
    });
