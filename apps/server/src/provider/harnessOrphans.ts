/**
 * Harness servers whose daemon was killed.
 *
 * `opencode serve` runs in a process group of its own, and the daemon stops it
 * when it stops itself. A daemon that is killed (a crash, or the desktop shell
 * restarting one that hangs) cannot: the harness server then lives on for hours
 * with a few hundred MB, and every further crash adds one.
 *
 * So each harness server leaves a note in its own scratch directory (see
 * bunScratchDir.ts): who started it and on which port. The next one to start
 * closes those whose daemon is gone. A process is only touched when its command
 * line still is the noted `serve … --port=<port>`: neither a reused pid nor an
 * `opencode serve` the person runs themselves can match.
 *
 * Not on Windows: there the harness runs inside a shell, not in a group.
 */
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

import { Effect } from "effect";

import { BUN_SCRATCH_DIR_PREFIX } from "./bunScratchDir.ts";

const NOTE_FILE = "harness-server.json";

interface HarnessServerNote {
  readonly daemonPid: number;
  readonly pid: number;
  /** The arguments as started, e.g. `serve --hostname=127.0.0.1 --port=4096`. */
  readonly args: string;
}

/** Notes a harness server in its scratch directory. Never throws. */
export function noteHarnessServer(
  scratchDir: string | undefined,
  server: { readonly pid: number; readonly args: ReadonlyArray<string> },
  daemonPid = process.pid,
): void {
  if (!scratchDir || !basename(scratchDir).startsWith(BUN_SCRATCH_DIR_PREFIX)) return;
  const note: HarnessServerNote = { daemonPid, pid: server.pid, args: server.args.join(" ") };
  try {
    writeFileSync(join(scratchDir, NOTE_FILE), JSON.stringify(note), { mode: 0o600 });
  } catch {
    // Without a note it is simply not found later.
  }
}

function readNote(dir: string): HarnessServerNote | null {
  try {
    // Someone else's directory in a shared /tmp does not get to name processes.
    if (statSync(dir).uid !== process.getuid?.()) return null;
    const note = JSON.parse(readFileSync(join(dir, NOTE_FILE), "utf8")) as HarnessServerNote;
    const pids = [note.daemonPid, note.pid].every((pid) => Number.isInteger(pid) && pid > 1);
    return pids && typeof note.args === "string" && / --port=\d+$/u.test(note.args) ? note : null;
  } catch {
    return null;
  }
}

function isGone(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ESRCH";
  }
}

function stillRuns(note: HarnessServerNote): boolean {
  try {
    const command = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(note.pid)], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
      timeout: 2_000,
    });
    return command.trim().endsWith(` ${note.args}`);
  } catch {
    return false;
  }
}

function signalGroup(pid: number, signal: NodeJS.Signals): void {
  try {
    process.kill(-pid, signal);
  } catch {
    // Gone already.
  }
}

/** Closes harness servers whose daemon is gone; returns how many. Never fails. */
export const closeHarnessOrphans = (parentDir = tmpdir()): Effect.Effect<number> =>
  Effect.gen(function* () {
    if (process.platform === "win32") return 0;
    const left = yield* Effect.sync(() => {
      let names: string[] = [];
      try {
        names = readdirSync(parentDir).filter((name) => name.startsWith(BUN_SCRATCH_DIR_PREFIX));
      } catch {
        // No temp directory, nothing left in it.
      }
      return names.flatMap((name) => {
        const dir = join(parentDir, name);
        const note = readNote(dir);
        return note && isGone(note.daemonPid) ? [{ dir, note }] : [];
      });
    });
    const running = left.filter(({ note }) => stillRuns(note));
    if (running.length > 0) {
      for (const { note } of running) signalGroup(note.pid, "SIGTERM");
      yield* Effect.sleep("1 second");
      for (const { note } of running) if (stillRuns(note)) signalGroup(note.pid, "SIGKILL");
    }
    for (const { dir } of left) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // The box-level sweep removes what is left.
      }
    }
    return running.length;
  });
