/**
 * Which computer a file lives on, when the computer a tab or a pin names may
 * be the wrong one (Misha 17.12: "why is CLAUDE.md still not visible?" — a
 * pin of `/home/unowork/projects/uno-engine/CLAUDE.md` carried the Mac's id,
 * so the Mac was asked for a cloud computer's file and answered "not found").
 *
 * - The named computer is used when it is connected and its system can hold
 *   the path (a Mac has no `/home/…`, a cloud computer has no `/Users/…`).
 * - Otherwise the connected computers that can hold the path are tried, the
 *   one with the deepest project containing the path first. A named computer
 *   that is merely asleep or disconnected only gives way to a computer that
 *   has the same project (a home folder alone doesn't count): the same path in
 *   someone's home folder elsewhere is a different file.
 * - `home` is the computer to name when nothing has the file: the named one
 *   when it can hold the path, else the one whose project contains it.
 *
 * Pure: no React, no I/O.
 *
 * @module navigation/fileComputer.logic
 */
import type { MachineStatus } from "../plainLanguage";

export interface FileComputer {
  readonly environmentId: string;
  readonly label: string;
  readonly status: MachineStatus;
  /** This app has a live connection to it (the computer serving the app always). */
  readonly reachable: boolean;
  /** Still connecting: no verdict on it yet. */
  readonly connecting: boolean;
  /** `darwin`, `linux`, `windows` as the computer reports it; null when unknown. */
  readonly os: string | null;
  /** Connected by Uno Work itself (a temporary or team computer), not by the person. */
  readonly background: boolean;
  /** Folders of the projects on this computer. */
  readonly roots: ReadonlyArray<string>;
  /** The Uno cloud computer behind it, when it is one (Wake). */
  readonly boxId: number | null;
  /** A saved connection of this app (Retry can reconnect it). */
  readonly savedConnection: boolean;
}

export type FilePlacement =
  | { readonly kind: "here" }
  | {
      readonly kind: "search";
      /** Connected computers to ask, most likely first. */
      readonly order: ReadonlyArray<string>;
      /** The computer to name when none of them has the file. */
      readonly home: FileComputer | null;
      /** A computer that may have it is still connecting: wait before saying "not here". */
      readonly waiting: boolean;
    };

const WINDOWS_PATH = /^(?:[A-Za-z]:[\\/]|\\\\)/;
const MAC_ONLY = /^\/(?:Users|Volumes|Applications|System|Library|private)(?:\/|$)/;
const LINUX_ONLY = /^\/(?:home|root|srv|snap)(?:\/|$)/;

/** Can a computer with this system hold this absolute path? Unknown system: yes. */
export function pathFitsOs(path: string, os: string | null): boolean {
  if (!os || os === "unknown") return true;
  const windowsPath = WINDOWS_PATH.test(path);
  if (os === "windows") return windowsPath;
  if (windowsPath) return false;
  if (os === "darwin") return !LINUX_ONLY.test(path);
  if (os === "linux") return !MAC_ONLY.test(path);
  return true;
}

const normalize = (path: string) => path.replaceAll("\\", "/").replace(/(?<=.)\/+$/, "");

function isUnder(path: string, root: string): boolean {
  const p = normalize(path);
  const r = normalize(root);
  if (r === "/" || r === "") return false;
  return p === r || p.startsWith(`${r}/`);
}

/** `/home/<user>`, `/Users/<user>`, `/root`: a home folder, not a project. */
function isHomeFolder(root: string): boolean {
  return /^\/(?:home\/[^/]+|Users\/[^/]+|root)$/.test(normalize(root));
}

/** Length of the deepest project folder of `computer` that holds `path` (0: none). */
export function projectMatchDepth(
  path: string,
  computer: Pick<FileComputer, "roots">,
  options: { readonly homeFolders: boolean } = { homeFolders: true },
): number {
  let best = 0;
  for (const root of computer.roots) {
    if (!options.homeFolders && isHomeFolder(root)) continue;
    if (isUnder(path, root)) best = Math.max(best, normalize(root).length);
  }
  return best;
}

/** Where to read `path` named on `environmentId` (see the module comment). */
export function placeComputerFile(input: {
  readonly path: string;
  readonly environmentId: string | null;
  readonly computers: ReadonlyArray<FileComputer>;
}): FilePlacement {
  const { path, computers } = input;
  const own = input.environmentId
    ? computers.find((computer) => computer.environmentId === input.environmentId)
    : undefined;
  const ownFits = own ? pathFitsOs(path, own.os) : false;
  if (own && ownFits && own.reachable) return { kind: "here" };

  // The named computer can't hold the path: any computer that can may have it.
  // It can, but isn't connected (or is unknown here): only the same project elsewhere.
  const wrongSystem = own !== undefined && !ownFits;
  const homeFolders = wrongSystem;
  const others = computers.filter(
    (computer) =>
      computer.environmentId !== input.environmentId &&
      pathFitsOs(path, computer.os) &&
      (wrongSystem || projectMatchDepth(path, computer, { homeFolders }) > 0),
  );
  const ranked = others.toSorted(
    (a, b) =>
      projectMatchDepth(path, b, { homeFolders }) - projectMatchDepth(path, a, { homeFolders }) ||
      Number(a.background) - Number(b.background) ||
      a.label.localeCompare(b.label),
  );
  const order = ranked
    .filter((computer) => computer.reachable)
    .map((computer) => computer.environmentId);
  const waiting =
    (own !== undefined && ownFits && own.connecting) ||
    ranked.some((computer) => !computer.reachable && computer.connecting);
  const projectHome =
    computers
      .filter((computer) => pathFitsOs(path, computer.os))
      .map((computer) => ({
        computer,
        depth: projectMatchDepth(path, computer, { homeFolders: false }),
      }))
      .filter((entry) => entry.depth > 0)
      .toSorted(
        (a, b) =>
          b.depth - a.depth ||
          Number(a.computer.background) - Number(b.computer.background) ||
          a.computer.label.localeCompare(b.computer.label),
      )[0]?.computer ?? null;
  const home = own && ownFits ? own : projectHome;
  return { kind: "search", order, home, waiting };
}

/** What to tell the person when neither the cloud nor a connected computer has the file. */
export function fileComputerMissingText(home: FileComputer | null): string {
  if (!home) return "None of your connected computers has this file.";
  if (home.status === "sleeping") return `It's on ${home.label}, which is asleep.`;
  if (home.connecting) return `Connecting to ${home.label}…`;
  if (home.reachable) return `${home.label} doesn't have this file anymore.`;
  return `No copy in the cloud yet. It opens here when ${home.label} is back on.`;
}
