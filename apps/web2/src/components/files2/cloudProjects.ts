/**
 * Files 2.0 and the account's cloud — the pure part: which project a cloud
 * entry is, where a project opens from, the paths of a cloud folder and the
 * one quiet line about edits still on a computer.
 *
 * The rule (Misha 17–18.12, "the project's state does not depend on computers,
 * it just is"): the cloud is the source and is read first; nothing about
 * computers is shown. Quietly, a computer that is on is read instead when the
 * cloud can't serve the project (no answer in time, a history past its limits)
 * or is known to be behind it (an older Work there that doesn't report, edits
 * not yet sent). With every computer off: the cloud, plus one quiet line about
 * edits still on one. The desktop app reads its own working copy here.
 *
 * @module components/files2/cloudProjects
 */
import type { CloudAuthor, CloudHand, CloudProject } from "../../uno2/projectStoreClient";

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
 * Projects by key; a project in the cloud is also found by its cloud key
 * (`cloud:<ref>`), so a link made while its computer was off still opens it.
 */
export function projectKeyMap<
  T extends { readonly key: string; readonly cloud: CloudProject | null },
>(projects: ReadonlyArray<T>): Map<string, T> {
  const byKey = new Map(projects.map((project) => [project.key, project]));
  for (const project of projects) {
    const alias = project.cloud ? cloudOnlyKey(project.cloud.ref) : null;
    if (alias && !byKey.has(alias)) byKey.set(alias, project);
  }
  return byKey;
}

/**
 * The cloud project a path on a computer belongs to, and the path from the
 * project's top: `/home/uno/projects/uno-engine/docs/a.md` → uno-engine,
 * `/docs/a.md`. The folder is matched by the name Uno Git gives it — first the
 * one right under a `projects` folder, else the deepest folder that matches.
 */
export function cloudProjectForPath(
  path: string,
  cloud: ReadonlyArray<CloudProject>,
  kind: "file" | "folder" = "file",
): { readonly ref: string; readonly path: string } | null {
  const byName = new Map(
    cloud
      .filter((project) => !project.ref.startsWith("~"))
      .map((project) => [project.name, project]),
  );
  const parts = path.split("/").filter(Boolean);
  const at = (index: number) => {
    const slug = slugName(parts[index] ?? "");
    const match = slug ? byName.get(slug) : undefined;
    return match ? { ref: match.ref, path: `/${parts.slice(index + 1).join("/")}` } : null;
  };
  for (let index = 1; index < parts.length; index += 1) {
    if (parts[index - 1] === "projects") {
      const found = at(index);
      if (found) return found;
    }
  }
  // A file's own name is never the project.
  for (let index = parts.length - (kind === "file" ? 2 : 1); index >= 0; index -= 1) {
    const found = at(index);
    if (found) return found;
  }
  return null;
}

/**
 * Where a project is read from. The cloud first; quietly a computer instead
 * when the cloud is known to be behind one that is on:
 * - desktop: the working copy on this very computer (these are the hands);
 * - a computer is on but no computer reports to the cloud (an older Work
 *   there: the cloud may lag minutes, uncommitted work never arrives);
 * - a computer that is on says it has edits not yet in the cloud.
 * With no computer on, always the cloud. (A cloud that doesn't answer is the
 * caller's other fallback: `CLOUD_PROBE_MS`.)
 */
export function chooseProjectSource(input: {
  readonly inCloud: boolean;
  readonly desktop: boolean;
  readonly localHere: boolean;
  readonly computerOn: boolean;
  readonly hands: ReadonlyArray<CloudHand>;
}): "cloud" | "computer" {
  if (!input.inCloud) return "computer";
  if (input.desktop && input.localHere) return "computer";
  if (!input.computerOn) return "cloud";
  const reporting = input.hands.filter((hand) => hand.online);
  if (reporting.length === 0) return "computer";
  return reporting.some((hand) => hand.dirtySince !== null) ? "computer" : "cloud";
}

/** The cloud gets this long to show a project's top before a computer that is on is read instead. */
export const CLOUD_PROBE_MS = 6_000;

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

/**
 * Who changed the place in a conflict, by who acted — never a machine, unless
 * nothing else is known: a bot by its name, the person as "you on another
 * device", a computer's name only when the version doesn't say who worked there.
 */
export function conflictLine(by: CloudAuthor | null): string {
  if (by?.kind === "bot" && by.name) return `${by.name} just changed this part.`;
  if (by?.kind === "person" || by?.kind === "screen") {
    return "You just changed this part on another device.";
  }
  if (by?.kind === "computer" && by.name) return `This part was just changed on ${by.name}.`;
  return "This part was just changed elsewhere.";
}

/**
 * The keys the cloud refuses (the same list as `SECRET_PATTERN` of the app SDK's
 * sync): used only to point at the line, the cloud decides.
 */
const KEY_PATTERN = new RegExp(
  [
    String.raw`\b(unollm_|uno_(?:usr|agt|box|gpu|gpc|gps|gpa|cmp)_|unor_)[A-Za-z0-9_\-]{12,}`,
    String.raw`\b(sk-ant-|sk-or-v1-|sk-proj-)[A-Za-z0-9_\-]{16,}`,
    String.raw`\b(ghp_|gho_|ghs_|ghu_|github_pat_)[A-Za-z0-9_]{20,}`,
  ].join("|"),
);

/** Why a text with a key isn't saved, and what to take out. */
export function keyRefusedLine(content: string): string {
  const lines = content.split("\n");
  const index = lines.findIndex((line) => KEY_PATTERN.test(line));
  const match = index >= 0 ? KEY_PATTERN.exec(lines[index]!) : null;
  const where = match
    ? `Line ${index + 1} has a key (${match[0].slice(0, 6)}…)`
    : "This text has a key";
  return `${where}, so it isn't saved yet. Take the key out to save; keys go in the project's keys.`;
}

/** One line of a version in Versions: who, in the person's words. */
export function versionWhoLine(version: {
  readonly by: CloudAuthor | null;
  readonly restoredFrom: string | null;
}): string {
  const by = version.by;
  const who =
    by?.kind === "bot" && by.name
      ? by.name
      : by?.kind === "screen"
        ? by.name.replace(/^Edited in /, "You in ") || "You"
        : by?.kind === "person"
          ? "You"
          : by?.kind === "computer" && by.name
            ? by.name
            : "Saved";
  return version.restoredFrom ? `${who} · restored an earlier version` : who;
}

/**
 * The one status line of a project from the cloud: "Needs you" when something
 * stops it, else the quiet line about edits on a computer that is off. Text a
 * computer wrote is shown as text only.
 */
export function projectStatusLine(project: CloudProject, now: Date = new Date()): string | null {
  const problem = project.problem ?? project.hands.find((hand) => hand.problem)?.problem ?? null;
  if (problem) return problem.detail ? `Needs you: ${problem.detail}` : "Needs you";
  return unsentEditsLine(project.hands, now);
}
