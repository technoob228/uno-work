/**
 * The carrying itself behind a press, what came of it for the person, and the
 * end of a step that was cut off in some other window.
 *
 * @module uno2/onboarding/pickup/pickupCarryRest
 */
import { ownStorage } from "../../ownStorage";
import {
  bringBack,
  type CarryBots,
  type CarryComputer,
  type CarryEntry,
  carryOver,
  type CarryResult,
  carryTold,
  finishHalfWay,
  halfWay,
} from "./pickupCarry";
import type { CarryLeft } from "./pickupJob";

const KEY = "uno2.carried.v1";
/** What waits for its time is looked at again after this. */
const AGAIN_MS = 120_000;

type Stayed = CarryResult["stayed"][number];
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** Those that couldn't move: said once, and there in Settings afterwards. */
export function readStayed(store: Store | null = ownStorage()): readonly Stayed[] {
  try {
    const raw: unknown = JSON.parse(store?.getItem(KEY) ?? "[]");
    return Array.isArray(raw)
      ? raw.filter(
          (one): one is Stayed =>
            typeof one?.title === "string" && ["secret", "time", "text"].includes(one.why),
        )
      : [];
  } catch {
    return [];
  }
}

export function saveStayed(stayed: readonly Stayed[], store: Store | null = ownStorage()): void {
  try {
    if (stayed.length === 0) store?.removeItem(KEY);
    else store?.setItem(KEY, JSON.stringify(stayed));
  } catch {
    // It has been said once already.
  }
}

export interface CarryRestDeps {
  /** Null: it isn't answering now. */
  readonly computer: (environmentId: string) => CarryComputer | null;
  readonly bots: CarryBots;
  readonly tell: (words: { readonly title: string; readonly description: string }) => void;
  readonly now?: () => number;
  readonly store?: Store | null;
}

const triedAt = new Map<string, number>();

/** One computer after another; those that aren't over are given back. */
export async function carryRest(
  left: CarryLeft,
  deps: CarryRestDeps,
): Promise<CarryLeft | undefined> {
  const now = deps.now ?? Date.now;
  const store = deps.store === undefined ? ownStorage() : deps.store;
  const again: string[] = [];
  const results: CarryResult[] = [];
  for (const environmentId of left.computers) {
    const computer = deps.computer(environmentId);
    const waits = now() - (triedAt.get(environmentId) ?? -Infinity) < AGAIN_MS;
    if (computer === null || waits) {
      again.push(environmentId);
      continue;
    }
    triedAt.set(environmentId, now());
    const result = await carryOver({ computer, bots: deps.bots, botId: left.botId }).catch(
      () => null,
    );
    if (result) results.push(result);
    if (result === null || result.again) again.push(environmentId);
    else triedAt.delete(environmentId);
  }
  const known = readStayed(store);
  const fresh = results
    .flatMap((one) => one.stayed)
    .filter((one) => !known.some((was) => was.title === one.title));
  if (fresh.length > 0) saveStayed([...known, ...fresh], store);
  const came = {
    moved: results.flatMap((one) => one.moved),
    stayed: fresh,
    hidden: results.reduce((sum, one) => sum + one.hidden, 0),
  };
  if (carryTold(came)) {
    // The person may stand in another bot's chat: this one is called by its name.
    const name = await deps.bots.name?.(left.botId).catch(() => null);
    const words = carryTold(came, name || undefined);
    if (words) deps.tell(words);
  }
  return again.length > 0 ? { botId: left.botId, computers: again } : undefined;
}

/** Ends what was cut off, on every computer that answers. True: something still waits. */
export async function finishEverywhere(
  computers: readonly CarryComputer[],
  bots: CarryBots,
): Promise<boolean> {
  const all = await Promise.all(
    computers.map((computer) =>
      finishHalfWay({ computer, bots }).then(
        ({ again }) => again,
        // It isn't answering: when it does, the app is opened or this comes round again.
        () => false,
      ),
    ),
  );
  return all.some(Boolean);
}

export interface CarriedHere {
  readonly computer: CarryComputer;
  readonly entries: readonly CarryEntry[];
}

/** What runs with the bot now, by computer. */
export async function carriedNow(computers: readonly CarryComputer[]): Promise<readonly CarriedHere[]> {
  const all = await Promise.all(
    computers.map(async (computer) => ({
      computer,
      entries: await computer.entries().catch((): readonly CarryEntry[] => []),
    })),
  );
  return all.filter((one) => one.entries.length > 0);
}

/** "back": all of them. "soon": some go back by themselves a little later. */
export async function takeAllBack(
  carried: readonly CarriedHere[],
  bots: CarryBots,
  store: Store | null = ownStorage(),
): Promise<"back" | "soon"> {
  // With all of them back in 1.x, those that never left it are nothing special.
  saveStayed([], store);
  let soon = false;
  for (const { computer } of carried) {
    const { again } = await bringBack({ computer, bots }).catch(() => ({ again: true }));
    if (again) soon = true;
  }
  return soon ? "soon" : "back";
}

/** The line in Settings: what runs with the bot, what is on its way back, what stayed. */
export function carriedLine(
  entries: readonly CarryEntry[],
  stayed: readonly Stayed[],
): { readonly title: string; readonly description: string; readonly canGiveBack: boolean } | null {
  const back = entries.filter((one) => halfWay(one) && one.state !== "off" && one.state !== "turning_off");
  const moved = entries.length - back.length;
  if (entries.length === 0 && stayed.length === 0) return null;
  const count = (n: number) => (n === 1 ? "1 schedule" : `${n} schedules`);
  const lines = [
    ...(moved > 0 ? [`${count(moved)} from Uno 1.x run${moved === 1 ? "s" : ""} with your main bot.`] : []),
    ...(back.length > 0
      ? [`${count(back.length)} go${back.length === 1 ? "es" : ""} back after the next run.`]
      : []),
    ...(stayed.length > 0
      ? [
          `Still in Uno 1.x: ${stayed
            .slice(0, 3)
            .map((one) => `“${one.title}”`)
            .join(", ")}${stayed.length > 3 ? ` and ${stayed.length - 3} more` : ""}.`,
        ]
      : []),
  ];
  return {
    title: "Your assistant’s schedules",
    description: lines.join(" "),
    canGiveBack: moved > 0,
  };
}
