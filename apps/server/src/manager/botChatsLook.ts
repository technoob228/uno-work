/**
 * Whether any chat of this computer is with a bot, without reading the whole
 * chat list every second: that read costs a quarter of a second on a computer
 * with thousands of chats. A handed, archived or deleted chat asks for a fresh
 * look at once, so the time limit is only the safety net.
 *
 * @module botChatsLook
 */
import type { OrchestrationEvent, OrchestrationThreadShell } from "@t3tools/contracts";
import { Effect, Ref } from "effect";

const LOOK_EVERY_MS = 60_000;

/** "paused": every chat with a bot is one the person took over for now. */
export type BotChats = "active" | "paused" | "none";

export const botChatsOf = (threads: ReadonlyArray<OrchestrationThreadShell>): BotChats => {
  const withBot = threads.filter(
    (thread) => thread.archivedAt === null && thread.handler?.kind === "bot",
  );
  if (withBot.length === 0) return "none";
  return withBot.every((thread) => thread.handler?.pausedByHuman === true) ? "paused" : "active";
};

export const makeBotChatsLook = (
  readThreads: Effect.Effect<ReadonlyArray<OrchestrationThreadShell>>,
) =>
  Effect.gen(function* () {
    /** As of `atMs`; null asks for a fresh look. */
    const knownRef = yield* Ref.make<{ readonly atMs: number; readonly chats: BotChats } | null>(
      null,
    );

    const look = (nowMs: number): Effect.Effect<BotChats> =>
      Effect.gen(function* () {
        const known = yield* Ref.get(knownRef);
        if (known !== null && nowMs - known.atMs < LOOK_EVERY_MS) return known.chats;
        // Marked before the read: an event during it still asks for another look.
        yield* Ref.set(knownRef, { atMs: nowMs, chats: known?.chats ?? "none" });
        const chats = botChatsOf(yield* readThreads);
        yield* Ref.update(knownRef, (now) => (now === null ? null : { atMs: nowMs, chats }));
        return chats;
      });

    const noteEvent = (event: OrchestrationEvent): Effect.Effect<void> =>
      event.type === "thread.handler-changed" ||
      event.type === "thread.archived" ||
      event.type === "thread.unarchived" ||
      event.type === "thread.deleted"
        ? Ref.set(knownRef, null)
        : Effect.void;

    return { look, noteEvent };
  });
