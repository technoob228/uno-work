/**
 * The projects of a computer that was asleep at the press. Its chats joined by
 * themselves, as it was said; its projects nobody has seen in the list, so they
 * stay there until the person has looked at them and pressed again.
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

const KEY = "uno2.pickup.back.v1";

export interface BackOffer {
  readonly account: string;
  /** Names of the computers that are back. */
  readonly computers: readonly string[];
  readonly projects: readonly PickupProject[];
}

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
    const computers = Array.isArray(raw["computers"])
      ? raw["computers"].filter((one): one is string => typeof one === "string")
      : [];
    return projects.length > 0 ? { account: raw["account"], computers, projects } : null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
export const subscribeBackOffer = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => void listeners.delete(listener);
};

/** Null: answered. Another computer that comes back joins the same question. */
export function saveBackOffer(offer: BackOffer | null, store: Store | null = ownStorage()): void {
  try {
    if (offer === null) store?.removeItem(KEY);
    else if (offer.projects.length > 0) {
      const before = parseBackOffer(backOfferText(store));
      const same = before?.account === offer.account ? before : null;
      const projects = new Map(
        [...(same?.projects ?? []), ...offer.projects].map((one) => [projectKey(one), one]),
      );
      const all: BackOffer = {
        account: offer.account,
        computers: [...new Set([...(same?.computers ?? []), ...offer.computers])],
        projects: [...projects.values()],
      };
      store?.setItem(KEY, JSON.stringify(all));
    }
  } catch {
    // Not asked then: the projects stay where they are.
  }
  for (const listener of listeners) listener();
}
