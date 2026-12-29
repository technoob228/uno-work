/**
 * What the owner opens to the team: words of the settings and their next value.
 *
 * @module components/uno2/team/team.logic
 */
import type { BotKnownPerson, BotTeam, BotTeamRule } from "../../../uno2/types";
import { type KnownTalkPlace, talkPlaceKind, talkPlaceName } from "../talks/talks.logic";

export const NO_TEAM: BotTeam = { people: [], projects: [], rules: {} };

export const RULE_WORDS: Readonly<Record<BotTeamRule, string>> = {
  off: "No access",
  read: "Read only",
  ask: "Ask me first",
  full: "Allowed",
};

export type RuleKind = "connector" | "cloud" | "own";
/** A command can't be told to only read, and the person's own computer is never open without a question. */
export const RULES_OF: Readonly<Record<RuleKind, readonly BotTeamRule[]>> = {
  connector: ["off", "read", "ask", "full"],
  cloud: ["off", "ask", "full"],
  own: ["off", "ask"],
};

export function ruleHint(kind: RuleKind, rule: BotTeamRule, bot: string): string {
  if (rule === "off") {
    return kind === "own"
      ? `Nobody but you can send ${bot} here`
      : `The team can't reach it through ${bot}`;
  }
  if (kind !== "connector") {
    return rule === "ask"
      ? "Every command waits for your yes"
      : `The team can reach everything on it through ${bot}`;
  }
  if (rule === "read") return "Answers from it and changes nothing";
  return rule === "ask"
    ? "Reads it; every change waits for your yes"
    : "Works in it in your name; sending, deleting and publishing wait for your yes";
}

export const ruleKey = (key: string): string =>
  key.trim().toLowerCase().replace(/^(?:box|mac):/, "computer:");

/** What stands in the setting; a rule this thing can't have is shown as the stricter one. */
export function ruleOf(team: BotTeam, key: string, kind: RuleKind): BotTeamRule {
  const rule = team.rules[ruleKey(key)] ?? "off";
  if (RULES_OF[kind].includes(rule)) return rule;
  return rule === "full" ? "ask" : "off";
}

export function withRule(team: BotTeam, key: string, rule: BotTeamRule): BotTeam {
  const { [ruleKey(key)]: _was, ...rest } = team.rules;
  return { ...team, rules: rule === "off" ? rest : { ...rest, [ruleKey(key)]: rule } };
}

export function withPerson(
  team: BotTeam,
  person: { id: string; name: string },
  on: boolean,
): BotTeam {
  const people = team.people.filter(({ id }) => id !== person.id);
  return { ...team, people: on ? [...people, { id: person.id, name: person.name }] : people };
}

export interface ParsedTeamPersonId {
  readonly place: KnownTalkPlace;
  readonly placeName: string;
  readonly handle: string;
}

/** Splits `telegram:1001`, `doinc:<pubkey>`, `slack:U123` for display without truncating non-Telegram ids. */
export function parseTeamPersonId(id: string): ParsedTeamPersonId {
  const trimmed = id.trim();
  const colon = trimmed.indexOf(":");
  if (colon <= 0) {
    return { place: "other", placeName: "Account", handle: trimmed };
  }
  const provider = trimmed.slice(0, colon);
  const raw = trimmed.slice(colon + 1).trim();
  const place = talkPlaceKind(provider, trimmed);
  const placeName = talkPlaceName(provider, trimmed);
  const handle = raw.length > 14 ? `${raw.slice(0, 8)}…` : raw;
  return { place, placeName, handle };
}

export function teamPersonDescription(person: Pick<BotKnownPerson, "id" | "where">): string {
  const parsed = parseTeamPersonId(person.id);
  const source = parsed.handle ? `${parsed.placeName} ${parsed.handle}` : parsed.placeName;
  return `${person.where || "Private chat"} · ${source}`;
}

export type TeamServiceIconKind =
  | "github"
  | "linear"
  | "calendar"
  | "mail"
  | "drive"
  | "notion"
  | "slack"
  | "other";

export function teamServiceIconKind(key: string, provider?: string): TeamServiceIconKind {
  const joined = `${provider ?? ""} ${key}`.toLowerCase();
  if (joined.includes("github")) return "github";
  if (joined.includes("linear")) return "linear";
  if (joined.includes("calendar")) return "calendar";
  if (joined.includes("gmail") || joined.includes("mail")) return "mail";
  if (joined.includes("drive")) return "drive";
  if (joined.includes("notion")) return "notion";
  if (joined.includes("slack")) return "slack";
  return "other";
}

const SERVICE_LABELS: Readonly<Record<string, string>> = {
  "google-calendar": "Google Calendar",
  google_calendar: "Google Calendar",
  calendar: "Google Calendar",
  linear: "Linear",
  github: "GitHub",
  gmail: "Gmail",
  "google-drive": "Google Drive",
  notion: "Notion",
  slack: "Slack",
};

/** Cleans up lowercase MCP or slug labels (`linear` → `Linear`, `google-calendar` → `Google Calendar`). */
export function teamServiceLabel(label: string): string {
  const clean = label.trim();
  if (!clean) return label;
  const known = SERVICE_LABELS[clean.toLowerCase()];
  if (known) return known;
  return clean === clean.toLowerCase() ? clean[0]!.toUpperCase() + clean.slice(1) : clean;
}

export interface TeamPerson extends BotKnownPerson {
  readonly on: boolean;
}
/** Those in the team first, also when the bot hasn't heard them lately; then whoever has written to it. */
export function teamPeople(team: BotTeam, known: readonly BotKnownPerson[]): readonly TeamPerson[] {
  const seen = new Map(known.map((person) => [person.id, person]));
  const inTeam = new Set(team.people.map(({ id }) => id));
  return [
    // The name the owner has agreed to stays: a new one is the person's own doing.
    ...team.people.map(({ id, name }) => ({
      id,
      name,
      where: seen.get(id)?.where ?? "",
      on: true,
    })),
    ...known.filter(({ id }) => !inTeam.has(id)).map((person) => ({ ...person, on: false })),
  ];
}
