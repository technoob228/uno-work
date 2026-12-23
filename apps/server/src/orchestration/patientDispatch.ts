/**
 * What the server itself has to write into a chat — an agent's answer, the end
 * of its turn, another chat's result — is said once: nobody says it again. On
 * a full disk or behind a lock the write used to fail, the log got a line, and
 * the chat stayed "working" for good, its answer gone (23.12). Such a write
 * now waits until the database takes it; the ones after it wait in line.
 *
 * Trying again is safe: a command is one transaction, a failed one left
 * nothing behind. Not for what a person asks for: they get the error at once.
 */
import { Duration, Effect, Schedule } from "effect";

import { describeSqlCause } from "../persistence/Errors.ts";
import type { OrchestrationEngineShape } from "./Services/OrchestrationEngine.ts";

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

/** The same engine; `dispatch` waits for a database that cannot write now. */
export function patientEngine(engine: OrchestrationEngineShape): OrchestrationEngineShape {
  const dispatch: OrchestrationEngineShape["dispatch"] = (command, options) =>
    Effect.suspend(() => {
      let waitingSince: number | null = null;
      return engine.dispatch(command, options).pipe(
        Effect.tapError((error) => {
          if (waitingSince !== null || !cannotWriteNow(error)) return Effect.void;
          waitingSince = Date.now();
          return Effect.logWarning("chats: the database takes no writes now, waiting", {
            command: command.type,
            reason: describeSqlCause(error),
          });
        }),
        Effect.retry({
          while: cannotWriteNow,
          schedule: Schedule.spaced(TRY_AGAIN_AFTER),
        }),
        Effect.tap(() =>
          waitingSince === null
            ? Effect.void
            : Effect.logInfo("chats: the database takes writes again", {
                command: command.type,
                waitedMs: Date.now() - waitingSince,
              }),
        ),
      );
    });
  return { ...engine, dispatch };
}
