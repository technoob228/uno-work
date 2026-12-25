/**
 * What the person ticks before a project's keys go anywhere. Names only: the
 * computer never tells a value. Pure; the computer itself checks every key
 * against the answer again (`projectKeyChoice.ts` in the server).
 *
 * @module projectKeys/keysDraft
 */
import type { ProjectKeyChoice, ProjectKeysLook } from "@t3tools/contracts";

export type KeysLook = ProjectKeysLook["projects"][number];

/** One project of the question. `look`: null when its computer can't list keys. */
export interface KeysProject {
  readonly key: string;
  readonly title: string;
  /** Undefined: still being read. */
  readonly look: KeysLook | null | undefined;
}

export interface KeysDraft {
  /** "Later": the projects go without keys, and the question stays with each. */
  readonly later: boolean;
  /** Ticks the person changed: project key → key name → on. */
  readonly ticks: Readonly<Record<string, Readonly<Record<string, boolean>>>>;
}

export interface KeysAnswer {
  readonly send: readonly string[];
  readonly keep: readonly string[];
}

export const EMPTY_DRAFT: KeysDraft = { later: false, ticks: {} };

const keysOf = (project: KeysProject) => project.look?.keys ?? [];

/** Everything is ticked at first, but for what they kept here before. */
export const isTicked = (
  draft: KeysDraft,
  project: string,
  key: { readonly name: string; readonly choice: ProjectKeyChoice },
): boolean => !draft.later && (draft.ticks[project]?.[key.name] ?? key.choice !== "keep");

export interface KeysCount {
  readonly on: number;
  readonly total: number;
}

export const countIn = (draft: KeysDraft, project: KeysProject): KeysCount => {
  const keys = keysOf(project);
  return { on: keys.filter((key) => isTicked(draft, project.key, key)).length, total: keys.length };
};

export const countAll = (draft: KeysDraft, projects: readonly KeysProject[]): KeysCount =>
  projects
    .map((project) => countIn(draft, project))
    .reduce((sum, one) => ({ on: sum.on + one.on, total: sum.total + one.total }), {
      on: 0,
      total: 0,
    });

/** A tick after "Later" starts from nothing ticked: that is what the screen showed. */
const settled = (draft: KeysDraft, projects: readonly KeysProject[]): KeysDraft["ticks"] =>
  draft.later
    ? Object.fromEntries(
        projects.map((project) => [
          project.key,
          Object.fromEntries(keysOf(project).map((key) => [key.name, false])),
        ]),
      )
    : draft.ticks;

export const tickKey = (
  draft: KeysDraft,
  projects: readonly KeysProject[],
  project: string,
  name: string,
  on: boolean,
): KeysDraft => {
  const ticks = settled(draft, projects);
  return { later: false, ticks: { ...ticks, [project]: { ...ticks[project], [name]: on } } };
};

/** "All" and "None", for these projects. */
export const tickAll = (
  draft: KeysDraft,
  projects: readonly KeysProject[],
  which: readonly KeysProject[],
  on: boolean,
): KeysDraft => ({
  later: false,
  ticks: {
    ...settled(draft, projects),
    ...Object.fromEntries(
      which.map((project) => [
        project.key,
        Object.fromEntries(keysOf(project).map((key) => [key.name, on])),
      ]),
    ),
  },
});

export const putOff = (draft: KeysDraft): KeysDraft => ({ ...draft, later: true });

/** What to tell the project's computer. Null: it lists no keys, so nothing was asked. */
export function answerFor(draft: KeysDraft, project: KeysProject): KeysAnswer | null {
  if (!project.look) return null;
  if (draft.later) return { send: [], keep: [] };
  const keys = keysOf(project);
  return {
    send: keys.filter((key) => isTicked(draft, project.key, key)).map((key) => key.name),
    keep: keys.filter((key) => !isTicked(draft, project.key, key)).map((key) => key.name),
  };
}

export const answersFor = (
  draft: KeysDraft,
  projects: readonly KeysProject[],
): Readonly<Record<string, KeysAnswer>> =>
  Object.fromEntries(
    projects.flatMap((project) => {
      const answer = answerFor(draft, project);
      return answer ? [[project.key, answer] as const] : [];
    }),
  );

/** "Keys: 7 of 9". Null: there is nothing to choose. */
export function keysLine(draft: KeysDraft, projects: readonly KeysProject[]): string | null {
  const { on, total } = countAll(draft, projects);
  if (total === 0) return null;
  return draft.later ? "Keys: later" : `Keys: ${on} of ${total}`;
}

/** Still being read: until then nobody can say what would go. */
export const keysReading = (projects: readonly KeysProject[]): boolean =>
  projects.some((project) => project.look === undefined);

/** "1 new key" on a project that is in the cloud already. */
export const newKeysLabel = (count: number): string => `${count} new ${count === 1 ? "key" : "keys"}`;
