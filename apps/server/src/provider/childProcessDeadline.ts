import { type Duration, Effect, Scope } from "effect";
import type { ChildProcessSpawner } from "effect/unstable/process";

/**
 * Closing `scope` ends `child` in bounded time. Call it after the spawn, so it
 * runs first on close: the spawner's own release waits for the exit after
 * SIGTERM with no deadline (its forceKillAfter only bounds sending the
 * signal), so an agent that ignores SIGTERM would hang the scope for ever.
 */
export const killWithDeadline = (
  scope: Scope.Scope,
  child: ChildProcessSpawner.ChildProcessHandle,
  deadline: Duration.Input,
) =>
  Scope.addFinalizer(
    scope,
    child.kill({ killSignal: "SIGTERM" }).pipe(
      Effect.timeoutOption(deadline),
      Effect.flatMap((exited) =>
        exited._tag === "Some"
          ? Effect.void
          : child
              .kill({ killSignal: "SIGKILL" })
              .pipe(Effect.timeoutOption(deadline), Effect.asVoid),
      ),
      Effect.ignore,
    ),
  );
