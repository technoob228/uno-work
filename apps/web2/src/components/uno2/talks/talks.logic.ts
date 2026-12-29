/**
 * Words and place formatting for the bot's talks with others.
 *
 * @module components/uno2/talks/talks.logic
 */
export type KnownTalkPlace = "telegram" | "doinc" | "call" | "slack" | "other";

const PLACE_NAMES: Readonly<Record<Exclude<KnownTalkPlace, "other">, string>> = {
  telegram: "Telegram",
  doinc: "DOINC",
  call: "Call",
  slack: "Slack",
};

/** Resolves the channel kind from `place` (preferred) or a talk/account id prefix. */
export function talkPlaceKind(
  place?: string | null,
  id?: string | null,
): KnownTalkPlace {
  const raw = (place ?? "").trim().toLowerCase();
  if (raw === "telegram" || raw === "tg") return "telegram";
  if (raw === "doinc") return "doinc";
  if (raw === "call" || raw === "calls") return "call";
  if (raw === "slack") return "slack";

  const prefix = (id ?? "").trim().toLowerCase().split(/[:.]/, 1)[0] ?? "";
  if (prefix === "telegram" || prefix === "tg") return "telegram";
  if (prefix === "doinc") return "doinc";
  if (prefix === "call" || prefix === "calls") return "call";
  if (prefix === "slack") return "slack";
  return "other";
}

/** Human-readable place name: `Telegram`, `DOINC`, `Call`, `Slack`, or capitalized custom place. */
export function talkPlaceName(place?: string | null, id?: string | null): string {
  const kind = talkPlaceKind(place, id);
  if (kind !== "other") return PLACE_NAMES[kind];
  const raw = (place ?? "").trim();
  if (!raw) return "Chat";
  return raw[0]!.toUpperCase() + raw.slice(1);
}

/** Phrase following a person's name: `in Telegram`, `in DOINC`, `in a call`. */
export function talkInPlace(place?: string | null, id?: string | null): string {
  const kind = talkPlaceKind(place, id);
  if (kind === "call") return "in a call";
  return `in ${talkPlaceName(place, id)}`;
}

/** Adds the channel name (`#orders-desk · DOINC`) unless the title already says it. */
export function talkTitleWithPlace(
  title: string,
  place?: string | null,
  id?: string | null,
): string {
  const label = talkPlaceName(place, id);
  const cleanTitle = title.trim();
  if (!cleanTitle) return label;
  if (cleanTitle.toLowerCase().includes(label.toLowerCase())) return cleanTitle;
  return `${cleanTitle} · ${label}`;
}

const NAMES: Readonly<Record<string, string>> = {
  gmail: "Gmail",
  mail: "Mail",
  github: "GitHub",
  linear: "Linear",
  notion: "Notion",
  slack: "Slack",
  doinc: "DOINC",
  microsoft: "Microsoft",
  infra: "Infrastructure",
  google_drive: "Google Drive",
  "google-drive": "Google Drive",
  gdrive: "Google Drive",
  files: "Files",
  calendar: "Calendar",
  google_calendar: "Calendar",
  "google-calendar": "Calendar",
  memory: "Memory",
  chats: "Your chats",
  keys: "Your keys",
  schedule: "Schedules",
  settings: "Settings",
};

/** `gmail:work`, `mcp:linear`, `computer:mac_1`, `project:site`: what it is for the person. */
export function openedThing(what: string | undefined): string {
  const [kind = "", ...rest] = (what ?? "").split(":");
  if (kind === "computer") return "Your computer";
  if (kind === "project") return rest.join(":") ? `The project ${rest.join(":")}` : "This project";
  const key = (kind === "mcp" ? rest.join(":") : kind).trim();
  if (!key) return "This";
  return NAMES[key.toLowerCase()] ?? key[0]!.toUpperCase() + key.slice(1);
}
export const refusedWords = (what: string | undefined): string =>
  `${openedThing(what)} is closed to others`;

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** `14:05`, `Yesterday, 14:05`, `21 Dec, 14:05`; `day`: only the day of an older one. */
export function talkTime(iso: string, day = false, now: Date = new Date()): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const time = at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  if (sameDay(at, now)) return time;
  const before = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  const date = sameDay(at, before)
    ? "Yesterday"
    : at.toLocaleDateString("en-GB", {
        day: "numeric",
        month: "short",
        ...(at.getFullYear() === now.getFullYear() ? {} : { year: "numeric" }),
      });
  return day ? date : `${date}, ${time}`;
}
