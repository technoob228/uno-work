/**
 * What the one screen of the entry says: which of its states it is in and the
 * few words on it. Pure, tested in pickupScreen.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupScreen
 */
import { joinNames } from "../teamDesign";
import type { StartedChat } from "./chatTree";
import { type CarryPlan, carryLine } from "./pickupCarry";
import type { PickupJob } from "./pickupJob";
import {
  type LiveChat,
  type LiveReason,
  needsPerson,
  type PickupBot,
  type PickupPlan,
} from "./pickupPlan";
import { MORNING, projectKey } from "./pickupProposal";

/**
 * reading = still looking; chats = there is something to hand over; bots = no
 * open chats, but bots to make; meet = only Uno; nothing = the bots already
 * run it all.
 */
export type PickupScreenId = "reading" | "chats" | "bots" | "meet" | "nothing";

/** Bots the press changes: new ones and those that get chats. The rest is not the person's concern here. */
export const shownBots = (plan: PickupPlan): readonly PickupBot[] =>
  plan.bots.filter((bot) => bot.botId === null || bot.chats.length > 0);

export function pickupScreen(plan: PickupPlan | null): PickupScreenId {
  if (plan === null) return "reading";
  if (plan.bots.some((bot) => bot.chats.length > 0)) return "chats";
  const fresh = plan.bots.filter((bot) => bot.botId === null);
  if (fresh.length === 0) return "nothing";
  return fresh.length === 1 && fresh[0]!.isMain ? "meet" : "bots";
}

export const pickedChats = (plan: PickupPlan, kept: ReadonlySet<string>): readonly LiveChat[] =>
  plan.bots.flatMap((bot) => bot.chats.filter((chat) => !kept.has(chat.key)));

/** The plan the press goes by: without the chats the person keeps. */
export const withoutKept = (plan: PickupPlan, kept: ReadonlySet<string>): PickupPlan => ({
  ...plan,
  bots: plan.bots.map((bot) => ({
    ...bot,
    chats: bot.chats.filter((chat) => !kept.has(chat.key)),
  })),
});

/**
 * For a press that is finished later: only what its screen showed or said. A
 * chat begun since then, or a project that came up, stays with the person.
 * The computers that were away (`back`) bring their chats, as it was said;
 * their projects nobody has seen in the list, so they are asked about apart.
 */
export function asPressed(
  plan: PickupPlan,
  job: PickupJob,
  back: readonly { readonly environmentId: string }[],
): PickupPlan {
  // Those that stay come along too: their computer has to hear it, also one that is just back.
  const known = new Set([...(job.projects ?? []).map(projectKey), ...job.keptProjects]);
  const isBack = (environmentId: string) =>
    back.some((computer) => computer.environmentId === environmentId);
  const { bots, projects } = withoutKept(plan, new Set(job.keptChats));
  return {
    ...plan,
    bots: bots
      .map((bot) => ({
        ...bot,
        chats: bot.chats.filter(
          (chat) =>
            Date.parse(chat.createdAt) <= job.at &&
            (!job.handed || isBack(chat.environmentId)),
        ),
      }))
      .filter((bot) => !job.handed || bot.botId !== null || bot.isMain || bot.chats.length > 0),
    projects: projects.filter((project) => known.has(projectKey(project))),
  };
}

/** The chats may have been read anew since the screen was drawn: of the projects only those in its list go. */
export const asListed = (plan: PickupPlan, listed: ReadonlySet<string>): PickupPlan => ({
  ...plan,
  projects: plan.projects.filter((project) => listed.has(projectKey(project))),
});

const chatsWord = (count: number): string => `${count} ${count === 1 ? "chat" : "chats"}`;

/** "4 chats", and how many of them wait for the person. */
export function countOf(
  bot: PickupBot,
  kept: ReadonlySet<string>,
): { readonly chats: string; readonly needYou: string | null } {
  const chats = bot.chats.filter((chat) => !kept.has(chat.key));
  const waiting = chats.filter(needsPerson).length;
  return {
    chats: chats.length === 0 ? "" : chatsWord(chats.length),
    needYou: waiting === 0 ? null : waiting === 1 ? "1 needs you" : `${waiting} need you`,
  };
}

export const REASON_WORDS: Readonly<Record<LiveReason, string>> = {
  allow: "Needs your OK",
  answer: "Has a question",
  asks: "Has a question",
  stopped: "Stopped",
  working: "Working",
};

/** More lines than this under one chat say nothing new. */
const STARTED_SHOWN = 4;

/** What a chat has started, in lines: who needs the person first, and where it runs when that is elsewhere. */
export function startedLines(chat: LiveChat): {
  readonly shown: readonly (StartedChat & { readonly where: string | null })[];
  readonly more: string | null;
} {
  const all = (chat.started ?? []).toSorted((a, b) => Number(needsPerson(b)) - Number(needsPerson(a)));
  const shown = all.length > STARTED_SHOWN + 1 ? all.slice(0, STARTED_SHOWN) : all;
  return {
    shown: shown.map((one) => ({
      ...one,
      where: one.environmentId === chat.environmentId ? null : one.computerName,
    })),
    more: shown.length < all.length ? `and ${all.length - shown.length} more` : null,
  };
}

/** Under a bot's name: its chats by name, or what it is for. */
export function botLine(
  bot: PickupBot,
  more: { readonly alone: boolean; readonly apps: readonly string[] },
): string {
  if (bot.chats.length > 0) return bot.chats.map((chat) => chat.title).join(", ");
  if (!bot.isMain) return "Takes new tasks in this project";
  const does = more.alone ? "Takes any task" : "Takes any other task";
  const apps = more.apps.length > 0 ? ` Can use ${joinNames(more.apps)}.` : "";
  return `${does} and sends a short summary at ${MORNING.replace(/^0/, "")} every morning.${apps}`;
}

/** Projects leave the computer: said in full, before the press. `keys`: how many of their keys go too. */
export function cloudLine(projects: number, keys: number): string | null {
  if (projects === 0) return null;
  const go =
    projects === 1
      ? "One project goes to your private Uno cloud."
      : `${projects} projects go to your private Uno cloud.`;
  return keys === 0 ? go : `${go} Bots can use the keys you send there without asking.`;
}

interface CloudChoice {
  readonly title: string;
  readonly on: boolean;
  readonly inCloud?: boolean | undefined;
}

/** What is true of the projects they take out. Null: nothing to say. */
export function stayLine(projects: readonly CloudChoice[]): string | null {
  const stay = projects.filter((project) => !project.on);
  const before = stay.filter((project) => project.inCloud);
  const nothingGoes = stay.length === projects.length;
  const kept =
    before.length === 0
      ? null
      : `${names(before.map((project) => project.title))}: the earlier ${before.length === 1 ? "copy stays" : "copies stay"} in the cloud, new changes don’t go.`;
  const others =
    !nothingGoes || before.length === stay.length
      ? null
      : `${kept ? "Other" : "Your"} projects stay on their computers.`;
  return [kept, others].filter(Boolean).join(" ") || null;
}

/** Read behind the first words for bots made by the press, so it is said before it. */
export const learnsLine = (plan: PickupPlan): string | null =>
  plan.bots.some((bot) => bot.botId === null)
    ? "Uno also reads your agents’ rules, skills, memory and some of your messages to set up your profile and new bots."
    : null;

/** What the assistant of Uno 1.x hands over, before the press. */
export const assistantLine = (carry: CarryPlan | null): string | null =>
  carry === null ? null : carryLine(carry);

const names = (all: readonly string[]): string =>
  all.length <= 3 ? joinNames(all) : `${all.slice(0, 2).join(", ")} and ${all.length - 2} more`;

/** What isn't handed over, and why: one short sentence each. */
export function restLines(input: {
  readonly later: readonly string[];
  readonly outdated: readonly string[];
  readonly plansWaiting: number;
}): readonly string[] {
  const { later, outdated, plansWaiting } = input;
  return [
    ...(later.length > 0
      ? [
          later.length === 1
            ? `${later[0]} isn’t answering. Its chats join when it’s back, its projects are asked about separately.`
            : `${names(later)} aren’t answering. Their chats join when they’re back, their projects are asked about separately.`,
        ]
      : []),
    ...(outdated.length > 0
      ? [
          outdated.length === 1
            ? `${outdated[0]} needs an Uno Work update first. Its chats stay with you.`
            : `${names(outdated)} need an Uno Work update first. Their chats stay with you.`,
        ]
      : []),
    ...(plansWaiting > 0
      ? [
          plansWaiting === 1
            ? "One chat waits for you to approve its plan. It stays with you."
            : `${plansWaiting} chats wait for you to approve their plans. They stay with you.`,
        ]
      : []),
  ];
}

export function pressLabel(screen: PickupScreenId, chats: number, going: boolean): string {
  if (screen === "reading") return "Looking through your chats…";
  if (screen === "nothing") return "Open Uno";
  if (screen === "chats" && chats > 0) {
    return going ? "Handing over…" : `Hand over ${chatsWord(chats)}`;
  }
  return going ? "Starting…" : "Start";
}
