import { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { Effect, Exit, Scope } from "effect";
import { afterEach, describe, expect, it } from "vitest";

import {
  HARNESS_LEFTOVER_MAX_AGE_MS,
  sweepHarnessLeftovers,
  withHarnessLeftoverSweep,
} from "./harnessLeftovers.ts";

const NOW = Date.UTC(2026, 11, 4, 12, 0, 0);
const homes: string[] = [];

function makeHome(): string {
  const home = mkdtempSync(join(tmpdir(), "harness-leftovers-test-"));
  homes.push(home);
  return home;
}

/** Writes a file last touched `ageMs` before NOW. */
function put(dir: string, name: string, ageMs: number): string {
  mkdirSync(dir, { recursive: true });
  const file = join(dir, name);
  writeFileSync(file, "x");
  const at = new Date(NOW - ageMs);
  utimesSync(file, at, at);
  return file;
}

const OLD = HARNESS_LEFTOVER_MAX_AGE_MS + 60_000;
const FRESH = 5 * 60_000;

afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

describe("sweepHarnessLeftovers", () => {
  it("removes stale npm temp files and keeps a download in progress", () => {
    const home = makeHome();
    const npmTmp = join(home, ".npm", "_cacache", "tmp");
    const stale = put(npmTmp, "a1b2c3d4", OLD);
    const inProgress = put(npmTmp, "e5f6a7b8", FRESH);

    expect(sweepHarnessLeftovers({ HOME: home }, { now: () => NOW })).toBe(1);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(inProgress)).toBe(true);
  });

  it("leaves the rest of the npm cache alone", () => {
    const home = makeHome();
    const content = put(join(home, ".npm", "_cacache", "content-v2", "sha512"), "blob", OLD);
    const index = put(join(home, ".npm", "_cacache", "index-v5"), "entry", OLD);
    const cloneDir = join(home, ".npm", "_cacache", "tmp", "git-clone");
    const cloned = put(cloneDir, "file", OLD);

    expect(sweepHarnessLeftovers({ HOME: home }, { now: () => NOW })).toBe(0);
    expect(existsSync(content)).toBe(true);
    expect(existsSync(index)).toBe(true);
    expect(existsSync(cloned)).toBe(true);
  });

  it("removes stale models.json temp files of both harnesses, never models.json", () => {
    const home = makeHome();
    const openCode = join(home, ".cache", "opencode");
    const unoCode = join(home, ".cache", "uno-code");
    const stale = [
      put(openCode, "models.json.106562.1795237242683.tmp", OLD),
      put(unoCode, "models.json.42.1795237242683.tmp", OLD),
    ];
    const kept = [
      put(openCode, "models.json", OLD),
      put(openCode, "models.json.555.1796385167892.tmp", FRESH),
      put(openCode, "auth.json.tmp", OLD),
      put(join(openCode, "bin"), "models.json.1.2.tmp", OLD),
    ];

    expect(sweepHarnessLeftovers({ HOME: home }, { now: () => NOW })).toBe(2);
    for (const file of stale) expect(existsSync(file)).toBe(false);
    for (const file of kept) expect(existsSync(file)).toBe(true);
  });

  it("follows npm_config_cache and XDG_CACHE_HOME", () => {
    const home = makeHome();
    const npmCache = join(home, "custom-npm");
    const cacheHome = join(home, "custom-cache");
    const atDefault = put(join(home, ".npm", "_cacache", "tmp"), "default", OLD);
    const npmStale = put(join(npmCache, "_cacache", "tmp"), "stale", OLD);
    const modelsStale = put(join(cacheHome, "opencode"), "models.json.1.2.tmp", OLD);

    const removed = sweepHarnessLeftovers(
      { HOME: home, npm_config_cache: npmCache, XDG_CACHE_HOME: cacheHome },
      { now: () => NOW },
    );
    expect(removed).toBe(2);
    expect(existsSync(npmStale)).toBe(false);
    expect(existsSync(modelsStale)).toBe(false);
    expect(existsSync(atDefault)).toBe(true);
  });

  it("does nothing when the folders do not exist", () => {
    expect(sweepHarnessLeftovers({ HOME: makeHome() }, { now: () => NOW })).toBe(0);
  });
});

describe("withHarnessLeftoverSweep", () => {
  it("sweeps when the scope closes, not before", async () => {
    const home = makeHome();
    const stale = put(join(home, ".npm", "_cacache", "tmp"), "stale", OLD);
    const scope = await Effect.runPromise(Scope.make());

    await Effect.runPromise(
      withHarnessLeftoverSweep({ HOME: home }, { now: () => NOW }).pipe(
        Effect.provideService(Scope.Scope, scope),
      ),
    );
    expect(existsSync(stale)).toBe(true);

    await Effect.runPromise(Scope.close(scope, Exit.void));
    expect(existsSync(stale)).toBe(false);
  });
});
