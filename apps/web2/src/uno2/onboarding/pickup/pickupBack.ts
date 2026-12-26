/**
 * The projects of a computer that was asleep at the press. Nobody has seen them
 * in the list, so they stay there until the person has looked at them and pressed
 * again. Its chats are asked about before that (PickupResume, BackChats).
 *
 * It is kept in this browser until answered, for the account that pressed.
 *
 * @module uno2/onboarding/pickup/pickupBack
 */
import type { ProjectSyncSnapshot } from "@t3tools/contracts";

import { ownStorage } from "../../ownStorage";
import { parseProjects } from "./pickupJob";
import type { PickupPlan, PickupProject } from "./pickupPlan";
import { projectKey, projectsToSync } from "./pickupProposal";
import { within } from "./pickupRun";

const KEY = "uno2.pickup.back.v1";

export interface BackOffer {
  /** Who pressed: nobody else on this device is asked, and nothing of it goes to their cloud. */
  readonly account: string;
  readonly projects: readonly PickupProject[];
  /** Put off: not asked again before this (ms). */
  readonly after?: number | undefined;
}

/** "Later": long enough not to be in the way, soon enough to be the same day. */
export const PUT_OFF_MS = 4 * 60 * 60_000;
/** Both buttons: with no answer by then the person hears so. */
export const ANSWER_WAIT_MS = 30_000;

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** What is there to ask about: not a project that somebody has decided on already. */
export async function projectsOfBack(input: {
  readonly plan: PickupPlan;
  readonly back: readonly { readonly id: string }[];
  /** `projectKey` of those the person has kept off the cloud already. */
  readonly kept: ReadonlySet<string>;
  /** Id of the project in Uno Work on its computer. */
  readonly idOf: (project: PickupProject) => string | null;
  readonly statusOf: (computerId: string) => Promise<ProjectSyncSnapshot | null>;
}): Promise<readonly PickupProject[]> {
  const theirs = projectsToSync(input.plan).filter(
    (project) =>
      !input.kept.has(projectKey(project)) &&
      input.back.some((computer) => computer.id === project.computerId),
  );
  const decided = new Set<string>();
  await Promise.all(
    [...new Set(theirs.map((project) => project.computerId))].map(async (computerId) => {
      const status = await input.statusOf(computerId).catch(() => null);
      for (const one of status?.projects ?? []) decided.add(`${computerId}::${one.projectId}`);
    }),
  );
  return theirs.filter((project) => {
    const id = input.idOf(project);
    return id === null || !decided.has(`${project.computerId}::${id}`);
  });
}

export function backOfferText(store: Store | null = ownStorage()): string | null {
  try {
    return store?.getItem(KEY) ?? null;
  } catch {
    return null;
  }
}

export function parseBackOffer(text: string | null): BackOffer | null {
  try {
    const raw = JSON.parse(text ?? "null") as Record<string, unknown> | null;
    if (typeof raw?.["account"] !== "string") return null;
    const projects = parseProjects(raw["projects"]);
    const after = typeof raw["after"] === "number" ? { after: raw["after"] } : {};
    return projects.length > 0 ? { account: raw["account"], projects, ...after } : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
export const subscribeBackOffer = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

function write(offer: BackOffer | null, store: Store | null): void {
  try {
    if (offer === null || offer.projects.length === 0) store?.removeItem(KEY);
    else store?.setItem(KEY, JSON.stringify(offer));
  } catch {
    // Not asked then: the projects stay where they are.
  }
  for (const listener of listeners) listener();
}

/** Another computer that comes back joins the same question. */
export function saveBackOffer(offer: BackOffer, store: Store | null = ownStorage()): void {
  if (offer.projects.length === 0) return;
  const before = parseBackOffer(backOfferText(store));
  const same = before?.account === offer.account ? before.projects : [];
  const projects = new Map([...same, ...offer.projects].map((one) => [projectKey(one), one]));
  write({ account: offer.account, projects: [...projects.values()] }, store);
}

/** What to ask this person now: of the computers that can do it at once, the others wait. */
export function askedNow(
  offer: BackOffer | null,
  now: {
    /** Null: not known yet, nobody is asked. */
    readonly account: string | null;
    readonly online: ReadonlySet<string>;
    readonly at: number;
  },
): readonly PickupProject[] {
  if (offer === null || offer.account !== now.account || (offer.after ?? 0) > now.at) return [];
  return offer.projects.filter((project) => now.online.has(project.computerId));
}

const change = (account: string, next: (offer: BackOffer) => BackOffer, store: Store | null) => {
  const offer = parseBackOffer(backOfferText(store));
  if (offer?.account === account) write(next(offer), store);
};

/** The person has decided about these; the rest is still to be asked. */
export function backAnswered(
  account: string,
  projects: readonly PickupProject[],
  store: Store | null = ownStorage(),
): void {
  const done = new Set(projects.map(projectKey));
  change(
    account,
    (offer) => ({ ...offer, projects: offer.projects.filter((one) => !done.has(projectKey(one))) }),
    store,
  );
}

export function putBackOff(
  account: string,
  at: number = Date.now(),
  store: Store | null = ownStorage(),
): void {
  change(account, (offer) => ({ ...offer, after: at + PUT_OFF_MS }), store);
}

/**
 * One of the two buttons. Whose account it is now is asked again: somebody
 * else may have signed in here while the question stood on the screen.
 */
export async function answerBack(input: {
  readonly account: string;
  readonly accountNow: () => Promise<string | null>;
  /** Gives back those whose computer didn't take it. */
  readonly send: () => Promise<readonly PickupProject[]>;
}): Promise<"done" | "silent" | "another-person"> {
  try {
    const account = await within(ANSWER_WAIT_MS, input.accountNow());
    if (account === null) return "silent";
    if (account !== input.account) return "another-person";
    return (await within(ANSWER_WAIT_MS, input.send())).length === 0 ? "done" : "silent";
  } catch {
    return "silent";
  }
}
