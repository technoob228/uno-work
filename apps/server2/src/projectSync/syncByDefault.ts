/**
 * Which projects are on all the person's computers without anyone asking,
 * once the project lives in the cloud: every project, wherever its folder is,
 * except the home folder and the system's folders, a folder inside (or around)
 * a project that already syncs. A project too big for the usual limit is
 * asked about once, when the engine says so (`projectSyncCore.ts`).
 *
 * @module projectSync/syncByDefault
 */
import path from "node:path";

import { NO_PROJECT_FOLDER } from "@t3tools/shared/noProject";

/** A project from the cloud up to this size comes to a laptop by itself. */
export const ARRIVE_BY_ITSELF_BYTES = 200 * 1024 * 1024;

/** Folders right in the home folder that hold a person's things, not a project. */
const HOME_PLACES = new Set([
  "projects",
  NO_PROJECT_FOLDER,
  "Desktop",
  "Documents",
  "Downloads",
  "Library",
  "Applications",
  "Movies",
  "Music",
  "Pictures",
  "Public",
  "Dropbox",
  "OneDrive",
  "Google Drive",
  "iCloud Drive",
  "snap",
]);

/** The system's own places outside the home folder. */
const SYSTEM_ROOTS = new Set([
  "bin",
  "boot",
  "dev",
  "etc",
  "lib",
  "lib64",
  "opt",
  "private",
  "proc",
  "root",
  "run",
  "sbin",
  "sys",
  "tmp",
  "usr",
  "var",
  "System",
  "Library",
  "Applications",
  "Windows",
  "Program Files",
  "Program Files (x86)",
  "ProgramData",
]);

const inside = (parent: string, child: string) =>
  child === parent || child.startsWith(`${parent}${path.sep}`);

/**
 * Why a folder doesn't sync by itself, or null when it does. `synced`: the
 * folders of the projects that already sync on this computer.
 */
export function notByDefault(
  dir: string,
  home: string,
  synced: ReadonlyArray<string>,
): "home" | "system" | "nested" | null {
  const folder = path.resolve(dir);
  const homeDir = path.resolve(home);
  if (folder === homeDir) return "home";
  if (inside(homeDir, folder)) {
    const parts = path.relative(homeDir, folder).split(path.sep);
    if (parts.length === 1 && HOME_PLACES.has(parts[0]!)) return "system";
    // ~/.config/…, ~/.uno/…: programs' own folders.
    if (parts.some((part) => part.startsWith("."))) return "system";
  } else {
    const parts = folder.split(path.sep).filter(Boolean);
    const first = /^[A-Za-z]:$/.test(parts[0] ?? "") ? parts[1] : parts[0];
    if (parts.length < 2 || (first !== undefined && SYSTEM_ROOTS.has(first))) return "system";
    if (inside(folder, homeDir)) return "system";
  }
  for (const other of synced) {
    const otherDir = path.resolve(other);
    if (inside(otherDir, folder) || inside(folder, otherDir)) return "nested";
  }
  return null;
}
