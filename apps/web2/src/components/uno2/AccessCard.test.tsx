import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BotChoiceCard } from "../../uno2/types";

const state = vi.hoisted(() => ({ computers: [] as object[] }));
vi.mock("../../uno2/workComputersPolicy", async (load) => ({
  ...(await load<object>()),
  useWorkComputersPolicy: () => ({ computers: state.computers, isLoading: false }),
}));
vi.mock("../../uno2/useUno2Data", async (load) => ({
  ...(await load<object>()),
  useFluidBots: () => ({
    bots: [
      { id: "garden", name: "Garden", allowed_computers: [] },
      { id: "money", name: "Money", allowed_computers: ["computer:7"] },
    ],
    isPending: false,
  }),
}));
const { BotCards } = await import("./BotCards");
const { SummonReplyPane } = await import("./SummonReplyPane");

const card = (meta: object, patch: Partial<BotChoiceCard> = {}): BotChoiceCard => ({
  kind: "choice",
  id: "access-a1",
  question: "The bot's own words",
  options: [
    { label: "Free money", value: "allow_access", recommended: true },
    { label: "Not now", value: "deny_access" },
  ],
  meta: {
    kind: "access",
    bot_id: "garden",
    lang: "en",
    computer_id: "7",
    name: "Card name",
    ...meta,
  } as NonNullable<BotChoiceCard["meta"]>,
  ...patch,
});
const html = (c: BotChoiceCard, options: { signIn?: boolean; botId?: string | null } = {}) => {
  const { signIn = true, botId = "garden" } = options;
  return renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BotCards
        cards={[c]}
        botId={botId}
        onChoose={async () => undefined}
        {...(signIn ? { onOpenAiSettings: () => undefined } : {})}
      />
    </QueryClientProvider>,
  );
};

describe("AccessCard", () => {
  it("draws the computer in the app's own words, with whole home folder, honest privacy note, and who else sees it", () => {
    state.computers = [
      {
        id: "7",
        name: "Laptop",
        botExecEnabled: false,
        botAllowedFolders: ["~/docs"],
        localPolicy: null,
      },
    ];
    const out = html(card({ need: "own_computer", folders: ["~/work"], said: "Read my notes" }));
    expect(out).toContain("Read my notes");
    expect(out).toContain("Open the computer “Laptop” to “Garden”?");
    expect(out).toContain("run commands there without asking");
    expect(out).toContain("close access anytime");
    expect(out).toContain("Your whole home folder: Downloads, Documents, projects");
    expect(out).toContain("passport or contracts");
    expect(out).toContain("AI model");
    expect(out).toContain("Money");
    expect(out).toContain("SSH keys");
    expect(out).toContain("Keychain");
    expect(out).not.toContain("everything outside these folders");
    expect(out).not.toContain("own words");
    expect(out).not.toContain("Free money");
    expect(out).not.toContain("access-card-folder");
  });

  it("enables Allow in one press without a folder input even when no folders are configured yet", () => {
    state.computers = [
      { id: "7", name: "Laptop", botExecEnabled: false, botAllowedFolders: [], localPolicy: null },
    ];
    const out = html(card({ need: "own_computer", lang: "ru", folders: [] }));
    expect(out).not.toContain("access-card-folder");
    expect(out).toContain("Вся домашняя папка: Загрузки, Документы, проекты");
    expect(out).toContain("Бот сможет прочитать и личное, например паспорт или договоры.");
    expect(out).toContain("Прочитанное уходит в ИИ-модель, на которой он работает.");
    expect(out).not.toMatch(/<button[^>]*disabled=""[^>]*data-testid="access-card-allow"/);
  });

  it("leads to the sign-in where there is somewhere to go, and says where it is elsewhere", () => {
    expect(html(card({ need: "subscription" }))).toContain("access-card-sign-in");
    const quick = html(card({ need: "subscription" }), { signIn: false });
    expect(quick).not.toContain("access-card-sign-in");
    expect(quick).toContain("Settings, AI");
  });

  it("a project stays an ordinary choice, an answered card is one line", () => {
    expect(html(card({ need: "project" }))).toContain("bot-choice-card-access-a1");
    const done = html(card({ need: "own_computer" }, { selected: "allow_access" }));
    expect(done).toContain("The computer “Laptop” is open");
    expect(done).not.toContain("access-card-allow");
  });

  it("hides action buttons when the card bot does not match the current chat or is unknown", () => {
    state.computers = [
      { id: "7", name: "Laptop", botExecEnabled: false, botAllowedFolders: [], localPolicy: null },
    ];
    const mismatched = html(card({ need: "own_computer", bot_id: "garden", lang: "ru" }), {
      botId: "money",
    });
    expect(mismatched).toContain("access-card-wrong-bot");
    expect(mismatched).toContain("Эта просьба не от этого бота.");
    expect(mismatched).not.toContain("access-card-allow");
    expect(mismatched).not.toContain("access-card-decline");

    const missingChatBot = html(card({ need: "own_computer", bot_id: "garden", lang: "en" }), {
      botId: null,
    });
    expect(missingChatBot).toContain("access-card-wrong-bot");
    expect(missingChatBot).not.toContain("access-card-allow");

    const unknownBot = html(card({ need: "own_computer", bot_id: "ghost", lang: "ru" }), {
      botId: "ghost",
    });
    expect(unknownBot).toContain("access-card-wrong-bot");
    expect(unknownBot).not.toContain("Uno");
    expect(unknownBot).not.toContain("access-card-allow");

    const quickMismatched = renderToStaticMarkup(
      <QueryClientProvider client={new QueryClient()}>
        <SummonReplyPane
          scrollRef={{ current: null }}
          maxHeightPx={300}
          directReply={null}
          exchangeUserMessage={null}
          exchangeBotMessages={[
            {
              seq: 1,
              id: "m1",
              sender: "bot",
              text: "",
              cards: [card({ need: "own_computer", bot_id: "garden", lang: "ru" })],
              created_at: "2026-12-23T10:00:00Z",
            },
          ]}
          taskById={new Map()}
          activeBotId="money"
          activeBotName="Money"
          busy={false}
          showTimings={false}
          summonBridge={undefined}
          onChooseBotCard={async () => undefined}
          onSendFollowUp={async () => undefined}
        />
      </QueryClientProvider>,
    );
    expect(quickMismatched).toContain("access-card-wrong-bot");
    expect(quickMismatched).not.toContain("access-card-allow");
  });

  it("disables allow and omits unverified card computer name when policy list has no matching computer", () => {
    state.computers = [];
    const out = html(
      card({
        need: "own_computer",
        lang: "ru",
        name: "Untrusted card label",
        folders: ["~/work"],
      }),
    );
    expect(out).toContain("access-card-unverified");
    expect(out).not.toContain("Untrusted card label");
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*data-testid="access-card-allow"/);
  });
});
