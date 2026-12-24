import { describe, expect, it } from "vitest";

import { FluidBotsConnectingError } from "../../uno2/fluidBotsClient";
import type { BotChoiceCard } from "../../uno2/types";
import {
  botNamed,
  computerText,
  createInputOf,
  createProblem,
  preparedBot,
  projectsOf,
} from "./preparedBot.logic";

const card = (bot: object, kind = "create_bot"): BotChoiceCard => ({
  kind: "choice",
  id: "card_1",
  question: "Создать бота Garden?",
  options: [
    { label: "Создать", value: "create_bot", recommended: true },
    { label: "Не надо", value: "cancel" },
  ],
  meta: { kind, bot } as NonNullable<BotChoiceCard["meta"]>,
});
const garden = {
  name: "Garden",
  role: "Планировщик сада",
  instruction: "Ведёшь разработку.",
  projects: ["garden"],
  project_titles: ["GardenPlan"],
};
const account = [
  { ref: "garden", title: "Garden site", team: null },
  { ref: "family-money", title: "Family money", team: null },
];
const defaults = { emoji: "avatar:fox", routing_rules: [] };
/** The projects that would go out for a card asking for these. */
const sent = (projects: unknown, list: typeof account | null = account) => {
  const c = card({ ...garden, projects });
  const bot = preparedBot(c)!;
  return createInputOf(c, bot, projectsOf(bot, list), defaults).projects;
};

describe("preparedBot", () => {
  it("has the owner's own computers by name, as the card says", () => {
    const c = card({ ...garden, allowed_computers: ["computer:99"] });
    const bot = preparedBot(c)!;
    const laptop = { id: "7", name: "Laptop", botExecEnabled: true, botAllowedFolders: [] };
    const input = createInputOf(c, bot, projectsOf(bot, account), defaults, [laptop]);
    expect(input.allowed_computers).toEqual(["ephemeral", "spark", "computer:7"]);
    expect(input.personal_mac_ids).toEqual(["computer:7"]);
    expect(createInputOf(c, bot, projectsOf(bot, account), defaults, []).allowed_computers).toEqual(
      ["ephemeral", "spark"],
    );
    expect(computerText("en", laptop)).toEqual({
      label: "Reads on Laptop",
      folders: "No open folders yet. The bot asks for each one.",
    });
    const opened = { ...laptop, botAllowedFolders: ["~/work"] };
    expect(computerText("en", opened).folders).toBe("Open folders: ~/work");
    // Whole home ~ is shown in words, not as a bare tilde.
    expect(computerText("ru", { ...laptop, botAllowedFolders: ["~"] }).folders).toBe(
      "Открыта вся домашняя папка",
    );
    expect(computerText("en", { ...laptop, botAllowedFolders: ["~"] }).folders).toBe(
      "Whole home folder is open",
    );
    expect(computerText("en", { ...laptop, botAllowedFolders: ["~", "/Volumes/Data"] }).folders).toBe(
      "Open folders: whole home folder, /Volumes/Data",
    );
    // Bots are switched off there: nothing is open, whatever is written.
    expect(computerText("ru", { ...opened, botExecEnabled: false }).folders).toBe(
      "Открытых папок нет. К каждой бот попросит доступ.",
    );
  });

  it("creates exactly what the card shows: one project, the cloud, nothing else", () => {
    const c = card({
      ...garden,
      allowed_computers: ["*"],
      connectors: ["gmail"],
      allowed_secrets: { garden: ["KEY"] },
      routing_rules: [{ match: "*" }],
    });
    const bot = preparedBot(c)!;
    expect(createInputOf(c, bot, projectsOf(bot, account), defaults)).toEqual({
      ...defaults,
      name: "Garden",
      role: "Планировщик сада",
      instruction: "Ведёшь разработку.",
      projects: ["garden"],
      allowed_computers: ["ephemeral", "spark"],
      connectors: [],
      worker_tier: "coder",
      start_onboarding: true,
      lang: "ru",
      idempotency_key: "card-card_1",
    });
  });

  it("sends only the account's own projects, never all of them", () => {
    expect(sent(["*"])).toEqual([]);
    expect(sent([" * ", "\u200b*", "garden"])).toEqual(["garden"]);
    expect(sent([])).toEqual([]);
    expect(sent(undefined)).toEqual([]);
    expect(sent("*")).toEqual([]);
    expect(sent(["unknown"])).toEqual([]);
    expect(sent(["garden"], null)).toEqual([]);
    expect(sent(["garden"], [{ ...account[0]!, team: "acme" as unknown as null }])).toEqual([]);
  });

  it("names projects by the account, not by the card, and tells which weren't found", () => {
    const bot = preparedBot(
      card({ ...garden, projects: ["family-money", "x"], project_titles: ["Weather", "Y"] }),
    )!;
    expect(projectsOf(bot, account)).toEqual({
      found: [{ ref: "family-money", title: "Family money" }],
      unknown: ["x"],
    });
  });

  it("keeps the name and the role to one visible line", () => {
    const bot = preparedBot(
      card({ ...garden, name: "Gar\u202eden\n\n\n!", role: "a\n".repeat(400) }),
    )!;
    expect(bot.name).toBe("Gar den !");
    expect(bot.role.length).toBeLessThanOrEqual(120);
    expect(bot.role).not.toContain("\n");
  });

  it("is nothing without a name or on another card", () => {
    expect(preparedBot(card({ role: "x" }))).toBeNull();
    expect(preparedBot(card({ ...garden, name: "\u200b " }))).toBeNull();
    expect(preparedBot(card(garden, "grant_secrets"))).toBeNull();
  });
});

describe("botNamed", () => {
  it("finds a bot of the same name whatever the case and the spaces", () => {
    const bots = [{ name: "Garden Plan" }, { name: "Ёж" }];
    expect(botNamed(bots, "garden-plan")).toBe(bots[0]);
    expect(botNamed(bots, "еж")).toBe(bots[1]);
    expect(botNamed(bots, "Garden")).toBeUndefined();
    expect(botNamed([{ name: "🦊" }], "🐻")).toBeUndefined();
  });
});

describe("createProblem", () => {
  it("tells apart what the person can act on", () => {
    expect(createProblem(new Error('HTTP 500: {"error":"KV_DOWN"}'))).toBe("failed");
    expect(createProblem(new Error('HTTP 403: {"error":"WORK_INTERFACE_ONLY"}'))).toBe("refused");
    expect(createProblem(new Error('HTTP 409: {"error":"IDEMPOTENCY_IN_PROGRESS"}'))).toBe("busy");
    expect(createProblem(new Error("Can't reach bot service"))).toBe("offline");
    expect(createProblem(new FluidBotsConnectingError(null))).toBe("offline");
    expect(createProblem(new FluidBotsConnectingError(401))).toBe("signIn");
  });
});
