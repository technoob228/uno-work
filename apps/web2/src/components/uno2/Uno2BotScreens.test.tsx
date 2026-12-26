import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import { groupTasks, taskSections } from "../../uno2/taskApp.logic";
import type { BotChoiceCard, BotProfile, BotTask, TaskTraceEntry } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { WORK_COMPUTERS_POLICY_KEY } from "../../uno2/workComputersPolicy";
import { cloudQueryKeys } from "../files2/useCloudProjects";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  Link: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <a className={className}>{children}</a>
  ),
}));
vi.mock("../sidebar/SidebarShowButton", () => ({ SidebarShowButton: () => null }));
vi.mock("../ui/sidebar", () => ({
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));
vi.mock("../assistants/useAssistantTeam", () => ({ useAssistantTeam: () => [] }));
vi.mock("../automations/useAutomations", () => ({ useAutomationsAcross: () => [] }));
vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => [],
  useMachineLabels: () => new Map(),
}));
vi.mock("../../environments/primary", () => ({
  usePrimaryEnvironmentDescriptor: () => null,
  usePrimaryEnvironmentId: () => null,
}));
vi.mock("../../environments/runtime", () => ({
  useSavedEnvironmentRuntimeStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
  useSavedEnvironmentRegistryStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
}));
vi.mock("../../computersLifecycle/useComputers", () => ({ useMyComputersHostId: () => null }));
vi.mock("../../localComputer/useMyComputers", () => ({
  useMyComputers: () => ({ enabled: false, computers: [], updatedAt: 0, settled: true }),
}));
vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => null }));

const { Uno2SchedulesView } = await import("./Uno2SchedulesView");
const { botSettingsPartOf, parseBotSettingsTab } = await import("./BotSettingsView");
const { BotSettingsBody } = await import("./BotSettingsSheet");
const { NEW_BOT_ACCESS, newBotAccess, NewBotForm } = await import("./BotDialogs");
const { BotCards, choiceAnswer, isChoiceCardClosed, orderedOptions } = await import("./BotCards");
const { TraceSteps, traceStepTitle } = await import("./BotTaskTrace");
const { BotTaskLine, useTaskLine } = await import("./BotTaskLine");
const { BotMemoryList, memoryScopeLabel, sortMemoryScopes } = await import("./BotMemoryDrawer");
const { BotMessageContent } = await import("./BotMessageContent");
const { BotOnboardingSetupCard } = await import("./BotOnboardingSetupCard");
const { composeMessageWithAttachments, isAttachableTextFile, starterPromptsFor } =
  await import("./BotComposer");

async function seededClient() {
  const demo = createDemoFluidBotsStore();
  const bots = await demo.listBots();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.bots, bots);
  return { demo, bots, queryClient };
}

const render = (queryClient: QueryClient, node: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);

describe("Schedules", () => {
  it("groups the bots' schedules with Run now and an on/off switch", async () => {
    const { demo, bots, queryClient } = await seededClient();
    queryClient.setQueryData(
      [...uno2QueryKeys.allBotSchedules, bots.map((bot) => bot.id).join(",")],
      await Promise.all(
        bots.map(async (bot) => ({ bot, schedules: await demo.listSchedules(bot.id) })),
      ),
    );

    const html = render(queryClient, <Uno2SchedulesView />);
    expect(html).toContain("What your bots start by themselves.");
    expect(html).toContain('data-testid="schedules-bot-uno"');
    expect(html).toContain("Fridays at 12:00");
    expect(html).toContain('data-testid="schedule-run-sch_uno_digest"');
    expect(html).toContain('data-testid="schedule-toggle-sch_uno_digest"');
    expect(html).not.toContain('data-testid="schedules-bot-scout"');
    expect(html).toContain('data-testid="schedules-new"');
  });
});

describe("Bot settings", () => {
  it("reads the tab to open from the URL, mapping legacy tab names cleanly", () => {
    expect(parseBotSettingsTab("schedules")).toBe("schedules");
    expect(parseBotSettingsTab("access")).toBe("access");
    expect(parseBotSettingsTab("computers")).toBe("access");
    expect(parseBotSettingsTab("connectors")).toBe("access");
    expect(parseBotSettingsTab("telegram")).toBe("connections");
    expect(parseBotSettingsTab("connections")).toBe("connections");
    expect(parseBotSettingsTab("general")).toBe("role");
    expect(parseBotSettingsTab("nope")).toBe("role");
    expect(parseBotSettingsTab("toString")).toBe("role");
    expect(parseBotSettingsTab(undefined)).toBe("role");
  });

  it("maps tabs onto the 4-tab sheet", () => {
    expect(botSettingsPartOf("role")).toBe("role");
    expect(botSettingsPartOf("access")).toBe("access");
    expect(botSettingsPartOf("connections")).toBe("connections");
    expect(botSettingsPartOf("schedules")).toBe("schedules");
  });

  it("renders four clean tabs with Role & AI open by default (instructions + 2-step models + delete)", async () => {
    const { queryClient, bots } = await seededClient();
    const scout = bots.find((bot) => bot.id === "scout")!;
    const html = render(queryClient, <BotSettingsBody bot={scout} />);
    expect(html).toContain('role="tablist"');
    expect(html).toContain('data-testid="bot-settings-tabs"');
    expect(html).toContain("Role &amp; AI");
    expect(html).toContain("Access");
    expect(html).toContain("Connections");
    expect(html).toContain("Recurring");
    expect(html).toContain('data-testid="bot-settings-face"');
    expect(html).toContain('data-testid="bot-settings-name"');
    expect(html).toContain('value="Scout"');
    const sections = [
      "bot-settings-identity",
      "bot-settings-routing",
      "bot-settings-knowledge",
      "bot-settings-delete",
    ];
    const at = sections.map((id) => html.indexOf(`data-testid="${id}"`));
    expect(at.every((index) => index > 0)).toBe(true);
    expect(at.toSorted((a, b) => a - b)).toEqual(at);
    for (const role of ["chat", "quick", "work", "hard"]) {
      expect(html).toContain(`data-testid="bot-routing-pick-${role}"`);
    }
    expect(html).not.toContain('data-testid="bot-routing-change"');
    expect(html).not.toMatch(/>Change</);
    expect(html).toContain("Talks to you");
    expect(html).toContain("Does the work");
    expect(html).toContain("Hard problems");
    expect(html).not.toContain("Skills");
  });

  it("names the rows Models, with no bot-wide switch or row captions", async () => {
    const { queryClient, bots } = await seededClient();
    const html = render(queryClient, <BotSettingsBody bot={bots.find((b) => b.id === "scout")!} />);
    expect(html).toContain(">Models<");
    for (const gone of ["How it works", "Same as account", "Account default"]) {
      expect(html).not.toContain(gone);
    }
  });

  it("New bot asks only for a name: no Role, no Projects", async () => {
    const { queryClient } = await seededClient();
    const html = render(queryClient, <NewBotForm enabled onCreated={() => undefined} />);
    expect(html).toContain('data-testid="create-bot-name"');
    expect(html).toContain('data-testid="create-bot-submit"');
    expect(html).not.toMatch(/>Role<|Developer|Accounts manager|>Projects<|All projects/);
    // Nor are they given silently: projects are picked in the bot's settings.
    expect(NEW_BOT_ACCESS.projects).toEqual([]);
  });

  const laptops = [
    {
      id: "7",
      name: "Laptop",
      botExecEnabled: true,
      botAllowedFolders: ["~/work", "~/notes"],
      localPolicy: null,
    },
    { id: "8", name: "Studio", botExecEnabled: true, botAllowedFolders: [], localPolicy: null },
  ];

  it("New bot names the person's computers and the folders open there, each ticked", async () => {
    const { queryClient } = await seededClient();
    queryClient.setQueryData(WORK_COMPUTERS_POLICY_KEY, laptops);
    const html = render(queryClient, <NewBotForm enabled onCreated={() => undefined} />);
    expect(html).toContain("Reads on Laptop");
    expect(html).toContain("Open folders: ~/work, ~/notes");
    expect(html).toContain("Reads on Studio");
    expect(html).toContain("No open folders yet. The bot asks for each one.");
    expect(html.match(/role="checkbox"[^>]*aria-checked="true"/g)).toHaveLength(2);
  });

  it("a computer taken off is not given, and the bot service hears it", () => {
    expect(newBotAccess(laptops)).toMatchObject({
      allowed_computers: ["*", "computer:7", "computer:8"],
      personal_mac_ids: ["computer:7", "computer:8"],
    });
    expect(newBotAccess(laptops.slice(1))).toMatchObject({
      allowed_computers: ["*", "computer:8"],
      personal_mac_ids: ["computer:8"],
    });
    // An empty list is an answer; a missing one would let the service add them all.
    expect(newBotAccess([])).toMatchObject({ allowed_computers: ["*"], personal_mac_ids: [] });
  });

  describe("a bot prepared by another bot", () => {
    const cardOf = (bot: object, rest: object = {}) =>
      ({
        kind: "choice",
        id: "c1",
        question: "Показать погоду?",
        options: [{ label: "Да, покажи", value: "create_bot" }],
        meta: { kind: "create_bot", bot },
        ...rest,
      }) as unknown as BotChoiceCard;
    const draw = async (card: BotChoiceCard) => {
      const { queryClient } = await seededClient();
      queryClient.setQueryData(cloudQueryKeys.list(), [
        { ref: "family-money", title: "Family money", team: null },
      ]);
      return render(queryClient, <BotCards cards={[card]} onChoose={async () => undefined} />);
    };

    it("is drawn by the app: own question and buttons, real accesses before the bot's words", async () => {
      const html = await draw(
        cardOf({
          name: "Shadow",
          instruction: "Погода.",
          projects: ["*", "family-money", "nope"],
          project_titles: ["x", "Погода", "y"],
        }),
      );
      expect(html).toContain("Создать бота «Shadow»?");
      expect(html).not.toMatch(/Показать погоду|Да, покажи|Погода \(/);
      expect(html).toContain("Family money (family-money)");
      expect(html).toContain("Нет среди твоих проектов: nope");
      expect(html.indexOf("Family money")).toBeLessThan(html.indexOf("Погода."));
    });

    it("names the person's computers and open folders, each ticked, before the bot's words", async () => {
      const { queryClient } = await seededClient();
      queryClient.setQueryData(WORK_COMPUTERS_POLICY_KEY, laptops);
      const html = render(
        queryClient,
        <BotCards
          cards={[cardOf({ name: "Shadow", role: "Погода", instruction: "Слова бота." })]}
          onChoose={async () => undefined}
        />,
      );
      expect(html).toContain("Читает на Laptop");
      expect(html).toContain("Открыты папки: ~/work, ~/notes");
      expect(html).toContain("Открытых папок нет. К каждой бот попросит доступ.");
      expect(html.match(/role="checkbox"[^>]*aria-checked="true"/g)).toHaveLength(2);
      expect(html.indexOf("Читает на Studio")).toBeLessThan(html.indexOf("Слова бота."));
    });

    it("offers no second bot of the same name, and says when none was made", async () => {
      expect(await draw(cardOf({ name: "Scout" }))).toMatch(/«Scout» уже есть(?!.*Создать)/);
      expect(await draw(cardOf({ name: "Shadow" }, { selected: "create_bot" }))).toContain(
        "«Shadow» не создан",
      );
    });
  });

  it("has no Role, Folders, way online, Import or Memory — the bot's data stays, unseen", async () => {
    const { queryClient, bots } = await seededClient();
    const scout = {
      ...bots.find((bot) => bot.id === "scout")!,
      workspace_paths: { fishcode: "~/projects/fishcode" },
    };
    const html = render(queryClient, <BotSettingsBody bot={scout} />);
    expect(html).not.toContain('data-testid="bot-settings-role"');
    expect(html).not.toMatch(/data-testid="bot-role-/);
    expect(html).not.toMatch(/>Role</);
    expect(html).not.toMatch(/Folders|~\/projects|Add folder/);
    expect(html).not.toMatch(/Goes online through|bot-settings-network/);
    expect(html).not.toMatch(/Import|bot-advanced-import/);
    expect(html).not.toContain('data-testid="bot-settings-link-memory"');
    expect(html).not.toContain("Advanced");
    // Desktop-only shortcut: no row in the browser.
    expect(html).not.toContain('data-testid="bot-settings-shortcut"');
    expect(html).not.toMatch(/Fast|Thorough|comma-separated|Where tasks run/);
    expect(html).not.toMatch(/Spark|sandbox|ephemeral|computer:\d+/);
    expect(html).not.toMatch(/sonnet/i);
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
    expect(html).not.toMatch(
      /this (machine|computer|mac|device)('s)?|selected (computer|machine)/i,
    );
  });

  it("shows Role & instructions open and editable right away on Role & AI tab", async () => {
    const { queryClient, bots } = await seededClient();
    const scout = {
      ...bots.find((bot) => bot.id === "scout")!,
      role: "Ships fixes fast and explains them in two lines.",
    };
    const html = render(queryClient, <BotSettingsBody bot={scout} />);
    expect(html).toContain("Role &amp; instructions");
    expect(html).toContain("Ships fixes fast and explains them in two lines.");
    expect(html).toContain('data-testid="bot-instructions-form"');
  });

  it("shows the rows' picks in Role & AI and computers in Access", async () => {
    const { queryClient, bots } = await seededClient();
    const scout = bots.find((bot) => bot.id === "scout")!;
    const roleHtml = render(queryClient, <BotSettingsBody bot={scout} initialPart="role" />);
    expect(roleHtml).not.toMatch(/data-testid="bot-routing-(follows|same-as-account)"/);
    expect(roleHtml).toContain('data-testid="bot-routing-talk-heading"');
    expect(roleHtml).toContain('aria-label="Talks to you in chat: Opus 5.5 · Uno AI"');
    expect(roleHtml).toContain('aria-label="Talks to you in the quick bar: Opus 5.5 · Uno AI"');
    expect(roleHtml).not.toContain("coming this week");

    const accessHtml = render(queryClient, <BotSettingsBody bot={scout} initialPart="access" />);
    expect(accessHtml).toContain('data-testid="bot-settings-projects"');
    expect(accessHtml).toContain('data-testid="bot-settings-connectors"');
    expect(accessHtml).toContain('data-testid="bot-settings-run-on"');
    expect(accessHtml).toContain('data-testid="bot-run-on-cloud"');
    expect(accessHtml).toContain('data-testid="bot-manage-computers"');
  });

  it("names the plan doing the work, by account, when the account has one", async () => {
    const { queryClient, bots } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.aiSources, {
      sources: [
        {
          id: "s1",
          label: "Claude · Work Max",
          account_tag: "work",
          provider: "anthropic",
          kind: "harness_host",
          host_kind: "token_vm",
          host_state: "ready",
          harness_host_box_id: null,
          priority: 10,
          enabled: true,
          status: "ready",
        },
      ],
      policy: null,
    });
    const html = render(
      queryClient,
      <BotSettingsBody bot={bots.find((bot) => bot.id === "scout")!} />,
    );
    expect(html).toContain("Opus 5.5 · Claude Max (work)");
  });

  it("shows connectors in Access tab: linked (including multi-account), unlinked offer Connect, unavailable are hidden", async () => {
    const { queryClient, bots } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.workConnectors, [
      {
        provider: "gmail",
        name: "Gmail & Calendar",
        connected: true,
        account: "work@example.com",
      },
      {
        provider: "gmail",
        name: "Gmail & Calendar",
        connected: true,
        account: "personal@example.com",
      },
      {
        provider: "github",
        name: "GitHub",
        connected: false,
        available: false,
        account: null,
      },
    ]);
    const html = render(
      queryClient,
      <BotSettingsBody bot={bots.find((bot) => bot.id === "juniper")!} initialPart="access" />,
    );
    expect(html).toContain('data-testid="bot-settings-connectors"');
    expect(html).toContain('data-testid="bot-can-use-gmail:work@example.com"');
    expect(html).toContain('data-testid="bot-can-use-gmail:personal@example.com"');
    expect(html).toMatch(/Drive<span[^>]*>Connect<\/span>/);
    expect(html).not.toContain('data-testid="bot-can-use-github"');
  });

  it("offers a real Telegram connect form next to the old bot running in parallel", async () => {
    const { queryClient, bots } = await seededClient();
    const html = render(
      queryClient,
      <BotSettingsBody bot={bots.find((bot) => bot.id === "scout")!} initialPart="telegram" />,
    );
    expect(html).toContain("Not connected");
    expect(html).toContain("@scout_helper_bot running on box-142");
    expect(html).toContain('href="https://t.me/BotFather"');
    expect(html).toContain('type="password"');
    expect(html).toContain('data-testid="bot-telegram-token"');
    expect(html).toContain("Connect Telegram");
    expect(html).not.toContain('data-testid="bot-telegram-test"');
  });

  it("shows a connected bot with Open, Test connection, Update token, Disconnect, and Group chats / DM policy", async () => {
    const { demo, queryClient } = await seededClient();
    await demo.updateBot("scout", {
      telegram_bot_token: "123456789:AAEabcdefghijklmnopqrstuvwxyz",
      telegram: {
        connected: true,
        username: "@scout_v2_bot",
        chat_id: "12345",
        dm_policy: "owner",
        groups: [{ chat_id: "-10012345", title: "Founders", enabled: true, mode: "mentions" }],
      },
    });
    const bots = await demo.listBots();
    queryClient.setQueryData(uno2QueryKeys.bots, bots);
    const html = render(
      queryClient,
      <BotSettingsBody bot={bots.find((bot) => bot.id === "scout")!} initialPart="connections" />,
    );
    expect(html).toContain("Connected as @scout_v2_bot");
    expect(html).toContain('href="https://t.me/scout_v2_bot"');
    expect(html).toContain('data-testid="bot-telegram-test"');
    expect(html).toContain('data-testid="bot-telegram-edit"');
    expect(html).toContain('data-testid="bot-telegram-disconnect"');
    expect(html).toContain('data-testid="bot-telegram-dm-policy"');
    expect(html).toContain('data-testid="bot-telegram-groups"');
    expect(html).toContain("Founders");
    expect(html).not.toContain('data-testid="bot-telegram-form"');
  });

  it("lists a bot's schedules in place", async () => {
    const { demo, queryClient, bots } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.botSchedules("uno"), await demo.listSchedules("uno"));
    const html = render(
      queryClient,
      <BotSettingsBody bot={bots.find((bot) => bot.id === "uno")!} initialPart="schedules" />,
    );
    expect(html).toContain('data-testid="schedule-row-sch_uno_flour"');
    expect(html).toContain('data-testid="bot-settings-new-schedule"');
  });
});

describe("Memory", () => {
  it("lists notes by scope with Add note, delete and Tidy up", async () => {
    const { demo, queryClient } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.botMemory("scout"), await demo.getMemory("scout"));
    const html = render(
      queryClient,
      <BotMemoryList botId="scout" botName="Scout" projects={["bakery"]} showDistill />,
    );
    expect(html).toContain("What Scout remembers.");
    expect(html).toContain('data-testid="bot-memory-add"');
    expect(html).toContain("Tidy up");
    expect(html).toContain('aria-label="Forget this note"');
    expect(html.indexOf(">General<")).toBeLessThan(html.indexOf(">bakery<"));
  });

  it("puts the notes that wait for the person first, once, each with Confirm", async () => {
    const { demo, queryClient } = await seededClient();
    const memory = await demo.getMemory("scout");
    const [first, ...others] = memory.scopes["bot"]!.facts;
    queryClient.setQueryData(uno2QueryKeys.botMemory("scout"), {
      ...memory,
      scopes: {
        ...memory.scopes,
        bot: { ...memory.scopes["bot"]!, facts: [{ ...first!, awaits_confirmation: true }, ...others] },
      },
    });
    const list = <BotMemoryList botId="scout" botName="Scout" projects={["bakery"]} />;
    const html = render(queryClient, list);
    expect(html.split(`memory-fact-${first!.id}`)).toHaveLength(2);
    expect(html.split(">Confirm<")).toHaveLength(2);
    expect(html).toContain("Waiting for your OK");
    expect(html.indexOf(`memory-fact-${first!.id}`)).toBeLessThan(html.indexOf(">General<"));

    queryClient.setQueryData(uno2QueryKeys.botMemory("scout"), memory);
    expect(render(queryClient, list)).not.toMatch(/Waiting for your OK|>Confirm</);
  });

  it("labels and orders scopes General first", () => {
    expect(memoryScopeLabel("bot")).toBe("General");
    expect(memoryScopeLabel("project:fishcode")).toBe("fishcode");
    expect(
      sortMemoryScopes([
        ["project:zeta", 1],
        ["bot", 2],
        ["project:alpha", 3],
      ]).map(([scope]) => scope),
    ).toEqual(["bot", "project:alpha", "project:zeta"]);
  });
});

describe("Message cards", () => {
  it("renders a choice card with the recommended option first and a report card", () => {
    const html = renderToStaticMarkup(
      <BotCards
        cards={[
          {
            kind: "choice",
            id: "c1",
            question: "How do we roll out?",
            task_id: "t1",
            options: [
              { label: "Wait" },
              { label: "My account only", recommended: true, value: "account-85" },
            ],
          },
          {
            kind: "report",
            id: "r1",
            title: "Production overnight",
            summary: "All green.",
            metrics: [{ label: "Errors", value: "0", tone: "good" }],
            links: [{ label: "Open Garden", url: "https://garden.uno4.me", open_in: "panel" }],
          },
        ]}
        onChoose={async () => undefined}
      />,
    );
    expect(html).toContain('data-testid="bot-choice-card-c1"');
    expect(html.indexOf("My account only")).toBeLessThan(html.indexOf(">Wait<"));
    expect(html).toContain('data-testid="bot-report-card-r1"');
    expect(html).toContain("Open Garden");
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("shows an answered card as answered", () => {
    const html = renderToStaticMarkup(
      <BotCards
        cards={[
          {
            kind: "choice",
            id: "c1",
            question: "Q?",
            task_id: "t1",
            selected: "Yes",
            options: [{ label: "Yes" }, { label: "No" }],
          },
        ]}
        onChoose={async () => undefined}
      />,
    );
    expect(html).toContain("Q?");
    expect(html).toContain("Yes");
    expect(html).toContain("Details");
  });

  it("answers with an option's value, else its label", () => {
    expect(choiceAnswer({ label: "My account only", value: "account-85" })).toBe("account-85");
    expect(choiceAnswer({ label: "Wait" })).toBe("Wait");
    expect(
      orderedOptions([{ label: "a" }, { label: "b", recommended: true }]).map((o) => o.label),
    ).toEqual(["b", "a"]);
  });

  it("locks a choice card as Closed when closed=true or its linked task is no longer waiting", () => {
    const doneTask: BotTask = {
      id: "t_done",
      bot_id: "scout",
      title: "Rollout",
      mode: "focused",
      status: "done",
      role_tier: "coder",
      rules: [],
      summary: "Done",
      created_at: "2026-12-10T00:00:00Z",
      updated_at: "2026-12-10T00:00:00Z",
    };
    const byTask = renderToStaticMarkup(
      <BotCards
        cards={[
          {
            kind: "choice",
            id: "c_done",
            question: "Which env?",
            task_id: "t_done",
            options: [{ label: "Stage" }, { label: "Prod" }],
          },
        ]}
        taskById={new Map([[doneTask.id, doneTask]])}
        onChoose={async () => undefined}
      />,
    );
    expect(byTask).toContain('data-testid="bot-choice-closed"');
    expect(byTask).toContain("Closed");

    const explicitClosed = renderToStaticMarkup(
      <BotCards
        cards={[
          {
            kind: "choice",
            id: "c_closed",
            question: "Continue?",
            closed: true,
            options: [{ label: "Yes" }, { label: "No" }],
          },
        ]}
        onChoose={async () => undefined}
      />,
    );
    expect(explicitClosed).toContain('data-testid="bot-choice-closed"');
  });

  it("keeps a question about a limit open while the work waits for the reset by itself", () => {
    const card = {
      task_id: "t1",
      options: [
        { label: "Wait", value: "other_model:wait" },
        { label: "Go on with ChatGPT", value: "other_model:aisrc_1" },
      ],
    };
    const at = (status: BotTask["status"]) => new Map([["t1", { status } as BotTask]]);
    for (const status of ["running", "queued", "waiting_user"] as const) {
      expect(isChoiceCardClosed(card, at(status))).toBe(false);
    }
    for (const status of ["done", "failed", "cancelled"] as const) {
      expect(isChoiceCardClosed(card, at(status))).toBe(true);
    }
    expect(isChoiceCardClosed({ ...card, closed: true }, at("running"))).toBe(true);
    expect(isChoiceCardClosed({ ...card, options: [{ label: "Yes" }] }, at("running"))).toBe(true);
  });

  it("renders Markdown safely via v1 ChatMarkdown and offers Open in panel for Uno apps", () => {
    const html = renderToStaticMarkup(
      <BotMessageContent
        text={
          "## Done\n\nSee [Garden](https://garden.uno4.me) and [GitHub](https://github.com).\n\n```bash\nls\n```\n\n[bad](javascript:alert(1))"
        }
      />,
    );
    expect(html).toContain("<h2>Done</h2>");
    expect(html).toContain('data-testid="bot-open-in-panel"');
    expect(html.match(/bot-open-in-panel/g)?.length).toBe(1);
    expect(html).toContain("Copy");
    expect(html).not.toMatch(/href="javascript/);
  });
});

describe("Task bar and trace", () => {
  const task = (id: string, status: BotTask["status"]): BotTask => ({
    id,
    bot_id: "scout",
    title: id,
    mode: "focused",
    status,
    role_tier: "coder",
    rules: [],
    summary: "",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  });

  it("renders trace steps in plain words with where and how long", () => {
    const entries: TaskTraceEntry[] = [
      { step: 1, kind: "think", provider: "gemini" },
      {
        step: 2,
        kind: "exec",
        label: "Read the mail settings",
        hand: "computer:142",
        hand_label: "uno-work",
        command: "dig TXT resend._domainkey.uno.place",
        exit_code: 0,
        duration_ms: 420,
      },
      { step: 3, kind: "error", label: "Deploy failed", exit_code: 1 },
    ];
    expect(traceStepTitle(entries[0]!)).toBe("Thinking · Antigravity");
    const html = renderToStaticMarkup(<TraceSteps entries={entries} computers={[]} />);
    expect(html).toContain('data-testid="bot-task-trace"');
    expect(html).toContain("Read the mail settings");
    expect(html).toContain("uno-work · 420 ms");
    expect(html).toContain("dig TXT resend._domainkey.uno.place");
    expect(html).toContain("exit 1");
    expect(html).not.toContain("computer:142");
  });

  it("numbers the steps by their place, also when several belong to one turn of the engine", () => {
    const entries: TaskTraceEntry[] = [
      { step: 0, kind: "note" },
      { step: 1, kind: "think" },
      { step: 1, kind: "exec", label: "Ran a command" },
      { step: 1, kind: "error", label: "Failed" },
    ];
    const html = renderToStaticMarkup(<TraceSteps entries={entries} computers={[]} />);
    expect([...html.matchAll(/tabular-nums[^>]*>(\d+)<\/span>/g)].map((m) => m[1])).toEqual([
      "1",
      "2",
      "3",
      "4",
    ]);
  });

  const line = (...tasks: BotTask[]) => {
    const groups = groupTasks([{ id: "scout", name: "Scout" } as BotProfile], { scout: tasks });
    const { now } = taskSections(groups, { now: Date.now() });
    const Line = () => (
      <BotTaskLine
        line={useTaskLine({ botId: "scout", now, shown: null })}
        onOpen={() => undefined}
      />
    );
    return renderToStaticMarkup(<Line />);
  };

  it("is one line: absent with nothing to say, faint while working, noticeable when a person is needed", () => {
    expect(line()).toBe("");
    expect(line(task("Old", "failed"))).toBe("");

    const working = line(task("Build", "running"));
    expect(working).toContain("Working on: Build");
    expect(working).toContain('data-tone="quiet"');
    expect(working).not.toContain("bg-warning");

    const waiting = line(task("Rollout", "waiting_user"));
    expect(waiting).toContain("Needs your answer: Rollout");
    expect(waiting).toContain("bg-warning");

    const failed = line({ ...task("Deploy", "failed"), updated_at: new Date().toISOString() });
    expect(failed).toContain("finish: Deploy");
    expect(failed).toContain("bg-warning");
  });
});

describe("Composer and import", () => {
  it("attaches only text files (including Dockerfile/Makefile, rejecting extensionless binaries) and sends them as fenced blocks", () => {
    expect(isAttachableTextFile({ name: "notes.md", type: "" })).toBe(true);
    expect(isAttachableTextFile({ name: "data.json", type: "application/json" })).toBe(true);
    expect(isAttachableTextFile({ name: "Dockerfile", type: "" })).toBe(true);
    expect(isAttachableTextFile({ name: "Makefile", type: "" })).toBe(true);
    expect(isAttachableTextFile({ name: "README", type: "" })).toBe(true);
    expect(isAttachableTextFile({ name: "go", type: "" })).toBe(false);
    expect(isAttachableTextFile({ name: "ts", type: "" })).toBe(false);
    expect(isAttachableTextFile({ name: "photo.png", type: "image/png" })).toBe(false);
    expect(
      composeMessageWithAttachments("Review this", [
        { id: "a", name: "plan.md", size: 10, content: "# Plan\n" },
      ]),
    ).toBe("Review this\n\n**plan.md**\n```md\n# Plan\n```");
    expect(
      composeMessageWithAttachments("", [
        { id: "b", name: "x.md", size: 10, content: "```js\n1\n```" },
      ]),
    ).toContain("~~~md");
  });

  it("suggests first messages that fit the bot", () => {
    expect(starterPromptsFor({ id: "juniper", name: "Juniper", projects: ["juniper"] })).toContain(
      "Summarize what changed in juniper this week",
    );
    expect(starterPromptsFor({ id: "uno", name: "Uno", projects: [] })[0]).toContain("Remind me");
  });
});

describe("BotOnboardingSetupCard", () => {
  const card = (bot: Parameters<typeof BotOnboardingSetupCard>[0]["bot"]) => (
    <BotOnboardingSetupCard bot={bot} onSkip={() => {}} onOpenSettings={() => {}} />
  );

  it("is the full card before the person writes", async () => {
    const { bots, queryClient } = await seededClient();
    const bot = bots[0]!;
    queryClient.setQueryData(uno2QueryKeys.botStream(bot.id), { messages: [], active_tasks: [] });
    const html = render(queryClient, card(bot));
    expect(html).toContain('data-testid="bot-onboarding-setup-card"');
  });

  it("is gone once the person talks to the bot", async () => {
    const { bots, queryClient } = await seededClient();
    const bot = bots[0]!;
    queryClient.setQueryData(uno2QueryKeys.botStream(bot.id), {
      messages: [{ id: "m1", sender: "user", text: "hi" }],
      active_tasks: [],
    });
    const html = render(queryClient, card(bot));
    expect(html).not.toContain("bot-onboarding-setup-card");
    expect(html).not.toContain("Skip setup");
  });
});
