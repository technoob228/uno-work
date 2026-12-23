/**
 * What the server itself has to write — an agent's answer, the end of its
 * turn, who has which message — is said once: nobody says it again. On a full
 * disk or behind a lock the write used to fail, the log got a line, and the
 * chat stayed "working" for good, its answer gone (23.12). Such a write waits
 * until the database takes it; the ones after it wait in line.
 *
 * Only for a write that leaves nothing behind when it fails, and not for what
 * a person asks for: they get the error at once.
 */
import { Duration, Effect, Schedule } from "effect";

import { describeSqlCause } from "./Errors.ts";

const TRY_AGAIN_AFTER = Duration.seconds(1);

/** SQLite's "not now": BUSY, LOCKED, IOERR, FULL. */
const NOT_NOW = new Set([5, 6, 10, 13]);

export function cannotWriteNow(error: unknown): boolean {
  let at: unknown = error;
  for (let depth = 0; depth < 8 && typeof at === "object" && at !== null; depth += 1) {
    const { errno, cause } = at as { readonly errno?: unknown; readonly cause?: unknown };
    // The low byte is the code, the rest says which kind of it.
    if (typeof errno === "number" && NOT_NOW.has(errno & 0xff)) return true;
    at = cause;
  }
  return false;
}

export const whenWritable = <A, E, R>(
  /** For the log. */
  what: string,
  write: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.suspend(() => {
    let waitingSince: number | null = null;
    return write.pipe(
      Effect.tapError((error) => {
        if (waitingSince !== null || !cannotWriteNow(error)) return Effect.void;
        waitingSince = Date.now();
        return Effect.logWarning("the database takes no writes now, waiting", {
          what,
          reason: describeSqlCause(error),
        });
      }),
      Effect.retry({ while: cannotWriteNow, schedule: Schedule.spaced(TRY_AGAIN_AFTER) }),
      Effect.tap(() =>
        waitingSince === null
          ? Effect.void
          : Effect.logInfo("the database takes writes again", {
              what,
              waitedMs: Date.now() - waitingSince,
            }),
      ),
    );
  });
