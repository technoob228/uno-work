/**
 * How agents start on one computer: one per chat, a few at once, and none for
 * ever.
 *
 * - One per chat: a message that finds its session gone opens it again while
 *   the chat's queue, already at the next message, starts one too. Each saw no
 *   agent, and the chat had two, the first with a message nobody saw answered.
 * - A few at once: chats don't wait for each other (chatLanes.ts), so fifty of
 *   them may ask for their agent together. A start is heavy for seconds, then
 *   it only waits for the agent's answer: a slot is given back after
 *   `SLOT_HOLD`, so agents that hang at their start can't take every slot.
 */
import { availableParallelism } from "node:os";

import { Duration, Effect, Semaphore } from "effect";

import { ProviderAdapterRequestError } from "./Errors.ts";

const SLOT_HOLD = Duration.seconds(15);
/** Resuming a very long chat, or a first run that downloads, takes minutes at worst. */
export const SESSION_START_LIMIT = Duration.minutes(5);

export const defaultStartSlots = (cores = availableParallelism()): number =>
  Math.max(2, Math.min(8, cores));

export const makeSessionStarts = (
  options: {
    readonly slots?: number;
    readonly hold?: Duration.Duration;
    readonly limit?: Duration.Duration;
  } = {},
) =>
  Effect.gen(function* () {
    const slots = yield* Semaphore.make(options.slots ?? defaultStartSlots());
    const hold = options.hold ?? SLOT_HOLD;
    const limit = options.limit ?? SESSION_START_LIMIT;
    const chats = new Map<string, { readonly lock: Semaphore.Semaphore; users: number }>();

    /** `use` alone among the starts of this chat. */
    const alone = <A, E, R>(threadId: string, use: Effect.Effect<A, E, R>) =>
      Effect.suspend(() => {
        const chat = chats.get(threadId) ?? { lock: Semaphore.makeUnsafe(1), users: 0 };
        chats.set(threadId, chat);
        chat.users += 1;
        return chat.lock
          .withPermits(1)(use)
          .pipe(
            Effect.ensuring(
              Effect.sync(() => {
                chat.users -= 1;
                if (chat.users === 0) chats.delete(threadId);
              }),
            ),
          );
      });

    /** One start of an agent: `provider` is the name the error is filed under. */
    const bounded = <A, E, R>(provider: string, start: Effect.Effect<A, E, R>) =>
      Effect.scoped(
        Effect.gen(function* () {
          let held = true;
          const giveBack = Effect.suspend(() => {
            if (!held) return Effect.void;
            held = false;
            return Effect.asVoid(slots.release(1));
          });
          yield* Effect.acquireRelease(slots.take(1), () => giveBack, { interruptible: true });
          yield* Effect.sleep(hold).pipe(Effect.andThen(giveBack), Effect.forkScoped);
          return yield* start.pipe(
            Effect.timeoutOrElse({
              duration: limit,
              orElse: () =>
                Effect.fail(
                  new ProviderAdapterRequestError({
                    provider,
                    method: "session/start",
                    detail: `The agent didn't start in ${Duration.toMinutes(limit)} minutes. Send your message again to retry.`,
                  }),
                ),
            }),
          );
        }),
      );

    return { alone, bounded };
  });
