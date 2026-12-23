/**
 * A table that is read whole again and again (every chat, some fifty places do)
 * costs little to read and a lot to decode: with 2500 chats a tenth of a second,
 * in which the server answers nobody. Between two reads hardly a row changes.
 *
 * `findAllRemembered` is `SqlSchema.findAll` that decodes a row only when its
 * columns are not the ones it decoded last time. It asks the database each time,
 * so there is nothing to invalidate.
 *
 * @module rememberedRows
 */
import { Effect, Schema } from "effect";

type Row = Readonly<Record<string, unknown>>;

const isSameRow = (a: Row, b: Row): boolean => {
  const columns = Object.keys(a);
  return (
    columns.length === Object.keys(b).length && columns.every((column) => a[column] === b[column])
  );
};

export const findAllRemembered = <Res extends Schema.Top, E, R>(options: {
  readonly Result: Res;
  /** The column that tells rows apart. */
  readonly key: string;
  readonly execute: () => Effect.Effect<ReadonlyArray<unknown>, E, R>;
}) => {
  const decode = Schema.decodeUnknownEffect(options.Result);
  let known = new Map<unknown, { readonly row: Row; readonly decoded: Res["Type"] }>();

  return (): Effect.Effect<
    ReadonlyArray<Res["Type"]>,
    E | Schema.SchemaError,
    Res["DecodingServices"] | R
  > =>
    Effect.gen(function* () {
      const rows = (yield* options.execute()) as ReadonlyArray<Row>;
      const before = known;
      const next: typeof known = new Map();
      const result: Array<Res["Type"]> = [];
      for (const row of rows) {
        const old = before.get(row[options.key]);
        const entry =
          old !== undefined && isSameRow(old.row, row) ? old : { row, decoded: yield* decode(row) };
        next.set(row[options.key], entry);
        result.push(entry.decoded);
      }
      known = next;
      return result;
    });
};
