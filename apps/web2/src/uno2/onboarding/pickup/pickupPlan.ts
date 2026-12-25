/**
 * Which of the person's chats are alive and which bot takes each: one pass
 * over what their computers say (`/api/manager/onboarding/inventory`).
 *
 * Alive: work goes on, it waits for the person, or it broke off in the last
 * days. A finished chat, an archived one, one that already has a bot or an
 * assistant, and one another chat's agent started are left alone.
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

const DAY_MS = 86_400_000;
/** A request older than this is forgotten, not waiting. */
export const WAITING_DAYS = 14;
/** Broke off or ended with a question this recently: the person still means it. */
export const STANDSTILL_DAYS = 3;
/** "Want me to…?" is worth an answer for a day. */
export const OFFER_DAYS = 1;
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

/**
 * allow = asks to run something; answer = asks and shows the choices;
 * asks = its last words are a question; stopped = broke off; working.
 */
export type LiveReason = "allow" | "answer" | "asks" | "stopped" | "working";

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
  /** What it was asked to do, for the bot. */
  readonly goal?: string | undefined;
  readonly createdAt: string;
  readonly lastActiveAt: string;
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

type Alive = Pick<LiveChat, "reason" | "question" | "dropped">;

/** Null: finished, or somebody already looks after it. "plan": waits for the person's Implement. */
export function aliveAs(
  thread: HandoverInventoryThread,
  now: number,
  tellsStandstill: boolean,
): Alive | "plan" | null {
  if (thread.archived || thread.agents_closed || thread.handler_kind || thread.by_agent) {
    return null;
  }
  if (thread.project_id && isAssistantProjectId(thread.project_id)) return null;
  const age = ageMs(thread.last_active_at, now);
  if (thread.pending_approval_count > 0 || thread.pending_user_input_count > 0) {
    if (age > WAITING_DAYS * DAY_MS) return null;
    return { reason: thread.pending_approval_count > 0 ? "allow" : "answer" };
  }
  if (thread.status === "running") return { reason: "working" };
  if (thread.has_actionable_plan) return age <= WAITING_DAYS * DAY_MS ? "plan" : null;
  if (age > STANDSTILL_DAYS * DAY_MS) return null;

  const said = tellsStandstill
    ? thread
    : chatStandstill({ status: thread.status, last: thread.last_messages?.at(-1) });
  // An older computer doesn't say that the person stopped it themselves: left alone then.
  if (said.stopped && (tellsStandstill || said.stopped !== "unanswered")) {
    // A failure is reported to the bot by the computer itself, and by an older one unless
    // the agent took it for an answer.
    const reported = said.stopped !== "unanswered" && (tellsStandstill || thread.status === "error");
    return { reason: "stopped", ...(reported ? {} : { dropped: true }) };
  }
  if (!said.asks || (said.offer === true && age > OFFER_DAYS * DAY_MS)) return null;
  return { reason: "asks", question: said.asks };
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

const botOrder = (a: PickupBot, b: PickupBot): number =>
  waitingFor(b) - waitingFor(a) ||
  b.chats.length - a.chats.length ||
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

  for (const reading of readings) {
    const { computer, inventory, manifest } = reading;
    const nameOf = folderNames(reading);
    const add = ({ key, slug, canSync }: Folder, title: string, path: string) =>
      folders.set(`${computer.id}:${key}`, { slug, title, computerId: computer.id, path, canSync });
    const boxId = inventory.computer.box_id ?? computer.boxId;
    const computerId =
      inventory.computer.computer_id ??
      (boxId !== undefined
        ? `computer:${boxId}`
        : (inventory.computer.environment_id ?? computer.environmentId));

    for (const project of manifest?.projects ?? []) {
      const folder = nameOf(project.path);
      if (!folder || project.session_count_30d <= 0) continue;
      const own = projectOf(folder, project.name, "", project.git_remote ?? undefined);
      monthly.set(own.key, (monthly.get(own.key) ?? 0) + project.session_count_30d);
      add(folder, project.name, project.path);
    }

    for (const thread of inventory.threads) {
      const alive = aliveAs(thread, now, inventory.tells_standstill === true);
      if (alive === "plan") plansWaiting += 1;
      if (alive === null || alive === "plan") continue;
      const path = thread.workspace_root?.trim() ?? "";
      const folder = path ? nameOf(path) : null;
      const title = thread.project_name?.trim() || folder?.title || "";
      const project = folder
        ? projectOf(folder, title, thread.last_active_at, thread.git_remote)
        : null;
      if (folder) add(folder, title, path);
      chats.push({
        project,
        chat: {
          key: chatKey(computer.environmentId, thread.thread_id),
          environmentId: computer.environmentId,
          computerId,
          ...(boxId !== undefined ? { boxId } : {}),
          computerName: computer.name,
          threadId: thread.thread_id,
          title: thread.title.trim() || "Untitled chat",
          project: folder?.slug ?? null,
          projectTitle: folder ? title : null,
          ...alive,
          ...(thread.goal_text || thread.first_user_message
            ? { goal: thread.goal_text ?? thread.first_user_message }
            : {}),
          createdAt: thread.created_at,
          lastActiveAt: thread.last_active_at,
        },
      });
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
