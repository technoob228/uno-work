/**
 * Who a bot is: its first instructions and its face. A new bot starts from
 * the neutral "Helper" text (New bot asks only for a name — Misha 15.12 on
 * roles: "зачем"); bots made earlier from the Developer or Accounts manager
 * text keep it and are still named by it in one short line; a bot with its
 * own text is Custom. Its face is a persona emoji it gets by itself.
 *
 * Pure: no React, no I/O.
 *
 * @module components/uno2/botProfile.logic
 */
import { randomPersonaFace } from "../assistants/assistantAvatar.logic";
import type { AvatarTone } from "../assistants/assistantTeam.logic";

export type BotRoleId = "developer" | "helper" | "accounts";

export type BotRoleChoice = BotRoleId | "custom";

export interface BotRoleTemplate {
  readonly id: BotRoleId;
  readonly label: string;
  /** The name the New bot dialog suggests for it. */
  readonly suggestedName: string;
  readonly role: string;
  readonly character: string;
  readonly duties: readonly string[];
}

export const BOT_ROLE_TEMPLATES: readonly BotRoleTemplate[] = [
  {
    id: "developer",
    label: "Developer",
    suggestedName: "Dev",
    role: "Developer for your projects: builds features, fixes bugs and ships changes, checking with you before anything risky.",
    character: "Direct · Brief",
    duties: ["Build and fix code", "Review changes and run checks", "Report what shipped"],
  },
  {
    id: "helper",
    label: "Helper",
    suggestedName: "Helper",
    role: "Everyday helper: answers questions, keeps reminders, drafts notes and takes small tasks off your plate.",
    character: "Warm · Brief",
    duties: ["Answer questions", "Reminders and follow-ups", "Drafts and summaries"],
  },
  {
    id: "accounts",
    label: "Accounts manager",
    suggestedName: "Accounts",
    role: "Accounts manager: keeps an eye on your services, subscriptions and bills, and tells you before something runs out.",
    character: "Calm · Precise",
    duties: ["Watch subscriptions and limits", "Track bills and renewals", "Flag anything unusual"],
  },
];

export const DEFAULT_BOT_ROLE: BotRoleId = "helper";

export function botRoleTemplate(id: BotRoleId): BotRoleTemplate {
  return BOT_ROLE_TEMPLATES.find((item) => item.id === id)!;
}

/** A template when the bot's role text is exactly one; anything else is Custom. */
export function botRoleOf(bot: { readonly role: string }): BotRoleChoice {
  const role = bot.role.trim();
  return BOT_ROLE_TEMPLATES.find((item) => item.role === role)?.id ?? "custom";
}

/** What picking a template writes on the bot. */
export function botRolePatch(id: BotRoleId): {
  readonly role: string;
  readonly character: string;
  readonly duties: readonly string[];
} {
  const template = botRoleTemplate(id);
  return { role: template.role, character: template.character, duties: [...template.duties] };
}

const ROLE_LINE_MAX_WORDS = 5;
/** Words a short line should not end on ("Main Uno orchestrator and…"). */
const DANGLING_WORDS = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
  "with",
]);

/**
 * One short line under a bot's name: the template's name, or for a Custom
 * bot its first few words — up to the first punctuation mark or bracket,
 * at most five words, never a path (`~/seersite`) or a wall of text. An
 * empty role says nothing.
 */
export function botRoleLine(bot: { readonly role: string }): string {
  const choice = botRoleOf(bot);
  if (choice !== "custom") return botRoleTemplate(choice).label;
  const clause = bot.role.trim().split(/[.,:;!?()[\]{}<>—–\n]|\s-\s/)[0] ?? "";
  const kept: string[] = [];
  for (const word of clause.split(/\s+/)) {
    if (word.length === 0) continue;
    // A path or a link ends the line: what follows is about where, not who.
    if (/^(~|\.{0,2}\/|[a-z]+:\/\/)/i.test(word)) break;
    kept.push(word);
    if (kept.length === ROLE_LINE_MAX_WORDS) break;
  }
  while (kept.length > 1 && DANGLING_WORDS.has((kept[kept.length - 1] ?? "").toLowerCase())) {
    kept.pop();
  }
  return kept.join(" ");
}

/** A free name for a new bot: `Dev`, else `Dev 2`, `Dev 3`… */
export function suggestBotName(id: BotRoleId, taken: readonly string[]): string {
  const base = botRoleTemplate(id).suggestedName;
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const candidate = `${base} ${n}`;
    if (!used.has(candidate.toLowerCase())) return candidate;
  }
}

// ── Face ─────────────────────────────────────────────────────────────────────

/** What the bot service stores when nobody picked a face. */
export const DEFAULT_BOT_EMOJI = "🤖";

/**
 * A robot picked on purpose is stored with the emoji variation selector, so
 * it is not mistaken for the service's untouched default (looks the same).
 */
export const PICKED_ROBOT_EMOJI = "🤖️";

function hashOf(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash;
}

/** A small seeded random in [0, 1): the same id always draws the same face. */
export function seededRandom(seed: string): () => number {
  let state = hashOf(seed) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface BotFace {
  readonly emoji: string;
  readonly tone: AvatarTone;
}

/**
 * A bot's face: the emoji it has, or — while it still has the service's
 * default — a persona face that stays the same for its id. The tone always
 * comes from the id, so a bot keeps its color when its emoji changes.
 */
export function botFace(bot: { readonly id: string; readonly emoji?: string | null }): BotFace {
  const drawn = randomPersonaFace(seededRandom(bot.id));
  const emoji = bot.emoji?.trim() ?? "";
  return {
    emoji: emoji && emoji !== DEFAULT_BOT_EMOJI ? emoji : drawn.emoji,
    tone: drawn.tone,
  };
}

/** A new bot's face, different from the faces the other bots have when possible. */
export function newBotEmoji(random: () => number, taken: readonly string[]): string {
  return randomPersonaFace(random, taken).emoji;
}

/** What to store for an emoji picked in the face picker. */
export function storedEmojiFor(picked: string): string {
  return picked === DEFAULT_BOT_EMOJI ? PICKED_ROBOT_EMOJI : picked;
}

// ── Where it may run things ──────────────────────────────────────────────────

/** Uno's own cloud: always allowed, never a switch on screen. */
export const UNO_CLOUD_HANDS: readonly string[] = ["ephemeral", "spark"];

export const ANY_COMPUTER = "*";

/** `computer:395` is allowed by `*`, by itself, or by its bare id. */
export function computerAllowed(allowed: readonly string[], handId: string): boolean {
  if (allowed.includes(ANY_COMPUTER)) return true;
  const id = handId.slice(handId.indexOf(":") + 1);
  return allowed.includes(handId) || allowed.includes(`box:${id}`) || allowed.includes(id);
}

/**
 * Switch one computer for a bot. `*` opens into the list of every computer;
 * Uno cloud stays in; ids of computers not on screen now are kept; once every
 * computer on screen is on again it goes back to `*` (new ones included).
 */
export function toggleComputerAccess(
  allowed: readonly string[],
  computerHandIds: readonly string[],
  handId: string,
  on: boolean,
): string[] {
  const id = handId.slice(handId.indexOf(":") + 1);
  const sameComputer = (item: string) => item === handId || item === `box:${id}` || item === id;
  const current = allowed.includes(ANY_COMPUTER)
    ? [...UNO_CLOUD_HANDS, ...computerHandIds]
    : [...allowed];
  const without = current.filter((item) => !sameComputer(item));
  const next = [...new Set([...UNO_CLOUD_HANDS, ...without, ...(on ? [handId] : [])])];
  return computerHandIds.length > 0 && computerHandIds.every((item) => computerAllowed(next, item))
    ? [ANY_COMPUTER]
    : next;
}
