import { describe, expect, it } from "vitest";

import { createDemoFluidBotsStore, FluidBotsConnectingError } from "../../uno2/fluidBotsClient";
import {
  checkTelegramForm,
  describeTelegramCheck,
  normalizeTelegramUsername,
  openableTelegramLink,
  telegramBotLink,
  telegramConnectPatch,
  telegramDisconnectPatch,
  telegramLegacyText,
  telegramLinkRefusal,
  telegramStatusText,
} from "./botTelegram.logic";

const TOKEN = "123456789:AAEabcdefghijklmnopqrstuvwxyz";
const LEGACY = { legacy_username: "@cooper_helper_bot", legacy_host: "box-395" } as const;

describe("Telegram form", () => {
  it("normalizes usernames and links", () => {
    expect(normalizeTelegramUsername("cooper_v2_bot")).toBe("@cooper_v2_bot");
    expect(normalizeTelegramUsername(" @cooper_v2_bot ")).toBe("@cooper_v2_bot");
    expect(normalizeTelegramUsername("https://t.me/cooper_v2_bot")).toBe("@cooper_v2_bot");
    expect(normalizeTelegramUsername("no spaces allowed")).toBeNull();
    expect(telegramBotLink("@cooper_v2_bot")).toBe("https://t.me/cooper_v2_bot");
    expect(telegramBotLink(undefined)).toBeNull();
  });

  it("needs a BotFather-shaped token to connect", () => {
    const empty = checkTelegramForm(
      { token: "", username: "", chatId: "" },
      { tokenRequired: true },
    );
    expect(empty).toMatchObject({ ok: false, field: "token" });
    const bad = checkTelegramForm(
      { token: "hello", username: "", chatId: "" },
      { tokenRequired: true },
    );
    expect(bad).toMatchObject({ ok: false, field: "token" });
    expect(
      checkTelegramForm(
        { token: TOKEN, username: "cooper_v2_bot", chatId: " 42 " },
        {
          tokenRequired: true,
        },
      ),
    ).toEqual({ ok: true, value: { token: TOKEN, username: "@cooper_v2_bot", chatId: "42" } });
  });

  it("keeps the token when connected and checks the chat ID", () => {
    expect(
      checkTelegramForm({ token: "", username: "", chatId: "-100123" }, { tokenRequired: false }),
    ).toEqual({ ok: true, value: { token: null, username: null, chatId: "-100123" } });
    expect(
      checkTelegramForm({ token: "", username: "", chatId: "abc" }, { tokenRequired: false }),
    ).toMatchObject({ ok: false, field: "chatId" });
    expect(
      checkTelegramForm({ token: "", username: "a b", chatId: "" }, { tokenRequired: false }),
    ).toMatchObject({ ok: false, field: "username" });
  });
});

describe("Telegram patches", () => {
  it("connects with the token and keeps the old parallel bot", () => {
    expect(
      telegramConnectPatch(
        { connected: false, ...LEGACY },
        { token: TOKEN, username: "@cooper_v2_bot", chatId: null },
      ),
    ).toEqual({
      telegram_bot_token: TOKEN,
      telegram: { connected: true, username: "@cooper_v2_bot", ...LEGACY },
    });
    expect(
      telegramConnectPatch(
        { connected: true, username: "@cooper_v2_bot" },
        { token: null, username: null, chatId: "42" },
      ),
    ).toEqual({ telegram: { connected: true, username: "@cooper_v2_bot", chat_id: "42" } });
  });

  it("disconnects but keeps the old parallel bot", () => {
    expect(telegramDisconnectPatch({ connected: true, username: "@x_bot", ...LEGACY })).toEqual({
      telegram: { connected: false, username: "@x_bot", ...LEGACY },
    });
    expect(telegramDisconnectPatch(undefined)).toEqual({ telegram: { connected: false } });
  });

  it("round-trips connect and disconnect through the bot store", async () => {
    const store = createDemoFluidBotsStore();
    const cooper = (await store.listBots()).find((bot) => bot.id === "cooper")!;
    await expect(
      store.updateBot(
        "cooper",
        telegramConnectPatch(cooper.telegram, {
          token: "nope",
          username: null,
          chatId: null,
        }),
      ),
    ).rejects.toThrow(/BotFather/);
    const connected = await store.updateBot(
      "cooper",
      telegramConnectPatch(cooper.telegram, {
        token: TOKEN,
        username: "@cooper_v2_bot",
        chatId: "42",
      }),
    );
    expect(connected.telegram).toMatchObject({
      connected: true,
      username: "@cooper_v2_bot",
      chat_id: "42",
      ...LEGACY,
    });
    const off = await store.updateBot("cooper", telegramDisconnectPatch(connected.telegram));
    expect(off.telegram).toMatchObject({ connected: false, ...LEGACY });
  });
});

describe("Telegram words", () => {
  it("says what is connected and where the chat is", () => {
    expect(telegramStatusText({ name: "Cooper", telegram: { connected: false } })).toEqual({
      title: "Not connected",
      description: "Connect a BotFather token to chat with Cooper from Telegram.",
    });
    expect(
      telegramStatusText({
        name: "Cooper",
        telegram: { connected: true, username: "cooper_v2_bot", chat_id: "12345" },
      }),
    ).toEqual({
      title: "Connected as @cooper_v2_bot",
      description: "Chat 12345 · Messages there and here are one conversation.",
    });
    expect(telegramStatusText({ name: "Cooper", telegram: { connected: true } }).description).toBe(
      "Press Link my Telegram to finish.",
    );
    const waits = { name: "Cooper", telegram: { connected: true } };
    expect(telegramStatusText(waits, "open").description).toBe(
      "Open the link and press Start in Telegram.",
    );
    // A service without one-time links binds the chat on the first /start.
    expect(telegramStatusText(waits, "start").description).toBe(
      "Send /start to your bot in Telegram to bind your chat.",
    );
  });

  it("a bot the service has no token for is not called connected", () => {
    const bot = { name: "Cooper", telegram: { connected: false, token_missing: true } };
    expect(telegramStatusText(bot)).toEqual({
      title: "Not connected",
      description: "Telegram can’t be connected to this bot yet.",
    });
    expect(describeTelegramCheck(bot, "Cooper")).toMatchObject({
      tone: "error",
      description: "Telegram can’t be connected to this bot yet.",
    });
  });

  it("guides the switch-over from the old bot", () => {
    expect(telegramLegacyText({ connected: false })).toBeNull();
    expect(telegramLegacyText({ connected: false, ...LEGACY })).toEqual({
      title: "@cooper_helper_bot running on box-395",
      description: "Keeps answering in parallel while you connect and test a new bot here.",
    });
    expect(
      telegramLegacyText({ connected: false, token_missing: true, ...LEGACY })?.description,
    ).toBe("Keeps answering in Telegram meanwhile.");
    expect(telegramLegacyText({ connected: true, ...LEGACY })?.description).toBe(
      "Running side by side. Once you confirm messages work here, pause the old bot on box-395 to finish switching over.",
    );
  });

  it("reports the connection test from a fresh read", () => {
    expect(describeTelegramCheck(undefined, "Cooper").tone).toBe("error");
    expect(
      describeTelegramCheck({ name: "Cooper", telegram: { connected: false } }, "Cooper"),
    ).toMatchObject({ tone: "error", title: "Telegram is not connected" });
    expect(
      describeTelegramCheck(
        { name: "Cooper", telegram: { connected: true, username: "@cooper_v2_bot" } },
        "Cooper",
      ),
    ).toEqual({
      tone: "attention",
      title: "Cooper is reachable",
      description: "Press Link my Telegram to finish.",
    });
    expect(
      describeTelegramCheck(
        {
          name: "Cooper",
          telegram: { connected: true, username: "@cooper_v2_bot", chat_id: "42" },
        },
        "Cooper",
      ),
    ).toEqual({
      tone: "ok",
      title: "@cooper_v2_bot is live",
      description: "Chat 42 is linked to Cooper.",
    });
  });
});

describe("the one-time link", () => {
  it("knows an older service and a bot without a name, in every form of the answer", () => {
    expect(telegramLinkRefusal(new Error("HTTP 404: NOT_FOUND"))).toBe("old_service");
    expect(telegramLinkRefusal(new FluidBotsConnectingError(404))).toBe("old_service");
    expect(telegramLinkRefusal(new Error('HTTP 409: {"error":"TELEGRAM_BOT_UNKNOWN"}'))).toBe(
      "username",
    );
    expect(telegramLinkRefusal(new Error('409: {"error":"TELEGRAM_BOT_UNKNOWN"}'))).toBe(
      "username",
    );
    expect(telegramLinkRefusal(new Error("HTTP 502"))).toBeNull();
    expect(telegramLinkRefusal(new Error("Bot service timed out"))).toBeNull();
  });

  it("opens Telegram and nothing else", () => {
    const url = "https://t.me/cooper_v2_bot?start=abc";
    expect(openableTelegramLink({ url })).toBe(url);
    expect(() => openableTelegramLink({ url: "javascript:alert(1)" })).toThrow();
    expect(() => openableTelegramLink({ url: "https://t.me.evil.test/x" })).toThrow();
  });
});
