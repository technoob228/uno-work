/**
 * Words of the bot's talks with others.
 *
 * @module components/uno2/talks/talks.logic
 */
const NAMES: Readonly<Record<string, string>> = {
  gmail: "Gmail",
  github: "GitHub",
  linear: "Linear",
  notion: "Notion",
  slack: "Slack",
  google_drive: "Google Drive",
  gdrive: "Google Drive",
  calendar: "Calendar",
  google_calendar: "Calendar",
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
