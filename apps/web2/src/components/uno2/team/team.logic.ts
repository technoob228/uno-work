/**
 * What the owner opens to the team: words of the settings and their next value.
 *
 * @module components/uno2/team/team.logic
 */
import type { BotKnownPerson, BotTeam, BotTeamRule } from "../../../uno2/types";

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

export function withPerson(team: BotTeam, person: { id: string; name: string }, on: boolean): BotTeam {
  const people = team.people.filter(({ id }) => id !== person.id);
  return { ...team, people: on ? [...people, { id: person.id, name: person.name }] : people };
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
    ...team.people.map(({ id, name }) => ({ id, name, where: seen.get(id)?.where ?? "", on: true })),
    ...known.filter(({ id }) => !inTeam.has(id)).map((person) => ({ ...person, on: false })),
  ];
}
