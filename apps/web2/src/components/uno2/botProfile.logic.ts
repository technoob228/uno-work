/**
 * Who a bot is: its first instructions and its face. A new bot starts from
 * the neutral "Helper" text (New bot asks only for a name — Misha 15.12 on
 * roles: "зачем"); bots made earlier from the Developer or Accounts manager
 * text keep it and are still named by it in one short line; a bot with its
 * own text is Custom. Its face is a drawn avatar it gets by itself, or the
 * avatar or emoji the person picked.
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
 * at most five words, never a path (`~/projects/menu`) or a wall of text. An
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

/**
 * Capitalizes the first letter when the person typed an all-lowercase name
 * ("fusion" → "Fusion", "альфа" → "Альфа"), while preserving any intentional
 * uppercase letters ("iOS", "myBot", "GTM").
 */
export function normalizeBotName(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (trimmed !== trimmed.toLocaleLowerCase()) return trimmed;
  // Only a name made of plain words ("fusion" → "Fusion"); a handle the person
  // typed on purpose ("qa-night-2331", "dev2") stays as typed (night QA 18.12).
  if (!/^[\p{L} ]+$/u.test(trimmed)) return trimmed;
  return trimmed.charAt(0).toLocaleUpperCase() + trimmed.slice(1);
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

/**
 * A new bot's name (Misha 15.12: "пусть генерируется слово по типу Vision
 * или Spark… Fusion"): one short word, never a name of ours (Uno, Spark,
 * Work) or of a model.
 */
export const BOT_NAME_WORDS: readonly string[] = [
  "Vision",
  "Fusion",
  "Nova",
  "Atlas",
  "Echo",
  "Orbit",
  "Pixel",
  "Quartz",
  "Ember",
  "Comet",
  "Aurora",
  "Halo",
  "Lumen",
  "Prism",
  "Vector",
  "Nimbus",
  "Cobalt",
  "Zephyr",
  "Onyx",
  "Sage",
  "Juniper",
  "Willow",
  "Indigo",
  "Coral",
  "Falcon",
  "Raven",
  "Lynx",
  "Otter",
  "Kestrel",
  "Cedar",
  "Summit",
  "Harbor",
  "Beacon",
  "Compass",
  "Pilot",
  "Scout",
  "Mercury",
  "Iris",
  "Vega",
  "Lyra",
  "Orion",
  "Polaris",
  "Sirius",
  "Mosaic",
  "Origami",
  "Kite",
  "Sparrow",
  "Flint",
  "Ripple",
  "Clover",
];

/** Never offered: our products' names and the models'. */
const NOT_A_BOT_NAME = /^(uno|spark|work|neon|opus|fable|carbon|astra|helper)$/i;

/**
 * A random word for a new bot, none of the person's bots' names and not
 * `previous` (the dice gives another). All taken: the word with a number.
 */
export function pickBotName(
  random: () => number,
  taken: readonly string[],
  previous?: string | null,
): string {
  const used = new Set(taken.map((name) => name.trim().toLowerCase()));
  const free = BOT_NAME_WORDS.filter(
    (word) => !NOT_A_BOT_NAME.test(word) && !used.has(word.toLowerCase()) && word !== previous,
  );
  if (free.length > 0) return free[Math.floor(random() * free.length) % free.length]!;
  const base =
    BOT_NAME_WORDS[Math.floor(random() * BOT_NAME_WORDS.length) % BOT_NAME_WORDS.length]!;
  for (let n = 2; ; n += 1) {
    if (!used.has(`${base} ${n}`.toLowerCase())) return `${base} ${n}`;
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

/**
 * The drawn avatars (Misha 15.12: "иконки для ботов чуть более интересные,
 * красивые"): soft-gradient pictures drawn in code (`BotAvatarArt`). A bot
 * stores one as `avatar:<name>` in its `emoji` field; an emoji there still
 * works as before.
 */
export const BOT_AVATARS = [
  "dawn",
  "tide",
  "orbit",
  "moss",
  "moon",
  "bloom",
  "peak",
  "pebble",
  "hoot",
  "ember",
  "ripple",
  "prism",
  "cloud",
  "bean",
  "honey",
  "kite",
] as const;

export type BotAvatarName = (typeof BOT_AVATARS)[number];

export const AVATAR_PREFIX = "avatar:";

const AVATAR_SET: ReadonlySet<string> = new Set(BOT_AVATARS);

/** What to store for a drawn avatar. */
export function storedAvatar(name: BotAvatarName): string {
  return `${AVATAR_PREFIX}${name}`;
}

/** The drawn avatar a stored value names, if it names a known one. */
export function avatarOfStored(stored: string | null | undefined): BotAvatarName | null {
  const text = stored?.trim() ?? "";
  if (!text.startsWith(AVATAR_PREFIX)) return null;
  const name = text.slice(AVATAR_PREFIX.length);
  return AVATAR_SET.has(name) ? (name as BotAvatarName) : null;
}

/** A picture emoji (🦊, 🧑‍💻) — not a bare glyph (✦, ◈) that only stood in for one. */
const isPictureEmoji = (text: string) => /\p{Extended_Pictographic}/u.test(text);

export type BotFace =
  | { readonly kind: "avatar"; readonly avatar: BotAvatarName }
  | { readonly kind: "emoji"; readonly emoji: string; readonly tone: AvatarTone };

interface FaceBot {
  readonly id: string;
  readonly emoji?: string | null;
}

/** The emoji a bot picked on purpose, or null when it has none (or a drawn avatar). */
function pickedEmoji(bot: FaceBot): string | null {
  const emoji = bot.emoji?.trim() ?? "";
  if (!emoji || emoji === DEFAULT_BOT_EMOJI || emoji.startsWith(AVATAR_PREFIX)) return null;
  return isPictureEmoji(emoji) ? emoji : null;
}

const needsDrawn = (bot: FaceBot) => !avatarOfStored(bot.emoji) && !pickedEmoji(bot);

/**
 * The drawn avatar of a bot without its own face: from its id, and — given
 * the other bots — one no other bot shows, while there are free ones. Bots
 * are seated in id order, so each keeps its avatar while the list stays.
 */
export function drawnAvatar(id: string, peers: readonly FaceBot[] = []): BotAvatarName {
  const taken = new Set<BotAvatarName>();
  for (const peer of peers) {
    const stored = avatarOfStored(peer.emoji);
    if (stored) taken.add(stored);
  }
  const ids = [...new Set([...peers.filter(needsDrawn).map((peer) => peer.id), id])].toSorted();
  let mine: BotAvatarName = BOT_AVATARS[hashOf(id) % BOT_AVATARS.length]!;
  for (const each of ids) {
    let index = hashOf(each) % BOT_AVATARS.length;
    for (let step = 0; step < BOT_AVATARS.length && taken.has(BOT_AVATARS[index]!); step += 1) {
      index = (index + 1) % BOT_AVATARS.length;
    }
    const seat = BOT_AVATARS[index]!;
    taken.add(seat);
    if (each === id) mine = seat;
  }
  return mine;
}

/**
 * A bot's face: the drawn avatar it picked, the emoji it picked, or — while
 * it has neither (the service's 🤖, an empty field, a stand-in glyph like ✦)
 * — a drawn avatar from its id that the other bots (`peers`) don't show.
 */
export function botFace(bot: FaceBot, peers: readonly FaceBot[] = []): BotFace {
  const stored = avatarOfStored(bot.emoji);
  if (stored) return { kind: "avatar", avatar: stored };
  const emoji = pickedEmoji(bot);
  if (emoji) return { kind: "emoji", emoji, tone: randomPersonaFace(seededRandom(bot.id)).tone };
  return { kind: "avatar", avatar: drawnAvatar(bot.id, peers) };
}

/** The bot's face as text (a name in a plain line): its emoji, or nothing for a drawn avatar. */
export function botFaceText(bot: FaceBot): string {
  return pickedEmoji(bot) ?? "";
}

/** A new bot's face: a drawn avatar the other bots don't show, when one is free. */
export function newBotAvatar(random: () => number, bots: readonly FaceBot[]): string {
  const shown = new Set(
    bots.map((bot) => {
      const face = botFace(bot, bots);
      return face.kind === "avatar" ? face.avatar : null;
    }),
  );
  const free = BOT_AVATARS.filter((name) => !shown.has(name));
  const pool = free.length > 0 ? free : BOT_AVATARS;
  return storedAvatar(pool[Math.floor(random() * pool.length) % pool.length]!);
}

/** What to store for an emoji picked in the face picker. */
export function storedEmojiFor(picked: string): string {
  return picked === DEFAULT_BOT_EMOJI ? PICKED_ROBOT_EMOJI : picked;
}

// ── Where it may run things ──────────────────────────────────────────────────

/** Uno's own cloud: always allowed, never a switch on screen. */
export const UNO_CLOUD_HANDS: readonly string[] = ["ephemeral", "spark"];

export const ANY_COMPUTER = "*";

/**
 * `computer:395` is allowed by `*`, by itself, or by its bare id.
 * Personal Macs (`personalMac: true`) NEVER match `*` — double opt-in invariant:
 * a personal Mac is OFF by default for new and existing bots until explicitly opted in.
 */
export function computerAllowed(
  allowed: readonly string[],
  handId: string,
  opts?: { readonly personalMac?: boolean },
): boolean {
  if (!opts?.personalMac && allowed.includes(ANY_COMPUTER)) return true;
  const id = handId.slice(handId.indexOf(":") + 1);
  return (
    allowed.includes(handId) ||
    allowed.includes(`box:${id}`) ||
    allowed.includes(`mac:${id}`) ||
    allowed.includes(id)
  );
}

/**
 * Switch one cloud computer for a bot. `*` opens into the list of every cloud
 * computer; Uno cloud stays in; explicit personal Mac opt-ins and ids of
 * computers not on screen now are preserved; once every cloud computer on
 * screen is on again it collapses cloud entries back to `*` (preserving any
 * explicit personal Mac opt-ins alongside `*`).
 */
export function toggleComputerAccess(
  allowed: readonly string[],
  computerHandIds: readonly string[],
  handId: string,
  on: boolean,
  personalMacHandIds: readonly string[] = [],
): string[] {
  const id = handId.slice(handId.indexOf(":") + 1);
  const sameComputer = (item: string) =>
    item === handId || item === `box:${id}` || item === `mac:${id}` || item === id;
  const preservedPersonalMacs = personalMacHandIds.filter((macId) =>
    computerAllowed(allowed, macId, { personalMac: true }),
  );
  const current = allowed.includes(ANY_COMPUTER)
    ? [...UNO_CLOUD_HANDS, ...computerHandIds, ...preservedPersonalMacs]
    : [...allowed];
  const without = current.filter((item) => !sameComputer(item));
  const next = [...new Set([...UNO_CLOUD_HANDS, ...without, ...(on ? [handId] : [])])];
  if (computerHandIds.length > 0 && computerHandIds.every((item) => computerAllowed(next, item))) {
    return preservedPersonalMacs.length > 0
      ? [ANY_COMPUTER, ...preservedPersonalMacs]
      : [ANY_COMPUTER];
  }
  return next;
}

/**
 * Explicit opt-in toggle for a connected personal Mac:
 * - Turning ON adds the exact `computer:<id>` entry without touching existing cloud access (`*` or explicit list).
 * - Turning OFF removes the Mac entry while keeping Uno cloud / `*` intact.
 */
export function togglePersonalMacAccess(
  allowed: readonly string[],
  macHandId: string,
  on: boolean,
): string[] {
  const id = macHandId.slice(macHandId.indexOf(":") + 1);
  const sameMac = (item: string) =>
    item === macHandId || item === `mac:${id}` || item === `box:${id}` || item === id;
  const without = allowed.filter((item) => !sameMac(item));
  if (on) {
    if (without.length === 0) return [...UNO_CLOUD_HANDS, macHandId];
    return [...new Set([...without, macHandId])];
  }
  if (without.length === 0) return [...UNO_CLOUD_HANDS];
  return without;
}
