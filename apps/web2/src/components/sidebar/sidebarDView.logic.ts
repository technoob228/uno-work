/**
 * Sidebar D, the line over the chats (Misha 16.10, w0138 point 5 and its
 * follow-up): one title that says what the list shows, a menu behind it that
 * groups and filters, and the rules for computers in the list.
 *
 * Grouping (ported from icp3/sidebar-v2, proto/chatGrouping.ts): any of
 * Project, Status, Computer in the order the person picks — none is one list,
 * newest first. Filters: some projects, some computers (null = all). Chats
 * outside any project folder are the "Home folder" pseudo-project.
 *
 * Computers: with one computer in view they are never mentioned. With more, a
 * project that does not live on this computer carries its computer's chip; a
 * project on several computers stays one project and its chats from other
 * computers carry a small chip; a sleeping computer is grey.
 */

import type { EnvironmentId, ProjectId } from "@t3tools/contracts";
import type {
  SidebarMachineSortOrder,
  SidebarProjectGroupingMode,
  SidebarProjectSortOrder,
  SidebarThreadSortOrder,
} from "@t3tools/contracts/settings";

import type { ThreadSortInput } from "../../lib/threadSort";
import { sortMachineEnvironmentIds } from "../../sidebarGrouping";
import { sortProjectsForSidebar } from "../Sidebar.logic";

// ── Group levels ─────────────────────────────────────────────────────────

export type SidebarGroupLevel = "computer" | "project" | "status";

export const SIDEBAR_GROUP_LEVELS: ReadonlyArray<{
  readonly id: SidebarGroupLevel;
  readonly name: string;
}> = [
  { id: "project", name: "Project" },
  { id: "status", name: "Status" },
  { id: "computer", name: "Computer" },
];

const LEVEL_NAME: Readonly<Record<SidebarGroupLevel, string>> = {
  project: "Project",
  status: "Status",
  computer: "Computer",
};

/** Until the person picks a grouping: by status (T65, Misha 24.11; before — by project). */
export const DEFAULT_GROUP_LEVELS: ReadonlyArray<SidebarGroupLevel> = ["status"];

/**
 * The levels to group by: the stored choice, else the default — By status,
 * for everyone who never picked one (T65, Misha 24.11). The older "Inbox
 * sidebar" switch no longer decides: off was its default, not a choice, and
 * on already meant by status.
 */
export function resolveGroupLevels(
  stored: ReadonlyArray<SidebarGroupLevel> | null,
): ReadonlyArray<SidebarGroupLevel> {
  return stored ?? DEFAULT_GROUP_LEVELS;
}

/** The levels that apply: each once, in order; Computer only with 2+ computers in view. */
export function effectiveLevels(
  levels: ReadonlyArray<SidebarGroupLevel>,
  computersInView: number,
): SidebarGroupLevel[] {
  const out: SidebarGroupLevel[] = [];
  for (const level of levels) {
    if (out.includes(level) || !(level in LEVEL_NAME)) continue;
    if (level === "computer" && computersInView < 2) continue;
    out.push(level);
  }
  return out;
}

/** Turn a level on (it goes last) or off. */
export function toggleLevel(
  levels: ReadonlyArray<SidebarGroupLevel>,
  level: SidebarGroupLevel,
): SidebarGroupLevel[] {
  return levels.includes(level) ? levels.filter((item) => item !== level) : [...levels, level];
}

/** Move a level one step up (-1) or down (+1); out of range = no change. */
export function moveLevel(
  levels: ReadonlyArray<SidebarGroupLevel>,
  level: SidebarGroupLevel,
  by: -1 | 1,
): SidebarGroupLevel[] {
  const from = levels.indexOf(level);
  const to = from + by;
  if (from === -1 || to < 0 || to >= levels.length) return [...levels];
  const next = [...levels];
  next[from] = next[to]!;
  next[to] = level;
  return next;
}

/** "Computer → Project", or "One list, newest first" with no level. */
export function levelsLabel(levels: ReadonlyArray<SidebarGroupLevel>): string {
  if (levels.length === 0) return "One list, newest first";
  return levels.map((level) => LEVEL_NAME[level]).join(" → ");
}

/**
 * The three simple views Settings offers (variant B), named as in the title
 * menu: By project (folders), One list, By status. Computer stays as it is;
 * any other mix is "custom". "Inbox" stays the name of the Inbox under Home.
 */
export type SidebarDPreset = "projects" | "list" | "inbox";

export const SIDEBAR_D_PRESETS: ReadonlyArray<{
  readonly id: SidebarDPreset;
  readonly label: string;
}> = [
  { id: "projects", label: "By project" },
  { id: "list", label: "One list" },
  { id: "inbox", label: "By status" },
];

export function presetOf(levels: ReadonlyArray<SidebarGroupLevel>): SidebarDPreset | null {
  const rest = levels.filter((level) => level !== "computer");
  if (rest.length === 0) return "list";
  if (rest.length === 1 && rest[0] === "project") return "projects";
  if (rest.length === 1 && rest[0] === "status") return "inbox";
  return null;
}

export function levelsForPreset(preset: SidebarDPreset, byComputer: boolean): SidebarGroupLevel[] {
  const head: SidebarGroupLevel[] = byComputer ? ["computer"] : [];
  switch (preset) {
    case "projects":
      return [...head, "project"];
    case "list":
      return head;
    case "inbox":
      return [...head, "status"];
  }
}

// ── Filters ──────────────────────────────────────────────────────────────

/** The pseudo-project of chats outside any project folder. */
export const HOME_FOLDER_GROUP_KEY = "home-folder";
export const HOME_FOLDER_GROUP_NAME = "Home folder";
/** Chats whose project this app doesn't know (gone, or not synced yet). */
export const UNKNOWN_PROJECT_GROUP_NAME = "Other chats";

/**
 * A project row's name. Night QA 18.12: a chat whose project the app didn't
 * know showed its internal key ("19a92dd5-…:f3e21f60-…") as the folder name.
 */
export function dProjectDisplayName(key: string, knownName: string | undefined): string {
  if (key === HOME_FOLDER_GROUP_KEY) return HOME_FOLDER_GROUP_NAME;
  const name = knownName?.trim();
  return name ? name : UNKNOWN_PROJECT_GROUP_NAME;
}

/**
 * A multi-pick filter (projects or computers): null = all. Toggling one when
 * all are shown keeps only it ("show me landing"); toggling the last one off,
 * or ending with every one on, goes back to all.
 */
export function toggleFilter(
  picked: ReadonlyArray<string> | null,
  id: string,
  all: ReadonlyArray<string>,
): string[] | null {
  const current = picked === null ? [] : picked.filter((item) => all.includes(item));
  // Picks not in the list right now (a computer still connecting after an
  // update) stay saved.
  const absent = picked === null ? [] : picked.filter((item) => !all.includes(item));
  const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
  if (next.length === 0 || all.every((item) => next.includes(item))) return null;
  return [...all.filter((item) => next.includes(item)), ...absent];
}

/** The picks that still exist; none left = all. */
export function livePicks(
  picked: ReadonlyArray<string> | null,
  all: ReadonlyArray<string>,
): ReadonlyArray<string> | null {
  if (picked === null) return null;
  const live = picked.filter((item) => all.includes(item));
  return live.length === 0 ? null : live;
}

export function passes(picked: ReadonlyArray<string> | null, id: string): boolean {
  return picked === null || picked.includes(id);
}

/**
 * Whether a live chat stays in the list. The open chat stays whatever the
 * filters say, as with Only mine: a chat opened from ⌘K or a link never leaves
 * the list empty-handed, and nothing is written over the person's filter. A
 * space is not a filter: it never shows another computer.
 */
export function chatPassesFilters(input: {
  readonly projectPicks: ReadonlyArray<string> | null;
  readonly computerPicks: ReadonlyArray<string> | null;
  readonly projectKey: string;
  readonly computer: string;
  readonly isOpen: boolean;
  readonly inSpace: boolean;
}): boolean {
  if (input.isOpen) return !input.inSpace || passes(input.computerPicks, input.computer);
  return (
    passes(input.projectPicks, input.projectKey) && passes(input.computerPicks, input.computer)
  );
}

/**
 * The line a chat's right-click menu adds for the project filter: back to all
 * while a filter is on; otherwise only this project, when there is more than
 * one to choose from. Null: nothing to offer.
 */
export function chatProjectFilterAction(input: {
  readonly picked: ReadonlyArray<string> | null;
  /** The chat's project; null: a chat that is in no project. */
  readonly project: { readonly key: string; readonly name: string } | null;
  readonly all: ReadonlyArray<string>;
}): { readonly label: string; readonly picks: ReadonlyArray<string> | null } | null {
  if (input.picked !== null) return { label: "Show all projects", picks: null };
  if (input.project === null || input.all.length < 2 || !input.all.includes(input.project.key)) {
    return null;
  }
  return { label: `Filter by ${input.project.name}`, picks: [input.project.key] };
}

// ── What the title says ──────────────────────────────────────────────────

/**
 * The title over the list says which chats it shows (critics 16.10: it is a
 * button, and "All projects" lied — it lists chats): "All chats", "Chats ·
 * landing", "Chats · 2 projects", "Chats · landing · MacBook"; while the
 * agents' chats are all behind their button (0.0.204, once Only mine) "My
 * chats", "My chats · landing". The grouping is seen in the list itself; the
 * filter is said here only (no second chip).
 */
export function sidebarDTitle(input: {
  /** Names of the picked projects; null = all. */
  readonly projectNames: ReadonlyArray<string> | null;
  /** Names of the picked computers; null = all. */
  readonly computerNames: ReadonlyArray<string> | null;
  /** The list holds only the person's chats: the agents' ones are behind "Agents' chats". */
  readonly onlyMine?: boolean;
}): string {
  const parts: string[] = [];
  const { projectNames, computerNames } = input;
  if (projectNames !== null) {
    parts.push(projectNames.length === 1 ? projectNames[0]! : `${projectNames.length} projects`);
  }
  if (computerNames !== null) {
    parts.push(
      computerNames.length === 1 ? computerNames[0]! : `${computerNames.length} computers`,
    );
  }
  if (input.onlyMine === true) {
    return parts.length === 0 ? "My chats" : `My chats · ${parts.join(" · ")}`;
  }
  return parts.length === 0 ? "All chats" : `Chats · ${parts.join(" · ")}`;
}

/** How chats are ordered inside each group (shared with the legacy sidebar's sort menu). */
export const SIDEBAR_THREAD_SORT_LABELS: Record<SidebarThreadSortOrder, string> = {
  updated_at: "Last user message",
  created_at: "Created at",
};

/** Work 2.0's Threads menu: the same two orders in plain words (QA 14.12). */
export const SIDEBAR_D_SORT_MENU_LABELS: Record<SidebarThreadSortOrder, string> = {
  updated_at: "Newest reply first",
  created_at: "Newest chat first",
};

/**
 * The four ready ways the title menu offers (critics 16.10); any other order
 * of levels is the person's own ("Customize…", Misha's Group by with order).
 */
export type SidebarDHeaderPreset = "list" | "project" | "status" | "computer";

export const SIDEBAR_D_HEADER_PRESETS: ReadonlyArray<{
  readonly id: SidebarDHeaderPreset;
  readonly label: string;
  readonly levels: ReadonlyArray<SidebarGroupLevel>;
}> = [
  { id: "list", label: "One list", levels: [] },
  { id: "project", label: "By project", levels: ["project"] },
  { id: "status", label: "By status", levels: ["status"] },
  { id: "computer", label: "By computer", levels: ["computer", "project"] },
];

export function headerPresetOf(
  levels: ReadonlyArray<SidebarGroupLevel>,
): SidebarDHeaderPreset | null {
  return (
    SIDEBAR_D_HEADER_PRESETS.find(
      (preset) =>
        preset.levels.length === levels.length &&
        preset.levels.every((level, index) => levels[index] === level),
    )?.id ?? null
  );
}

/**
 * What a chat row still has to say about its place (Misha 16.10: "в режиме
 * без сортинга надо показывать плашку… и в инбоксе"): the project when the
 * list is not grouped by project (since 28.10 its icon before the title, as
 * in T3 Code), the computer when several are in view and the list is not
 * grouped by computer.
 */
export function placeShown(
  levels: ReadonlyArray<SidebarGroupLevel>,
  multiComputer: boolean,
): { readonly project: boolean; readonly computer: boolean } {
  return {
    project: !levels.includes("project"),
    computer: multiComputer && !levels.includes("computer"),
  };
}

// ── Computers ────────────────────────────────────────────────────────────

/**
 * Computers named on a project row: none with one computer, none when the
 * project lives on this computer; otherwise every computer it lives on.
 */
export function projectRowComputers(input: {
  readonly computers: ReadonlyArray<string>;
  readonly thisComputer: string | null;
  readonly multiComputer: boolean;
}): ReadonlyArray<string> {
  if (!input.multiComputer) return [];
  if (input.thisComputer !== null && input.computers.includes(input.thisComputer)) return [];
  return [...new Set(input.computers)];
}

/**
 * Whether a chat row carries its computer's chip.
 * - one computer, or rows already under a computer header: never;
 * - right under a project row (`projectComputers`): only when the project
 *   spans several computers and the chat is not on this one (a project on one
 *   other computer already says so on its row);
 * - otherwise (`projectComputers` null): when not on this computer and the
 *   list's chats are on more than one computer (Misha 25.11: "uno-work" on
 *   every row hid the chat titles and told nothing).
 */
export function chatRowShowsComputer(input: {
  readonly chatComputer: string;
  readonly thisComputer: string | null;
  readonly multiComputer: boolean;
  readonly underComputerHeader: boolean;
  readonly projectComputers: ReadonlyArray<string> | null;
  /** How many computers the chats in the list are on (unknown: as if several). */
  readonly listComputerCount?: number;
}): boolean {
  if (!input.multiComputer || input.underComputerHeader) return false;
  if (input.chatComputer === input.thisComputer) return false;
  if (input.projectComputers === null) return (input.listComputerCount ?? 2) > 1;
  return new Set(input.projectComputers).size > 1;
}

export type SidebarDComputerStatus = "online" | "offline" | "sleeping" | "unknown";

export interface SidebarDComputer {
  /** Null for a computer on the account nothing has connected to yet. */
  readonly environmentId: string | null;
  readonly key: string;
  readonly label: string;
  readonly status: SidebarDComputerStatus;
  /** A cloud computer (an Uno box) or one of the person's own (a laptop). */
  readonly cloud?: boolean;
}

export function isComputerDimmed(computer: SidebarDComputer): boolean {
  return computer.status === "sleeping" || computer.status === "offline";
}

/** This computer first, then the others as given, the ones asleep or unreachable last. */
export function orderComputers(
  computers: ReadonlyArray<SidebarDComputer>,
  thisComputer: string | null,
): SidebarDComputer[] {
  const rank = (computer: SidebarDComputer) =>
    computer.environmentId !== null && computer.environmentId === thisComputer
      ? 0
      : isComputerDimmed(computer)
        ? 2
        : 1;
  const seen = new Set<string>();
  return computers
    .filter((computer) => {
      if (seen.has(computer.key)) return false;
      seen.add(computer.key);
      return true;
    })
    .map((computer, index) => ({ computer, index }))
    .toSorted((a, b) => rank(a.computer) - rank(b.computer) || a.index - b.index)
    .map(({ computer }) => computer);
}

// ── The tree ─────────────────────────────────────────────────────────────

export interface SidebarDGroupNode<T> {
  readonly level: SidebarGroupLevel;
  /** Status id, computer key or project group key. */
  readonly id: string;
  /** Unique across the tree — the fold key ("computer:mac/project:landing"). */
  readonly path: string;
  readonly depth: number;
  /** Every chat under this group, in the incoming order (newest first). */
  readonly chats: ReadonlyArray<T>;
  /** Null on the last level: the chats are listed under it. */
  readonly children: ReadonlyArray<SidebarDGroupNode<T>> | null;
  /** The level values of this group and its parents. */
  readonly trail: Readonly<Partial<Record<SidebarGroupLevel, string>>>;
}

type Trail = Readonly<Partial<Record<SidebarGroupLevel, string>>>;

function orderedKeys<T>(
  chats: ReadonlyArray<T>,
  keyOf: (chat: T) => string,
  preferred: ReadonlyArray<string> | undefined,
  seeded: ReadonlyArray<string>,
): string[] {
  const present: string[] = [];
  for (const chat of chats) {
    const key = keyOf(chat);
    if (!present.includes(key)) present.push(key);
  }
  for (const key of seeded) if (!present.includes(key)) present.push(key);
  if (!preferred) return present;
  const rank = (key: string) => {
    const index = preferred.indexOf(key);
    return index === -1 ? preferred.length + present.indexOf(key) : index;
  };
  return present.toSorted((a, b) => rank(a) - rank(b));
}

/**
 * Group chats by the levels in order; null with no level (one flat list).
 * Groups keep the order of their newest chat unless `orderOf` fixes it;
 * `seedOf` adds groups without chats (a project with nothing live, a computer
 * asleep) — never under a status ("Working › landing (empty)" means nothing).
 */
export function groupSidebarChats<T>(input: {
  readonly chats: ReadonlyArray<T>;
  readonly levels: ReadonlyArray<SidebarGroupLevel>;
  readonly keyOf: Readonly<Record<SidebarGroupLevel, (chat: T) => string>>;
  readonly orderOf?: Readonly<Partial<Record<SidebarGroupLevel, ReadonlyArray<string>>>>;
  readonly seedOf?: Readonly<
    Partial<Record<SidebarGroupLevel, (trail: Trail) => ReadonlyArray<string>>>
  >;
}): ReadonlyArray<SidebarDGroupNode<T>> | null {
  if (input.levels.length === 0) return null;
  const build = (
    chats: ReadonlyArray<T>,
    depth: number,
    parentPath: string,
    trail: Trail,
  ): SidebarDGroupNode<T>[] => {
    const level = input.levels[depth]!;
    const keyOf = input.keyOf[level];
    const seeded = trail.status !== undefined ? [] : (input.seedOf?.[level]?.(trail) ?? []);
    const last = depth === input.levels.length - 1;
    return orderedKeys(chats, keyOf, input.orderOf?.[level], seeded).map((id) => {
      const mine = chats.filter((chat) => keyOf(chat) === id);
      const path = `${parentPath}${parentPath ? "/" : ""}${level}:${id}`;
      const nextTrail = { ...trail, [level]: id };
      return {
        level,
        id,
        path,
        depth,
        chats: mine,
        children: last ? null : build(mine, depth + 1, path, nextTrail),
        trail: nextTrail,
      };
    });
  };
  return build(input.chats, 0, "", {});
}

// ── Order of projects and computers (the old sidebar's sort menu) ───────

/**
 * Work 2.0 brings back the old sidebar's project and computer settings
 * (QA 14.12: they were lost with the new list). Same settings, same defaults:
 * projects by their newest reply, one project per repository folder across
 * computers, computers by recent activity, this computer's chats only.
 */
export const SIDEBAR_D_PROJECT_SORT_LABELS: Record<SidebarProjectSortOrder, string> = {
  updated_at: "Newest reply first",
  created_at: "Newest chat first",
  manual: "My order",
};

export const SIDEBAR_D_PROJECT_GROUPING_LABELS: Record<SidebarProjectGroupingMode, string> = {
  repository_path: "Same repo and folder",
  repository: "Same repo",
  separate: "Don't merge",
};

export const SIDEBAR_D_COMPUTER_SORT_LABELS: Record<SidebarMachineSortOrder, string> = {
  activity: "Recently active",
  name: "Name",
  manual: "Order added",
};

/**
 * The project rows' order (the tree's `orderOf.project`): the old sidebar's
 * `sortProjectsForSidebar` over the logical projects, each with its chats.
 * `projects` come in the person's own order ("My order" keeps it); the Home
 * folder, when the caller adds it, is one more project sorted by its chats.
 */
export function orderDProjectKeys(input: {
  readonly projects: ReadonlyArray<{
    readonly key: string;
    readonly name: string;
    readonly createdAt?: string | undefined;
    readonly updatedAt?: string | undefined;
  }>;
  readonly chats: ReadonlyArray<{ readonly projectKey: string } & ThreadSortInput>;
  readonly sortOrder: SidebarProjectSortOrder;
}): string[] {
  return sortProjectsForSidebar(
    input.projects.map((project) => ({
      id: project.key,
      name: project.name,
      createdAt: project.createdAt,
      updatedAt: project.updatedAt,
    })),
    input.chats.map((chat) => ({ ...chat, projectId: chat.projectKey as ProjectId })),
    input.sortOrder,
  ).map((project) => project.id);
}

/**
 * The computers' order (headers in By computer, the filter's list). Recently
 * active keeps the new list's rule on top of the old sort: this computer
 * first, the ones asleep or unreachable last. Name and Order added are the
 * person's own choice and decide alone.
 */
export function sortDComputers(input: {
  readonly computers: ReadonlyArray<SidebarDComputer>;
  readonly thisComputer: string | null;
  readonly sortOrder: SidebarMachineSortOrder;
  /** `sidebarMachineOrder`: the order the computers were first seen in. */
  readonly manualOrder: ReadonlyArray<string>;
  readonly lastActivityAt: (key: string) => string | null;
}): SidebarDComputer[] {
  const byKey = new Map<string, SidebarDComputer>();
  for (const computer of input.computers) {
    if (!byKey.has(computer.key)) byKey.set(computer.key, computer);
  }
  // Keys are environment ids, or an account box's key: the sort treats both as ids.
  const keys = sortMachineEnvironmentIds({
    environmentIds: [...byKey.keys()] as EnvironmentId[],
    sortOrder: input.sortOrder,
    manualOrder: input.manualOrder,
    resolveLabel: (key) => byKey.get(key)?.label ?? null,
    resolveLastActivityAt: (key) => input.lastActivityAt(key),
  });
  const sorted = keys.map((key) => byKey.get(key)!);
  return input.sortOrder === "activity" ? orderComputers(sorted, input.thisComputer) : sorted;
}

/**
 * "Move up" / "Move down" on a project row while projects are in My order:
 * the project next to it among the rows shown (the Home folder never moves
 * and is never a neighbour). Null: nothing that way.
 */
export function projectMoveNeighbours(
  rows: ReadonlyArray<string>,
  key: string,
): { readonly up: string | null; readonly down: string | null } {
  const movable = rows.filter((row) => row !== HOME_FOLDER_GROUP_KEY);
  const index = movable.indexOf(key);
  if (index === -1) return { up: null, down: null };
  return { up: movable[index - 1] ?? null, down: movable[index + 1] ?? null };
}
