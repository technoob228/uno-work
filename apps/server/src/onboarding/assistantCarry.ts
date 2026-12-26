/**
 * What the person's assistant of Uno 1.x hands to their main bot when they
 * press "Hand over": what it remembers, how it was told to work, and what it
 * did by the clock. Only its own schedules move; events, chats and other
 * assistants keep working here as before, and are counted so that the screen
 * can say so.
 *
 * Secrets are taken out here, before anything leaves the computer; only their
 * number is told. A schedule with a secret in its words is not moved at all.
 *
 * `POST /api/manager/onboarding/carry` (owner session), by `action`:
 * - `look` → {@link CarryLook}; with `memory: true` the memory itself.
 * - `entries` → only what has been moved or is on its way: read when the app opens.
 * - `remembered {bot_id, sum}`: that bot has the memory with this sum.
 * - `off {key, bot_id, gone_bot?}`, `settle {key}`, `take_back {key}`,
 *   `on {key, from}`, `leave {key}` → the steps of `scheduleCarry.ts`.
 *
 * Nothing of it is logged.
 *
 * @module onboarding/assistantCarry
 */
import * as crypto from "node:crypto";
import * as os from "node:os";
import * as path from "node:path";

import {
  ASSISTANT_PROJECT_ID,
  type Automation,
  automationExecutorOf,
  type AutomationListResult,
  type AutomationRun,
} from "@t3tools/contracts";

import { resolveAssistantsDir } from "../assistants/assistantsDir.ts";
import { readBotMemory } from "../assistants/botMemoryStore.ts";
import { readStoreJson, updateStoreJson } from "../assistants/localAssistantStore.ts";
import { parseAssistantTurnCommand } from "../assistants/schedules.ts";
import { SHIPPED_ASSISTANT_INSTRUCTIONS } from "../manager/assistantInstructionsHistory.ts";
import type { WorkConsoleResponse } from "../manager/workConsole.ts";
import { readRegularFileLimited } from "./handoverInventoryFs.ts";
import {
  type CarryEntry,
  type OldRun,
  type OldSchedule,
  oldScheduleKey,
  type OldSchedules,
  type ScheduleCarry,
} from "./scheduleCarry.ts";
import { createSecretRedactor, redactOnboardingText } from "./secretRedactor.ts";

export const ONBOARDING_CARRY_PATH = "/api/manager/onboarding/carry";
/** All of the memory together: what one request to the bot holds. */
export const CARRY_MEMORY_MAX_CHARS = 240_000;
const FILE_MAX_BYTES = 1_000_000;

// ── Memory ─────────────────────────────────────────────────────────────

export interface CarriedMemory {
  readonly notes: string;
  readonly instructions: string;
  readonly facts: ReadonlyArray<string>;
  /** Secrets taken out. */
  readonly hidden: number;
  /** The oldest notes didn't fit. */
  readonly cut: boolean;
}

/** A file that is only its heading says nothing. */
const said = (text: string | null): string =>
  (text ?? "").split(/\r?\n/).some((line) => line.trim() !== "" && !/^#{1,6}\s/.test(line))
    ? text!.trim()
    : "";

/** What the person wrote into the instructions Uno put there: the rest is about this version's own tools. */
export function ownInstructions(current: string | null, base: string | null): string {
  const text = said(current);
  if (text === "") return "";
  const uno = new Set(
    [base ?? "", ...SHIPPED_ASSISTANT_INSTRUCTIONS].flatMap((one) =>
      one.split(/\r?\n/).map((line) => line.trim()),
    ),
  );
  return text
    .split(/\r?\n/)
    .filter(
      (line) => line.trim() !== "" && !uno.has(line.trim()) && !/^<!--.*-->$/.test(line.trim()),
    )
    .join("\n");
}

export async function readCarriedMemory(input: {
  readonly workspaceRoot: string;
  readonly stateDir: string;
  /** Uno's own instructions of this version. */
  readonly template?: string | undefined;
}): Promise<CarriedMemory> {
  const read = (...name: ReadonlyArray<string>) =>
    readRegularFileLimited(path.join(input.workspaceRoot, ...name), FILE_MAX_BYTES, true);
  const [notes, user, soul, agents, base, old, stored] = await Promise.all([
    read("NOTES.md"),
    read("USER.md"),
    read("SOUL.md"),
    read("AGENTS.md"),
    read(".uno", "AGENTS.base.md"),
    read("MEMORY.md"),
    readBotMemory(input.stateDir, ASSISTANT_PROJECT_ID),
  ]);
  const redactor = createSecretRedactor();
  const instructions = redactor.redact(
    [said(user), said(soul), ownInstructions(agents, `${base ?? ""}\n${input.template ?? ""}`)]
      .filter((one) => one !== "")
      .join("\n\n"),
  );
  const facts = [...stored.facts.map((fact) => fact.text.trim()), said(old)]
    .filter((one) => one !== "")
    .map((one) => redactor.redact(one));
  const whole = redactor.redact(said(notes));
  const room = Math.max(
    0,
    CARRY_MEMORY_MAX_CHARS - instructions.length - facts.reduce((all, one) => all + one.length, 0),
  );
  // The newest notes are at the end; what is left of a line cut in two goes too.
  const tail =
    whole.length > room ? whole.slice(whole.length - room).replace(/^[^\n]*\n/, "") : whole;
  return {
    notes: tail,
    instructions,
    facts,
    hidden: redactor.count,
    cut: tail.length < whole.length,
  };
}

// ── The old schedules ──────────────────────────────────────────────────

const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>)[key] : undefined;
const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

/** What stays here and works as before. */
export interface Staying {
  readonly count: number;
  readonly titles: ReadonlyArray<string>;
}

const isOwnTimed = (one: Automation): boolean =>
  one.assistant === ASSISTANT_PROJECT_ID &&
  one.trigger.kind === "schedule" &&
  automationExecutorOf(one).kind === "assistant";

export const TURNED_OFF = "automation turned off";

const runOf = (run: AutomationRun): OldRun => ({
  id: run.id,
  timed: run.kind === "schedule",
  waiting: run.state === "queued" || run.state === "waiting_wake",
  dropped: run.state === "skipped" && run.reason === TURNED_OFF,
  createdAt: run.createdAt,
});

const automationOf = (one: Automation): OldSchedule | null =>
  one.trigger.kind === "schedule"
    ? {
        kind: "automation",
        id: one.id,
        title: one.name,
        prompt: one.instruction,
        cron: one.trigger.cron,
        timezone: one.trigger.timezone,
        label: one.trigger.label,
        enabled: one.enabled,
        nextRunAt: one.nextRunAt,
      }
    : null;

/** The time tasks from before automations: the console runs `uno-work assistant-turn …` here. */
function routineOf(
  raw: unknown,
  scope: { readonly boxId: number; readonly workspaceRoot: string },
): { readonly one: OldSchedule; readonly own: boolean } | null {
  const id = field(raw, "id");
  if (typeof id !== "number" || field(raw, "box_id") !== scope.boxId) return null;
  const turn = parseAssistantTurnCommand(textOf(field(raw, "command")));
  if (turn === null) return null;
  return {
    own: turn.workspaceRoot === null || turn.workspaceRoot === scope.workspaceRoot,
    one: {
      kind: "routine",
      id,
      title: textOf(field(raw, "name")) || turn.name || `Schedule ${id}`,
      prompt: turn.prompt,
      cron: textOf(field(raw, "cron_expr")),
      timezone: textOf(field(raw, "timezone")) || "UTC",
      enabled: field(raw, "state") === "active",
      nextRunAt: textOf(field(raw, "next_run_at")) || null,
    },
  };
}

export interface OldSchedulesDeps {
  readonly automations: {
    readonly list: () => Promise<AutomationListResult>;
    readonly setEnabled: (id: number, enabled: boolean) => Promise<Automation>;
    readonly runs: (id: number) => Promise<ReadonlyArray<AutomationRun>>;
    readonly runNow: (id: number) => Promise<unknown>;
  };
  /** Null: this computer isn't one the console wakes. */
  readonly console:
    | ((method: "GET" | "POST" | "PATCH", path: string) => Promise<WorkConsoleResponse>)
    | null;
  readonly boxId: number;
  readonly workspaceRoot: string;
}

const TASKS = "/api/v1/scheduled-tasks";
const ok = (response: WorkConsoleResponse) => response.status >= 200 && response.status < 300;
const NO_ANSWER = "The Uno console didn’t answer.";

export function makeOldSchedules(
  deps: OldSchedulesDeps,
): OldSchedules & { readonly all: () => Promise<{ own: OldSchedule[]; stays: string[] }> } {
  const ask = async (method: "GET" | "POST" | "PATCH", at: string): Promise<unknown> => {
    const response = await deps.console!(method, `${TASKS}${at}`);
    if (!ok(response)) throw new Error(NO_ANSWER);
    return response.body;
  };
  const routines = async () => {
    if (deps.console === null) return [];
    const response = await deps.console("GET", TASKS);
    // The console doesn't keep them for this computer: there are none.
    if ([401, 402, 403, 404, 405].includes(response.status)) return [];
    if (!ok(response)) throw new Error(NO_ANSWER);
    const tasks = field(response.body, "tasks");
    return (Array.isArray(tasks) ? tasks : []).flatMap((raw) => routineOf(raw, deps) ?? []);
  };
  const all = async () => {
    const [listed, tasks] = await Promise.all([deps.automations.list(), routines()]);
    if (!listed.available && listed.reason === "console_unreachable") throw new Error(NO_ANSWER);
    const own: OldSchedule[] = [];
    const stays: string[] = [];
    for (const one of listed.automations) {
      const mine = isOwnTimed(one) ? automationOf(one) : null;
      if (mine) own.push(mine);
      else if (one.enabled) stays.push(one.name);
    }
    for (const { one, own: mine } of tasks) {
      if (mine) own.push(one);
      else if (one.enabled) stays.push(one.title);
    }
    return { own, stays };
  };
  return {
    all,
    list: async () => (await all()).own,
    setEnabled: async (one, enabled) => {
      const now =
        one.kind === "automation"
          ? automationOf(await deps.automations.setEnabled(one.id, enabled))
          : routineOf(await ask("PATCH", `/${one.id}/${enabled ? "resume" : "pause"}`), deps)?.one;
      if (!now || now.enabled !== enabled) throw new Error("The schedule wasn’t switched.");
      return now;
    },
    runs: async (one) => {
      if (one.kind === "automation") return (await deps.automations.runs(one.id)).map(runOf);
      const runs = field(await ask("GET", `/${one.id}/runs`), "runs");
      // The console starts these at once: they never wait, and are never dropped.
      return (Array.isArray(runs) ? runs : []).flatMap((raw) => {
        const id = field(raw, "id");
        const createdAt = textOf(field(raw, "started_at"));
        return typeof id === "number"
          ? [{ id, timed: true, waiting: false, dropped: false, createdAt }]
          : [];
      });
    },
    runNow: async (one) => {
      if (one.kind === "automation") await deps.automations.runNow(one.id);
      else await ask("POST", `/${one.id}/run-now`);
    },
  };
}

// ── What the screen and the bot are told ───────────────────────────────

export interface CarrySchedule {
  readonly key: string;
  readonly title: string;
  readonly prompt: string;
  readonly cron: string;
  readonly timezone: string;
  readonly next_run_at: string;
  /** It can't move as it is, and stays on: a secret in its words, a time or a length the bot can't take. */
  readonly stays?: "secret" | "time" | "text";
}

export interface CarryLook {
  /** The assistant lives on this computer. */
  readonly present: boolean;
  readonly computer_id: string;
  /** False: the console didn't answer, so nobody knows what it does by the clock. */
  readonly known: boolean;
  readonly schedules: ReadonlyArray<CarrySchedule>;
  readonly stays: Staying;
  /** Moved, or cut off on the way. */
  readonly entries: ReadonlyArray<CarryEntry>;
  readonly has_memory: boolean;
  /** Of the memory as it is now. */
  readonly memory_sum: string;
  /** The bot that has exactly this memory. */
  readonly memory_in: string | null;
  readonly memory?: CarriedMemory;
}

/** Which bot was given which memory: asked again, it isn't sent twice. */
interface Remembered {
  readonly bot_id: string;
  readonly sum: string;
}
const NOBODY: Remembered = { bot_id: "", sum: "" };
export const rememberedFile = (stateDir: string): string =>
  path.join(stateDir, "onboarding", "carried-memory.json");

/**
 * Times the bot can't repeat to the minute (its `byTheirClock`): said before the press, so that the
 * number on the screen is the number that moves. The bot has the last word.
 */
export function repeatable(cron: string, timezone: string): boolean {
  const [minute, hour, date, month, weekday, more] = cron.trim().split(/\s+/);
  if (!minute || !hour || !date || month !== "*" || !weekday || more !== undefined) return false;
  if (/[^\d*,/-]/.test(minute + hour + date + weekday)) return false;
  if (date !== "*") {
    const dates = date.split(",").flatMap((part) => {
      const [first, last] = part.split("-").map(Number);
      return Array.from({ length: (last ?? first!) - first! + 1 }, (_, index) => first! + index);
    });
    if (weekday !== "*" || /[*/]/.test(date) || dates.length > 5) return false;
  }
  try {
    return Boolean(new Intl.DateTimeFormat("en", { timeZone: timezone }));
  } catch {
    return false;
  }
}
const MAX_TITLE = 160;
const MAX_PROMPT = 20_000;

export async function lookAtCarry(input: {
  readonly present: boolean;
  readonly computerId: string;
  readonly carry: ScheduleCarry;
  readonly old: Pick<ReturnType<typeof makeOldSchedules>, "all">;
  readonly memory: () => Promise<CarriedMemory>;
  readonly rememberedFile: string;
  readonly withMemory: boolean;
}): Promise<CarryLook> {
  const entries = await input.carry.entries();
  if (!input.present) {
    return {
      present: false,
      computer_id: input.computerId,
      known: true,
      schedules: [],
      stays: { count: 0, titles: [] },
      entries,
      has_memory: false,
      memory_sum: "",
      memory_in: null,
    };
  }
  const [memory, listed, given] = await Promise.all([
    input.memory(),
    input.old.all().catch(() => null),
    readStoreJson(input.rememberedFile, NOBODY),
  ]);
  const sum = crypto
    .createHash("sha256")
    .update(JSON.stringify([memory.notes, memory.instructions, memory.facts]))
    .digest("hex")
    .slice(0, 16);
  const back = new Set(
    entries
      .filter((one) => one.state === "returning" || one.state === "turning_on")
      .map((one) => one.key),
  );
  const schedules = (listed?.own ?? []).flatMap((one): CarrySchedule[] => {
    const key = oldScheduleKey(input.computerId, one);
    if (!one.enabled || one.nextRunAt === null || back.has(key)) return [];
    const { title, prompt, cron, timezone, nextRunAt: next_run_at } = one;
    const secret = redactOnboardingText(`${title}\n${prompt}`).redactedCount > 0;
    const long = !title.trim() || title.length > MAX_TITLE || prompt.length > MAX_PROMPT;
    const why = secret ? "secret" : long ? "text" : repeatable(cron, timezone) ? null : "time";
    const when = { cron, timezone, next_run_at };
    return why === null
      ? [{ key, title, prompt, ...when }]
      : [{ key, title: redactOnboardingText(title).text, prompt: "", ...when, stays: why }];
  });
  const stays = (listed?.stays ?? []).map((title) => redactOnboardingText(title).text);
  return {
    present: true,
    computer_id: input.computerId,
    known: listed !== null,
    schedules,
    stays: { count: stays.length, titles: stays.slice(0, 20) },
    entries,
    has_memory: memory.notes !== "" || memory.instructions !== "" || memory.facts.length > 0,
    memory_sum: sum,
    memory_in: given.sum === sum ? given.bot_id : null,
    ...(input.withMemory ? { memory } : {}),
  };
}

export const assistantHomeDir = (known: string | null): string =>
  known ?? path.join(resolveAssistantsDir(os.homedir()), "home");

// ── Steps ──────────────────────────────────────────────────────────────

const word = (body: Record<string, unknown>, key: string): string =>
  textOf(body[key]).trim().slice(0, 200);

/** Null: it isn't one of the steps, or something is missing. */
export async function carryStep(
  carry: ScheduleCarry,
  body: Record<string, unknown>,
  memoryFile: string,
): Promise<object | null> {
  if (body["action"] === "entries") return { entries: await carry.entries() };
  if (body["action"] === "remembered") {
    const given: Remembered = { bot_id: word(body, "bot_id"), sum: word(body, "sum") };
    if (given.bot_id === "" || given.sum === "") return null;
    await updateStoreJson(memoryFile, NOBODY, () => given);
    return given;
  }
  const key = word(body, "key");
  if (key === "") return null;
  switch (body["action"]) {
    case "off": {
      const botId = word(body, "bot_id");
      return botId === "" ? null : carry.turnOff(key, botId, word(body, "gone_bot") || undefined);
    }
    case "settle":
      await carry.settle(key);
      return { state: "moved" };
    case "take_back":
      return carry.takeBack(key);
    case "on": {
      const from = word(body, "from");
      return Number.isFinite(Date.parse(from)) ? carry.turnOn(key, from) : null;
    }
    case "leave":
      await carry.leaveOff(key);
      return { state: "gone" };
    default:
      return null;
  }
}
