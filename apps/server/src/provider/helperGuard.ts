/**
 * Keeps a helper server the daemon starts (`opencode serve`) from outliving
 * the daemon and from taking the whole computer's memory.
 *
 * Every other harness talks to us over stdin and ends when it closes.
 * `opencode serve` listens on a port, in a process group of its own, so when
 * the daemon was killed (out of memory, a crashed desktop app) nothing ended
 * it. On 23.12 such a leftover grew to 33 GB in six minutes. The growth is
 * inside OpenCode: about one start in seven, some ten seconds after it has
 * answered, from an empty folder too.
 *
 * - {@link guardedHelperCommand}: the helper's group is killed the moment the
 *   daemon is gone, whatever ended it;
 * - {@link watchHelperMemory}: a process of the group over the limit ends the
 *   group. A kernel limit does not fit: Bun reserves over 100 GB of address
 *   space at start, so `ulimit -v`/`-d` stop it at once, and a cgroup needs
 *   rights the daemon does not have.
 *
 * Windows has neither (no process groups, no `sh`).
 */
import { execFile } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";

import { Effect } from "effect";

const MIB = 1024 ** 2;
const GIB = 1024 ** 3;

/**
 * `sh` leaves a tiny watcher in the group and becomes the helper itself, so
 * the pid, the exit code and the signals stay the helper's own. The watcher
 * holds the read end of our stdin pipe: it ends when the daemon is gone, or
 * when Node closes the pipe after the helper's own exit.
 *
 * `oom_score_adj` (Linux): when memory runs out faster than we look, the
 * kernel takes this process first, not the daemon or somebody's chat.
 */
const GUARD_SCRIPT = [
  "[ -w /proc/self/oom_score_adj ] && echo 500 >/proc/self/oom_score_adj",
  "exec 3<&0 </dev/null",
  "(read -r _ <&3; kill -s KILL -- -$$) >/dev/null 2>&1 &",
  "exec 3<&-",
  'exec "$@"',
].join("\n");

/** The command to spawn instead of `command`; it must be spawned `detached`. */
export function guardedHelperCommand(
  command: string,
  args: ReadonlyArray<string>,
  platform: NodeJS.Platform = process.platform,
): { readonly command: string; readonly args: ReadonlyArray<string> } {
  if (platform === "win32") return { command, args };
  return { command: "/bin/sh", args: ["-c", GUARD_SCRIPT, "uno-helper", command, ...args] };
}

/** What `sh` answers when it cannot start the helper, in Node's own words. */
export function guardedSpawnFailure(command: string, exitCode: number): string | null {
  if (exitCode === 127) return `spawn ${command} ENOENT`;
  if (exitCode === 126) return `spawn ${command} EACCES`;
  return null;
}

const DEFAULT_LIMIT_CEILING_BYTES = 4 * GIB;
const DEFAULT_LIMIT_FLOOR_BYTES = 1.5 * GIB;
/** A model list needs under 1 GB; a poll gets no more than this. */
export const HELPER_POLL_MEMORY_LIMIT_BYTES = 2 * GIB;

/**
 * How much memory one helper process may take: half of the computer, between
 * 1.5 and 4 GB. OpenCode sits at about 1 GB. `UNO_WORK_HELPER_MEMORY_LIMIT_MB`
 * changes it, `0` turns the limit off.
 */
export function helperMemoryLimitBytes(
  totalMemoryBytes: number,
  env: NodeJS.ProcessEnv = process.env,
): number | null {
  const raw = env.UNO_WORK_HELPER_MEMORY_LIMIT_MB?.trim();
  if (raw) {
    const megabytes = Number(raw);
    if (Number.isFinite(megabytes) && megabytes >= 0) {
      return megabytes === 0 ? null : Math.round(megabytes * MIB);
    }
  }
  return Math.min(
    DEFAULT_LIMIT_CEILING_BYTES,
    Math.max(DEFAULT_LIMIT_FLOOR_BYTES, Math.round(totalMemoryBytes / 2)),
  );
}

/** Memory of the largest process of a group, from `/proc`. */
function largestInGroupLinux(processGroupId: number): number {
  let largest = 0;
  for (const name of readdirSync("/proc")) {
    if (name.charCodeAt(0) < 48 || name.charCodeAt(0) > 57) continue;
    try {
      const stat = readFileSync(`/proc/${name}/stat`, "latin1");
      // "pid (name) state ppid pgrp …": the name may hold spaces and brackets.
      const group = stat.slice(stat.lastIndexOf(")") + 2).split(" ", 3)[2];
      if (Number(group) !== processGroupId) continue;
      const rss = /^VmRSS:\s+(\d+) kB/mu.exec(readFileSync(`/proc/${name}/status`, "latin1"));
      if (rss) largest = Math.max(largest, Number(rss[1]) * 1024);
    } catch {
      // The process ended between the two reads.
    }
  }
  return largest;
}

function largestInGroupPs(processGroupId: number): Promise<number> {
  return new Promise((resolve) => {
    execFile("ps", ["-A", "-o", "pgid=,rss="], { timeout: 5_000 }, (error, stdout) => {
      if (error) return resolve(0);
      let largest = 0;
      for (const line of stdout.split("\n")) {
        const [group, rss] = line.trim().split(/\s+/u);
        if (Number(group) === processGroupId) largest = Math.max(largest, Number(rss) * 1024 || 0);
      }
      resolve(largest);
    });
  });
}

/** Resident memory of the largest process of the group; 0 when it is unknown. */
export const largestInGroup = (processGroupId: number): Effect.Effect<number> =>
  process.platform === "linux"
    ? Effect.sync(() => {
        try {
          return largestInGroupLinux(processGroupId);
        } catch {
          return 0;
        }
      })
    : Effect.promise(() => largestInGroupPs(processGroupId));

/**
 * Seen growing by 350 MB a second, so Linux looks every second (about 5 ms on
 * a computer with 350 processes, less on a small one). macOS has to start `ps`.
 */
const LOOK_EVERY = process.platform === "linux" ? "1 second" : "4 seconds";

/** Waits until a process of the group is over the limit; answers its size. */
export const watchHelperMemory = (input: {
  readonly processGroupId: number;
  readonly limitBytes: number;
}): Effect.Effect<number> =>
  Effect.gen(function* () {
    while (true) {
      yield* Effect.sleep(LOOK_EVERY);
      const bytes = yield* largestInGroup(input.processGroupId);
      if (bytes > input.limitBytes) return bytes;
    }
  });

export const describeMemory = (bytes: number): string => `${(bytes / GIB).toFixed(1)} GB`;
