/**
 * One updater at a time per CLI, across processes (`apps/server` and
 * `apps/server2` share the folder).
 *
 * The lock is a file that appears with its owner already inside (written
 * aside, then `link`ed: it fails when the name is taken), and the owner keeps
 * touching it. It is taken over only when its owner is certainly gone: the
 * pid doesn't exist (EPERM means it does), or nobody touched the file for
 * {@link LOCK_STALE_MS}. Only the owner's own token releases it.
 *
 * A laptop that slept can still end up with two owners for a moment. That is
 * harmless: each works in its own temp folder, and {@link AgentCliLock.held}
 * is asked before anything shared changes.
 *
 * @module agentCli/agentCliLock
 */
import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import * as nodePath from "node:path";

const LOCK_TOUCH_MS = 20_000;
export const LOCK_STALE_MS = 3 * 60_000;

export interface AgentCliLock {
  /** Still ours: false once somebody took it over. */
  readonly held: () => boolean;
  readonly release: () => void;
}

interface LockOwner {
  readonly token: string;
  readonly pid: number;
}

function readOwner(file: string): LockOwner | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<LockOwner> | null;
    return typeof parsed?.token === "string" && typeof parsed.pid === "number"
      ? { token: parsed.token, pid: parsed.pid }
      : null;
  } catch {
    return null;
  }
}

function processExists(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code !== "ESRCH";
  }
}

function isAbandoned(file: string, owner: LockOwner | null, now: number): boolean {
  if (owner !== null && !processExists(owner.pid)) return true;
  const touched = fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs;
  return touched !== undefined && now - touched > LOCK_STALE_MS;
}

/** `false` when the name is taken; anything else that goes wrong is thrown. */
function linkIfFree(from: string, to: string): boolean {
  try {
    fs.linkSync(from, to);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return false;
    throw error;
  }
}

/** The lock, or null when another updater is at work. */
export function acquireAgentCliLock(
  dir: string,
  options: { readonly now?: number; readonly pid?: number } = {},
): AgentCliLock | null {
  fs.mkdirSync(dir, { recursive: true });
  const file = nodePath.join(dir, "lock");
  const owner: LockOwner = { token: randomUUID(), pid: options.pid ?? process.pid };
  const mine = `${file}.${owner.token}`;
  fs.writeFileSync(mine, JSON.stringify(owner), { mode: 0o600 });
  try {
    if (!linkIfFree(mine, file)) {
      const seen = readOwner(file);
      if (!isAbandoned(file, seen, options.now ?? Date.now())) return null;
      // Two may see the same dead owner: move the file aside, and put it back
      // if it turns out to be somebody's fresh lock.
      const aside = `${file}.gone-${owner.token}`;
      try {
        fs.renameSync(file, aside);
      } catch {
        return null;
      }
      const taken = readOwner(aside);
      if (taken?.token !== seen?.token) {
        linkIfFree(aside, file);
        fs.rmSync(aside, { force: true });
        return null;
      }
      fs.rmSync(aside, { force: true });
      if (!linkIfFree(mine, file)) return null;
    }
  } finally {
    fs.rmSync(mine, { force: true });
  }

  const held = () => readOwner(file)?.token === owner.token;
  const timer = setInterval(() => {
    try {
      const now = new Date();
      if (held()) fs.utimesSync(file, now, now);
    } catch {
      // Gone or unreadable: `held` says so where it matters.
    }
  }, LOCK_TOUCH_MS);
  timer.unref();
  return {
    held,
    release: () => {
      clearInterval(timer);
      if (held()) fs.rmSync(file, { force: true });
    },
  };
}
