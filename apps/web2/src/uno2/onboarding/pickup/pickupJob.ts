/**
 * A press of "Hand over", kept in this browser until every chat has its bot:
 * the window may be closed half way, and a computer that didn't answer may
 * come back tomorrow. `PickupResume` goes on from here.
 *
 * It belongs to the account that pressed; somebody else signing in here never
 * finishes it.
 *
 * @module uno2/onboarding/pickup/pickupJob
 */
import { randomUUID } from "../../../lib/utils";
import { ownStorage } from "../../ownStorage";
import type { GivenChat } from "./pickupRun";

const KEY = "uno2.pickup.v1";
/** Web Lock: two windows of the app never hand the same chats over at once. */
export const PICKUP_LOCK = "uno2.pickup";
/** A computer that stays away longer has other chats by then: the person starts anew. */
const KEEP_MS = 7 * 86_400_000;

/** A computer whose chats join when it is back. */
export interface LaterComputer {
  /** `ConnectedComputer.id`; a cloud one that slept is known again by its number. */
  readonly id: string;
  readonly boxId?: number | undefined;
  readonly name: string;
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

export interface PickupJob {
  /** The press: bots say each thing once per press. */
  readonly id: string;
  readonly at: number;
  readonly account: string;
  /** What the person's chats were in together at the press. */
  readonly lang: "ru" | "en";
  /** False: closed before every chat found then had its bot. */
  readonly handed: boolean;
  /** Computers that didn't answer: their chats join when they are back. */
  readonly later: readonly LaterComputer[];
  /** Bots that have chats and haven't spoken of them yet. */
  readonly untold?: Readonly<Record<string, readonly GivenChat[]>> | undefined;
  /** Chats the person kept for themselves (`LiveChat.key`). */
  readonly keptChats: readonly string[];
  /** Projects the person keeps off the cloud (`projectKey`). */
  readonly keptProjects: readonly string[];
}

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const strings = (value: unknown): readonly string[] =>
  Array.isArray(value) ? value.filter((one): one is string => typeof one === "string") : [];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const untoldOf = (raw: Record<string, unknown>): Record<string, readonly GivenChat[]> =>
  Object.fromEntries(
    Object.entries(raw).map(([botId, chats]) => [
      botId,
      (Array.isArray(chats) ? chats : [])
        .filter(isRecord)
        .filter((chat) => typeof chat["task_id"] === "string") as unknown as GivenChat[],
    ]),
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
              },
            ]
          : [],
      ),
      ...(isRecord(raw["untold"]) ? { untold: untoldOf(raw["untold"]) } : {}),
      keptChats: strings(raw["keptChats"]),
      keptProjects: strings(raw["keptProjects"]),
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
    if (job === null || (job.handed && job.later.length === 0)) store?.removeItem(KEY);
    else store?.setItem(KEY, JSON.stringify(job));
  } catch {
    // Without it the chats just have to be handed over again.
  }
  for (const listener of listeners) listener();
}

export const newPickupJob = (input: {
  readonly account: string | null;
  readonly lang: "ru" | "en";
  readonly later: readonly LaterComputer[];
  readonly keptChats: Iterable<string>;
  readonly keptProjects: Iterable<string>;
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
});
