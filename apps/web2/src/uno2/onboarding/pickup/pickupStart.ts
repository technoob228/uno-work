/**
 * One press: the bots are made, the chats get them, and the person is taken
 * to the bot that needs them most as soon as it has spoken. Everything else
 * (the other bots, memory and schedules, copying the projects, the person's own
 * rules) goes on behind.
 *
 * The press is kept (`pickupJob`) until all of it is done, so a closed window
 * or a computer that fell silent only puts it off.
 *
 * @module uno2/onboarding/pickup/pickupStart
 */
import type { ApplyOnboardingProposalResult } from "../onboardingApply";
import {
  type CarryLeft,
  isLaterComputer,
  type LaterComputer,
  type NewBots,
  type PickupJob,
} from "./pickupJob";
import type { LiveChat, PickupBot, PickupPlan, PickupProject } from "./pickupPlan";
import { joinNames } from "../teamDesign";
import { projectKey } from "./pickupProposal";
import {
  type GivenChat,
  type GivingBot,
  type HandOverInput,
  type HandOverResult,
  within,
} from "./pickupRun";

type Made = Pick<ApplyOnboardingProposalResult, "mainBotId" | "botIdByTempId">;

/** What nobody waits for. */
export interface RestDeps {
  /** Gives back those that have to be tried again: a computer that doesn't know yet what stays on it. */
  readonly syncProjects: (
    projects: readonly PickupProject[],
  ) => Promise<readonly PickupProject[]>;
  /** The person's own rules, skills and memory go to the bots just made. */
  readonly bringSetup: (bots: NewBots) => Promise<unknown>;
  /** What the assistant of Uno 1.x knew and did by the clock. Gives back what isn't over yet. */
  readonly carry: (left: CarryLeft) => Promise<CarryLeft | undefined>;
  readonly update: (job: PickupJob) => void;
}

/** A computer that hangs doesn't hold the rest for ever. */
const REST_WAIT_MS = 300_000;

/**
 * Each part is tried once and then it's over: only a window closed meanwhile leaves it for later,
 * a project that must not leave its computer, until that computer has heard so, and a schedule
 * too close to its time to be moved now.
 */
export async function finishRest(job: PickupJob, deps: RestDeps): Promise<void> {
  let left = job;
  const over = (done: Partial<PickupJob>) => {
    left = { ...left, ...done };
    deps.update(left);
  };
  const kept = new Set(job.keptProjects);
  const projects = async (all: readonly PickupProject[]): Promise<void> => {
    const again = await within(REST_WAIT_MS, deps.syncProjects(all)).catch(() =>
      all.filter((project) => kept.has(projectKey(project))),
    );
    over({ projects: again.length > 0 ? again : undefined });
  };
  const setup = async (bots: NewBots): Promise<void> => {
    await within(REST_WAIT_MS, deps.bringSetup(bots)).catch(() => undefined);
    over({ setup: undefined });
  };
  const carry = async (all: CarryLeft): Promise<void> => {
    over({ carry: await within(REST_WAIT_MS, deps.carry(all)).catch(() => all) });
  };
  await Promise.all([
    ...(job.projects?.length ? [projects(job.projects)] : []),
    ...(job.setup ? [setup(job.setup)] : []),
    ...(job.carry?.computers.length ? [carry(job.carry)] : []),
  ]);
}

export interface StartPickupInput {
  /**
   * The first thing of a press: the computers confirm what stays off the cloud.
   * It fails, and nothing starts, while one of them hasn't.
   */
  readonly settleKept: () => Promise<void>;
  /** The bots' service is there: making the bots would hang on a silent one for minutes. */
  readonly botsAnswer: () => Promise<unknown>;
  readonly job: PickupJob;
  /** Without the chats the person keeps. */
  readonly plan: PickupPlan;
  /** Bots the person had before the press. */
  readonly had: ReadonlySet<string>;
  /** Makes the bots; calls `onBots` as soon as all of them are there. */
  readonly makeBots: (onBots: (bots: Made) => void) => Promise<Made>;
  readonly giveChats: (
    input: Omit<HandOverInput, "deps">,
  ) => Promise<HandOverResult>;
  readonly hello?: HandOverInput["hello"];
  readonly quiet?: boolean | undefined;
  /** Computers that may have an assistant of Uno 1.x: what it knew and did goes to the main bot. */
  readonly carryFrom?: readonly string[] | undefined;
  readonly save: (job: PickupJob) => void;
  readonly rest: RestDeps;
  readonly onGiven?: ((chat: LiveChat) => void) | undefined;
  readonly landWaitMs?: number | undefined;
}

export interface PickupEnd {
  readonly result: HandOverResult;
  readonly mainBotId: string;
}

export interface PickupStart {
  /** The bot to open, once it has said its first words; `StillGoing` when that takes too long. */
  readonly landed: Promise<string>;
  /** The same, however long it takes. */
  readonly arrived: Promise<string>;
  /** Every chat has its bot. */
  readonly done: Promise<PickupEnd>;
  /** What goes on behind them is over too, or can't be done. Never fails. */
  readonly over: Promise<void>;
}

/** Nobody looks at "Handing over…" longer: the way out is there, the work goes on. */
export const LAND_WAIT_MS = 60_000;

export class StillGoing extends Error {
  constructor() {
    super(
      "Your bots aren’t answering right now. Your chats are safe, and handing over goes on by itself while Uno Work is open.",
    );
  }
}

/** A computer hasn't confirmed that a project stays on it: nothing has been started. */
export class NotConfirmed extends Error {
  constructor(projects: readonly PickupProject[]) {
    const titles = joinNames(projects.map((project) => project.title));
    super(
      `Nothing is handed over yet: the computer with ${titles} isn’t answering, so it doesn’t know yet that ${projects.length === 1 ? "this project stays" : "these projects stay"} off the cloud. Wake it up and try again.`,
    );
  }
}

/** The first in the list with chats is the one the person is needed in most. */
export const landingBot = (plan: PickupPlan): PickupBot =>
  plan.bots.find((bot) => bot.chats.length > 0) ?? plan.bots.find((bot) => bot.isMain)!;

const botIdOf = (bot: PickupBot, made: Made): string =>
  bot.isMain
    ? made.mainBotId
    : // A bot of that name was there after all, or the person took it out: the main one leads.
      (bot.botId ?? made.botIdByTempId[bot.key] ?? made.mainBotId);

/** Two rows that ended up with one bot speak once. */
export function givingBots(plan: PickupPlan, made: Made): readonly GivingBot[] {
  const byId = new Map<string, { name: string; isMain: boolean; chats: LiveChat[] }>();
  for (const bot of plan.bots) {
    const botId = botIdOf(bot, made);
    const known = byId.get(botId);
    if (known) known.chats.push(...bot.chats);
    else {
      byId.set(botId, { name: bot.name, isMain: botId === made.mainBotId, chats: [...bot.chats] });
    }
  }
  return [...byId].map(([botId, bot]) => ({ botId, ...bot }));
}

export function startPickup(input: StartPickupInput): PickupStart {
  const { plan } = input;
  let job = input.job;
  const keep = (next: Partial<PickupJob>) => {
    job = { ...job, ...next };
    input.save(job);
  };
  const landing = landingBot(plan);
  let onLanded: (botId: string) => void = () => undefined;
  let onFailed: (error: unknown) => void = () => undefined;
  const arrived = new Promise<string>((resolve, reject) => {
    onLanded = resolve;
    onFailed = reject;
  });
  const landed = new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => reject(new StillGoing()), input.landWaitMs ?? LAND_WAIT_MS);
    arrived.then(resolve, reject).finally(() => clearTimeout(timer));
  });

  const run = async (): Promise<PickupEnd> => {
    await input.settleKept();
    keep(input.hello ? { hello: true } : {});
    await input.botsAnswer();
    const give = (made: Made): Promise<HandOverResult> => {
      const target = botIdOf(landing, made);
      const untold: Record<string, readonly GivenChat[]> = {};
      const fresh = [made.mainBotId, ...Object.values(made.botIdByTempId)].filter(
        (id, index, all) => !input.had.has(id) && all.indexOf(id) === index,
      );
      if (fresh.length > 0) keep({ setup: { mainBotId: made.mainBotId, botIds: fresh } });
      const from = [...new Set([...(job.carry?.computers ?? []), ...(input.carryFrom ?? [])])];
      if (from.length > 0) keep({ carry: { botId: made.mainBotId, computers: from } });
      const handing = input.giveChats({
        id: job.id,
        bots: givingBots(plan, made),
        lang: job.lang,
        hello: input.hello,
        quiet: input.quiet,
        onGiven: (chat, botId, given) => {
          untold[botId] = [...(untold[botId] ?? []), given];
          keep({ untold: { ...untold } });
          input.onGiven?.(chat);
        },
        onTold: (botId) => {
          delete untold[botId];
          keep({
            untold: { ...untold },
            ...(botId === made.mainBotId ? { hello: undefined, summed: true } : {}),
          });
          if (botId === target) onLanded(target);
        },
      });
      handing.catch(() => undefined);
      return handing;
    };

    const going: { handing?: Promise<HandOverResult> } = {};
    const bots = await input.makeBots((made) => {
      going.handing = give(made);
    });
    const result = await (going.handing ??
      give({ mainBotId: bots.mainBotId, botIdByTempId: bots.botIdByTempId }));

    const silent = new Map<string, LaterComputer>();
    for (const { key, environmentId, boxId, computerName } of result.away) {
      const computer = { id: environmentId, ...(boxId !== undefined ? { boxId } : {}) };
      if (job.later.some((one) => isLaterComputer(one, computer))) continue;
      const pressed = [...(silent.get(environmentId)?.pressed ?? []), key];
      silent.set(environmentId, { ...computer, name: computerName, pressed });
    }
    keep({ handed: true, untold: {}, later: [...job.later, ...silent.values()] });
    return { result, mainBotId: bots.mainBotId };
  };

  const done = run();
  done.then(
    (end) => onLanded(landing.botId ?? end.mainBotId),
    (error) => onFailed(error),
  );
  arrived.catch(() => undefined);
  landed.catch(() => undefined);
  const over = done.then(
    () => finishRest(job, input.rest),
    () => undefined,
  );
  return { landed, arrived, done, over };
}
