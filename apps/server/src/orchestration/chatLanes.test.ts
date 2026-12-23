import { it } from "@effect/vitest";
import { Deferred, Effect } from "effect";
import { describe, expect } from "vitest";

import { makeChatLanes } from "./chatLanes.ts";

interface Item {
  readonly chat: string;
  readonly kind: "start" | "stop" | "answer";
  readonly id: string;
}

const item = (chat: string, kind: Item["kind"], id: string): Item => ({ chat, kind, id });

const makeLanes = (work: (item: Item) => Effect.Effect<void, Error>) =>
  Effect.gen(function* () {
    const log: string[] = [];
    const lanes = yield* makeChatLanes<Item, Error, never>({
      keyOf: (entry) => entry.chat,
      process: (entry, { cancelled }) =>
        Effect.sync(() =>
          log.push(`${entry.id} begins${cancelled > 0 ? ` (-${cancelled})` : ""}`),
        ).pipe(
          Effect.andThen(work(entry)),
          Effect.andThen(Effect.sync(() => log.push(`${entry.id} ends`))),
          Effect.asVoid,
        ),
      cancels: (entry) => entry.kind === "stop",
      cancellable: (entry) => entry.kind === "start",
      onDropped: (entry) => Effect.sync(() => void log.push(`${entry.id} dropped`)),
      onFailure: (entry) => Effect.sync(() => void log.push(`${entry.id} failed`)),
    });
    return { lanes, log };
  });

describe("chat lanes", () => {
  it.live("a chat that hangs holds only itself, and its Stop gets through", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { lanes, log } = yield* makeLanes((entry) =>
          entry.id === "hung" ? Effect.never : Effect.void,
        );
        yield* lanes.enqueue(item("a", "start", "hung"));
        yield* lanes.enqueue(item("a", "answer", "answer"));
        yield* lanes.enqueue(item("a", "start", "waiting"));
        yield* lanes.enqueue(item("b", "start", "other"));
        yield* Effect.sleep("20 millis");
        expect(log).toEqual(["hung begins", "other begins", "other ends"]);

        yield* lanes.enqueue(item("a", "stop", "stop"));
        yield* lanes.enqueue(item("a", "start", "next"));
        yield* lanes.drain.pipe(Effect.timeout("2 seconds"));
        expect(log.slice(3)).toEqual([
          "waiting dropped",
          "answer begins",
          "answer ends",
          "stop begins (-2)",
          "stop ends",
          "next begins",
          "next ends",
        ]);
      }),
    ),
  );

  it.live("an item that fails, breaks or is interrupted from inside ends alone", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { lanes, log } = yield* makeLanes((entry) =>
          entry.id === "fails"
            ? Effect.fail(new Error("no"))
            : entry.id === "breaks"
              ? Effect.die(new Error("bug"))
              : entry.id === "interrupted"
                ? Effect.interrupt
                : Effect.void,
        );
        for (const id of ["fails", "breaks", "interrupted", "fine"]) {
          yield* lanes.enqueue(item("a", "start", id));
        }
        yield* lanes.drain.pipe(Effect.timeout("2 seconds"));
        expect(log.filter((line) => !line.endsWith("begins"))).toEqual([
          "fails failed",
          "breaks failed",
          "interrupted failed",
          "fine ends",
        ]);
      }),
    ),
  );

  it.live("keeps the order within a chat and drains only when all is done", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const gate = yield* Deferred.make<void>();
        const { lanes, log } = yield* makeLanes((entry) =>
          entry.id === "1" ? Deferred.await(gate) : Effect.void,
        );
        for (const id of ["1", "2", "3"]) yield* lanes.enqueue(item("a", "answer", id));
        const early = yield* lanes.drain.pipe(Effect.timeoutOption("20 millis"));
        expect(early._tag).toBe("None");
        yield* Deferred.succeed(gate, undefined);
        yield* lanes.drain;
        expect(log.filter((line) => line.endsWith("ends"))).toEqual(["1 ends", "2 ends", "3 ends"]);
      }),
    ),
  );

  it.live("says nothing about its items when it is shut down itself", () =>
    Effect.gen(function* () {
      const seen = yield* Effect.scoped(
        Effect.gen(function* () {
          const { lanes, log } = yield* makeLanes(() => Effect.never);
          yield* lanes.enqueue(item("a", "start", "working"));
          yield* Effect.sleep("10 millis");
          return log;
        }),
      );
      yield* Effect.sleep("10 millis");
      expect(seen).toEqual(["working begins"]);
    }),
  );
});
