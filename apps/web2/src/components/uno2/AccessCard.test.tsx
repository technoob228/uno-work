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
const html = (c: BotChoiceCard, signIn = true) =>
  renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      <BotCards
        cards={[c]}
        onChoose={async () => undefined}
        {...(signIn ? { onOpenAiSettings: () => undefined } : {})}
      />
    </QueryClientProvider>,
  );

describe("AccessCard", () => {
  it("draws the computer in the app's own words, with the folders and who else sees them", () => {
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
    expect(out).toContain("~/docs, ~/work");
    expect(out).toContain("Money");
    expect(out).toContain("SSH keys");
    expect(out).not.toContain("own words");
    expect(out).not.toContain("Free money");
    expect(out).not.toContain("access-card-folder");
  });

  it("asks for a folder when the bot named none", () => {
    state.computers = [
      { id: "7", name: "Laptop", botExecEnabled: false, botAllowedFolders: [], localPolicy: null },
    ];
    const out = html(card({ need: "own_computer", folders: [] }));
    expect(out).toContain("access-card-folder");
    expect(out).toMatch(/<button[^>]*disabled=""[^>]*data-testid="access-card-allow"/);
  });

  it("leads to the sign-in where there is somewhere to go, and says where it is elsewhere", () => {
    expect(html(card({ need: "subscription" }))).toContain("access-card-sign-in");
    const quick = html(card({ need: "subscription" }), false);
    expect(quick).not.toContain("access-card-sign-in");
    expect(quick).toContain("Settings, AI");
  });

  it("a project stays an ordinary choice, an answered card is one line", () => {
    expect(html(card({ need: "project" }))).toContain("bot-choice-card-access-a1");
    const done = html(card({ need: "own_computer" }, { selected: "allow_access" }));
    expect(done).toContain("The computer “Laptop” is open");
    expect(done).not.toContain("access-card-allow");
  });
});
