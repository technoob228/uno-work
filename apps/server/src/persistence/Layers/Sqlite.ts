import { Cause, Effect, Layer, FileSystem, Path } from "effect";
import * as SqlClient from "effect/unstable/sql/SqlClient";

import { enableIncrementalAutoVacuumOnStartup } from "../../maintenance/databaseCompaction.ts";
import { runMigrations } from "../Migrations.ts";
import { ServerConfig } from "../../config.ts";

type RuntimeSqliteLayerConfig = {
  readonly filename: string;
  readonly spanAttributes?: Record<string, unknown>;
};

type Loader = {
  layer: (config: RuntimeSqliteLayerConfig) => Layer.Layer<SqlClient.SqlClient>;
};
const defaultSqliteClientLoaders = {
  bun: () => import("@effect/sql-sqlite-bun/SqliteClient"),
  node: () => import("../NodeSqliteClient.ts"),
} satisfies Record<string, () => Promise<Loader>>;

const makeRuntimeSqliteLayer = Effect.fn("makeRuntimeSqliteLayer")(function* (
  config: RuntimeSqliteLayerConfig,
) {
  const runtime = process.versions.bun !== undefined ? "bun" : "node";
  const loader = defaultSqliteClientLoaders[runtime];
  const clientModule = yield* Effect.promise<Loader>(loader);
  return clientModule.layer(config);
}, Layer.unwrap);

// Size the -wal file is cut back to on the first commit after a WAL reset.
export const WAL_SIZE_LIMIT_BYTES = 32 * 1024 * 1024;

const makeSetup = (dbPath: string) =>
  Layer.effectDiscard(
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      // The CLI and the server can write from separate processes; wait for the
      // lock rather than fail with SQLITE_BUSY. Upstream t3code 0fe4fa40fe.
      yield* sql`PRAGMA busy_timeout = 5000;`;
      // Takes hold immediately on new DBs; for small/medium pre-existing DBs,
      // migrate once below so incremental_vacuum actually returns space to disk.
      yield* sql`PRAGMA auto_vacuum = INCREMENTAL;`;
      yield* sql`PRAGMA journal_mode = WAL;`;
      yield* enableIncrementalAutoVacuumOnStartup(sql, dbPath).pipe(
        Effect.tap((result) =>
          result.status === "migrated"
            ? Effect.logInfo("sqlite: migrated database to incremental auto_vacuum").pipe(
                Effect.annotateLogs({
                  beforeBytes: result.beforeBytes,
                  reclaimableBytes: result.reclaimableBytes,
                }),
              )
            : Effect.void,
        ),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.failCause(cause)
            : sql`PRAGMA temp_store = MEMORY;`.pipe(
                Effect.ignore,
                Effect.andThen(
                  Effect.logWarning(
                    "sqlite: startup incremental auto_vacuum migration skipped",
                  ).pipe(Effect.annotateLogs({ cause: Cause.pretty(cause) })),
                ),
              ),
        ),
      );
      // FULL fsyncs the WAL on every commit, on the main thread. Every provider
      // event is its own commit, so a slow or busy disk stalls the event loop
      // and clients drop. In WAL mode NORMAL only fsyncs at checkpoints. It
      // cannot corrupt the database and an app crash loses nothing; an OS crash
      // or power loss can roll back commits since the last checkpoint.
      // Upstream t3code a74ce48f96.
      yield* sql`PRAGMA synchronous = NORMAL;`;
      // Keep statement journals and sort spills off the disk path. Large
      // statements and open savepoints can raise peak memory a little.
      yield* sql`PRAGMA temp_store = MEMORY;`;
      // PASSIVE checkpoints never shrink the -wal file, so it otherwise keeps its
      // largest size until the last connection closes. Upstream t3code 8aa5be2f02.
      yield* sql.unsafe(`PRAGMA journal_size_limit = ${WAL_SIZE_LIMIT_BYTES};`);
      yield* sql`PRAGMA foreign_keys = ON;`;
      yield* runMigrations();
    }),
  );

export const makeSqlitePersistenceLive = Effect.fn("makeSqlitePersistenceLive")(function* (
  dbPath: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.makeDirectory(path.dirname(dbPath), { recursive: true });

  return Layer.provideMerge(
    makeSetup(dbPath),
    makeRuntimeSqliteLayer({
      filename: dbPath,
      spanAttributes: {
        "db.name": path.basename(dbPath),
        "service.name": "t3-server",
      },
    }),
  );
}, Layer.unwrap);

export const SqlitePersistenceMemory = Layer.provideMerge(
  makeSetup(":memory:"),
  makeRuntimeSqliteLayer({ filename: ":memory:" }),
);

export const layerConfig = Layer.unwrap(
  Effect.map(Effect.service(ServerConfig), ({ dbPath }) => makeSqlitePersistenceLive(dbPath)),
);
