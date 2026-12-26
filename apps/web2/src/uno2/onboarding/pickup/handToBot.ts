/**
 * "Hand to…" a bot, for any chat: finished, led by somebody else, or started
 * by another one too. The same way as in the pickup (pickupRun.ts): a task in
 * the bot with a note of where the work is, and the bot as the chat's handler.
 * What the person adds goes to the bot as their own words.
 *
 * Tested in handToBot.test.ts.
 *
 * @module uno2/onboarding/pickup/handToBot
 */
import type { FluidBotsClient } from "../../fluidBotsApi";
import { type LiveChat, pickedChat, type PickupReading } from "./pickupPlan";
import type { PickupReaderIo, ReadComputer } from "./pickupReader";
import { handOver, type HandOverDeps } from "./pickupRun";

export interface HandToBotInput {
  readonly bot: { readonly id: string; readonly name: string };
  readonly computer: ReadComputer & { readonly environmentId: string };
  readonly chat: { readonly id: string; readonly title: string; readonly createdAt: string };
  /** What the person tells the bot about it. */
  readonly words: string;
  readonly now: number;
  readonly deps: Omit<HandOverDeps, "client"> & {
    readonly client: HandOverDeps["client"] & Pick<FluidBotsClient, "sendMessage">;
    readonly readChats: PickupReaderIo["readChats"];
  };
}

/** Why it didn't work, in words for the person. */
export class NotHanded extends Error {}

export async function handToBot(input: HandToBotInput): Promise<LiveChat> {
  const { bot, computer, deps } = input;
  const words = input.words.trim();
  const inventory = await deps.readChats(computer).catch(() => "silent" as const);
  if (inventory === "outdated") {
    throw new NotHanded(`${computer.name} needs an Uno Work update first.`);
  }
  if (typeof inventory === "string") throw new NotHanded(`${computer.name} isn’t answering.`);
  const reading: PickupReading = {
    computer: {
      id: computer.id,
      environmentId: computer.environmentId,
      name: computer.name,
      ...(typeof computer.boxId === "number" ? { boxId: computer.boxId } : {}),
    },
    inventory,
  };
  const found = pickedChat(reading, input.chat, input.now);
  // Their words say what comes next: nobody sends it on without them as well.
  const { dropped, ...rest } = found;
  const chat: LiveChat = dropped && words.length === 0 ? found : rest;

  const { given } = await handOver({
    id: `hand-${chat.threadId}-${input.now}`,
    bots: [{ botId: bot.id, name: bot.name, isMain: false, chats: [chat] }],
    later: [],
    lang: /[а-яё]/i.test(`${words} ${chat.title} ${chat.goal ?? ""}`) ? "ru" : "en",
    quiet: true,
    deps,
  });
  if (given.length === 0) throw new NotHanded(`${computer.name} isn’t answering.`);
  if (words) {
    await deps.client
      .sendMessage(bot.id, { text: `${chat.title}: ${words}` })
      .catch(() => {
        throw new NotHanded(`${bot.name} has the chat, but not your words. Write them to it.`);
      });
  }
  return chat;
}
