/**
 * Which bots to offer, and why, from what setup really found (founder,
 * 22.12: "suggest bots smarter, say plainly which ones and why").
 *
 * The team follows the person's own work: one bot per product they are really
 * busy with (`harbor-api` and `harbor-web` are one product), one for mail when
 * mail is connected, and the main bot over them. Nothing found means one bot,
 * not a stock team of made-up roles.
 *
 * A person who already has bots gets no second team (Misha, 22.12): the bot
 * that looks after a neighbouring project gets the new one too, small projects
 * go to the main bot, and only a big project nobody covers gets a new bot.
 *
 * `botReason` puts the reason in one sentence from the same numbers, so a
 * team designed by the model explains itself the same way.
 *
 * @module uno2/onboarding/teamDesign
 */
import type { OnboardingScanManifestV1, OnboardingScannedProject } from "./onboardingContract";

export const MAX_PROJECT_BOTS = 3;
/** Fewer chats than this in a month: the main bot takes the project along with the rest. */
export const MIN_CHATS_FOR_OWN_BOT = 10;
/** Fewer than this is a visit: no bot is told about the project. */
export const MIN_CHATS_TO_HAND_OVER = 3;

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
              ...(prev.session_count_14d !== undefined || project.session_count_14d !== undefined
                ? {
                    session_count_14d:
                      (prev.session_count_14d ?? 0) + (project.session_count_14d ?? 0),
                  }
                : {}),
              recent_titles: [...(prev.recent_titles ?? []), ...(project.recent_titles ?? [])],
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
  /** The apps it may use: mail that has a bot already gets no second one. */
  readonly connectors?: readonly string[] | undefined;
}

/** The bot that leads: the one called Uno, else the first one. */
export function existingMainBot(bots: readonly ExistingBotRef[]): ExistingBotRef | null {
  return bots.find((bot) => botNameKey(bot.name) === "uno") ?? bots[0] ?? null;
}

/** First words that say what a folder is, not which product it belongs to. */
const NOT_A_PRODUCT = new Set(
  "the new old my app web api site test demo next react node mobile desktop backend frontend server client landing temp copy project repo code".split(
    " ",
  ),
);

/** `harbor-api` → `harbor`: the product a project belongs to, or null when its name says nothing. */
export function productOf(slug: string): string | null {
  const first = slug.trim().toLowerCase().split(/[-_.\s]+/)[0] ?? "";
  return first.length >= 3 && !NOT_A_PRODUCT.has(first) && !/^\d+$/.test(first) ? first : null;
}

const UPPER = new Set(["api", "ui", "cli", "sdk", "ai", "ios", "crm", "cms", "seo", "db"]);

/** `harbor-api` → `Harbor API`. A name the person wrote with capitals or spaces stays as it is. */
export function readableName(name: string): string {
  const clean = name.trim();
  if (!clean || /[\p{Lu}\s]/u.test(clean)) return clean;
  return clean
    .split(/[-_]+/)
    .filter(Boolean)
    .map((word) =>
      UPPER.has(word) ? word.toUpperCase() : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(" ");
}

/** The first plain sentence of a README, when it is one: what the project is, in its own words. */
export function projectAbout(project: OnboardingScannedProject): string | null {
  for (const raw of (project.readme_excerpt ?? "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    // Badges, links, tables, code, a redacted key: not a sentence to put on a card.
    if (!/^[\p{L}\d]/u.test(line) || /[[\]<>|`*_]|https?:/.test(line)) return null;
    const sentence = (/^.+?[.!?](?=\s|$)/.exec(line)?.[0] ?? line).replace(/[.!?]+$/, "").trim();
    return sentence.length >= 10 && sentence.length <= 70 ? sentence : null;
  }
  return null;
}

const isCode = (project: OnboardingScannedProject) =>
  project.stack_hints.length > 0 || project.git_remote !== null;

export interface DesignedSpecialist {
  readonly baseId: string;
  readonly name: string;
  readonly role: string;
  readonly duties: readonly string[];
  readonly projects: readonly string[];
  readonly connectors: readonly string[];
}

/** A bot the person has, and the projects it gets on top of its own. Nothing is taken from it. */
export interface BotExtension {
  readonly bot_id: string;
  readonly name: string;
  readonly emoji?: string | undefined;
  /** What it looks after now. */
  readonly had: readonly string[];
  readonly projects: readonly string[];
  /** main = small projects nobody covers; product = a neighbour of what it has. */
  readonly why: "product" | "main";
}

export interface DesignedTeam {
  readonly specialists: readonly DesignedSpecialist[];
  readonly extensions: readonly BotExtension[];
}

function projectSpecialist(
  projects: readonly OnboardingScannedProject[],
  product: string | null,
  connectors: readonly string[],
): DesignedSpecialist {
  const first = projects[0]!;
  const alone = projects.length === 1;
  const name = readableName(alone ? first.name : product!);
  const what = joinNames(projects.map((project) => project.name));
  const about = alone ? projectAbout(first) : null;
  const code = projects.some(isCode);
  const doing = code ? `Builds and fixes ${alone ? name : what}` : `Looks after ${alone ? name : what}`;
  return {
    baseId: `bot-${alone ? first.slug : product!}`,
    name,
    role: about ? `${doing}: ${about.charAt(0).toLowerCase()}${about.slice(1)}` : doing,
    duties: code
      ? [`Make and test changes in ${what}`, "Report what changed in plain words"]
      : [`Do the tasks in ${what}`, "Keep its files and docs in order"],
    projects: projects.map((project) => project.slug),
    connectors: connectors.filter((id) => id === "github" && code),
  };
}

export function designTeam(input: {
  readonly manifests: readonly OnboardingScanManifestV1[];
  /** Projects in the proposal: a bot never gets one that isn't there. */
  readonly projectSlugs: readonly string[];
  readonly connectors: readonly string[];
  readonly existingBots?: readonly ExistingBotRef[] | undefined;
}): DesignedTeam {
  const existing = input.existingBots ?? [];
  const main = existingMainBot(existing);
  const helpers = existing.filter((bot) => bot !== main);
  const taken = new Set(existing.map((bot) => botNameKey(bot.name)));
  // The main bot works across projects, so it doesn't count as "this project has a bot".
  const covered = new Set(helpers.flatMap((bot) => bot.projects));
  const offered = new Set(input.projectSlugs);
  const seesAll = (bot: ExistingBotRef) => bot.projects.includes("*");

  const free = rankProjects(input.manifests).filter(
    (project) =>
      offered.has(project.slug) &&
      project.session_count_30d >= MIN_CHATS_TO_HAND_OVER &&
      !covered.has(project.slug),
  );

  const given = new Map<string, { bot: ExistingBotRef; slugs: string[]; why: "product" | "main" }>();
  const give = (bot: ExistingBotRef, slugs: readonly string[], why: "product" | "main") => {
    const fresh = slugs.filter((slug) => !seesAll(bot) && !bot.projects.includes(slug));
    if (fresh.length === 0) return;
    const entry = given.get(bot.id);
    if (entry) entry.slugs.push(...fresh);
    else given.set(bot.id, { bot, slugs: [...fresh], why });
  };

  /** The bot that has a neighbour of this project, or is called like it. */
  const ownerOf = (project: OnboardingScannedProject): ExistingBotRef | null => {
    const product = productOf(project.slug);
    const names = new Set(
      [project.name, project.slug, ...(product ? [product] : [])].map(botNameKey),
    );
    return (
      helpers.find((bot) => names.has(botNameKey(bot.name))) ??
      (product
        ? helpers.find((bot) => bot.projects.some((slug) => productOf(slug) === product))
        : undefined) ??
      (main && names.has(botNameKey(main.name)) ? main : null)
    );
  };

  // Projects of one product stay together, wherever they end up.
  const groups = new Map<string, OnboardingScannedProject[]>();
  for (const project of free) {
    const owner = ownerOf(project);
    if (owner) {
      give(owner, [project.slug], "product");
      continue;
    }
    const key = productOf(project.slug) ?? `=${project.slug}`;
    groups.set(key, [...(groups.get(key) ?? []), project]);
  }

  const chatsIn = (projects: readonly OnboardingScannedProject[]) =>
    projects.reduce((sum, project) => sum + project.session_count_30d, 0);
  const specialists: DesignedSpecialist[] = [];
  for (const [key, projects] of [...groups].toSorted((a, b) => chatsIn(b[1]) - chatsIn(a[1]))) {
    const product = key.startsWith("=") ? null : key;
    if (specialists.length < MAX_PROJECT_BOTS && chatsIn(projects) >= MIN_CHATS_FOR_OWN_BOT) {
      specialists.push(projectSpecialist(projects, product, input.connectors));
    } else if (main) {
      give(
        main,
        projects.map((project) => project.slug),
        "main",
      );
    }
  }

  const mail = input.connectors.filter((id) => id === "gmail" || id === "microsoft");
  const mailHasBot = existing.some((bot) => mail.some((id) => bot.connectors?.includes(id)));
  if (mail.length > 0 && !mailHasBot && !taken.has("inbox")) {
    specialists.push({
      baseId: "bot-inbox",
      name: "Inbox",
      role: "Sorts mail, drafts replies and prepares meetings",
      duties: ["Sort new mail and draft replies", "Prepare notes before meetings"],
      projects: [],
      connectors: mail,
    });
  }
  return {
    specialists,
    extensions: [...given.values()].map(({ bot, slugs, why }) => ({
      bot_id: bot.id,
      name: bot.name,
      ...(bot.emoji ? { emoji: bot.emoji } : {}),
      had: bot.projects,
      projects: slugs,
      why,
    })),
  };
}

export function joinNames(names: readonly string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  return `${names.slice(0, -1).join(", ")} and ${names.at(-1)!}`;
}

const chats = (n: number): string => `${n} ${n === 1 ? "chat" : "chats"}`;

const MAX_TOPIC_CHARS = 44;

/** Two newest chat titles of these projects, short enough for a card. */
function topicsOf(projects: readonly OnboardingScannedProject[]): readonly string[] {
  const lists = projects.map((project) => project.recent_titles ?? []);
  // One from each project first: two titles of the busiest say nothing about the second.
  const mixed = [0, 1].flatMap((at) => lists.flatMap((list) => list[at] ?? []));
  return mixed
    .slice(0, 2)
    .map((title) =>
      title.length <= MAX_TOPIC_CHARS
        ? title
        : `${title.slice(0, MAX_TOPIC_CHARS - 1).replace(/\s+\S*$/, "")}…`,
    );
}

/** `28 chats in 2 weeks. Latest: “Fix the tray icon”, “Import cookies”.` null = nothing to show. */
export function workEvidence(
  slugs: readonly string[],
  manifests: readonly OnboardingScanManifestV1[],
): string | null {
  const mine = rankProjects(manifests).filter(
    (project) => slugs.includes(project.slug) && project.session_count_30d > 0,
  );
  const month = mine.reduce((sum, project) => sum + project.session_count_30d, 0);
  if (month === 0) return null;
  const fresh = mine.reduce((sum, project) => sum + (project.session_count_14d ?? 0), 0);
  const count = fresh > 0 ? `${chats(fresh)} in 2 weeks` : `${chats(month)} this month`;
  const topics = topicsOf(mine);
  return topics.length > 0
    ? `${count}. Latest: ${topics.map((topic) => `“${topic}”`).join(", ")}.`
    : `${count}.`;
}

/**
 * Why this person gets this bot, from plain facts. null when nothing found
 * explains it: no reason is better than an invented one.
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
  const work = workEvidence(bot.projects, manifests);
  if (work) return work;
  if (bot.connectors.length > 0 && bot.projects.length === 0) {
    return `You connected ${joinNames(bot.connectors.slice(0, 3).map(connectorTitle))}, and no bot reads it yet.`;
  }
  return null;
}

/** Why a bot the person has gets more projects. */
export function extensionReason(
  extension: Pick<BotExtension, "had" | "projects" | "why">,
  manifests: readonly OnboardingScanManifestV1[],
): string {
  const names = new Map(rankProjects(manifests).map((p) => [p.slug, p.name] as const));
  const product = productOf(extension.projects[0] ?? "");
  const neighbour = extension.had.find((slug) => product !== null && productOf(slug) === product);
  const work = workEvidence(extension.projects, manifests)?.split(". ")[0]?.replace(/\.$/, "");
  if (extension.why === "main") {
    const small =
      extension.projects.length === 1 ? "a bot of its own" : "bots of their own";
    return work ? `${work}, too few for ${small}.` : `Too small for ${small}.`;
  }
  const next = neighbour ? `next to ${names.get(neighbour) ?? neighbour}` : "the same product";
  return work ? `${work}, ${next}.` : `It is ${next}.`;
}

/** What setup read and what comes of it, for the line above the team. */
export function teamLead(
  manifests: readonly OnboardingScanManifestV1[],
  team?: { readonly newBots: number; readonly extended: number },
): string {
  const found = rankProjects(manifests);
  const total = found.reduce((sum, project) => sum + project.session_count_30d, 0);
  if (found.length === 0) return "Uno found no projects yet, so you start with the essentials.";
  const projects = `${found.length} ${found.length === 1 ? "project" : "projects"}`;
  const read =
    total > 0 ? `Uno found ${chats(total)} in ${projects}.` : `Uno found ${projects}.`;
  if (!team || team.extended === 0) {
    const them = team?.newBots === 1 ? "This bot takes" : "These bots take";
    return `${read} ${them} ${total > 0 ? "that work" : "them"} over.`;
  }
  const more = `${team.extended} of your bots ${team.extended === 1 ? "gets" : "get"} more projects`;
  return team.newBots > 0
    ? `${read} You need ${team.newBots === 1 ? "one new bot" : `${team.newBots} new bots`}, and ${more}.`
    : `${read} You need no new bots: ${more}.`;
}

/**
 * How bots live, in three short sentences. Only promises what the person has:
 * their own computer is named only when one is connected.
 */
export function howBotsLive(hasComputer: boolean): readonly string[] {
  return [
    "Bots are always on, day and night.",
    hasComputer
      ? "They work on your computer while it’s on."
      : "They work in the cloud, so your computer can be off.",
    "When a task needs more, they start a temporary cloud computer.",
  ];
}

/** Proposed bots the person doesn't have yet (by name, whatever the case and punctuation). */
export function newBotsIn<T extends { readonly name: string }>(
  proposed: readonly T[],
  existingNames: readonly string[],
): readonly T[] {
  const have = new Set(existingNames.map(botNameKey));
  return proposed.filter((bot) => !have.has(botNameKey(bot.name)));
}
