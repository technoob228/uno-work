/**
 * The pure parts of a bot's Telegram tab (Bot Settings → Telegram): checking
 * what the person typed with the same rules as the v1 Connect Telegram wizard
 * (`checkBotToken`, `parseTelegramChatId`), the patches sent to the bot
 * service, and the words for the status rows and the connection test.
 * No React, no I/O.
 *
 * @module components/uno2/botTelegram.logic
 */
import type {
  BotProfile,
  BotTelegramBinding,
  BotTelegramLink,
  UpdateBotInput,
} from "../../uno2/types";
import { checkBotToken } from "../assistant/connectTelegram.logic";
import { parseTelegramChatId } from "../helper/telegramPageLogic";

export const BOTFATHER_URL = "https://t.me/BotFather";

const USERNAME_PATTERN = /^[A-Za-z][A-Za-z0-9_]{3,31}$/;

/**
 * `my_helper_bot`, `@my_helper_bot`, `t.me/my_helper_bot` → `@my_helper_bot`.
 * Null when it isn't a Telegram username.
 */
export function normalizeTelegramUsername(raw: string): string | null {
  const bare = raw
    .trim()
    .replace(/^(?:https?:\/\/)?(?:www\.)?t(?:elegram)?\.me\//i, "")
    .replace(/^@+/, "")
    .replace(/[/?#].*$/, "");
  return USERNAME_PATTERN.test(bare) ? `@${bare}` : null;
}

/** `https://t.me/my_helper_bot` for `@my_helper_bot`; null for a non-username. */
export function telegramBotLink(username: string | undefined): string | null {
  const normalized = username ? normalizeTelegramUsername(username) : null;
  return normalized ? `https://t.me/${normalized.slice(1)}` : null;
}

export interface TelegramFormInput {
  readonly token: string;
  readonly username: string;
  readonly chatId: string;
}

export interface TelegramFormValue {
  /** Empty: keep the token the service already has. */
  readonly token: string | null;
  readonly username: string | null;
  readonly chatId: string | null;
}

export type TelegramFormCheck =
  | { readonly ok: true; readonly value: TelegramFormValue }
  | {
      readonly ok: false;
      readonly field: keyof TelegramFormInput;
      readonly error: string;
    };

/**
 * A token is required to connect; once connected an empty token keeps the old
 * one (the person only changes the chat or the username).
 */
export function checkTelegramForm(
  input: TelegramFormInput,
  options: { readonly tokenRequired: boolean },
): TelegramFormCheck {
  const token = input.token.trim();
  if (token || options.tokenRequired) {
    const tokenError = token ? checkBotToken(token) : "Paste the token BotFather sent you.";
    if (tokenError) return { ok: false, field: "token", error: tokenError };
  }
  let username: string | null = null;
  if (input.username.trim()) {
    username = normalizeTelegramUsername(input.username);
    if (!username) {
      return {
        ok: false,
        field: "username",
        error: "A bot username looks like @my_helper_bot.",
      };
    }
  }
  let chatId: string | null = null;
  if (input.chatId.trim()) {
    chatId = parseTelegramChatId(input.chatId);
    if (!chatId) {
      return {
        ok: false,
        field: "chatId",
        error: "A chat ID is a number, like 123456789 (groups start with -).",
      };
    }
  }
  return { ok: true, value: { token: token || null, username, chatId } };
}

/** Connect (or update) Telegram; the old parallel bot's fields stay as they are. */
export function telegramConnectPatch(
  current: BotTelegramBinding | undefined,
  value: TelegramFormValue,
): UpdateBotInput {
  return {
    ...(value.token ? { telegram_bot_token: value.token } : {}),
    telegram: {
      ...current,
      connected: true,
      ...(value.username ? { username: value.username } : {}),
      ...(value.chatId ? { chat_id: value.chatId } : {}),
    },
  };
}

/** Disconnect the new bot; the old parallel bot's fields stay. */
export function telegramDisconnectPatch(current: BotTelegramBinding | undefined): UpdateBotInput {
  return { telegram: { ...current, connected: false } };
}

export interface TelegramStatusText {
  readonly title: string;
  readonly description: string;
}

/**
 * How a connected bot gets its person's chat: `link` - press the button,
 * `open` - the one-time link is there, `start` - a service without such links,
 * where the first /start does it.
 */
export type TelegramLinkStep = "link" | "open" | "start";

const LINK_STEP_TEXT: Record<TelegramLinkStep, string> = {
  link: "Press Link my Telegram to finish.",
  open: "Open the link and press Start in Telegram.",
  start: "Send /start to your bot in Telegram to bind your chat.",
};

/** The service has no token for the bot and can't take one yet: its own words. */
const NO_TOKEN_YET = "Telegram can’t be connected to this bot yet.";

export function telegramStatusText(
  bot: Pick<BotProfile, "name" | "telegram">,
  step: TelegramLinkStep = "link",
): TelegramStatusText {
  const telegram = bot.telegram;
  if (telegram?.token_missing) return { title: "Not connected", description: NO_TOKEN_YET };
  if (!telegram?.connected) {
    return {
      title: "Not connected",
      description: `Connect a BotFather token to chat with ${bot.name} from Telegram.`,
    };
  }
  const username = telegram.username ? normalizeTelegramUsername(telegram.username) : null;
  return {
    title: username ? `Connected as ${username}` : "Connected",
    description: telegram.chat_id
      ? `Chat ${telegram.chat_id} · Messages there and here are one conversation.`
      : LINK_STEP_TEXT[step],
  };
}

/**
 * Why the service gave no link: it is older than the links (404), or it
 * doesn't know the bot's name (409). Null: something else went wrong.
 */
export function telegramLinkRefusal(error: unknown): "old_service" | "username" | null {
  const known = (error as { readonly status?: unknown } | null)?.status;
  const said = /^(?:HTTP )?(\d{3})\b/.exec(error instanceof Error ? error.message : "")?.[1];
  const status = typeof known === "number" ? known : Number(said);
  return status === 404 ? "old_service" : status === 409 ? "username" : null;
}

/** The address of the link, when it really leads to Telegram. */
export function openableTelegramLink(link: Pick<BotTelegramLink, "url">): string {
  if (!link.url.startsWith("https://t.me/")) throw new Error("The link didn’t come. Try again.");
  return link.url;
}

/** The old bot that keeps answering in parallel (`@old_helper_bot` on another computer). */
export function telegramLegacyText(
  telegram: BotTelegramBinding | undefined,
): TelegramStatusText | null {
  if (!telegram?.legacy_username) return null;
  const host = telegram.legacy_host;
  return {
    title: host
      ? `${telegram.legacy_username} running on ${host}`
      : `${telegram.legacy_username} still running`,
    description: telegram.connected
      ? `Running side by side. Once you confirm messages work here, pause the old bot${
          host ? ` on ${host}` : ""
        } to finish switching over.`
      : telegram.token_missing
        ? "Keeps answering in Telegram meanwhile."
        : "Keeps answering in parallel while you connect and test a new bot here.",
  };
}

export interface TelegramCheckResult {
  readonly tone: "ok" | "attention" | "error";
  readonly title: string;
  readonly description: string;
}

/** What a fresh read of the bot from the bot service says about its Telegram. */
export function describeTelegramCheck(
  fresh: Pick<BotProfile, "name" | "telegram"> | undefined,
  botName: string,
  step: TelegramLinkStep = "link",
): TelegramCheckResult {
  if (!fresh) {
    return {
      tone: "error",
      title: "Bot not found",
      description: `The bot service no longer has ${botName}.`,
    };
  }
  const telegram = fresh.telegram;
  if (!telegram?.connected) {
    return {
      tone: "error",
      title: "Telegram is not connected",
      description: telegram?.token_missing
        ? NO_TOKEN_YET
        : `The bot service has no Telegram bot for ${fresh.name}. Connect a token again.`,
    };
  }
  const username = telegram.username ? normalizeTelegramUsername(telegram.username) : null;
  if (!telegram.chat_id) {
    return {
      tone: "attention",
      title: `${fresh.name} is reachable`,
      description:
        step === "start"
          ? `Send /start to ${username ?? "your bot"} in Telegram to finish linking your chat.`
          : LINK_STEP_TEXT[step],
    };
  }
  return {
    tone: "ok",
    title: `${username ?? "Telegram"} is live`,
    description: `Chat ${telegram.chat_id} is linked to ${fresh.name}.`,
  };
}
