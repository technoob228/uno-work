/**
 * Which bots to offer, and why, from what setup really found (founder,
 * 22.12: "suggest bots smarter, say plainly which ones and why").
 *
 * The team follows the person's own work: one bot per project they are
 * active in, one for mail when mail is connected, and the main bot over them. Nothing found means one bot, not a stock team of made-up roles.
 * Bots the person already has are kept and never offered twice.
 *
 * `botReason` puts the reason in one sentence from the same numbers, so a
 * team designed by the model explains itself the same way.
 *
 * @module uno2/onboarding/teamDesign
 */
import type { OnboardingScanManifestV1, OnboardingScannedProject } from "./onboardingContract";

export const MAX_PROJECT_BOTS = 3;
/** Fewer chats than this in a month is a visit, not a project to give a bot. */
export const MIN_CHATS_FOR_OWN_BOT = 3;

const CONNECTOR_TITLES: Readonly<Record<string, string>> = {
  gmail: "Gmail & Calendar",
  "google-drive": "Google Drive",
  notion: "Notion",
  github: "GitHub",
  microsoft: "Microsoft 365",
  telegram: "Telegram",
  slack: "Slack",
};

/** `google-drive` → `Google Drive`. */
export function connectorTitle(id: string): string {
  const known = CONNECTOR_TITLES[id.trim().toLowerCase()];
  if (known) return known;
  const words = id.trim().replaceAll(/[-_]+/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/**
 * One bot name, however it is written: `Billing API` and `billing-api` are the
 * same. The only comparison of bot names in setup, so what the screen hides and
 * what Launch creates never disagree. A name with no letters stays as it is.
 */
export function botNameKey(value: string): string {
  const clean = value.normalize("NFC").trim().toLowerCase();
  return clean.replaceAll(/[^\p{L}\p{N}]+/gu, "") || clean;
}

/** One project per slug across computers, with chats added up, most active first. */
export function rankProjects(
  manifests: readonly OnboardingScanManifestV1[],
): readonly OnboardingScannedProject[] {
  const bySlug = new Map<string, OnboardingScannedProject>();
  for (const manifest of manifests) {
    for (const project of manifest.projects) {
      const prev = bySlug.get(project.slug);
      bySlug.set(
        project.slug,
        prev
          ? {
              ...prev,
              session_count_30d: prev.session_count_30d + project.session_count_30d,
              stack_hints: prev.stack_hints.length > 0 ? prev.stack_hints : project.stack_hints,
            }
          : project,
      );
    }
  }
  return [...bySlug.values()].toSorted((a, b) => b.session_count_30d - a.session_count_30d);
}

/** The parts of a bot the person already has that matter here. */
export interface ExistingBotRef {
  readonly id: string;
  readonly name: string;
  /** Its face, so a new bot gets a different one. */
  readonly emoji?: string | undefined;
  readonly projects: readonly string[];
}

/** The bot that leads: the one called Uno, else the first one. */
export function existingMainBot(bots: readonly ExistingBotRef[]): ExistingBotRef | null {
  return bots.find((bot) => botNameKey(bot.name) === "uno") ?? bots[0] ?? null;
}

export interface DesignedSpecialist {
  readonly baseId: string;
  readonly name: string;
  readonly role: string;
  readonly duties: readonly string[];
  readonly projects: readonly string[];
  readonly connectors: readonly string[];
}

export function designSpecialists(input: {
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** Projects in the proposal: a bot never gets one that isn't there. */
  readonly projectSlugs: readonly string[];
  readonly connectors: readonly string[];
  readonly existingBots?: readonly ExistingBotRef[] | undefined;
}): readonly DesignedSpecialist[] {
  const existing = input.existingBots ?? [];
  const main = existingMainBot(existing);
  const taken = new Set(existing.map((bot) => botNameKey(bot.name)));
  // The main bot works across projects, so it doesn't count as "this project has a bot".
  const covered = new Set(existing.filter((bot) => bot !== main).flatMap((bot) => bot.projects));
  const offered = new Set(input.projectSlugs);

  const out: DesignedSpecialist[] = rankProjects(input.manifests)
    .filter(
      (project) =>
        offered.has(project.slug) &&
        project.session_count_30d >= MIN_CHATS_FOR_OWN_BOT &&
        !covered.has(project.slug) &&
        !taken.has(botNameKey(project.name)) &&
        !taken.has(botNameKey(project.slug)),
    )
    .slice(0, MAX_PROJECT_BOTS)
    .map((project) => {
      const code = project.stack_hints.length > 0 || project.git_remote !== null;
      return {
        baseId: `bot-${project.slug}`,
        name: project.name,
        role: code
          ? `Builds, fixes and checks ${project.name}`
          : `Handles tasks, files and docs in ${project.name}`,
        duties: code
          ? [`Make and test changes in ${project.name}`, "Report what changed in plain words"]
          : [`Do the tasks in ${project.name}`, "Keep its files and docs in order"],
        projects: [project.slug],
        connectors: input.connectors.filter((id) => id === "github" && code),
      };
    });

  const mail = input.connectors.filter((id) => id === "gmail" || id === "microsoft");
  if (mail.length > 0 && !taken.has("inbox")) {
    out.push({
      baseId: "bot-inbox",
      name: "Inbox",
      role: "Sorts mail, drafts replies and prepares meetings",
      duties: ["Sort new mail and draft replies", "Prepare notes before meetings"],
      projects: [],
      connectors: mail,
    });
  }
  return out;
}

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

const chats = (n: number): string => `${n} ${n === 1 ? "chat" : "chats"}`;

/**
 * Why this person gets this bot, in one sentence of plain facts. null when
 * nothing found explains it: no reason is better than an invented one.
 */
export function botReason(
  bot: {
    readonly is_main: boolean;
    readonly projects: readonly string[];
    readonly connectors: readonly string[];
  },
  manifests: readonly OnboardingScanManifestV1[],
): string | null {
  const found = rankProjects(manifests);
  if (bot.is_main) {
    if (found.length > 1) {
      const seen = found.filter((project) => bot.projects.includes(project.slug)).length;
      return seen === found.length
        ? `You have ${found.length} projects. This bot sees them all.`
        : `This bot sees ${seen} of your ${found.length} projects.`;
    }
    return "Start any task here. It suggests more bots when you need them.";
  }
  const mine = found.filter((project) => bot.projects.includes(project.slug));
  const total = mine.reduce((sum, project) => sum + project.session_count_30d, 0);
  if (total > 0) {
    const active = mine.filter((project) => project.session_count_30d > 0);
    const where =
      active.length > 3 ? `${active.length} projects` : joinNames(active.map((p) => p.name));
    return `You had ${chats(total)} in ${where} this month.`;
  }
  if (bot.connectors.length > 0 && bot.projects.length === 0) {
    return `You connected ${joinNames(bot.connectors.slice(0, 3).map(connectorTitle))}.`;
  }
  return null;
}

/** What setup read and what it means, for the line above the team. */
export function teamLead(manifests: readonly OnboardingScanManifestV1[]): string {
  const found = rankProjects(manifests);
  const total = found.reduce((sum, project) => sum + project.session_count_30d, 0);
  if (found.length === 0) return "Uno found no projects yet, so you start with the essentials.";
  const projects = `${found.length} ${found.length === 1 ? "project" : "projects"}`;
  return total > 0
    ? `Uno found ${chats(total)} in ${projects}. These bots take that work over.`
    : `Uno found ${projects}. These bots take them over.`;
}

/**
 * How bots live, in one line. Only promises what the person has: their own
 * computer is named only when one is connected.
 */
export function botsLiveLine(hasComputer: boolean): string {
  return hasComputer
    ? "Bots are always on. They work on your computer while it’s on, or on a temporary cloud one."
    : "Bots are always on. They work on temporary cloud computers.";
}

/** Proposed bots the person doesn't have yet (by name, whatever the case and punctuation). */
export function newBotsIn<T extends { readonly name: string }>(
  proposed: readonly T[],
  existingNames: readonly string[],
): readonly T[] {
  const have = new Set(existingNames.map(botNameKey));
  return proposed.filter((bot) => !have.has(botNameKey(bot.name)));
}
