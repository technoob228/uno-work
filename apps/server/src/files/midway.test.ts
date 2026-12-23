/** Several files moved or deleted at once, and it stops at one of them. */
import fs from "node:fs";
import os from "node:os";
import nodePath from "node:path";

import { assert, it } from "@effect/vitest";
import { Context, Effect, Layer } from "effect";

import { FileSharesRepositoryLive } from "../persistence/Layers/FileShares.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { FilesService, makeFilesService } from "./FilesService.ts";

const settingsLayer = Layer.mock(ServerSettingsService)({
  getSettings: Effect.succeed({ uno: { apiKey: "" } } as never),
});

const fixture = Effect.gen(function* () {
  const home = fs.realpathSync(fs.mkdtempSync(nodePath.join(os.tmpdir(), "uno-files-midway-")));
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      fs.chmodSync(nodePath.join(home, "locked"), 0o755);
      fs.rmSync(home, { recursive: true, force: true });
    }),
  );
  for (const folder of ["from", "to", "locked"]) fs.mkdirSync(nodePath.join(home, folder));
  for (const file of ["from/a.txt", "from/b.txt", "from/c.txt", "to/b.txt", "locked/b.txt"]) {
    fs.writeFileSync(nodePath.join(home, file), file);
  }
  // Nothing inside can be deleted.
  fs.chmodSync(nodePath.join(home, "locked"), 0o555);
  const context = yield* Layer.build(
    Layer.effect(FilesService, makeFilesService({ root: home })).pipe(
      Layer.provideMerge(FileSharesRepositoryLive),
      Layer.provideMerge(SqlitePersistenceMemory),
      Layer.provide(settingsLayer),
    ),
  );
  const files = Context.get(context, FilesService);
  const names = (folder: string) =>
    files
      .list({ path: nodePath.join(home, folder) })
      .pipe(Effect.map((listing) => listing.entries.map((entry) => entry.name)));
  return { home, files, names };
});

const root = process.getuid?.() === 0;

it.effect("a move that stopped says how many moved, and their links and lists follow", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { home, files, names } = yield* fixture;
      const link = yield* files.createShare({ path: `${home}/from/a.txt` });
      assert.deepEqual(yield* names("from"), ["a.txt", "b.txt", "c.txt"]);
      assert.deepEqual(yield* names("to"), ["b.txt"]);

      const error = yield* Effect.flip(
        files.move({
          paths: ["a", "b", "c"].map((name) => `${home}/from/${name}.txt`),
          destinationPath: `${home}/to`,
          onConflict: "fail",
        }),
      );
      assert.equal(error.message, "1 of 3 moved, the rest stayed. “b.txt” already exists here.");
      assert.deepEqual(yield* names("from"), ["b.txt", "c.txt"]);
      assert.deepEqual(yield* names("to"), ["a.txt", "b.txt"]);
      const shares = yield* files.listShares({});
      assert.deepEqual(
        shares.shares.map((share) => [share.id, share.path]),
        [[link.id, `${home}/to/a.txt`]],
      );
    }),
  ),
);

it.effect.skipIf(root)(
  "a delete that stopped says how many are gone, and their links are off",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { home, files, names } = yield* fixture;
        yield* files.createShare({ path: `${home}/from/a.txt` });
        const error = yield* Effect.flip(
          files.remove({
            paths: [`${home}/from/a.txt`, `${home}/locked/b.txt`, `${home}/from/c.txt`],
          }),
        );
        assert.equal(
          error.message,
          "1 of 3 deleted, the rest stayed. “b.txt”: You don't have permission to do that here.",
        );
        assert.deepEqual(yield* names("from"), ["b.txt", "c.txt"]);
        assert.deepEqual((yield* files.listShares({})).shares, []);
      }),
    ),
);

it.effect("one file that can't be moved keeps its own words", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const { home, files } = yield* fixture;
      const error = yield* Effect.flip(
        files.move({
          paths: [`${home}/from/b.txt`],
          destinationPath: `${home}/to`,
          onConflict: "fail",
        }),
      );
      assert.equal(error.message, "“b.txt” already exists here.");
    }),
  ),
);
