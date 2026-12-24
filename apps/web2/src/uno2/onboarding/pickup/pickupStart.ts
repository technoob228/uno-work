/**
 * One press: the bots are made, the chats get them, and the person is taken
 * to the bot that needs them most as soon as it has spoken. Everything else
 * (the other bots, memory and schedules, copying the projects) goes on behind.
 *
 * The press is kept (`pickupJob`) until all of it is done, so a closed window
 * or a computer that fell silent only puts it off.
 *
 * @module uno2/onboarding/pickup/pickupStart
 */
import type { ApplyOnboardingProposalResult } from "../onboardingApply";
import { isLaterComputer, type LaterComputer, type PickupJob } from "./pickupJob";
import type { LiveChat, PickupBot, PickupPlan } from "./pickupPlan";
import type { GivenChat, GivingBot, HandOverInput, HandOverResult } from "./pickupRun";

type Made = Pick<ApplyOnboardingProposalResult, "mainBotId" | "botIdByTempId">;

export interface StartPickupInput {
  readonly job: PickupJob;
  /** Without the chats the person keeps. */
  readonly plan: PickupPlan;
  /** Makes the bots; calls `onBots` as soon as all of them are there. */
  readonly makeBots: (
    onBots: (bots: Made) => void,
  ) => Promise<Made & Pick<ApplyOnboardingProposalResult, "createdBotIds">>;
  readonly giveChats: (
    input: Pick<HandOverInput, "id" | "bots" | "later" | "hello" | "quiet" | "onGiven" | "onTold">,
  ) => Promise<HandOverResult>;
  readonly hello?: HandOverInput["hello"];
  readonly quiet?: boolean | undefined;
  readonly save: (job: PickupJob | null) => void;
  readonly onGiven?: ((chat: LiveChat) => void) | undefined;
}

export interface PickupEnd {
  readonly result: HandOverResult;
  readonly mainBotId: string;
  readonly createdBotIds: readonly string[];
}

export interface PickupStart {
  /** The bot to open, once it has said its first words. */
  readonly landed: Promise<string>;
  readonly done: Promise<PickupEnd>;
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
  keep({});

  const landing = landingBot(plan);
  let onLanded: (botId: string) => void = () => undefined;
  let onFailed: (error: unknown) => void = () => undefined;
  const landed = new Promise<string>((resolve, reject) => {
    onLanded = resolve;
    onFailed = reject;
  });

  const run = async (): Promise<PickupEnd> => {
    const give = (made: Made): Promise<HandOverResult> => {
      const target = botIdOf(landing, made);
      const untold: Record<string, readonly GivenChat[]> = {};
      const handing = input.giveChats({
        id: job.id,
        bots: givingBots(plan, made),
        later: job.later.map((computer) => computer.name),
        hello: input.hello,
        quiet: input.quiet,
        onGiven: (chat, botId, given) => {
          untold[botId] = [...(untold[botId] ?? []), given];
          keep({ untold: { ...untold } });
          input.onGiven?.(chat);
        },
        onTold: (botId) => {
          delete untold[botId];
          keep({ untold: { ...untold } });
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
    for (const { environmentId, boxId, computerName } of result.away) {
      const computer = { id: environmentId, ...(boxId !== undefined ? { boxId } : {}) };
      if (job.later.some((one) => isLaterComputer(one, computer))) continue;
      silent.set(environmentId, { ...computer, name: computerName });
    }
    keep({ handed: true, untold: {}, later: [...job.later, ...silent.values()] });
    return { result, mainBotId: bots.mainBotId, createdBotIds: bots.createdBotIds };
  };

  const done = run();
  done.then(
    (end) => onLanded(landing.botId ?? end.mainBotId),
    (error) => onFailed(error),
  );
  landed.catch(() => undefined);
  done.catch(() => undefined);
  return { landed, done };
}
