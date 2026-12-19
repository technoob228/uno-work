/**
 * Half-written downloads a killed harness process leaves behind.
 *
 * OpenCode (and Uno Code) fetch two things on every start: the npm metadata of
 * `@opencode-ai/plugin` (about 12 MB, through npm's own cache code) and
 * `models.json` (about 6 MB). Both are written to a temp file first and renamed
 * when complete. The daemon's probe starts `serve`, reads models and agents and
 * kills the process a few seconds later — usually in the middle of those
 * downloads. The temp files stay, and since the download never completes the
 * next start begins it again: one more file every probe. On a Work box that was
 * about 0.5 GB a day in `~/.npm/_cacache/tmp` (13 GB by December) plus
 * `models.json.<pid>.<time>.tmp` files in `~/.cache/opencode`.
 *
 * We cannot make the harness finish or clean up, so every harness process
 * removes what earlier ones left: files in those two places nobody has written
 * to for an hour. A download in progress keeps touching its file, so a real
 * `npm install` of the person's is not affected.
 */
import { readdirSync, rmSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { Effect, Scope } from "effect";

export const HARNESS_LEFTOVER_MAX_AGE_MS = 60 * 60_000;

const MODELS_TEMP_FILE = /^models\.json\.\d+\.\d+\.tmp$/u;
const HARNESS_CACHE_DIRS = ["opencode", "uno-code"] as const;

type Environment = NodeJS.ProcessEnv | Readonly<Record<string, string | undefined>>;

export interface HarnessLeftoverOptions {
  readonly now?: () => number;
  readonly maxAgeMs?: number;
}

const nonEmpty = (value: string | undefined): string | null =>
  typeof value === "string" && value.length > 0 ? value : null;

function removeStaleFiles(
  dir: string,
  matches: (name: string) => boolean,
  olderThanMs: number,
): number {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return 0;
  }
  let removed = 0;
  for (const name of names) {
    if (!matches(name)) continue;
    const file = join(dir, name);
    try {
      const stat = statSync(file);
      if (!stat.isFile() || stat.mtimeMs >= olderThanMs) continue;
      rmSync(file, { force: true });
      removed += 1;
    } catch {
      // Gone already or not ours to remove.
    }
  }
  return removed;
}

/** Removes stale harness temp files; returns how many. Never throws. */
export function sweepHarnessLeftovers(
  environment: Environment,
  options: HarnessLeftoverOptions = {},
): number {
  const home = nonEmpty(environment.HOME) ?? nonEmpty(environment.USERPROFILE) ?? homedir();
  const olderThanMs =
    (options.now ?? Date.now)() - (options.maxAgeMs ?? HARNESS_LEFTOVER_MAX_AGE_MS);
  const npmCache =
    nonEmpty(environment.npm_config_cache) ??
    nonEmpty(environment.NPM_CONFIG_CACHE) ??
    join(home, ".npm");
  const cacheHome = nonEmpty(environment.XDG_CACHE_HOME) ?? join(home, ".cache");

  let removed = removeStaleFiles(join(npmCache, "_cacache", "tmp"), () => true, olderThanMs);
  for (const name of HARNESS_CACHE_DIRS) {
    removed += removeStaleFiles(
      join(cacheHome, name),
      (file) => MODELS_TEMP_FILE.test(file),
      olderThanMs,
    );
  }
  return removed;
}

/**
 * Sweeps stale harness temp files when the surrounding scope closes. Register
 * it before the process's kill finalizer so it runs after the process is gone.
 */
export const withHarnessLeftoverSweep = (
  environment: Environment,
  options: HarnessLeftoverOptions = {},
): Effect.Effect<void, never, Scope.Scope> =>
  Effect.addFinalizer(() =>
    Effect.sync(() => {
      sweepHarnessLeftovers(environment, options);
    }),
  );
