/**
 * Messages to bots that the connection swallowed go out by themselves, once.
 *
 * Before every new try the bot's conversation is read: the first try may have
 * arrived with only its answer lost. If the conversation can't be read, nothing
 * is sent. The bot service also takes the same words sent again within minutes
 * for the same message, so even a slow first copy doesn't become a second one.
 *
 * @module uno2/resendUnsentMessages
 */
import { messageLanded } from "./botStreamState";
import type { BotStreamResponse } from "./types";
import {
  dropUnsentMessage,
  isWorthResending,
  keepUnsentMessage,
  keepWhileSending,
  leaveUnsentMessages,
  readUnsentMessages,
  readWaitingMessages,
  takeLeftUnsentMessages,
  type UnsentBotMessage,
  unsentReason,
  watchWaitingMessages,
} from "./unsentBotMessages";

const PAUSES_MS = [3_000, 6_000, 12_000, 30_000];
/** Older words may no longer be wanted: they wait for the person's Send again. */
export const RESEND_FOR_MS = 15 * 60_000;
/**
 * After a reload the message may still be on its way: until then the bot's
 * conversation is only read, never posted to, or a slow road makes it two.
 */
export const MAY_STILL_ARRIVE_MS = 15_000;
const LOOK_AGAIN_MS = 2_000;

/** The bot's chat on screen sends it itself, with the live answer. */
type ChatResend = (id: string) => void;
const chats = new Map<string, ChatResend>();

export function registerChatResend(botId: string, resend: ChatResend): () => void {
  chats.set(botId, resend);
  return () => {
    if (chats.get(botId) === resend) chats.delete(botId);
  };
}

export interface ResendDeps {
  readonly readStream: (botId: string) => Promise<BotStreamResponse>;
  /** Sends to a bot whose chat isn't on screen; resolves when the bot has it. */
  readonly post: (botId: string, text: string, sentId: string) => Promise<unknown>;
  /** The bot's conversation as just read, with the message in it. */
  readonly onLanded: (botId: string, stream: BotStreamResponse) => void;
  readonly onPosted: (botId: string) => void;
  readonly isOffline: () => boolean;
  readonly now: () => number;
}

async function postQuietly(deps: ResendDeps, botId: string, message: UnsentBotMessage) {
  keepWhileSending(botId, message);
  try {
    await deps.post(botId, message.text, message.id);
    dropUnsentMessage(botId, message.id);
    deps.onPosted(botId);
  } catch (error) {
    const retry = isWorthResending(error);
    keepUnsentMessage(botId, {
      ...message,
      retry,
      reason: retry ? undefined : unsentReason(error),
    });
  }
}

/** One pass over what waits; `tries` remembers how often each was tried. */
export async function resendWaiting(
  deps: ResendDeps,
  tries: Map<string, { count: number; nextAt: number }>,
  force = false,
): Promise<void> {
  const byBot = new Map<string, UnsentBotMessage[]>();
  for (const { botId, message } of readWaitingMessages()) {
    byBot.set(botId, [...(byBot.get(botId) ?? []), message]);
  }
  await Promise.all(
    [...byBot].map(async ([botId, messages]) => {
      for (const message of messages) {
        if (deps.now() - Date.parse(message.created_at) > RESEND_FOR_MS) {
          keepUnsentMessage(botId, { ...message, retry: false });
          continue;
        }
        const mayStillArrive =
          message.leftAt !== undefined && deps.now() - message.leftAt < MAY_STILL_ARRIVE_MS;
        // It did not: from here on it is one that waits, and is shown so.
        if (message.leftAt !== undefined && !mayStillArrive) keepUnsentMessage(botId, message);
        if (deps.isOffline()) return;
        const tried = tries.get(message.id) ?? {
          count: 0,
          nextAt: Date.parse(message.created_at) + PAUSES_MS[0]!,
        };
        // In order: a later message never overtakes the one still waiting.
        if (!force && deps.now() < tried.nextAt) return;
        const pause = PAUSES_MS[Math.min(tried.count + 1, PAUSES_MS.length - 1)]!;
        tries.set(
          message.id,
          mayStillArrive
            ? { count: tried.count, nextAt: deps.now() + LOOK_AGAIN_MS }
            : { count: tried.count + 1, nextAt: deps.now() + pause },
        );

        const stream = await deps.readStream(botId).catch(() => null);
        if (!stream) return;
        // Sent or removed by the person meanwhile.
        if (!readUnsentMessages(botId).some((entry) => entry.id === message.id)) continue;
        if (messageLanded(stream.messages, message)) {
          dropUnsentMessage(botId, message.id);
          tries.delete(message.id);
          deps.onLanded(botId, stream);
          continue;
        }
        if (mayStillArrive) return;
        // Its answer may take minutes: the next message goes on the next pass.
        const chat = chats.get(botId);
        if (chat) chat(message.id);
        else void postQuietly(deps, botId, message);
        return;
      }
    }),
  );
}

/** Runs while the app is open. Returns how to stop it. */
export function startResendingUnsent(deps: ResendDeps): () => void {
  takeLeftUnsentMessages();
  const tries = new Map<string, { count: number; nextAt: number }>();
  let running = false;
  let again = false;
  const run = async (force: boolean) => {
    if (running) {
      again ||= force;
      return;
    }
    running = true;
    await resendWaiting(deps, tries, force).catch(() => undefined);
    running = false;
    if (again) {
      again = false;
      void run(true);
    }
  };
  let timer: ReturnType<typeof setInterval> | null = null;
  const watch = () => {
    if (timer !== null) return;
    timer = setInterval(() => {
      if (readWaitingMessages().length === 0 && !running) {
        if (timer !== null) clearInterval(timer);
        timer = null;
        return;
      }
      void run(false);
    }, 1_000);
  };
  const onOnline = () => void run(true);
  const stopWatching = watchWaitingMessages(watch);
  window.addEventListener("online", onOnline);
  window.addEventListener("pagehide", leaveUnsentMessages);
  if (readWaitingMessages().length > 0) {
    watch();
    // Written before a reload or a restart: look at once whether it arrived.
    void run(true);
  }
  return () => {
    stopWatching();
    window.removeEventListener("online", onOnline);
    window.removeEventListener("pagehide", leaveUnsentMessages);
    if (timer !== null) clearInterval(timer);
  };
}
