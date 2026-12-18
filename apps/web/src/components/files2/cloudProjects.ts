/**
 * Files 2.0 and the account's cloud — the pure part: which project a cloud
 * entry is, where a project opens from, the paths of a cloud folder and the
 * one quiet line about edits still on a computer.
 *
 * The rule (Misha 17.12, "the project's state does not depend on computers,
 * it just is"): with the cloud open for the account, the web and the phone read
 * every project from the cloud and never through a computer; the desktop app
 * reads a project from this very computer when its working copy is here
 * (these are the hands), else from the cloud too.
 *
 * @module components/files2/cloudProjects
 */
import type { CloudHand, CloudProject } from "../../uno2/projectStoreClient";

/** The top of a cloud project in Files' paths. */
export const CLOUD_ROOT = "/";

/** Uno Git's project name from a folder name (as `slugName` in the app SDK). */
export function slugName(raw: string): string | null {
  const slug = raw
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, 64)
    .replace(/[-.]+$/, "");
  return /^[a-z0-9][a-z0-9._-]{0,63}$/.test(slug) ? slug : null;
}

const baseName = (path: string) => path.replace(/\/+$/, "").split("/").pop() ?? "";

/** "/docs/a.md" → "docs/a.md": the path the console takes. */
export function cloudApiPath(path: string): string {
  return path.replace(/^\/+/, "").replace(/\/+$/, "");
}

/** A child of a cloud folder in Files' paths. */
export function cloudChildPath(folder: string, name: string): string {
  return folder === CLOUD_ROOT ? `/${name}` : `${folder.replace(/\/+$/, "")}/${name}`;
}

interface LocalProjectLike {
  readonly key: string;
  readonly name: string;
  readonly updatedAt: string | null;
  readonly members: ReadonlyArray<{ readonly root: string; readonly name: string }>;
}

/**
 * The cloud project this local project is: matched by the name Uno Git gives a
 * folder (its last part, slugged), else by its display name.
 */
export function cloudMatchFor(
  local: LocalProjectLike,
  byName: ReadonlyMap<string, CloudProject>,
): CloudProject | null {
  for (const member of local.members) {
    const slug = slugName(baseName(member.root));
    const match = slug ? byName.get(slug) : undefined;
    if (match) return match;
  }
  const slug = slugName(local.name);
  return (slug ? byName.get(slug) : undefined) ?? null;
}

/**
 * Local projects with their cloud entries attached, plus the projects that are
 * only in the cloud (made in the web, or on a computer that isn't connected
 * here). Shared projects (`~<id>`) never match a local folder by name.
 */
export function joinCloudProjects<T extends LocalProjectLike>(
  local: ReadonlyArray<T>,
  cloud: ReadonlyArray<CloudProject> | null,
  make: (cloud: CloudProject) => T,
): Array<T & { readonly cloud: CloudProject | null }> {
  if (cloud === null) return local.map((project) => ({ ...project, cloud: null }));
  const byName = new Map(
    cloud
      .filter((project) => !project.ref.startsWith("~"))
      .map((project) => [project.name, project]),
  );
  const used = new Set<string>();
  const joined = local.map((project) => {
    const match = cloudMatchFor(project, byName);
    if (match && !used.has(match.ref)) {
      used.add(match.ref);
      return { ...project, cloud: match };
    }
    return { ...project, cloud: null };
  });
  for (const project of cloud) {
    if (used.has(project.ref)) continue;
    joined.push({ ...make(project), cloud: project });
  }
  return joined;
}

/** The key of a project that is only in the cloud. */
export const cloudOnlyKey = (ref: string) => `cloud:${ref}`;

/**
 * Whether a project opens from the cloud. Desktop: not when its working copy
 * is on this computer (`localHere`). Everywhere else: whenever it is in the
 * cloud — never through some other computer.
 */
export function opensFromCloud(input: {
  readonly inCloud: boolean;
  readonly desktop: boolean;
  readonly localHere: boolean;
}): boolean {
  if (!input.inCloud) return false;
  return !(input.desktop && input.localHere);
}

function clock(iso: string, now: Date): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const sameDay = at.toDateString() === now.toDateString();
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return sameDay
    ? time
    : `${at.toLocaleDateString([], { month: "short", day: "numeric" })}, ${time}`;
}

/**
 * The one quiet line about edits a computer that is off still holds:
 * "Edits on MacBook Air since 14:00 arrive when it's back on." Null when none.
 * A computer that is on sends its own edits by itself, so it gets no line.
 */
export function unsentEditsLine(
  hands: ReadonlyArray<CloudHand>,
  now: Date = new Date(),
): string | null {
  const waiting = hands
    .filter((hand) => !hand.online && hand.dirtySince !== null)
    .toSorted((a, b) => (a.dirtySince ?? "").localeCompare(b.dirtySince ?? ""));
  const first = waiting[0];
  if (!first?.dirtySince) return null;
  const name = first.name || "a computer";
  const since = clock(first.dirtySince, now);
  const more = waiting.length > 1 ? ` and ${waiting.length - 1} more` : "";
  return `Edits on ${name}${more}${since ? ` since ${since}` : ""} arrive when it's back on.`;
}

/** Who wrote a version from this screen: "Edited in the browser (iPhone)". */
export function screenAuthorName(userAgent: string, desktop: boolean): string {
  if (desktop) return "Edited in Uno Work";
  const device = /iPhone/.test(userAgent)
    ? "iPhone"
    : /iPad/.test(userAgent)
      ? "iPad"
      : /Android/.test(userAgent)
        ? "Android"
        : null;
  return device ? `Edited in the browser (${device})` : "Edited in the browser";
}

export interface DiffRow {
  readonly kind: "same" | "theirs" | "mine";
  readonly text: string;
}

/** Lines past this on either side: no line-by-line compare, the two texts as they are. */
const DIFF_MAX_LINES = 2_000;

/** Their text against mine, line by line (Compare in a conflict). */
export function lineDiff(theirs: string, mine: string): DiffRow[] {
  const a = theirs.split("\n");
  const b = mine.split("\n");
  if (a.length > DIFF_MAX_LINES || b.length > DIFF_MAX_LINES) {
    return [
      ...a.map((text): DiffRow => ({ kind: "theirs", text })),
      ...b.map((text): DiffRow => ({ kind: "mine", text })),
    ];
  }
  // Longest common subsequence, from the end.
  const width = b.length + 1;
  const table = new Uint32Array((a.length + 1) * width);
  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      table[i * width + j] =
        a[i] === b[j]
          ? table[(i + 1) * width + j + 1]! + 1
          : Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
    }
  }
  const rows: DiffRow[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      rows.push({ kind: "same", text: a[i]! });
      i += 1;
      j += 1;
    } else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) {
      rows.push({ kind: "theirs", text: a[i]! });
      i += 1;
    } else {
      rows.push({ kind: "mine", text: b[j]! });
      j += 1;
    }
  }
  for (; i < a.length; i += 1) rows.push({ kind: "theirs", text: a[i]! });
  for (; j < b.length; j += 1) rows.push({ kind: "mine", text: b[j]! });
  return rows;
}
