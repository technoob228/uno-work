import { assert, it } from "@effect/vitest";
import { Effect, Schema, SchemaTransformation } from "effect";

import { findAllRemembered } from "./rememberedRows.ts";

it.effect("a row is decoded again only when it changed", () =>
  Effect.gen(function* () {
    let decoded = 0;
    const Counted = Schema.String.pipe(
      Schema.decodeTo(
        Schema.String,
        SchemaTransformation.transform({
          decode: (value: string) => {
            decoded += 1;
            return value.toUpperCase();
          },
          encode: (value: string) => value,
        }),
      ),
    );
    let table: ReadonlyArray<{ id: string; title: string; at: number | null }> = [];
    const read = findAllRemembered({
      Result: Schema.Struct({
        id: Schema.String,
        title: Counted,
        at: Schema.NullOr(Schema.Number),
      }),
      key: "id",
      // As the database: new objects each time.
      execute: () => Effect.sync(() => table.map((row) => ({ ...row }))),
    });

    table = [
      { id: "a", title: "one", at: null },
      { id: "b", title: "two", at: 1 },
    ];
    const first = yield* read();
    assert.deepStrictEqual(first, [
      { id: "a", title: "ONE", at: null },
      { id: "b", title: "TWO", at: 1 },
    ]);
    assert.deepStrictEqual(yield* read(), first);
    assert.strictEqual(decoded, 2);

    // One changed, one new, another order.
    table = [
      { id: "c", title: "three", at: null },
      { id: "b", title: "two", at: 2 },
      { id: "a", title: "one", at: null },
    ];
    const second = yield* read();
    assert.deepStrictEqual(second, [
      { id: "c", title: "THREE", at: null },
      { id: "b", title: "TWO", at: 2 },
      { id: "a", title: "ONE", at: null },
    ]);
    assert.strictEqual(second[2], first[0]);
    assert.strictEqual(decoded, 4);

    // Gone and back again.
    table = [];
    assert.deepStrictEqual(yield* read(), []);
    table = [{ id: "a", title: "one more", at: null }];
    assert.deepStrictEqual(yield* read(), [{ id: "a", title: "ONE MORE", at: null }]);
  }),
);

it.effect("a row that can't be read fails, and is asked for again", () =>
  Effect.gen(function* () {
    let title: unknown = 5;
    const read = findAllRemembered({
      Result: Schema.Struct({ id: Schema.String, title: Schema.String }),
      key: "id",
      execute: () => Effect.sync(() => [{ id: "a", title }]),
    });
    assert.isTrue((yield* Effect.exit(read()))._tag === "Failure");
    title = "fixed";
    assert.deepStrictEqual(yield* read(), [{ id: "a", title: "fixed" }]);
  }),
);
