/**
 * What the assistant of Uno 1.x knew and did by the clock goes to the main bot
 * behind the chats, and back again when the person wants it.
 *
 * Schedules go one at a time: the bot writes one down and does nothing, its
 * computer turns the old one off and says which moment it hasn't covered, the
 * bot begins with that moment. Both sides remember where they are, so this
 * file keeps nothing: cut off anywhere, the same calls go on from there.
 *
 * What can't move as it is stays on in 1.x, and the person hears which.
 *
 * @module uno2/onboarding/pickup/pickupCarry
 */

export interface CarrySchedule {
  readonly key: string;
  readonly title: string;
  readonly prompt: string;
  readonly cron: string;
  readonly timezone: string;
  readonly next_run_at: string;
  readonly stays?: "secret" | "time" | "text" | undefined;
}

export interface CarryEntry {
  readonly key: string;
  readonly title: string;
  readonly bot_id: string;
  readonly state: "turning_off" | "off" | "moved" | "returning" | "turning_on";
}

export interface CarryMemory {
  readonly notes: string;
  readonly instructions: string;
  readonly facts: readonly string[];
  readonly hidden: number;
  readonly cut: boolean;
}

/** One computer, as its Uno Work tells it. */
export interface CarryLook {
  readonly present: boolean;
  readonly computer_id: string;
  /** False: nobody knows now what it does by the clock. */
  readonly known: boolean;
  readonly schedules: readonly CarrySchedule[];
  /** Events, chats, other assistants: they go on in 1.x. */
  readonly stays: { readonly count: number; readonly titles: readonly string[] };
  readonly entries: readonly CarryEntry[];
  readonly has_memory: boolean;
  readonly memory_sum: string;
  /** The bot that has exactly this memory already. */
  readonly memory_in: string | null;
  readonly memory?: CarryMemory | undefined;
}

export type CarryStep =
  | { readonly action: "off"; readonly key: string; readonly bot_id: string; readonly gone_bot?: string }
  | { readonly action: "settle" | "take_back" | "leave"; readonly key: string }
  | { readonly action: "on"; readonly key: string; readonly from: string }
  | { readonly action: "remembered"; readonly bot_id: string; readonly sum: string };

export interface CarryStepAnswer {
  readonly state: string;
  readonly from?: string | undefined;
  readonly bot_id?: string | undefined;
  readonly late?: boolean | undefined;
}

export interface CarryComputer {
  readonly name: string;
  /** Null: an older Uno Work there, which can't do it. */
  readonly look: (memory: boolean) => Promise<CarryLook | null>;
  /** Only what has moved or is on its way: read whenever the app opens. */
  readonly entries: () => Promise<readonly CarryEntry[]>;
  readonly step: (step: CarryStep) => Promise<CarryStepAnswer>;
}

export interface CarryAnswer {
  readonly state?: string | undefined;
  readonly from?: string | undefined;
  readonly late?: unknown;
  readonly memory?: { readonly saved: boolean; readonly hidden: number } | undefined;
  readonly schedules?:
    | readonly { readonly key: string; readonly state: string; readonly reason?: string | undefined }[]
    | undefined;
}

export interface CarryBots {
  /** Null: an older bots' service, which can't do it. */
  readonly carry: (botId: string, body: object) => Promise<CarryAnswer | null>;
  readonly has: (botId: string) => Promise<boolean>;
  /** For the words to the person; null: unknown. */
  readonly name?: (botId: string) => Promise<string | null>;
}

export interface CarryResult {
  readonly moved: readonly { readonly title: string; readonly late: boolean }[];
  /** They go on in 1.x: they can't move as they are. */
  readonly stayed: readonly { readonly title: string; readonly why: "secret" | "time" | "text" }[];
  /** Secrets that didn't leave the computer. */
  readonly hidden: number;
  readonly memory: boolean;
  /** Something isn't over: the same again a little later. */
  readonly again: boolean;
}

const NOTHING: CarryResult = { moved: [], stayed: [], hidden: 0, memory: false, again: false };

const onTheWay = (entry: CarryEntry): boolean =>
  entry.state === "turning_off" || entry.state === "off";
export const goingBack = (entry: CarryEntry): boolean =>
  entry.state === "returning" || entry.state === "turning_on";
/** A step was begun and not ended. */
export const halfWay = (entry: CarryEntry): boolean => onTheWay(entry) || goingBack(entry);

type Went = "moved" | "late" | "again" | "nothing";

/** The bot has it written down: the old one goes off, and the bot begins. */
async function switchOver(
  key: string,
  botId: string,
  computer: CarryComputer,
  bots: CarryBots,
): Promise<Went> {
  let off = await computer.step({ action: "off", key, bot_id: botId });
  if (off.state === "elsewhere" && off.bot_id && !(await bots.has(off.bot_id))) {
    off = await computer.step({ action: "off", key, bot_id: botId, gone_bot: off.bot_id });
  }
  if (off.state === "soon" || off.state === "busy") return "again";
  if (off.state !== "off" || !off.from) return "nothing";
  const began = await bots.carry(botId, { begin: { key, from: off.from } });
  if (began?.state === "wait") return "again";
  if (began?.state !== "on") {
    // The bot knows nothing of it: it works here again.
    await bringOne(key, computer, bots);
    return "again";
  }
  await computer.step({ action: "settle", key });
  return began.late ? "late" : "moved";
}

/** The memory and the schedules of one computer. */
export async function carryOver(input: {
  readonly computer: CarryComputer;
  readonly bots: CarryBots;
  readonly botId: string;
}): Promise<CarryResult> {
  const { computer, bots, botId } = input;
  const look = await computer.look(true);
  if (look === null || !look.present) return NOTHING;
  let again = !look.known;

  let hidden = 0;
  let remembered = false;
  if (look.memory && look.has_memory && look.memory_in !== botId) {
    hidden = look.memory.hidden;
    const { notes, instructions, facts } = look.memory;
    const answer = await bots
      .carry(botId, { memory: { computer_id: look.computer_id, notes, instructions, facts } })
      .catch(() => undefined);
    // An older service: 1.x stays as it is till there is a newer one.
    if (answer === null) return { ...NOTHING, again: true };
    remembered = answer?.memory?.saved === true;
    hidden += answer?.memory?.hidden ?? 0;
    if (answer === undefined) again = true;
    if (remembered) {
      await computer
        .step({ action: "remembered", bot_id: botId, sum: look.memory_sum })
        .catch(() => undefined);
    }
  }

  const moved: { title: string; late: boolean }[] = [];
  const stayed: { title: string; why: "secret" | "time" | "text" }[] = [];
  const go = async (one: { readonly key: string; readonly title: string }) => {
    const went = await switchOver(one.key, botId, computer, bots).catch((): Went => "again");
    if (went === "again") again = true;
    if (went === "moved" || went === "late") moved.push({ title: one.title, late: went === "late" });
  };
  // Those cut off half way first: nobody runs them now.
  for (const entry of look.entries.filter(onTheWay)) await go(entry);
  for (const one of look.schedules) {
    if (one.stays) {
      stayed.push({ title: one.title, why: one.stays });
      continue;
    }
    const { key, title, prompt, cron, timezone, next_run_at } = one;
    const answer = await bots
      .carry(botId, { prepare: [{ key, title, prompt, cron, timezone, next_run_at }] })
      .catch(() => undefined);
    if (answer === null) return { moved, stayed, hidden, memory: remembered, again: true };
    const ready = answer?.schedules?.[0];
    if (ready?.state === "ready" || ready?.state === "on") await go(one);
    else if (ready?.reason === "time" || ready?.reason === "text") {
      stayed.push({ title, why: ready.reason });
    } else if (ready?.reason !== "there") again = true;
  }
  return { moved, stayed, hidden, memory: remembered, again };
}

/** One schedule goes back to 1.x; true when that is over. */
async function bringOne(key: string, computer: CarryComputer, bots: CarryBots): Promise<boolean> {
  const back = await computer.step({ action: "take_back", key });
  if (back.state !== "returning" || !back.bot_id) return true;
  const on = async (from: string) =>
    (await computer.step({ action: "on", key, from })).state !== "wait";
  const now = () => new Date().toISOString();
  if (!(await bots.has(back.bot_id))) return on(back.from ?? now());
  const given = await bots.carry(back.bot_id, { give_back: { key } });
  if (given?.state === "off" && given.from) return on(given.from);
  if (given?.state === "gone" && back.from) return on(back.from);
  if (given?.state === "gone" || given?.state === "paused") {
    // The person has deleted it or put it on hold at the bot: it doesn't begin to work by itself.
    await computer.step({ action: "leave", key });
    return true;
  }
  return false;
}

/** All that moved from one computer, or only what was on its way back. */
export async function bringBack(input: {
  readonly computer: CarryComputer;
  readonly bots: CarryBots;
  readonly only?: ((entry: CarryEntry) => boolean) | undefined;
}): Promise<{ readonly again: boolean }> {
  let again = false;
  for (const entry of await input.computer.entries()) {
    if (input.only && !input.only(entry)) continue;
    const over = await bringOne(entry.key, input.computer, input.bots).catch(() => false);
    if (!over) again = true;
  }
  return { again };
}

/** A step cut off in whatever window, on whatever device, is ended from this one. */
export async function finishHalfWay(input: {
  readonly computer: CarryComputer;
  readonly bots: CarryBots;
}): Promise<{ readonly again: boolean }> {
  const { computer, bots } = input;
  let again = false;
  for (const entry of await computer.entries()) {
    if (!halfWay(entry)) continue;
    const over = await (
      goingBack(entry)
        ? bringOne(entry.key, computer, bots)
        : switchOver(entry.key, entry.bot_id, computer, bots).then((went) => went !== "again")
    ).catch(() => false);
    if (!over) again = true;
  }
  return { again };
}

// ── What the person reads ──────────────────────────────────────────────────

/** What the press will do, for the line on the screen; null: there is nothing to say. */
export interface CarryPlan {
  readonly moves: number;
  readonly stays: number;
  readonly memory: boolean;
}

export function carryPlan(
  looks: readonly (CarryLook | null)[],
  /** The bot it goes to; null: it is made by the press. */
  botId: string | null,
): CarryPlan | null {
  const here = looks.filter((look): look is CarryLook => look?.present === true);
  const all = here.flatMap((look) => look.schedules);
  const plan = {
    moves: all.filter((one) => !one.stays).length,
    stays:
      all.filter((one) => one.stays).length + here.reduce((sum, look) => sum + look.stays.count, 0),
    memory: here.some((look) => look.has_memory && (botId === null || look.memory_in !== botId)),
  };
  return plan.memory || plan.moves > 0 ? plan : null;
}

const schedules = (count: number) => (count === 1 ? "1 schedule" : `${count} schedules`);

/** One line before the press. */
export function carryLine(plan: CarryPlan): string {
  const moves = [
    ...(plan.memory ? ["memory"] : []),
    ...(plan.moves > 0 ? [schedules(plan.moves)] : []),
  ].join(" and ");
  const line = `Your assistant’s ${moves} ${plan.memory && plan.moves === 0 ? "moves" : "move"} too.`;
  if (plan.stays === 0) return line;
  return `${line} ${plan.stays} more automation${plan.stays === 1 ? " keeps" : "s keep"} working as before.`;
}

const WHY = {
  secret: "has a password or key in it",
  time: "runs at times the bot can’t repeat exactly",
  text: "has a text the bot can’t take whole",
} as const;

/** What came of it, once it is over; null: nothing the person has to know. */
export function carryTold(
  result: Pick<CarryResult, "moved" | "stayed" | "hidden">,
  bot = "your main bot",
): { readonly title: string; readonly description: string } | null {
  const { moved, stayed, hidden } = result;
  if (moved.length === 0 && stayed.length === 0 && hidden === 0) return null;
  const late = moved.filter((one) => one.late);
  const lines = [
    ...stayed.map((one) => `“${one.title}” still runs in Uno 1.x: it ${WHY[one.why]}.`),
    ...late.map((one) => `“${one.title}” runs a little later this time.`),
    ...(hidden > 0
      ? [`${hidden} password${hidden === 1 ? "" : "s"} or key${hidden === 1 ? "" : "s"} left out of the memory.`]
      : []),
  ];
  return {
    title:
      moved.length > 0
        ? `${schedules(moved.length)} moved to ${bot}`
        : stayed.length > 0
          ? `${schedules(stayed.length)} stay${stayed.length === 1 ? "s" : ""} in Uno 1.x`
          : `Your assistant’s memory moved to ${bot}`,
    description: lines.join(" "),
  };
}
