/**
 * Who leads a chat besides the person: the chat that started it, and the one
 * the person handed it to ("Hand to…", a bot). Their messages there count as
 * the person's for what holds an outcome back (`chatHold.ts`).
 *
 * @module manager/chatStarter
 */
import type { OrchestrationCommandOrigin, OrchestrationThreadShell } from "@t3tools/contracts";
import { Effect } from "effect";

import { readStartedChats } from "../assistants/localAssistantStore.ts";
import { REMOTE_CHAT_ORIGIN_COMPONENT } from "../remoteComputers/remoteChatHost.ts";

/** What a Bot 2.0 handler writes comes as this (`botHandedHttp.ts`: of the chat's own bot only). */
const BOT_HANDED_ORIGIN_COMPONENT = "bot-handed";

/** Was a turn asked for by the very chat (or assistant) that started or handles this one? */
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
      const handler = target.handler ?? null;
      if (origin?.kind === "agent") {
        return (
          target.spawnedByThreadId === origin.threadId ||
          // A handler on another computer has an id of that computer.
          (handler !== null && !handler.computer && handler.threadId === origin.threadId)
        );
      }
      if (origin?.kind === "system") {
        return (
          // From another computer only the chat that started it gets through (remoteChatHost.ts).
          origin.component === REMOTE_CHAT_ORIGIN_COMPONENT ||
          (origin.component === BOT_HANDED_ORIGIN_COMPONENT && handler?.kind === "bot")
        );
      }
      const { stateDir } = deps;
      if (origin?.kind !== "manager" || stateDir === null) return false;
      const assistant = yield* deps.assistantOfToken(origin.tokenId);
      if (assistant === null) return false;
      const started = yield* Effect.promise(() => readStartedChats(stateDir));
      return started.get(target.id) === assistant;
    });
