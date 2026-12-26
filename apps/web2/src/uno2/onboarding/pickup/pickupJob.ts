/**
 * A press of "Hand over", kept in this browser until all it promised is done:
 * the window may be closed half way, and a computer that didn't answer may
 * come back tomorrow. `PickupResume` goes on from here.
 *
 * It belongs to the account that pressed; somebody else signing in here never
 * finishes it.
 *
 * @module uno2/onboarding/pickup/pickupJob
 */
import { randomUUID } from "../../../lib/utils";
import type { KeysAnswer } from "../../../projectKeys/keysDraft";
import { ownStorage } from "../../ownStorage";
import type { PickupProject } from "./pickupPlan";
import type { GivenChat } from "./pickupRun";

const KEY = "uno2.pickup.v1";
/** Web Lock: two windows of the app never hand the same chats over at once. */
export const PICKUP_LOCK = "uno2.pickup";

let finishing = false;
/** This very window finishes an earlier press behind the page (`PickupResume`). */
export const pickupFinishing = (): boolean => finishing;
export const setPickupFinishing = (is: boolean): void => {
  finishing = is;
};
/** A computer that stays away longer has other chats by then: the person starts anew. */
const KEEP_MS = 7 * 86_400_000;

/** A computer that is waited for after the press. */
export interface LaterComputer {
  /** `ConnectedComputer.id`; a cloud one that slept is known again by its number. */
  readonly id: string;
  readonly boxId?: number | undefined;
  readonly name: string;
  /**
   * It fell silent during the press: these chats of it (`LiveChat.key`) were
   * pressed and join when it is back. Without them it was away already, nobody
   * has seen its chats, and the person is asked first.
   */
  readonly pressed?: readonly string[] | undefined;
}

export const isLaterComputer = (
  later: LaterComputer,
  computer: {
    readonly id: string;
    readonly environmentId?: string | null | undefined;
    readonly boxId?: number | null | undefined;
  },
): boolean =>
  later.id === computer.id ||
  later.id === computer.environmentId ||
  (later.boxId !== undefined && later.boxId === computer.boxId);

/** Bots made by a press. */
export interface NewBots {
  readonly mainBotId: string;
  readonly botIds: readonly string[];
}

/** Computers whose assistant hasn't handed everything over yet. */
export interface CarryLeft {
  readonly botId: string;
  /** `ConnectedComputer.environmentId`. */
  readonly computers: readonly string[];
}

export interface PickupJob {
  /** The press: bots say each thing once per press. */
  readonly id: string;
  readonly at: number;
  readonly account: string;
  /** What the person's chats were in together at the press. */
  readonly lang: "ru" | "en";
  /** False: closed before every chat found then had its bot. */
  readonly handed: boolean;
  /** Computers that are waited for. */
  readonly later: readonly LaterComputer[];
  /** "Later" to a computer that is back: not asked about again before this (ms). */
  readonly after?: number | undefined;
  /** Bots that have chats and haven't spoken of them yet. */
  readonly untold?: Readonly<Record<string, readonly GivenChat[]>> | undefined;
  /** The main bot was made by this press and hasn't said its first words. */
  readonly hello?: boolean | undefined;
  /** The main bot has said who leads what: a chat tried again is no reason to say it again. */
  readonly summed?: boolean | undefined;
  /** Left behind the chats: the press's projects, those that stay on their computer too. */
  readonly projects?: readonly PickupProject[] | undefined;
  /** Left behind the chats: new bots without the person's own rules and memory. */
  readonly setup?: NewBots | undefined;
  /** Left behind the chats: what the assistant of Uno 1.x knew and did goes to this bot. */
  readonly carry?: CarryLeft | undefined;
  /** Chats the person kept for themselves (`LiveChat.key`). */
  readonly keptChats: readonly string[];
  /** Projects the person keeps off the cloud (`projectKey`). */
  readonly keptProjects: readonly string[];
  /** Which keys go with a project (`projectKey`), names only. A project that isn't here waits with its keys. */
  readonly keys?: Readonly<Record<string, KeysAnswer>> | undefined;
}

/** The chats have their bots, but what goes on behind them isn't over. */
export const hasRest = (job: PickupJob): boolean =>
  (job.projects?.length ?? 0) > 0 ||
  job.setup !== undefined ||
  (job.carry?.computers.length ?? 0) > 0;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const strings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const keysOf = (raw: Record<string, unknown>): Record<string, KeysAnswer> =>
  Object.fromEntries(
    Object.entries(raw).flatMap(([key, answer]) =>
      isRecord(answer)
        ? [[key, { send: strings(answer["send"]), keep: strings(answer["keep"]) }] as const]
        : [],
    ),
  );

const untoldOf = (raw: Record<string, unknown>): Record<string, readonly GivenChat[]> =>
  Object.fromEntries(
    Object.entries(raw).map(([botId, chats]) => [
      botId,
      (Array.isArray(chats) ? chats : [])
        .filter(isRecord)
        .filter((chat) => typeof chat["task_id"] === "string") as unknown as GivenChat[],
    ]),
  );

export const parseProjects = (raw: unknown): readonly PickupProject[] =>
  (Array.isArray(raw) ? raw : []).filter(isRecord).flatMap(({ slug, title, computerId, path, canSync }) =>
    typeof slug === "string" &&
    typeof title === "string" &&
    typeof computerId === "string" &&
    typeof path === "string"
      ? [{ slug, title, computerId, path, canSync: canSync === true }]
      : [],
  );

/** As it is kept, whoever pressed: tells a change from no change. */
export function pickupJobText(store: Store | null = ownStorage()): string | null {
  try {
    return store?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export function parsePickupJob(text: string | null, now: number = Date.now()): PickupJob | null {
  try {
    const raw: unknown = JSON.parse(text ?? "null");
    if (!isRecord(raw)) return null;
    const { id, at, account } = raw;
    if (typeof id !== "string" || typeof account !== "string") return null;
    if (typeof at !== "number" || now - at > KEEP_MS) return null;
    const later = Array.isArray(raw["later"]) ? raw["later"].filter(isRecord) : [];
    const setup = isRecord(raw["setup"]) ? raw["setup"] : null;
    const carry = isRecord(raw["carry"]) ? raw["carry"] : null;
    return {
      id,
      at,
      account,
      lang: raw["lang"] === "ru" ? "ru" : "en",
      handed: raw["handed"] === true,
      later: later.flatMap((one) =>
        typeof one["id"] === "string" && typeof one["name"] === "string"
          ? [
              {
                id: one["id"],
                name: one["name"],
                ...(typeof one["boxId"] === "number" ? { boxId: one["boxId"] } : {}),
                ...(Array.isArray(one["pressed"]) ? { pressed: strings(one["pressed"]) } : {}),
              },
            ]
          : [],
      ),
      ...(typeof raw["after"] === "number" ? { after: raw["after"] } : {}),
      ...(isRecord(raw["untold"]) ? { untold: untoldOf(raw["untold"]) } : {}),
      ...(raw["hello"] === true ? { hello: true } : {}),
      ...(raw["summed"] === true ? { summed: true } : {}),
      ...(Array.isArray(raw["projects"]) ? { projects: parseProjects(raw["projects"]) } : {}),
      ...(typeof setup?.["mainBotId"] === "string"
        ? { setup: { mainBotId: setup["mainBotId"], botIds: strings(setup["botIds"]) } }
        : {}),
      ...(typeof carry?.["botId"] === "string"
        ? { carry: { botId: carry["botId"], computers: strings(carry["computers"]) } }
        : {}),
      keptChats: strings(raw["keptChats"]),
      keptProjects: strings(raw["keptProjects"]),
      ...(isRecord(raw["keys"]) ? { keys: keysOf(raw["keys"]) } : {}),
    };
  } catch {
    return null;
  }
}

/** The unfinished press of this account; null for anybody else's. */
export function readPickupJob(
  account: string | null,
  store: Store | null = ownStorage(),
  now: number = Date.now(),
): PickupJob | null {
  const job = parsePickupJob(pickupJobText(store), now);
  return job !== null && job.account === account ? job : null;
}

const listeners = new Set<() => void>();

/** For `useSyncExternalStore`: a press kept, changed or done in this window. */
export const subscribePickupJob = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Null: nothing is left to do. Best effort: a closed storage never gets in the way. */
export function savePickupJob(
  job: PickupJob | null,
  store: Store | null = ownStorage(),
): void {
  try {
    const over = job === null || (job.handed && job.later.length === 0 && !hasRest(job));
    if (over) store?.removeItem(KEY);
    else store?.setItem(KEY, JSON.stringify(job));
  } catch {
    // Without it the chats just have to be handed over again.
  }
  for (const listener of listeners) listener();
}

/** What was left behind the chats is done: said only while no other press has taken its place. */
export function updatePickupJob(job: PickupJob, store: Store | null = ownStorage()): void {
  if (parsePickupJob(pickupJobText(store))?.id === job.id) savePickupJob(job, store);
}

/**
 * What the person took out stays out when they press again: what this screen shows is
 * as they left it on this screen, the rest as they left it at the press before.
 */
export const stillKept = (
  chosen: ReadonlySet<string>,
  shown: ReadonlySet<string>,
  before: readonly string[] | undefined,
): readonly string[] => [
  ...new Set([...chosen, ...(before ?? []).filter((key) => !shown.has(key))]),
];

export const newPickupJob = (input: {
  readonly account: string | null;
  readonly lang: "ru" | "en";
  readonly later: readonly LaterComputer[];
  readonly keptChats: Iterable<string>;
  readonly keptProjects: Iterable<string>;
  readonly keys?: Readonly<Record<string, KeysAnswer>> | undefined;
}): PickupJob => ({
  id: `press-${randomUUID()}`,
  at: Date.now(),
  // Nobody's account: it is never gone on with by itself.
  account: input.account ?? "",
  lang: input.lang,
  handed: false,
  later: input.later,
  keptChats: [...input.keptChats],
  keptProjects: [...input.keptProjects],
  ...(input.keys ? { keys: input.keys } : {}),
});
