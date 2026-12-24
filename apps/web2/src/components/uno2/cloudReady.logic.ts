/**
 * After "Allow" on the card of the person's own computer. The bot reaches that computer through Uno Work on the
 * person's cloud computer, and only a recent enough Uno Work there carries it. The pure half: which cloud computers
 * to update, which one to wake, and the order of the press — open the access, make the cloud ready, then tell the bot.
 *
 * Updates are only ever asked "after the agents": work that runs on a cloud computer is never cut off from here.
 *
 * @module components/uno2/cloudReady.logic
 */
import { compareCliVersions, extractNumericCliVersion } from "@t3tools/contracts";

import type { AccessProblem } from "./accessCard.logic";
import type { CardLang } from "./preparedBot.logic";

/**
 * The first Uno Work on a cloud computer through which a bot reads the person's own computer.
 * Raise it here, in one place, when that path needs a newer cloud computer.
 */
export const CLOUD_VERSION_FOR_OWN_COMPUTER = "0.0.235";

export interface CloudComputer {
  readonly id: string;
  /** The Uno Work it runs now; null when unknown (asleep, or it didn't say). */
  readonly version: string | null;
  /** The newest version its update channel offers (the channel has no other); null when unknown. */
  readonly latestVersion: string | null;
  /** Not reachable from here now: asleep, or up but not connected yet. */
  readonly asleep: boolean;
  /** This person may update it from here (for one asleep: as far as is known before it wakes). */
  readonly canUpdate: boolean;
  /** An update already runs there (asked earlier, maybe from a window closed since). */
  readonly updating: boolean;
  readonly archived: boolean;
  /** The person's own: not the account's service machine. */
  readonly own: boolean;
  /** The one the app treats as the person's main cloud computer (`pickMainCloud`). */
  readonly main: boolean;
}

export type CloudPlan =
  | { readonly kind: "no_cloud" }
  /** Nothing to do from here: one is recent enough, a version is unknown, or nothing newer is on offer. */
  | { readonly kind: "leave"; readonly why: "fresh" | "unknown" | "no_newer" }
  | {
      readonly kind: "update";
      /** Ask these to update. */
      readonly update: readonly string[];
      /** These update already: wait for them. */
      readonly follow: readonly string[];
      /** One reachable now is recent enough already: the bot can read whatever these end with. */
      readonly freshAlready: boolean;
    }
  /** None reachable is recent enough: wake the main one, then look at it again. */
  | { readonly kind: "wake"; readonly id: string };

const NEED = extractNumericCliVersion(CLOUD_VERSION_FOR_OWN_COMPUTER)!;

/** True: below what the bot needs; false: recent enough; null: unknown (then it is left as it is). */
export function isBelowNeed(version: string | null): boolean | null {
  const core = version === null ? null : extractNumericCliVersion(version);
  return core === null ? null : compareCliVersions(core, NEED) < 0;
}

export function planCloudReady(clouds: readonly CloudComputer[]): CloudPlan {
  const mine = clouds.filter((cloud) => cloud.own && !cloud.archived);
  if (mine.length === 0) return { kind: "no_cloud" };
  const awake = mine.filter((cloud) => !cloud.asleep);
  const fresh = awake.filter((cloud) => isBelowNeed(cloud.version) === false);
  const follow = awake.filter((cloud) => cloud.updating && isBelowNeed(cloud.version) === true);
  const update = awake.filter(
    (cloud) =>
      !cloud.updating &&
      cloud.canUpdate &&
      isBelowNeed(cloud.version) === true &&
      isBelowNeed(cloud.latestVersion) === false,
  );
  if (update.length > 0 || follow.length > 0) {
    return {
      kind: "update",
      update: update.map((cloud) => cloud.id),
      follow: follow.map((cloud) => cloud.id),
      freshAlready: fresh.length > 0,
    };
  }
  if (fresh.length > 0) return { kind: "leave", why: "fresh" };
  if (awake.some((cloud) => isBelowNeed(cloud.version) === null)) {
    return { kind: "leave", why: "unknown" };
  }
  // One channel for all: when the newest it offers is old too, waking another changes nothing.
  if (awake.some((cloud) => isBelowNeed(cloud.latestVersion) === true)) {
    return { kind: "leave", why: "no_newer" };
  }
  const main = mine.find((cloud) => cloud.main);
  if (main?.asleep && main.canUpdate) return { kind: "wake", id: main.id };
  return { kind: "leave", why: awake.length > 0 ? "no_newer" : "unknown" };
}

export interface MainCloudCandidate {
  readonly id: string;
  readonly own: boolean;
  readonly archived: boolean;
  /** The person's chosen default computer (`defaultEnvironmentId`). */
  readonly chosenDefault: boolean;
  /** The computer this page is served from. */
  readonly servesPage: boolean;
  /** When it was last used, in ms; 0 when unknown. */
  readonly lastUsedMs: number;
}

/**
 * The main cloud computer, in the order of the person's list of computers: the one chosen as default, then the one
 * this page comes from, then the one used last.
 */
export function pickMainCloud(candidates: readonly MainCloudCandidate[]): string | null {
  return (
    candidates
      .filter((cloud) => cloud.own && !cloud.archived)
      .toSorted(
        (a, b) =>
          Number(b.chosenDefault) - Number(a.chosenDefault) ||
          Number(b.servesPage) - Number(a.servesPage) ||
          b.lastUsedMs - a.lastUsedMs,
      )[0]?.id ?? null
  );
}

/**
 * `ready`: nothing had to change; `updated`: a recent enough one is there now; `waiting`: it updates by itself once
 * the agents there finish; `failed`: it didn't update; `no_cloud`: the person has no cloud computer.
 */
export type CloudOutcome = "ready" | "updated" | "waiting" | "failed" | "no_cloud";

export interface CloudReadyDeps {
  /** The person's cloud computers as they are now; null when the account's list isn't known here. */
  readonly list: () => Promise<readonly CloudComputer[] | null>;
  /** Wakes it and connects; resolves with what it says about itself then. */
  readonly wake: (id: string) => Promise<CloudComputer>;
  /** Asks for the update after the agents there finish: `waiting` while they work. */
  readonly update: (id: string) => Promise<"updated" | "waiting">;
  /** Resolves when the update that already runs there is done. */
  readonly follow: (id: string) => Promise<unknown>;
  /** A wake or an update starts: the card says so. */
  readonly onWork?: (() => void) | undefined;
}

export async function makeCloudReady(deps: CloudReadyDeps): Promise<CloudOutcome> {
  const clouds = await deps.list();
  // Without the account's list nothing is known: the press goes on as it always did.
  if (clouds === null) return "ready";
  let plan = planCloudReady(clouds);
  if (plan.kind === "wake") {
    deps.onWork?.();
    try {
      const woken = await deps.wake(plan.id);
      plan = planCloudReady([{ ...woken, asleep: false, main: true }]);
    } catch {
      return "failed";
    }
  }
  if (plan.kind === "no_cloud") return "no_cloud";
  if (plan.kind !== "update") return "ready";
  deps.onWork?.();
  const results = await Promise.allSettled([
    ...plan.update.map((id) => deps.update(id)),
    ...plan.follow.map((id) => deps.follow(id).then(() => "updated" as const)),
  ]);
  const ended = new Set(
    results.flatMap((result) => (result.status === "fulfilled" ? [result.value] : [])),
  );
  if (plan.freshAlready || ended.has("updated")) return "updated";
  if (ended.has("waiting")) return "waiting";
  return "failed";
}

export type AllowResult =
  /** The access wasn't opened; nothing else happened. */
  | { readonly kind: "not_opened"; readonly problem: AccessProblem }
  /** Open, and the bot was told. */
  | { readonly kind: "told"; readonly cloud: Exclude<CloudOutcome, "failed" | "no_cloud"> }
  /** Open, but the bot can't read yet: it is told after a retry that works. */
  | { readonly kind: "held"; readonly cloud: "failed" | "no_cloud" };

/**
 * "Allow" on the card of the person's own computer: open the access, make the cloud ready, then tell the bot, so it
 * can read at once. A cloud that didn't update leaves the access open and the bot untold; the retry has no `open`.
 * A cloud that updates after its agents tells the bot at once: that wait may be half an hour.
 */
export async function allowOwnComputer(steps: {
  readonly open?: (() => Promise<AccessProblem | null>) | undefined;
  readonly readyCloud: () => Promise<CloudOutcome>;
  readonly tellBot: () => Promise<void>;
}): Promise<AllowResult> {
  if (steps.open) {
    const problem = await steps.open();
    if (problem) return { kind: "not_opened", problem };
  }
  const cloud = await steps.readyCloud().catch((): CloudOutcome => "failed");
  if (cloud === "failed" || cloud === "no_cloud") return { kind: "held", cloud };
  await steps.tellBot();
  return { kind: "told", cloud };
}

export const CLOUD_READY_TEXT = {
  ru: {
    updating: "Обновляю твоё облако, это пара минут. Бот продолжит сам.",
    waiting: "Обновлю твоё облако, когда агенты там закончат.",
    failed: "Облако не обновилось. Попробуй ещё раз.",
    noCloud: "Боту нужен облачный компьютер Uno: через него он видит твой компьютер.",
    retry: "Повторить",
  },
  en: {
    updating: "Updating your cloud computer, a couple of minutes. The bot goes on by itself.",
    waiting: "Your cloud computer updates when the agents there finish.",
    failed: "The cloud computer didn't update. Try again.",
    noCloud: "The bot needs an Uno cloud computer: it sees your own computer through it.",
    retry: "Retry",
  },
} as const satisfies Record<CardLang, Record<string, string>>;
