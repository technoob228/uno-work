/**
 * The assistant's schedules of this computer go over to the person's main bot
 * and back, one at a time, so that no moment is run twice and none is lost.
 *
 * Who does what: the bot writes a schedule down first and does nothing; here
 * the old one is turned off (never deleted) and the first moment it has not
 * covered is told; the bot begins with that moment; here it is noted as moved.
 * Back: the bot stops and says which moment is ours again; here the old one is
 * turned on, and a moment that has passed meanwhile is run once.
 *
 * Every step is written down before it is made. Whoever is cut off, anybody
 * asks again from any window and gets the same answer.
 *
 * Times come from the console's own `next_run_at` and runs are told by their
 * numbers, not by comparing two clocks.
 *
 * @module onboarding/scheduleCarry
 */
import * as fsp from "node:fs/promises";
import * as nodePath from "node:path";

/** Nothing is switched closer than this to its time. */
export const CARRY_CALM_MS = 10 * 60_000;
/** Two readings of one moment differ less than this. */
const SAME_MS = 30_000;
/** A run asked for shows up in the list by then. */
const SEEN_MS = 60_000;

export type OldKind = "automation" | "routine";

/** An old schedule as its keeper (the console) has it now. */
export interface OldSchedule {
  readonly kind: OldKind;
  readonly id: number;
  readonly title: string;
  /** Whole: a job without its end is another job. */
  readonly prompt: string;
  readonly cron: string;
  readonly timezone: string;
  readonly label?: string | undefined;
  readonly enabled: boolean;
  readonly nextRunAt: string | null;
}

export interface OldRun {
  readonly id: number;
  /** By the clock, not by hand. */
  readonly timed: boolean;
  /** Not started yet: turning the schedule off would drop it. */
  readonly waiting: boolean;
  /** It was dropped because the schedule was turned off. */
  readonly dropped: boolean;
  readonly createdAt: string;
}

/** The keeper of the old schedules. Every call fails when it doesn't answer. */
export interface OldSchedules {
  readonly list: () => Promise<ReadonlyArray<OldSchedule>>;
  readonly setEnabled: (one: OldSchedule, enabled: boolean) => Promise<OldSchedule>;
  readonly runs: (one: OldSchedule) => Promise<ReadonlyArray<OldRun>>;
  readonly runNow: (one: OldSchedule) => Promise<void>;
}

export interface CarryEntry {
  readonly key: string;
  readonly title: string;
  readonly bot_id: string;
  /**
   * `turning_off`: about to be, or just turned off. `off`: off, the bot is to begin with `from`.
   * `moved`: the bot has it. `returning`: the bot is to stop. `turning_on`: ours again from `from`.
   */
  readonly state: "turning_off" | "off" | "moved" | "returning" | "turning_on";
  readonly from?: string | undefined;
  /** Whether the bot was ever known to have it. */
  readonly settled?: boolean | undefined;
  /** The newest run before the step: what is newer came after it. */
  readonly seen: number;
  /** The one run for a passed moment has been asked for. */
  readonly asked?: boolean | undefined;
  readonly at: string;
}
type Journal = Readonly<Record<string, CarryEntry>>;

export type OffAnswer =
  | { readonly state: "off"; readonly from: string }
  | { readonly state: "soon"; readonly next_run_at: string }
  /** A run of it is waiting to start. */
  | { readonly state: "busy" }
  /** Another bot has it, or it is on its way back. */
  | { readonly state: "elsewhere"; readonly bot_id: string }
  | { readonly state: "returning" }
  /** The person has turned it off or deleted it: there is nothing to move. */
  | { readonly state: "paused" | "gone" };

export type BackAnswer =
  | {
      readonly state: "returning";
      readonly bot_id: string;
      /** Never settled: the moment the bot was to begin with, should it know nothing of it. */
      readonly from?: string | undefined;
    }
  | { readonly state: "gone" };

export type OnAnswer =
  | { readonly state: "on"; readonly late: boolean }
  /** Its one run has been asked for and can't be seen yet: ask again in a minute. */
  | { readonly state: "wait" }
  | { readonly state: "gone" };

export const oldScheduleKey = (computerId: string, one: { kind: OldKind; id: number }): string =>
  `computer:${computerId.slice(0, 120)}/${one.kind}:${one.id}`;

export interface ScheduleCarryDeps {
  /** The journal. */
  readonly file: string;
  readonly computerId: string;
  readonly old: OldSchedules;
  readonly now?: () => number;
}

/** One step at a time: whoever holds it puts the steps of all windows in a row. */
export class ScheduleCarry {
  private readonly deps: ScheduleCarryDeps;

  constructor(deps: ScheduleCarryDeps) {
    this.deps = deps;
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** A journal that can't be read stops everything: without it a schedule could be run twice. */
  private async read(): Promise<Journal> {
    let text: string;
    try {
      text = await fsp.readFile(this.deps.file, "utf8");
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") return {};
      throw cause;
    }
    const raw: unknown = JSON.parse(text);
    if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
      throw new Error("The journal of moved schedules can't be read.");
    }
    return raw as Journal;
  }

  private async write(key: string, entry: CarryEntry | null): Promise<void> {
    const { [key]: _was, ...rest } = await this.read();
    const next = entry === null ? rest : { ...rest, [key]: entry };
    const temporary = `${this.deps.file}.${process.pid}.tmp`;
    await fsp.mkdir(nodePath.dirname(this.deps.file), { recursive: true });
    const file = await fsp.open(temporary, "w", 0o600);
    try {
      await file.writeFile(`${JSON.stringify(next, null, 2)}\n`, "utf8");
      // It has to outlive the computer going down between two steps.
      await file.sync();
    } finally {
      await file.close();
    }
    await fsp.rename(temporary, this.deps.file);
  }

  private stamp(entry: Omit<CarryEntry, "at">): CarryEntry {
    return { ...entry, at: new Date(this.now()).toISOString() };
  }

  private async find(key: string): Promise<OldSchedule | undefined> {
    return (await this.deps.old.list()).find(
      (one) => oldScheduleKey(this.deps.computerId, one) === key,
    );
  }

  /** What has been moved or is on its way. */
  async entries(): Promise<ReadonlyArray<CarryEntry>> {
    return Object.values(await this.read());
  }

  /** `goneBot`: the bot that had it before exists no more. */
  async turnOff(key: string, botId: string, goneBot?: string): Promise<OffAnswer> {
    const was = (await this.read())[key];
    if (was?.state === "returning" || was?.state === "turning_on") return { state: "returning" };
    if (was && was.bot_id !== botId && was.bot_id !== goneBot) {
      return { state: "elsewhere", bot_id: was.bot_id };
    }
    const old = await this.find(key);
    if (!old) {
      if (was) await this.write(key, null);
      return { state: "gone" };
    }
    if (!old.enabled) {
      if (!was) return { state: "paused" };
      if (was.state !== "turning_off" && was.from) {
        if (was.bot_id === botId) return { state: "off", from: was.from };
        // What the other bot did till it was gone is done: this one begins with what comes next.
        const from = was.settled ? new Date(this.now()).toISOString() : was.from;
        await this.write(key, this.stamp({ ...was, bot_id: botId, from, state: "off" }));
        return { state: "off", from };
      }
      return this.settleOff(key, old, { ...was, bot_id: botId });
    }
    const next = Date.parse(old.nextRunAt ?? "");
    if (!Number.isFinite(next)) return { state: "paused" };
    if (next - this.now() < CARRY_CALM_MS) return { state: "soon", next_run_at: old.nextRunAt! };
    const runs = await this.deps.old.runs(old);
    if (runs.some((run) => run.waiting)) return { state: "busy" };
    const entry = this.stamp({
      key,
      title: old.title,
      bot_id: botId,
      state: "turning_off",
      from: new Date(next).toISOString(),
      ...(was?.settled ? { settled: true } : {}),
      seen: Math.max(0, ...runs.map((run) => run.id)),
    });
    await this.write(key, entry);
    const off = await this.deps.old.setEnabled(old, false);
    return this.settleOff(key, off, entry);
  }

  /**
   * It is off. The first moment it hasn't covered is the one that was next, unless that one came
   * while it was being turned off: then it has run, or was dropped and is still to be run.
   */
  private async settleOff(key: string, old: OldSchedule, entry: CarryEntry): Promise<OffAnswer> {
    let from = entry.from!;
    const newer = (await this.deps.old.runs(old))
      .filter((run) => run.timed && run.id > entry.seen)
      .toSorted((a, b) => a.id - b.id);
    for (const [index, run] of newer.entries()) {
      const at = Date.parse(run.createdAt);
      if (run.dropped) {
        if (index > 0) from = new Date(at - 5 * 60_000).toISOString();
        break;
      }
      from = new Date(at + 1_000).toISOString();
    }
    await this.write(key, this.stamp({ ...entry, state: "off", from }));
    return { state: "off", from };
  }

  /** The bot has begun. */
  async settle(key: string): Promise<void> {
    const was = (await this.read())[key];
    if (was?.state === "off") {
      await this.write(key, this.stamp({ ...was, state: "moved", settled: true }));
    }
  }

  /** The person wants it back: from here on nobody moves it to a bot. */
  async takeBack(key: string): Promise<BackAnswer> {
    const was = (await this.read())[key];
    if (!was) return { state: "gone" };
    let entry = was;
    if (was.state === "turning_off") {
      // Off or not, nobody has told the bot to begin.
      const old = await this.find(key);
      if (!old || old.enabled) {
        await this.write(key, null);
        return { state: "gone" };
      }
      await this.settleOff(key, old, was);
      entry = (await this.read())[key]!;
    }
    if (entry.state === "off" || entry.state === "moved") {
      await this.write(key, this.stamp({ ...entry, state: "returning" }));
    }
    return {
      state: "returning",
      bot_id: entry.bot_id,
      ...(entry.settled ? {} : { from: entry.from }),
    };
  }

  /** The bot has stopped, and `from` is the first moment that is the old one's. */
  async turnOn(key: string, from: string): Promise<OnAnswer> {
    let entry = (await this.read())[key];
    if (!entry || (entry.state !== "returning" && entry.state !== "turning_on")) {
      return { state: "gone" };
    }
    const old = await this.find(key);
    if (!old) {
      await this.write(key, null);
      return { state: "gone" };
    }
    const newest = async () => Math.max(0, ...(await this.deps.old.runs(old)).map((run) => run.id));
    if (entry.state === "returning") {
      entry = this.stamp({ ...entry, state: "turning_on", from, seen: await newest() });
      await this.write(key, entry);
    }
    const on = old.enabled ? old : await this.deps.old.setEnabled(old, true);
    const due = Date.parse(entry.from!);
    const next = Date.parse(on.nextRunAt ?? "");
    // Its moment went by while nobody had it: once, now. Later is better than twice.
    const passed = due <= this.now() + SAME_MS && !(Number.isFinite(next) && next <= due + SAME_MS);
    // Any run since then is it: cut off here before, the old one may have come by itself.
    if (passed && (await newest()) <= entry.seen) {
      if (entry.asked && this.now() - Date.parse(entry.at) < SEEN_MS) return { state: "wait" };
      await this.write(key, this.stamp({ ...entry, asked: true }));
      await this.deps.old.runNow(on);
    }
    await this.write(key, null);
    return { state: "on", late: passed };
  }

  /** It stays off: the person has deleted it or put it on hold at the bot. */
  async leaveOff(key: string): Promise<void> {
    if ((await this.read())[key]?.state === "returning") await this.write(key, null);
  }
}
