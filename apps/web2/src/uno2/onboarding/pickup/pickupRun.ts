/**
 * Hands the chats over: a task in the bot for each chat, the bot as the
 * chat's handler, and then the bot's first words with everything it needs
 * from the person. Chats are not touched otherwise: none is stopped, moved or
 * deleted, and "Take back" returns any of them.
 *
 * Bots work side by side and one failure stops nobody else. Repeating it is
 * safe: the service keeps one task per chat and says the words once per press.
 *
 * @module uno2/onboarding/pickup/pickupRun
 */
import type { EnvironmentId, ThreadId } from "@t3tools/contracts";

import type { setThreadBotHandler } from "../../../agentsAccess";
import type { FluidBotsClient } from "../../fluidBotsApi";
import type { BotTaskAttachedThread, HandoverImportInput } from "../../types";
import type { PickupJob } from "./pickupJob";
import { pickupNote } from "./pickupNote";
import type { LiveChat } from "./pickupPlan";

/** `POST /v1/bots/{id}/handover-import` with `pickup`: what the bot says first. */
export interface PickupWords {
  readonly id: string;
  readonly chats: readonly GivenChat[];
  /** For the main bot: who leads how many. */
  readonly team?: readonly { readonly name: string; readonly chats: number }[];
  /** Computers whose chats join later. */
  readonly later?: readonly string[];
  /** "09:00": the main bot says when its summary comes; with no chats at all it says hello first. */
  readonly brief?: string;
  /** What the person's chats are in: spoken until they write a word to a bot. */
  readonly lang?: "ru" | "en";
}

export interface GivenChat {
  readonly task_id: string;
  readonly state?: "dropped" | "asks";
  readonly question?: string;
}

export interface GivingBot {
  readonly botId: string;
  readonly name: string;
  readonly isMain: boolean;
  readonly chats: readonly LiveChat[];
}

export interface HandOverDeps {
  readonly client: Pick<FluidBotsClient, "steerTask"> &
    Required<Pick<FluidBotsClient, "createTask" | "handoverImport">>;
  readonly setHandler: typeof setThreadBotHandler;
  /** The chat's computer can be asked now. */
  readonly online: (environmentId: string) => boolean;
  readonly wait?: ((ms: number) => Promise<void>) | undefined;
}

export interface HandOverInput {
  readonly id: string;
  readonly bots: readonly GivingBot[];
  readonly lang: "ru" | "en";
  /** A main bot made by this press: when its summary comes. */
  readonly hello?: { readonly brief: string } | undefined;
  /** Chats that join later: only the bots that get them speak, nobody sums up again. */
  readonly quiet?: boolean | undefined;
  readonly deps: HandOverDeps;
  readonly onGiven?: ((chat: LiveChat, botId: string, given: GivenChat) => void) | undefined;
  /** The bot has said its first words, or has nothing to say. */
  readonly onTold?: ((botId: string) => void) | undefined;
}

export interface HandOverResult {
  readonly given: readonly LiveChat[];
  /** Their computer fell silent meanwhile: they join when it is back. */
  readonly away: readonly LiveChat[];
  /** Gone meanwhile, or not this person's to give: they stay as they were. */
  readonly stayed: readonly LiveChat[];
}

const AT_ONCE = 4;
/** A computer that takes the command this long is away. */
const HANDLER_WAIT_MS = 8_000;
const ONCE_MORE_MS = 1_200;
const REQUEST_WAIT_MS = 20_000;
const TRY_AGAIN_MS = [600, 1_500, 4_000, 8_000] as const;

class TookTooLong extends Error {}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new TookTooLong("No answer in time")), ms);
  });
  void work.catch(() => undefined);
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** The service said no and will say it again: a missing bot, a request it doesn't take. */
const isRefusal = (error: unknown): boolean => {
  const status = Number(/\bHTTP (\d{3})\b/.exec(error instanceof Error ? error.message : "")?.[1]);
  return status >= 400 && status < 500 && ![401, 408, 409, 425, 429].includes(status);
};

/** The line may be down for a moment. */
async function persistently<T>(
  work: () => Promise<T>,
  wait: (ms: number) => Promise<void>,
): Promise<T> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await within(REQUEST_WAIT_MS, work());
    } catch (error) {
      const next = TRY_AGAIN_MS[attempt];
      if (next === undefined || isRefusal(error)) throw error;
      await wait(next);
    }
  }
}

/** Nothing is asked of a service that is down: asked again in a moment, so it goes on soon after it's back. */
export const whenAnswering = (read: () => Promise<unknown>): Promise<unknown> =>
  persistently(read, pause);

async function each<T>(items: readonly T[], work: (item: T) => Promise<void>): Promise<void> {
  const queue = [...items];
  await Promise.all(
    Array.from({ length: Math.min(AT_ONCE, queue.length) }, async () => {
      for (let item = queue.shift(); item !== undefined; item = queue.shift()) await work(item);
    }),
  );
}

export async function sayFirstWords(
  deps: Pick<HandOverDeps, "client" | "wait">,
  botId: string,
  pickup: PickupWords,
): Promise<void> {
  const input: HandoverImportInput & { readonly pickup: PickupWords } = { pickup };
  await persistently(() => deps.client.handoverImport(botId, input), deps.wait ?? pause);
}

/** Bots that got their chats and were cut off before their first words. */
export async function sayUntold(
  deps: Pick<HandOverDeps, "client" | "wait">,
  job: PickupJob,
  save: (job: PickupJob) => void,
): Promise<void> {
  const left = { ...job.untold };
  for (const [botId, chats] of Object.entries(left)) {
    await sayFirstWords(deps, botId, { id: job.id, chats, lang: job.lang });
    delete left[botId];
    save({ ...job, untold: { ...left } });
  }
}

/** Throws only when a bot can't be reached at all; what is done by then stays done. */
export async function handOver(input: HandOverInput): Promise<HandOverResult> {
  const { id, deps } = input;
  const wait = deps.wait ?? pause;
  const given: LiveChat[] = [];
  const away: LiveChat[] = [];
  const stayed: LiveChat[] = [];

  const give = async (bot: GivingBot, chat: LiveChat): Promise<GivenChat | null> => {
    if (!deps.online(chat.environmentId)) {
      away.push(chat);
      return null;
    }
    // The bot says it in quotes: an address in it would become a link of its own.
    const title = chat.title.replace(/https?:\/\//gi, "");
    const attached: BotTaskAttachedThread & Pick<PickupWords, "lang"> & {
      readonly pickup_id: string;
      readonly note: string;
    } = {
      computer_id: chat.computerId,
      ...(chat.boxId !== undefined ? { box_id: chat.boxId } : {}),
      thread_id: chat.threadId,
      mode: "takeover",
      title,
      ...(chat.projectTitle ? { project_name: chat.projectTitle } : {}),
      pickup_id: id,
      lang: input.lang,
      note: pickupNote(chat),
    };
    const task = await persistently(
      () =>
        deps.client.createTask(bot.botId, {
          title,
          wish: title.slice(0, 200),
          ...(chat.goal ? { goal: chat.goal } : {}),
          ...(chat.project ? { project: chat.project } : {}),
          attached_thread: attached,
        }),
      wait,
    );
    /** null: no answer. It may still get there, so the task stays for it. */
    const take = (): Promise<boolean | null> =>
      within(
        HANDLER_WAIT_MS,
        deps.setHandler({
          environmentId: chat.environmentId as EnvironmentId,
          threadId: chat.threadId as ThreadId,
          handler: {
            kind: "bot",
            botId: bot.botId,
            mode: "takeover",
            attachedTaskId: task.id,
            pausedByHuman: false,
            label: bot.name,
          },
          silent: true,
        }),
      ).catch(() => null);
    let taken = await take();
    if (taken === false) {
      await wait(ONCE_MORE_MS);
      if (deps.online(chat.environmentId)) taken = await take();
    }
    if (taken) {
      given.push(chat);
      return {
        task_id: task.id,
        ...(chat.dropped ? { state: "dropped" as const } : {}),
        ...(chat.reason === "asks" && chat.question
          ? { state: "asks" as const, question: chat.question }
          : {}),
      };
    }
    if (taken === null || !deps.online(chat.environmentId)) {
      // The same task is there when the chat is given again.
      away.push(chat);
      return null;
    }
    stayed.push(chat);
    // Nobody leads it: a task about it would hang in the bot for ever.
    await deps.client
      .steerTask(bot.botId, task.id, { text: "", cancel: true })
      .catch(() => undefined);
    return null;
  };

  const start = async (bot: GivingBot, words: Partial<PickupWords> = {}): Promise<number> => {
    const byChat = new Map<string, GivenChat>();
    let broken: unknown = null;
    await each(bot.chats, async (chat) => {
      try {
        const one = await give(bot, chat);
        if (!one) return;
        byChat.set(chat.key, one);
        input.onGiven?.(chat, bot.botId, one);
      } catch (error) {
        broken = error;
      }
    });
    // In the order the person saw them, whichever was quicker.
    const chats = bot.chats.flatMap((chat) => byChat.get(chat.key) ?? []);
    // What it did get it speaks of, even when the rest didn't come through.
    const speaks = chats.length > 0 || Object.keys(words).length > 0;
    if (speaks) await sayFirstWords(deps, bot.botId, { id, chats, lang: input.lang, ...words });
    // Said is said: the chats that didn't come through are tried again without it.
    if (speaks || broken === null) input.onTold?.(bot.botId);
    if (broken !== null) throw broken;
    return chats.length;
  };

  const main = input.bots.find((bot) => bot.isMain);
  const team = input.bots.filter((bot) => bot !== main);
  const ends = await Promise.allSettled(team.map((bot) => start(bot)));
  const led = team.flatMap((bot, index) => {
    const end = ends[index]!;
    return end.status === "fulfilled" && end.value > 0
      ? [{ name: bot.name, chats: end.value }]
      : [];
  });
  if (main) {
    // Pressed and not taken: these join by themselves. A computer nobody has read is not
    // spoken of here, the person is asked about its chats when it is back.
    const later = [...new Set(away.map((chat) => chat.computerName))];
    await start(
      main,
      input.quiet
        ? {}
        : {
            ...(led.length > 0 ? { team: led } : {}),
            ...(later.length > 0 ? { later } : {}),
            ...input.hello,
          },
    );
  }
  const failed = ends.find((end) => end.status === "rejected");
  if (failed) throw failed.reason;
  return { given, away, stayed };
}
