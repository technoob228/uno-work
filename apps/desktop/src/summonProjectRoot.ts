/**
 * Trusted main-process project root verification for Uno Work 2.0 Quick Bar
 * (`run_shell` containment).
 *
 * The Quick Bar and main window report the human-selected local project folder
 * once when the user switches projects. The main process never trusts a raw
 * path from the renderer (or model) on faith: it verifies that the path
 * resolves to an existing directory on disk AND matches an active project in
 * the local backend's `projection_projects` table (`state.sqlite`). Anything
 * unverified fails closed (`null`), sending every shell command to confirmation.
 *
 * @module summonProjectRoot
 */
import * as FS from "node:fs";
import * as OS from "node:os";
import * as Path from "node:path";
import { DatabaseSync } from "node:sqlite";

function expandHome(rawPath: string, home: string): string {
  if (rawPath === "~") return home;
  if (rawPath.startsWith("~/")) return Path.join(home, rawPath.slice(2));
  return rawPath;
}

function safeRealpathDir(targetPath: string): string | null {
  try {
    const resolved = FS.realpathSync(targetPath);
    return FS.statSync(resolved).isDirectory() ? resolved : null;
  } catch {
    return null;
  }
}

/**
 * Reads active (`deleted_at IS NULL`) local project workspace roots from the
 * backend's `state.sqlite`. Fails closed (`[]`) if the database is missing,
 * unreadable, or does not yet have `projection_projects`.
 */
export function readRegisteredProjectRoots(dbPath: string): readonly string[] {
  const trimmedPath = dbPath.trim();
  if (!trimmedPath || !FS.existsSync(trimmedPath)) return [];

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(trimmedPath, { readOnly: true });
    try {
      db.exec("PRAGMA busy_timeout = 500;");
    } catch {
      // busy_timeout is best-effort on read-only handles
    }
    const rows = db
      .prepare("SELECT workspace_root FROM projection_projects WHERE deleted_at IS NULL")
      .all() as Array<{ readonly workspace_root?: unknown }>;
    const roots: string[] = [];
    for (const row of rows) {
      if (typeof row.workspace_root === "string") {
        const clean = row.workspace_root.trim();
        if (clean.length > 0) roots.push(clean);
      }
    }
    return roots;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
      // ignore close errors
    }
  }
}

/**
 * Verifies a candidate project folder reported by a trusted window:
 * 1. Resolves to an existing directory on disk (`realpathSync`).
 * 2. Matches (by canonical `realpath`) an active registered project directory
 *    known to the desktop main process.
 *
 * Returns the canonical realpath of the project directory, or `null` if
 * unverified (fail-closed).
 */
export function verifyRegisteredProjectRoot(
  candidate: string | null | undefined,
  options: {
    readonly registeredProjectRoots: () => readonly string[];
    readonly home?: string;
  },
): string | null {
  if (typeof candidate !== "string") return null;
  const trimmed = candidate.trim();
  if (!trimmed) return null;

  const home = options.home ?? OS.homedir();
  const expandedCandidate = expandHome(trimmed, home);
  if (!Path.isAbsolute(expandedCandidate)) return null;

  const realCandidate = safeRealpathDir(expandedCandidate);
  if (!realCandidate) return null;

  let registered: readonly string[];
  try {
    registered = options.registeredProjectRoots();
  } catch {
    return null;
  }

  for (const rawRegistered of registered) {
    const cleanRegistered = rawRegistered.trim();
    if (!cleanRegistered) continue;
    const expandedRegistered = expandHome(cleanRegistered, home);
    if (!Path.isAbsolute(expandedRegistered)) continue;
    const realRegistered = safeRealpathDir(expandedRegistered);
    if (realRegistered !== null && realRegistered === realCandidate) {
      return realCandidate;
    }
  }

  return null;
}
