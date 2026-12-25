/**
 * Pure rules of "On all my computers": when a project syncs (the scheduler)
 * and how its keys land in the project's `.env` (the merge). No I/O.
 *
 * @module projectSync/projectSyncRules
 */
import { upsertEnvContent, secretNameProblem } from "../secretsEnv.ts";

/** Why a project syncs now. */
export type SyncTrigger =
  /** an agent's turn in the project ended (its edits go to the other computers) */
  | "turn-end"
  /** a turn starts here: bring the other computers' changes first */
  | "turn-start"
  /** a file in the folder was saved; synced once the folder is quiet */
  | "file-save"
  /** Uno Work started */
  | "app-start"
  /** the person opened the project here */
  | "opened"
  /** a periodic look at the cloud */
  | "poll"
  /** the person asked (Sync now, the toggle, Get it here) */
  | "manual"
  /** the cloud said a new version is there (made somewhere else) */
  | "cloud";

/** How long after a trigger the sync runs. `file-save` waits for quiet: each save restarts it. */
export const TRIGGER_DELAY_MS: Readonly<Record<SyncTrigger, number>> = {
  "turn-end": 2_000,
  "turn-start": 0,
  "file-save": 15_000,
  "app-start": 20_000,
  opened: 0,
  poll: 0,
  manual: 0,
  cloud: 0,
};

/**
 * Saves once the project lives in the cloud: the folder is quiet for
 * `quietMs` (not the 15 s above), at most one save-version per `minGapMs`,
 * and a folder that never goes quiet (an editor saving every second) is still
 * saved after `maxDeferMs`.
 */
export interface SaveTiming {
  readonly quietMs: number;
  readonly minGapMs: number;
  readonly maxDeferMs: number;
}

export const CLOUD_SAVE_TIMING: SaveTiming = {
  quietMs: 5_000,
  minGapMs: 10_000,
  maxDeferMs: 60_000,
};

/** Every enabled project looks at the cloud this often. */
export const POLL_EVERY_MS = 3 * 60_000;
/** Folder events right after our own sync are its own writes: ignored this long. */
export const OWN_WRITES_QUIET_MS = 3_000;
/**
 * While a chat works in the folder nothing is saved: its files are half done,
 * and another chat's turn ending or a poll must not carry them to the other
 * computers. A stuck turn must not stop saving for good: after this long it saves.
 */
export const MAX_WAIT_FOR_TURNS_MS = 30 * 60_000;

export interface SchedulerTimers {
  readonly setTimeout: (run: () => void, ms: number) => unknown;
  readonly clearTimeout: (handle: unknown) => void;
  readonly now: () => number;
}

export interface SyncScheduler {
  /** Ask for a sync of `key` because of `trigger`. */
  readonly schedule: (key: string, trigger: SyncTrigger) => void;
  /** Run now (or right after the running one) and wait for that run. */
  readonly runNow: (key: string) => Promise<void>;
  readonly cancel: (key: string) => void;
  readonly isRunning: (key: string) => boolean;
  /** When the last run of `key` finished (ms), or null. */
  readonly lastFinishedAt: (key: string) => number | null;
  readonly stop: () => void;
}

interface Slot {
  timer: unknown;
  dueAt: number;
  running: Promise<void> | null;
  again: boolean;
  /** The person asked for this run: it doesn't wait for anything. */
  manual: boolean;
  waiters: Array<() => void>;
  finishedAt: number | null;
  /** The first save not in a run yet (SaveTiming.maxDeferMs counts from it). */
  firstSaveAt: number | null;
}

/**
 * One sync per project at a time; triggers while it runs ask for one more
 * run after it (never two in parallel, never a queue of many). Delays merge
 * to the earliest, except `file-save`, which waits for the folder to be quiet.
 */
export function createSyncScheduler(input: {
  readonly run: (key: string, manual: boolean) => Promise<void>;
  readonly timers: SchedulerTimers;
  /** Saves' timing now; null — the 15 s quiet of `TRIGGER_DELAY_MS`. */
  readonly saveTiming?: () => SaveTiming | null;
}): SyncScheduler {
  const slots = new Map<string, Slot>();
  let stopped = false;
  const slotOf = (key: string): Slot => {
    let slot = slots.get(key);
    if (!slot) {
      slot = {
        timer: null,
        dueAt: 0,
        running: null,
        again: false,
        manual: false,
        waiters: [],
        finishedAt: null,
        firstSaveAt: null,
      };
      slots.set(key, slot);
    }
    return slot;
  };

  const start = (key: string) => {
    const slot = slotOf(key);
    if (slot.timer !== null) input.timers.clearTimeout(slot.timer);
    slot.timer = null;
    if (stopped) return;
    if (slot.running) {
      slot.again = true;
      return;
    }
    const waiters = slot.waiters.splice(0);
    const manual = slot.manual;
    slot.manual = false;
    slot.firstSaveAt = null;
    slot.running = input
      .run(key, manual)
      .catch(() => undefined)
      .then(() => {
        slot.running = null;
        slot.finishedAt = input.timers.now();
        for (const done of waiters) done();
        if (slot.again && !stopped) {
          slot.again = false;
          start(key);
        } else if (slot.waiters.length > 0 && slot.timer === null) {
          start(key);
        }
      });
  };

  const arm = (key: string, delay: number, restart: boolean) => {
    const slot = slotOf(key);
    const dueAt = input.timers.now() + delay;
    if (slot.timer !== null) {
      if (!restart && slot.dueAt <= dueAt) return;
      input.timers.clearTimeout(slot.timer);
    }
    slot.dueAt = dueAt;
    slot.timer = input.timers.setTimeout(() => {
      slot.timer = null;
      start(key);
    }, delay);
  };

  /** When a save's run is due under `timing`. */
  const saveDelay = (key: string, timing: SaveTiming) => {
    const slot = slotOf(key);
    const now = input.timers.now();
    slot.firstSaveAt ??= now;
    let due = now + timing.quietMs;
    if (slot.finishedAt !== null) due = Math.max(due, slot.finishedAt + timing.minGapMs);
    due = Math.min(due, slot.firstSaveAt + timing.maxDeferMs);
    return Math.max(0, due - now);
  };

  return {
    schedule: (key, trigger) => {
      if (stopped) return;
      const timing = trigger === "file-save" ? (input.saveTiming?.() ?? null) : null;
      if (timing) {
        arm(key, saveDelay(key, timing), true);
        return;
      }
      const delay = TRIGGER_DELAY_MS[trigger];
      if (delay === 0) {
        start(key);
        return;
      }
      arm(key, delay, trigger === "file-save");
    },
    runNow: (key) =>
      new Promise<void>((resolve) => {
        if (stopped) {
          resolve();
          return;
        }
        const slot = slotOf(key);
        slot.waiters.push(resolve);
        slot.manual = true;
        if (slot.running) slot.again = true;
        else start(key);
      }),
    cancel: (key) => {
      const slot = slots.get(key);
      if (slot?.timer != null) input.timers.clearTimeout(slot.timer);
      if (slot) {
        slot.timer = null;
        slot.again = false;
      }
    },
    isRunning: (key) => slots.get(key)?.running != null,
    lastFinishedAt: (key) => slots.get(key)?.finishedAt ?? null,
    stop: () => {
      stopped = true;
      for (const slot of slots.values()) {
        if (slot.timer !== null) input.timers.clearTimeout(slot.timer);
        slot.timer = null;
        for (const done of slot.waiters.splice(0)) done();
      }
    },
  };
}

// ── Keys in `.env` ──────────────────────────────────────────────────────

export interface EnvEntry {
  readonly name: string;
  /** Unquoted the way `formatEnvValue` writes it. */
  readonly value: string;
  /** Its lines: the first one, and the one after the last. */
  readonly from: number;
  readonly to: number;
}

const ASSIGNMENT = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=(.*)$/;

const closes = (text: string, quote: string) =>
  quote === '"' ? /(?:^|[^\\])(?:\\\\)*"/.test(text) : text.includes(quote);

/**
 * The active assignments of a dotenv file, in order. A quoted value may take
 * several lines (a certificate): what's inside it is never read as a name.
 */
export function envEntries(content: string): ReadonlyArray<EnvEntry> {
  const lines = content.split("\n");
  const entries: EnvEntry[] = [];
  for (let at = 0; at < lines.length; at += 1) {
    const match = ASSIGNMENT.exec(lines[at]!);
    if (!match?.[1]) continue;
    let raw = (match[2] ?? "").trim();
    let to = at + 1;
    const quote = raw[0];
    if ((quote === '"' || quote === "'" || quote === "`") && !closes(raw.slice(1), quote)) {
      const end = lines.findIndex((line, index) => index > at && closes(line, quote));
      if (end > 0) {
        raw = [raw, ...lines.slice(at + 1, end + 1)].join("\n").trim();
        to = end + 1;
      }
    }
    entries.push({ name: match[1], value: unquoted(raw), from: at, to });
    at = to - 1;
  }
  return entries;
}

function unquoted(raw: string): string {
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    return raw
      .slice(1, -1)
      .replace(/\\n/g, "\n")
      .replace(/\\r/g, "\r")
      .replace(/\\"/g, '"')
      .replace(/\\\\/g, "\\");
  }
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) return raw.slice(1, -1);
  return raw.replace(/\s+#.*$/, "");
}

/** The names a dotenv file sets. */
export const envNames = (content: string): ReadonlyArray<string> => [
  ...new Set(envEntries(content).map((entry) => entry.name)),
];

/** The value of one assignment; the last one wins. */
export const envValue = (content: string, name: string): string | null =>
  envEntries(content).findLast((entry) => entry.name === name)?.value ?? null;

/** A dotenv file without these names, all lines of their values included. */
export function withoutEnvNames(content: string, names: ReadonlySet<string>): string {
  const gone = envEntries(content).filter((entry) => names.has(entry.name));
  return content
    .split("\n")
    .filter((_line, at) => !gone.some((entry) => at >= entry.from && at < entry.to))
    .join("\n");
}

/**
 * The project's `.env` with the vault's keys in it: a key the vault has is
 * set to the vault's value (the vault is what travels between computers);
 * keys only this computer has stay as they are, comments and order too.
 * Names that change how programs start are never written.
 */
export function mergeEnvContent(
  local: string,
  vault: Readonly<Record<string, string>>,
): {
  readonly content: string;
  readonly added: ReadonlyArray<string>;
  readonly updated: ReadonlyArray<string>;
} {
  let content = local;
  const added: string[] = [];
  const updated: string[] = [];
  const present = new Set(envNames(local));
  for (const [name, value] of Object.entries(vault).toSorted(([a], [b]) => a.localeCompare(b))) {
    if (secretNameProblem(name) !== null) continue;
    if (present.has(name)) {
      if (envValue(content, name) === value) continue;
      updated.push(name);
    } else {
      added.push(name);
    }
    content = upsertEnvContent(content, name, value);
  }
  return { content, added, updated };
}
