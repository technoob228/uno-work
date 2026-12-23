/** Bot Settings → Telegram: linking the person's chat, against a service that gives one-time links. */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotProfile, BotTelegramBinding } from "../../uno2/types";

const { createTelegramLink, updateBot, service } = vi.hoisted(() => ({
  createTelegramLink: vi.fn<FluidBotsClient["createTelegramLink"]>(),
  updateBot: vi.fn<FluidBotsClient["updateBot"]>(),
  service: { telegram: undefined as BotTelegramBinding | undefined, reads: 0 },
}));

vi.mock("../../uno2/fluidBotsClient", async (original) => {
  const actual = await original<typeof import("../../uno2/fluidBotsClient")>();
  const demo = actual.createFluidBotsClient({ baseUrl: "" });
  const client: FluidBotsClient = {
    ...demo,
    createTelegramLink,
    updateBot,
    listBots: async () => {
      service.reads += 1;
      return (await demo.listBots()).map(({ telegram: _old, ...bot }) =>
        service.telegram ? { ...bot, telegram: service.telegram } : bot,
      );
    },
  };
  return { ...actual, getSharedFluidBotsClient: () => client };
});

const { BotTelegramSection } = await import("./BotSettingsSections");
const { useFluidBots } = await import("../../uno2/useUno2Data");

function Page() {
  const bot = (useFluidBots().data as readonly BotProfile[] | undefined)?.find(
    (item) => item.id === "cooper",
  );
  return bot ? <BotTelegramSection bot={bot} /> : null;
}

let queries: QueryClient;
const open = async (telegram: BotTelegramBinding | undefined) => {
  service.telegram = telegram;
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await render(
    <QueryClientProvider client={queries}>
      <Page />
    </QueryClientProvider>,
  );
  await expect.element(page.getByTestId("bot-telegram-status")).toBeVisible();
};

const WAITS: BotTelegramBinding = { connected: true, username: "@cooper_v2_bot" };
const press = () => userEvent.click(page.getByTestId("bot-telegram-link"));
const address = () => page.getByTestId("bot-telegram-link-open").element().getAttribute("href");

beforeEach(() => {
  service.reads = 0;
  updateBot.mockReset();
  createTelegramLink.mockReset();
  let codes = 0;
  createTelegramLink.mockImplementation(async () => {
    codes += 1;
    return {
      url: `https://t.me/cooper_v2_bot?start=code${codes}`,
      username: "cooper_v2_bot",
      expires_at: new Date(Date.now() + 900_000).toISOString(),
    };
  });
});

describe("no chat yet", () => {
  it("takes a one-time link on a press only, and keeps it out of the caches", async () => {
    await open(WAITS);
    await expect.element(page.getByText("Press Link my Telegram to finish.")).toBeVisible();
    await expect.element(page.getByTestId("bot-telegram-open")).not.toBeInTheDocument();
    expect(createTelegramLink).not.toHaveBeenCalled();

    await press();
    await expect.element(page.getByText("Works once, for 15 minutes")).toBeVisible();
    expect(address()).toBe("https://t.me/cooper_v2_bot?start=code1");
    expect(page.getByTestId("bot-telegram-link-open").element().getAttribute("target")).toBe(
      "_blank",
    );

    await userEvent.click(page.getByTestId("bot-telegram-link-new"));
    await vi.waitFor(() => expect(address()).toBe("https://t.me/cooper_v2_bot?start=code2"));
    const kept = [
      ...queries.getQueryCache().getAll(),
      ...queries.getMutationCache().getAll(),
    ].map((entry) => entry.state);
    expect(JSON.stringify(kept)).not.toContain("start=code");
  });

  it("back from Telegram the bot is linked by itself", async () => {
    await open(WAITS);
    await press();
    await expect.element(page.getByTestId("bot-telegram-link-open")).toBeVisible();
    service.telegram = { ...WAITS, chat_id: "42" };
    window.dispatchEvent(new Event("focus"));
    await expect.element(page.getByText(/^Chat 42/)).toBeVisible();
    await expect.element(page.getByTestId("bot-telegram-link-open")).not.toBeInTheDocument();
    await expect.element(page.getByText("Link another Telegram")).toBeVisible();
  });

  it("an older service: /start and the plain link, as before, without an error", async () => {
    createTelegramLink.mockRejectedValue(new Error('HTTP 404: {"error":"NOT_FOUND"}'));
    await open(WAITS);
    await press();
    await expect
      .element(page.getByText("Send /start to your bot in Telegram to bind your chat."))
      .toBeVisible();
    expect(page.getByTestId("bot-telegram-open").element().getAttribute("href")).toBe(
      "https://t.me/cooper_v2_bot",
    );
    await expect.element(page.getByTestId("bot-telegram-link")).not.toBeInTheDocument();
  });

  it("the service doesn't know the bot's name: asks for it", async () => {
    createTelegramLink.mockRejectedValue(new Error('HTTP 409: {"error":"TELEGRAM_BOT_UNKNOWN"}'));
    updateBot.mockImplementation(async (_id, patch) => {
      service.telegram = patch.telegram as BotTelegramBinding;
      return { id: "cooper", name: "Cooper", telegram: service.telegram } as BotProfile;
    });
    await open({ connected: true });
    await press();
    await expect
      .element(page.getByText("Add the bot’s username, then try again."))
      .toBeVisible();
    await userEvent.type(page.getByTestId("bot-telegram-username"), "cooper_v2_bot");
    await userEvent.click(page.getByTestId("bot-telegram-connect"));
    await expect.element(page.getByText("Connected as @cooper_v2_bot")).toBeVisible();
    expect(updateBot).toHaveBeenCalledWith("cooper", {
      telegram: { connected: true, username: "@cooper_v2_bot" },
    });
    await expect.element(page.getByTestId("bot-telegram-form")).not.toBeInTheDocument();
    await expect.element(page.getByTestId("bot-telegram-link")).toBeVisible();
  });
});

describe("a chat is linked", () => {
  it("links another one quietly; the old one stays until the link is opened", async () => {
    await open({ ...WAITS, chat_id: "42" });
    await expect.element(page.getByTestId("bot-telegram-open")).toBeVisible();
    await expect.element(page.getByText("Link another Telegram")).toBeVisible();
    await press();
    await vi.waitFor(() => expect(address()).toBe("https://t.me/cooper_v2_bot?start=code1"));
    await expect.element(page.getByText(/^Chat 42/)).toBeVisible();
  });
});

describe("the service has no token for the bot", () => {
  it("says so, and offers neither the form nor a link", async () => {
    await open({ connected: false, username: "@cooper_v2_bot", token_missing: true });
    await expect
      .element(page.getByText("Telegram can’t be connected to this bot yet."))
      .toBeVisible();
    for (const id of ["bot-telegram-form", "bot-telegram-link", "bot-telegram-open"]) {
      await expect.element(page.getByTestId(id)).not.toBeInTheDocument();
    }
  });
});
