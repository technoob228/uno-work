/**
 * What the one screen of the entry says: which of its states it is in and the
 * few words on it. Pure, tested in pickupScreen.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupScreen
 */
import { joinNames } from "../teamDesign";
import type { StartedChat } from "./chatTree";
import { type CarryPlan, carryLine } from "./pickupCarry";
import { isLaterComputer, type LaterComputer, type PickupJob } from "./pickupJob";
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

/** Chats that are work. Those that never became it are shown apart (`asideChats`). */
const workOf = (bot: PickupBot): readonly LiveChat[] => bot.chats.filter((chat) => !chat.barely);

/** Bots the press changes: new ones and those that get chats. The rest is not the person's concern here. */
export const shownBots = (plan: PickupPlan): readonly PickupBot[] =>
  plan.bots.filter((bot) => bot.botId === null || workOf(bot).length > 0);

/** They stopped at their first step or two: one line for all of them, and nothing is ticked there. */
export const asideChats = (plan: PickupPlan): readonly LiveChat[] =>
  plan.bots
    .flatMap((bot) => bot.chats.filter((chat) => chat.barely))
    .toSorted((a, b) => b.lastActiveAt.localeCompare(a.lastActiveAt));

export const asideLine = (count: number): string =>
  count === 1 ? "One chat stopped early and never went on" : `${count} chats stopped early and never went on`;

/** What stays with the person: what they took out, and of the chats apart all they haven't ticked. */
export const keptOf = (
  plan: PickupPlan,
  out: ReadonlySet<string>,
  ticked: ReadonlySet<string>,
): ReadonlySet<string> =>
  new Set([
    ...out,
    ...asideChats(plan).flatMap((chat) => (ticked.has(chat.key) ? [] : [chat.key])),
  ]);

export function pickupScreen(plan: PickupPlan | null): PickupScreenId {
  if (plan === null) return "reading";
  if (plan.bots.some((bot) => workOf(bot).length > 0)) return "chats";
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

/** A computer that is back; `pressed`: only these chats of it were handed over (`LaterComputer`). */
export interface BackComputer {
  readonly environmentId?: string | null | undefined;
  readonly pressed?: readonly string[] | undefined;
}

/**
 * For a press that is finished later: only what its screen showed or said. A
 * chat begun since then, or a project that came up, stays with the person.
 * Of the computers that were away then (`back`) nobody has seen anything: while
 * that press goes on their chats are left out, and once it is over the plan is
 * theirs alone, for the person to look at and press again. Their projects are
 * asked about apart.
 */
export function asPressed(
  plan: PickupPlan,
  job: PickupJob,
  back: readonly BackComputer[],
): PickupPlan {
  // Those that stay come along too: their computer has to hear it, also one that is just back.
  const known = new Set([...(job.projects ?? []).map(projectKey), ...job.keptProjects]);
  const backOf = (chat: LiveChat) =>
    back.find((computer) => computer.environmentId === chat.environmentId);
  const goes = (chat: LiveChat): boolean => {
    const computer = backOf(chat);
    if (!computer) return !job.handed && Date.parse(chat.createdAt) <= job.at;
    return job.handed && (computer.pressed?.includes(chat.key) ?? true);
  };
  const { bots, projects } = withoutKept(plan, new Set(job.keptChats));
  return {
    ...plan,
    bots: bots
      .map((bot) => ({
        ...bot,
        chats: bot.chats.filter(goes),
      }))
      .filter((bot) => !job.handed || bot.botId !== null || bot.isMain || bot.chats.length > 0),
    projects: projects.filter((project) => known.has(projectKey(project))),
  };
}

/**
 * The chats that stay when only those of a returned computer go (`pressed`):
 * closed half way it goes on as an unfinished press, and takes nothing else.
 * Not those of computers the person is still to be asked about (`later`).
 */
export function keptBeside(
  plan: PickupPlan,
  pressed: PickupPlan,
  job: PickupJob,
  later: readonly LaterComputer[],
): readonly string[] {
  const goes = new Set(pickedChats(pressed, new Set()).map((chat) => chat.key));
  const stays = pickedChats(plan, goes).filter(
    ({ computerId, environmentId, boxId }) =>
      !later.some((one) => isLaterComputer(one, { id: computerId, environmentId, boxId })),
  );
  return [...new Set([...job.keptChats, ...stays.map((chat) => chat.key)])];
}

/** The chats may have been read anew since the screen was drawn: of the projects only those in its list go. */
export const asListed = (plan: PickupPlan, listed: ReadonlySet<string>): PickupPlan => ({
  ...plan,
  projects: plan.projects.filter((project) => listed.has(projectKey(project))),
});

const needYouWord = (count: number): string | null =>
  count === 0 ? null : count === 1 ? "1 needs you" : `${count} need you`;

const chatsWord = (count: number): string => `${count} ${count === 1 ? "chat" : "chats"}`;

/** "4 chats", and how many of them wait for the person. */
export function countOf(
  bot: PickupBot,
  kept: ReadonlySet<string>,
): { readonly chats: string; readonly needYou: string | null } {
  const chats = bot.chats.filter((chat) => !kept.has(chat.key));
  return {
    chats: chats.length === 0 ? "" : chatsWord(chats.length),
    needYou: needYouWord(chats.filter(needsPerson).length),
  };
}

export const REASON_WORDS: Readonly<Record<LiveReason, string>> = {
  allow: "Needs your OK",
  answer: "Has a question",
  asks: "Has a question",
  stopped: "Stopped",
  working: "Working",
};

export const stateWords = (chat: LiveChat): string =>
  chat.between ? "Ongoing" : REASON_WORDS[chat.reason];

const asksPerson = ({ reason }: StartedChat): boolean => reason !== "done" && needsPerson({ reason });
const STARTED_ORDER = { allow: 0, answer: 0, asks: 0, stopped: 1, working: 2, done: 3 } as const;

/** What a chat has started: one line for all, and each of them when it is opened, who needs the person first. */
export function startedLines(chat: LiveChat): {
  readonly line: string;
  readonly needYou: string | null;
  readonly all: readonly (StartedChat & { readonly where: string | null; readonly words: string })[];
} | null {
  const all = (chat.started ?? [])
    .toSorted((a, b) => STARTED_ORDER[a.reason] - STARTED_ORDER[b.reason])
    .map((one) => ({
      ...one,
      where: one.environmentId === chat.environmentId ? null : one.computerName,
      words: one.reason === "done" ? "Done" : REASON_WORDS[one.reason],
    }));
  if (all.length === 0) return null;
  return {
    line: `${all.length} more ${all.length === 1 ? "chat" : "chats"}`,
    needYou: needYouWord(all.filter(asksPerson).length),
    all,
  };
}

/** One line of a bot's list: a chat with all it has started, or chats of one that lives where nobody looked. */
export type ChatRow =
  | { readonly key: string; readonly chat: LiveChat }
  | { readonly key: string; readonly title: string; readonly chats: readonly LiveChat[] };

/** `titleOf`: the name of a chat on a computer that wasn't read, when the app remembers it. */
export function chatRows(
  bot: PickupBot,
  titleOf: (threadId: string) => string | null = () => null,
): readonly ChatRow[] {
  const work = workOf(bot);
  const rows = new Map<string, ChatRow>();
  for (const chat of work) {
    const by = chat.startedBy;
    const together = by ? work.filter((one) => one.startedBy?.threadId === by.threadId) : [];
    if (!by || together.length < 2) rows.set(chat.key, { key: chat.key, chat });
    else {
      const title = titleOf(by.threadId) ?? `Started on ${by.computerName}`;
      rows.set(`by:${by.threadId}`, { key: `by:${by.threadId}`, title, chats: together });
    }
  }
  return [...rows.values()];
}

/** Under a bot's name: its chats by name, or what it is for. */
export function botLine(
  bot: PickupBot,
  more: { readonly alone: boolean; readonly apps: readonly string[] },
): string {
  const work = workOf(bot);
  if (work.length > 0) return work.map((chat) => chat.title).join(", ");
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
            ? `${later[0]} isn’t answering. Nothing of it is handed over: Uno shows you its chats and projects when it’s back.`
            : `${names(later)} aren’t answering. Nothing of them is handed over: Uno shows you their chats and projects when they’re back.`,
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
