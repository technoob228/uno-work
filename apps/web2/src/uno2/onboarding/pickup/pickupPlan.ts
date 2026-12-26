/**
 * Which of the person's chats are alive and which bot takes each: one pass
 * over what their computers say (`/api/manager/onboarding/inventory`).
 *
 * What counts as open is in chatLife.ts. A finished chat, an archived one and
 * one that already has a bot or an assistant are left alone. A chat goes with
 * everything it started (chatTree.ts): the bot leads the first one only.
 *
 * One bot per project. A bot the person has for a project gets its chats; the
 * main bot takes what belongs to no project. Nobody gets a second team.
 *
 * Pure, tested in pickupPlan.test.ts.
 *
 * @module uno2/onboarding/pickup/pickupPlan
 */
import { isAssistantProjectId } from "@t3tools/contracts";
import { chatStandstill } from "@t3tools/shared/chatStandstill";

import { newBotAvatar } from "../../../components/uno2/botProfile.logic";
import { normalizeGitRemote, toCanonicalProjectId } from "../handoverInventoryClient";
import type { HandoverInventoryResponse, HandoverInventoryThread } from "../handoverTypes";
import type { OnboardingScanManifestV1 } from "../onboardingContract";
import { normalizeOnboardingProjectPath, onboardingProjectComparisonPath } from "../onboardingPaths";
import {
  botNameKey,
  type ExistingBotRef,
  existingMainBot,
  MIN_CHATS_FOR_OWN_BOT,
  readableName,
} from "../teamDesign";
import { chatLife, type LiveReason } from "./chatLife";
import { type ChatPlace, chatTree, type StartedChat } from "./chatTree";

export { type LiveReason, OFFER_DAYS, STANDSTILL_DAYS, WAITING_DAYS } from "./chatLife";
/** More new bots than this is a crowd: the rest of the chats goes to the main one. */
export const MAX_NEW_BOTS = 8;

/** One computer as it was read. */
export interface PickupReading {
  readonly computer: {
    /** How setup knows it (`ConnectedComputer.id`). */
    readonly id: string;
    readonly environmentId: string;
    readonly name: string;
    readonly boxId?: number | undefined;
  };
  readonly inventory: HandoverInventoryResponse;
  /** Its folders, when the scan answered: their cloud names and what may be synced. Without it nothing is. */
  readonly manifest?: OnboardingScanManifestV1 | undefined;
  /** Ids of its older projects nobody has decided about: in the cloud too, or only here. */
  readonly undecided?: readonly string[] | undefined;
  /** Ids of its projects that have a copy in the cloud from before. */
  readonly inCloud?: readonly string[] | undefined;
}

export interface LiveChat {
  readonly key: string;
  readonly environmentId: string;
  /** As the computer calls itself to a bot (`attached_thread.computer_id`). */
  readonly computerId: string;
  readonly boxId?: number | undefined;
  readonly computerName: string;
  readonly threadId: string;
  readonly title: string;
  /** Cloud name of its project; null for a chat of no project. */
  readonly project: string | null;
  readonly projectTitle: string | null;
  readonly reason: LiveReason;
  readonly question?: string | undefined;
  /** Stopped, and its computer has nothing to report about it: the bot has to send it on. */
  readonly dropped?: true | undefined;
  /** Works in passes, and no step runs now. */
  readonly between?: true | undefined;
  /** A step or two, and it never went on: stays with the person unless they tick it. */
  readonly barely?: true | undefined;
  /** What it was asked to do, for the bot. */
  readonly goal?: string | undefined;
  /** Open chats it started, on any computer: it goes on leading them itself. */
  readonly started?: readonly StartedChat[] | undefined;
  /** The chat that started it, on a computer that wasn't read: those of one are shown together. */
  readonly startedBy?: { readonly threadId: string; readonly computerName: string } | undefined;
  /** Where the work is, for the bot. */
  readonly state?: ChatState | undefined;
  readonly createdAt: string;
  readonly lastActiveAt: string;
}

export interface ChatState {
  readonly folder?: string | undefined;
  readonly branch?: string | undefined;
  readonly lastWords?: string | undefined;
  readonly pullRequests?: readonly string[] | undefined;
}

/** A project folder on one of the computers. */
export interface PickupProject {
  readonly slug: string;
  readonly title: string;
  /** `ConnectedComputer.id` */
  readonly computerId: string;
  readonly path: string;
  readonly canSync: boolean;
  /** A copy of it is in the cloud from before: what stays now are its new changes only. */
  readonly inCloud?: true | undefined;
}

export interface PickupBot {
  readonly key: string;
  /** Null: made at the start. */
  readonly botId: string | null;
  readonly isMain: boolean;
  readonly name: string;
  readonly emoji: string;
  /** Cloud names of the projects it needs. */
  readonly projects: readonly string[];
  readonly chats: readonly LiveChat[];
}

export interface PickupPlan {
  /** Who needs the person first; the main bot last. */
  readonly bots: readonly PickupBot[];
  readonly projects: readonly PickupProject[];
  /** Chats that wait for a plan to be approved: only the person can, in the chat. */
  readonly plansWaiting: number;
}

export const needsPerson = (chat: Pick<LiveChat, "reason">): boolean =>
  chat.reason === "allow" || chat.reason === "answer" || chat.reason === "asks";

export const chatKey = (environmentId: string, threadId: string): string =>
  `${environmentId}:${threadId}`;

const ageMs = (iso: string, now: number): number => {
  const at = Date.parse(iso);
  return Number.isFinite(at) ? now - at : Number.POSITIVE_INFINITY;
};

export type Alive = Pick<LiveChat, "reason" | "question" | "dropped" | "barely" | "between">;

/**
 * Null: finished, or somebody already looks after it. "plan": waits for the
 * person's Implement. By itself, whoever started it.
 */
export function aliveAs(
  thread: HandoverInventoryThread,
  now: number,
  tellsStandstill: boolean,
): Alive | "plan" | null {
  const said = () => {
    if (tellsStandstill) {
      const { stopped, asks, offer } = thread;
      return { ...(stopped ? { stopped } : {}), ...(asks ? { asks } : {}), ...(offer ? { offer } : {}) };
    }
    const read = chatStandstill({ status: thread.status, last: thread.last_messages?.at(-1) });
    // An older computer doesn't say that the person stopped it themselves: left alone then.
    return read.stopped === "unanswered" ? {} : read;
  };
  const life = chatLife({
    taken: Boolean(
      thread.archived ||
      thread.agents_closed ||
      thread.handler_kind ||
      (thread.project_id && isAssistantProjectId(thread.project_id)),
    ),
    waits:
      thread.pending_approval_count > 0
        ? "allow"
        : thread.pending_user_input_count > 0
          ? "answer"
          : null,
    working: thread.status === "running",
    behind: thread.works_behind === true,
    passes: thread.passes === true,
    barely: thread.barely,
    plan: thread.has_actionable_plan,
    ageMs: ageMs(thread.last_active_at, now),
    standstill: said,
  });
  if (life === null || life === "plan") return life;
  if (life.reason === "asks") return life;
  if (life.reason !== "stopped") return life;
  // A failure is reported to the bot by the computer itself, and by an older one unless
  // the agent took it for an answer.
  const reported = life.stopped !== "unanswered" && (tellsStandstill || thread.status === "error");
  return {
    reason: "stopped",
    ...(reported ? {} : { dropped: true }),
    ...(life.barely ? { barely: true } : {}),
  };
}

function stateOf(thread: HandoverInventoryThread): ChatState {
  const folder = thread.worktree_path?.trim() || thread.workspace_root?.trim();
  const last = thread.last_messages?.findLast((message) => message.role === "assistant")?.text;
  const pulls = (thread.pull_requests ?? []).map((pull) =>
    [`#${pull.number}`, pull.title, pull.state && `(${pull.state})`].filter(Boolean).join(" "),
  );
  return {
    ...(folder ? { folder } : {}),
    ...(thread.branch ? { branch: thread.branch } : {}),
    ...(last?.trim() ? { lastWords: last.trim() } : {}),
    ...(pulls.length > 0 ? { pullRequests: pulls } : {}),
  };
}

interface Folder {
  /** The same for every spelling of its path. */
  readonly key: string;
  readonly slug: string;
  readonly title: string;
  readonly canSync: boolean;
}

/** What a computer calls its folders, by path. */
function folderNames(reading: PickupReading): (path: string) => Folder | null {
  const { manifest, inventory } = reading;
  const home = manifest?.home_dir ?? inventory.computer.home_dir;
  const where = { homeDir: home, environmentKind: manifest?.environment_kind };
  const keyOf = (path: string) =>
    onboardingProjectComparisonPath(normalizeOnboardingProjectPath(path, home) || path, where);
  const homeKey = home ? keyOf(home) : null;
  const known = new Map(
    (manifest?.projects ?? []).map((project) => [keyOf(project.path), project] as const),
  );
  return (path) => {
    const key = keyOf(path);
    // The home folder is no project: a chat there is a chat about anything.
    if (!key || key === homeKey) return null;
    const folder = path.split(/[\\/]/).findLast(Boolean);
    if (!folder) return null;
    const scanned = known.get(key);
    return {
      key,
      slug: scanned?.slug ?? toCanonicalProjectId(folder),
      title: folder,
      // Only what the computer has looked at and called a project: not Documents, not Downloads,
      // and nothing while it hasn't answered. The chat goes to its bot all the same.
      canSync: scanned?.auto_sync_eligible === true,
    };
  };
}

/** What a bot is told of a chat it gets. */
function liveChat(
  reading: PickupReading,
  nameOf: ReturnType<typeof folderNames>,
  thread: HandoverInventoryThread,
  { alive, started, startedBy }: Exclude<ChatPlace, "plan">,
): { readonly chat: LiveChat; readonly folder: Folder | null } {
  const { computer, inventory } = reading;
  const boxId = inventory.computer.box_id ?? computer.boxId;
  const path = thread.workspace_root?.trim() ?? "";
  const folder = path ? nameOf(path) : null;
  const goal = thread.goal_text || thread.first_user_message;
  return {
    folder,
    chat: {
      key: chatKey(computer.environmentId, thread.thread_id),
      environmentId: computer.environmentId,
      computerId:
        inventory.computer.computer_id ??
        (boxId !== undefined
          ? `computer:${boxId}`
          : (inventory.computer.environment_id ?? computer.environmentId)),
      ...(boxId !== undefined ? { boxId } : {}),
      computerName: computer.name,
      threadId: thread.thread_id,
      title: thread.title.trim() || "Untitled chat",
      project: folder?.slug ?? null,
      projectTitle: folder ? thread.project_name?.trim() || folder.title : null,
      ...alive,
      ...(started.length > 0 ? { started } : {}),
      ...(startedBy ? { startedBy } : {}),
      state: stateOf(thread),
      ...(goal ? { goal } : {}),
      createdAt: thread.created_at,
      lastActiveAt: thread.last_active_at,
    },
  };
}

/** One chat the person picked themselves, open or not. */
export function pickedChat(
  reading: PickupReading,
  picked: { readonly id: string; readonly title: string; readonly createdAt: string },
  now: number,
): LiveChat {
  const known = reading.inventory.threads;
  // Its computer leaves out what has been quiet for weeks.
  const thread: HandoverInventoryThread = known.find((one) => one.thread_id === picked.id) ?? {
    thread_id: picked.id,
    title: picked.title,
    status: "idle",
    pending_approval_count: 0,
    pending_user_input_count: 0,
    has_actionable_plan: false,
    pending_for_you: false,
    pinned: false,
    archived: false,
    agents_closed: false,
    turn_count: 0,
    compacted: false,
    created_at: picked.createdAt,
    updated_at: picked.createdAt,
    last_active_at: picked.createdAt,
    excerpt_bytes: 0,
    deep_included: false,
  };
  // Whoever led it before, and whatever started it: now the person gives it to a bot.
  const free = {
    ...thread,
    agents_closed: false,
    handler_kind: null,
    by_agent: false,
    parent: undefined,
  };
  const threads = [...known.filter((one) => one !== thread), free];
  const here = { ...reading, inventory: { ...reading.inventory, threads } };
  const place = chatTree([here], now).get(free);
  return liveChat(
    here,
    folderNames(here),
    free,
    // Finished: sent on, and its answer tells the bot whether anything is left.
    place === undefined || place === "plan"
      ? { alive: { reason: "stopped", ...(place ? {} : { dropped: true as const }) }, started: [] }
      : place,
  ).chat;
}

interface FoundProject {
  /** The first name found: what its bot is known by in this plan. */
  readonly key: string;
  readonly slugs: Set<string>;
  title: string;
  titleAt: string;
}

const NEEDS_FIRST: Record<LiveReason, number> = {
  allow: 0,
  answer: 0,
  asks: 0,
  stopped: 1,
  working: 2,
};

const chatOrder = (a: LiveChat, b: LiveChat): number =>
  NEEDS_FIRST[a.reason] - NEEDS_FIRST[b.reason] ||
  b.lastActiveAt.localeCompare(a.lastActiveAt) ||
  a.key.localeCompare(b.key);

const waitingFor = (bot: PickupBot): number => bot.chats.filter(needsPerson).length;
const workOf = (bot: PickupBot): number => bot.chats.filter((chat) => !chat.barely).length;

const botOrder = (a: PickupBot, b: PickupBot): number =>
  waitingFor(b) - waitingFor(a) ||
  workOf(b) - workOf(a) ||
  a.name.localeCompare(b.name);

export function planPickup(input: {
  readonly readings: readonly PickupReading[];
  readonly existingBots: readonly ExistingBotRef[];
  readonly now: number;
}): PickupPlan {
  const { now } = input;
  // The answers come in any order; the plan must not depend on it.
  const readings = input.readings.toSorted((a, b) => a.computer.id.localeCompare(b.computer.id));

  const found = new Map<string, FoundProject>();
  const keyByRemote = new Map<string, string>();
  const keyBySlug = new Map<string, string>();
  /** The same repository or the same folder name on two computers is one project. */
  const projectOf = (folder: Folder, title: string, at: string, git?: string): FoundProject => {
    const remote = normalizeGitRemote(git);
    const key =
      (remote ? keyByRemote.get(remote) : undefined) ?? keyBySlug.get(folder.slug) ?? folder.slug;
    if (remote) keyByRemote.set(remote, key);
    keyBySlug.set(folder.slug, key);
    const known = found.get(key);
    if (known) {
      known.slugs.add(folder.slug);
      if (at > known.titleAt) Object.assign(known, { title, titleAt: at });
      return known;
    }
    const fresh: FoundProject = { key, slugs: new Set([folder.slug]), title, titleAt: at };
    found.set(key, fresh);
    return fresh;
  };

  const chats: { readonly chat: LiveChat; readonly project: FoundProject | null }[] = [];
  const folders = new Map<string, PickupProject>();
  const monthly = new Map<string, number>();
  let plansWaiting = 0;
  const tree = chatTree(readings, now);

  for (const reading of readings) {
    const { computer, inventory, manifest } = reading;
    const nameOf = folderNames(reading);
    const add = ({ key, slug, canSync }: Folder, title: string, path: string) =>
      folders.set(`${computer.id}:${key}`, { slug, title, computerId: computer.id, path, canSync });
    for (const project of manifest?.projects ?? []) {
      const folder = nameOf(project.path);
      if (!folder || project.session_count_30d <= 0) continue;
      const own = projectOf(folder, project.name, "", project.git_remote ?? undefined);
      monthly.set(own.key, (monthly.get(own.key) ?? 0) + project.session_count_30d);
      add(folder, project.name, project.path);
    }

    for (const thread of inventory.threads) {
      const place = tree.get(thread);
      if (place === "plan") plansWaiting += 1;
      if (place === undefined || place === "plan") continue;
      const { chat, folder } = liveChat(reading, nameOf, thread, place);
      const title = chat.projectTitle ?? "";
      const project = folder
        ? projectOf(folder, title, thread.last_active_at, thread.git_remote)
        : null;
      if (folder) add(folder, title, thread.workspace_root!.trim());
      chats.push({ project, chat });
    }

    // The entry's line decides about these too: no second question after the press.
    for (const { id, name, path } of inventory.projects) {
      const folder = id && reading.undecided?.includes(id) ? nameOf(path) : null;
      if (folder && !folders.has(`${computer.id}:${folder.key}`)) add(folder, name, path);
    }
    for (const { id, path } of inventory.projects) {
      const key = id && reading.inCloud?.includes(id) ? `${computer.id}:${nameOf(path)?.key}` : "";
      const sent = folders.get(key);
      if (sent) folders.set(key, { ...sent, inCloud: true });
    }
  }

  const main = existingMainBot(input.existingBots);
  const helpers = input.existingBots.filter((bot) => bot.id !== main?.id);
  /** The bot called like the project, else the one with the fewest others. */
  const botFor = (project: FoundProject): ExistingBotRef | null => {
    const names = new Set([project.title, ...project.slugs].map(botNameKey));
    const calledLikeIt = (bot: ExistingBotRef) => names.has(botNameKey(bot.name));
    return (
      helpers.find(calledLikeIt) ??
      helpers
        .filter((bot) => bot.projects.some((slug) => project.slugs.has(slug)))
        .toSorted((a, b) => a.projects.length - b.projects.length)[0] ??
      (main && calledLikeIt(main) ? main : null)
    );
  };

  const byProject = new Map<FoundProject, LiveChat[]>();
  const loose: LiveChat[] = [];
  for (const { chat, project } of chats) {
    if (project) byProject.set(project, [...(byProject.get(project) ?? []), chat]);
    else loose.push(chat);
  }
  // A project the person is busy with gets its bot even when nothing hangs in it now.
  for (const project of found.values()) {
    if (!byProject.has(project) && (monthly.get(project.key) ?? 0) >= MIN_CHATS_FOR_OWN_BOT) {
      byProject.set(project, []);
    }
  }

  const own = new Map<string, { bot: ExistingBotRef; projects: Set<string>; chats: LiveChat[] }>();
  const forMain = { projects: new Set<string>(), chats: [...loose] };
  const fresh: PickupBot[] = [];
  const names = new Set<string>();
  for (const [project, list] of byProject) {
    const bot = botFor(project);
    // Chats that never became work are no reason for a bot.
    if (!bot && list.length > 0 && list.every((chat) => chat.barely)) {
      forMain.chats.push(...list);
      continue;
    }
    if (!bot) {
      // Two folders with one title: the second goes by its folder.
      const title = readableName(project.title) || project.key;
      const name = names.has(botNameKey(title)) ? readableName(project.key) : title;
      names.add(botNameKey(name));
      fresh.push({
        key: `project:${project.key}`,
        botId: null,
        isMain: false,
        name,
        emoji: "",
        projects: [...project.slugs],
        chats: list.toSorted(chatOrder),
      });
      continue;
    }
    if (bot !== main && !own.has(bot.id)) {
      own.set(bot.id, { bot, projects: new Set(), chats: [] });
    }
    const entry = own.get(bot.id) ?? forMain;
    for (const slug of project.slugs) entry.projects.add(slug);
    entry.chats.push(...list);
  }

  // The bot with the freshest work comes first when there are too many.
  const lastActive = (bot: PickupBot) =>
    bot.chats.reduce((latest, chat) => (chat.lastActiveAt > latest ? chat.lastActiveAt : latest), "");
  const ranked = fresh.toSorted(
    (a, b) => botOrder(a, b) || lastActive(b).localeCompare(lastActive(a)),
  );
  for (const bot of ranked.slice(MAX_NEW_BOTS)) {
    if (bot.chats.length === 0) continue;
    for (const slug of bot.projects) forMain.projects.add(slug);
    forMain.chats.push(...bot.chats);
  }

  const faces = input.existingBots.map((bot) => ({ id: bot.id, emoji: bot.emoji ?? "" }));
  const nextFace = (): string => {
    const face = newBotAvatar(() => 0, faces);
    faces.push({ id: face, emoji: face });
    return face;
  };
  const mainBot: PickupBot = {
    key: "main",
    botId: main?.id ?? null,
    isMain: true,
    name: main?.name ?? "Uno",
    emoji: main ? (main.emoji ?? "") : nextFace(),
    projects: [...forMain.projects],
    chats: forMain.chats.toSorted(chatOrder),
  };
  const bots = [
    ...[...own.values()].map(({ bot, projects, chats: list }) => ({
      key: `bot:${bot.id}`,
      botId: bot.id,
      isMain: false,
      name: bot.name,
      emoji: bot.emoji ?? "",
      projects: [...projects],
      chats: list.toSorted(chatOrder),
    })),
    ...ranked.slice(0, MAX_NEW_BOTS).map((bot) => ({ ...bot, emoji: nextFace() })),
  ].toSorted(botOrder);

  const all = [...bots, mainBot];
  // In the order of the bots that work in them.
  const place = (project: PickupProject): number => {
    const at = all.findIndex((bot) => bot.projects.includes(project.slug));
    return at < 0 ? all.length : at;
  };
  return {
    bots: all,
    projects: [...folders.values()].toSorted((a, b) => place(a) - place(b)),
    plansWaiting,
  };
}
