import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import type { BotTask, TaskTraceEntry } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";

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
vi.mock("../../hooks/useMachineRows", () => ({ useMachineRows: () => [] }));
vi.mock("../../environments/primary", () => ({ usePrimaryEnvironmentDescriptor: () => null }));
vi.mock("../../environments/runtime", () => ({
  useSavedEnvironmentRuntimeStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
}));
vi.mock("../../computersLifecycle/useComputers", () => ({ useMyComputersHostId: () => null }));
vi.mock("../../localComputer/useMyComputers", () => ({
  useMyComputers: () => ({ enabled: false, computers: [], updatedAt: 0, settled: true }),
}));

const { Uno2InboxView, splitInbox } = await import("./Uno2InboxView");
const { Uno2SchedulesView } = await import("./Uno2SchedulesView");
const { BotSettingsView, parseBotSettingsTab } = await import("./BotSettingsView");
const { BotCards, choiceAnswer, orderedOptions } = await import("./BotCards");
const { TraceSteps, summarizeTaskBar, traceStepTitle } = await import("./BotTaskTrace");
const { BotMemoryList, memoryScopeLabel, sortMemoryScopes } = await import("./BotMemoryDrawer");
const { BotMessageContent } = await import("./BotMessageContent");
const { composeMessageWithAttachments, isAttachableTextFile, starterPromptsFor } =
  await import("./BotComposer");
const { importInputFromFiles } = await import("./ImportFromComputer");

async function seededClient() {
  const demo = createDemoFluidBotsStore();
  const bots = await demo.listBots();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.bots, bots);
  return { demo, bots, queryClient };
}

const render = (queryClient: QueryClient, node: ReactNode) =>
  renderToStaticMarkup(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);

describe("Inbox", () => {
  it("puts questions first with one-click options and a reply, then recent updates", async () => {
    const { demo, queryClient } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.inbox, await demo.getInbox());

    const html = render(queryClient, <Uno2InboxView />);
    expect(html).toContain("Decisions and finished work across your bots.");
    expect(html).toContain('data-testid="inbox-waiting"');
    expect(html).toContain('data-testid="inbox-item-task:cooper:task_cooper_rollout"');
    expect(html).toContain('data-testid="inbox-options-task:cooper:task_cooper_rollout"');
    expect(html).toContain("Только мой аккаунт");
    expect(html).toContain('data-testid="inbox-reply-task:cooper:task_cooper_rollout"');
    expect(html).toContain('data-testid="inbox-updates"');
    expect(html.indexOf("inbox-waiting")).toBeLessThan(html.indexOf("inbox-updates"));
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("says nothing is waiting when the inbox is empty", async () => {
    const { queryClient } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.inbox, { items: [], waiting_count: 0, unread_count: 0 });
    expect(render(queryClient, <Uno2InboxView />)).toContain("Nothing waiting for you.");
  });

  it("orders waiting questions oldest first and updates newest first", () => {
    const item = (id: string, kind: "needs_input" | "completed", at: string) => ({
      id,
      kind,
      bot_id: "cooper",
      bot_name: "Cooper",
      task_id: id,
      title: id,
      summary: "",
      created_at: at,
      updated_at: at,
    });
    const { waiting, updates } = splitInbox([
      item("q2", "needs_input", "2026-12-10T10:00:00Z"),
      item("d1", "completed", "2026-12-10T08:00:00Z"),
      item("q1", "needs_input", "2026-12-10T09:00:00Z"),
      item("d2", "completed", "2026-12-10T11:00:00Z"),
    ]);
    expect(waiting.map((entry) => entry.id)).toEqual(["q1", "q2"]);
    expect(updates.map((entry) => entry.id)).toEqual(["d2", "d1"]);
  });
});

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
    expect(html).toContain("Fridays at 15:00 MSK");
    expect(html).toContain('data-testid="schedule-run-sch_uno_digest"');
    expect(html).toContain('data-testid="schedule-toggle-sch_uno_digest"');
    expect(html).not.toContain('data-testid="schedules-bot-cooper"');
    expect(html).toContain('data-testid="schedules-new"');
  });
});

describe("Bot settings", () => {
  it("reads the tab from the URL, General by default", () => {
    expect(parseBotSettingsTab("schedules")).toBe("schedules");
    expect(parseBotSettingsTab("nope")).toBe("general");
    expect(parseBotSettingsTab(undefined)).toBe("general");
  });

  it("renders General with the bot's character, a back link and every tab", async () => {
    const { queryClient } = await seededClient();
    const html = render(queryClient, <BotSettingsView botId="cooper" tab="general" />);
    expect(html).toContain("Back to Cooper");
    for (const tab of ["general", "computers", "schedules", "connectors", "telegram", "memory"]) {
      expect(html).toContain(`data-testid="bot-settings-tab-${tab}"`);
    }
    expect(html).toContain("Direct · Brief · Nerdy");
    expect(html).toContain('data-testid="bot-settings-delete"');
  });

  it("shows where tasks run in words, never computer ids", async () => {
    const { queryClient } = await seededClient();
    const html = render(queryClient, <BotSettingsView botId="cooper" tab="computers" />);
    expect(html).toContain('data-testid="bot-default-hand"');
    expect(html).toContain("Cloud sandbox");
    expect(html).toContain("Thorough");
    expect(html).not.toMatch(/>computer:\d+</);
  });

  it("switches connectors per bot and shows which are linked to the account", async () => {
    const { queryClient } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.workConnectors, [
      {
        provider: "gmail",
        name: "Gmail & Calendar",
        connected: true,
        account: "misha@example.com",
      },
    ]);
    const html = render(queryClient, <BotSettingsView botId="seersite" tab="connectors" />);
    expect(html).toContain('data-testid="bot-connector-gmail"');
    expect(html).toContain("misha@example.com");
    expect(html).toContain('data-testid="bot-connector-github"');
    expect(html).toContain("Not connected to your account yet");
  });

  it("explains Telegram parallel mode with the old bot", async () => {
    const { queryClient } = await seededClient();
    const html = render(queryClient, <BotSettingsView botId="cooper" tab="telegram" />);
    expect(html).toContain("@cooper_helper_bot keeps running");
    expect(html).toContain("box-395");
    expect(html).toContain("@BotFather");
  });

  it("lists a bot's schedules on its Schedules tab", async () => {
    const { demo, queryClient } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.botSchedules("uno"), await demo.listSchedules("uno"));
    const html = render(queryClient, <BotSettingsView botId="uno" tab="schedules" />);
    expect(html).toContain('data-testid="schedule-row-sch_uno_dkim"');
    expect(html).toContain('data-testid="bot-settings-new-schedule"');
  });

  it("says when the bot is gone", async () => {
    const { queryClient } = await seededClient();
    expect(render(queryClient, <BotSettingsView botId="jarvis" tab="general" />)).toContain(
      "This bot doesn&#x27;t exist anymore.",
    );
  });
});

describe("Memory", () => {
  it("lists notes by scope with Add note, delete and Distill", async () => {
    const { demo, queryClient } = await seededClient();
    queryClient.setQueryData(uno2QueryKeys.botMemory("cooper"), await demo.getMemory("cooper"));
    const html = render(
      queryClient,
      <BotMemoryList botId="cooper" botName="Cooper" projects={["uno-project"]} showDistill />,
    );
    expect(html).toContain("What Cooper remembers.");
    expect(html).toContain('data-testid="bot-memory-add"');
    expect(html).toContain("Distill");
    expect(html).toContain('aria-label="Forget this note"');
    expect(html.indexOf(">General<")).toBeLessThan(html.indexOf(">uno-project<"));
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
            links: [{ label: "Open Pult", url: "https://pult.uno4.me", open_in: "panel" }],
          },
        ]}
        onChoose={async () => undefined}
      />,
    );
    expect(html).toContain('data-testid="bot-choice-card-c1"');
    expect(html.indexOf("My account only")).toBeLessThan(html.indexOf(">Wait<"));
    expect(html).toContain('data-testid="bot-report-card-r1"');
    expect(html).toContain("Open Pult");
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
    expect(html).toContain("Answered · the task picked up from here.");
    expect(html).toContain('aria-pressed="true"');
  });

  it("answers with an option's value, else its label", () => {
    expect(choiceAnswer({ label: "My account only", value: "account-85" })).toBe("account-85");
    expect(choiceAnswer({ label: "Wait" })).toBe("Wait");
    expect(
      orderedOptions([{ label: "a" }, { label: "b", recommended: true }]).map((o) => o.label),
    ).toEqual(["b", "a"]);
  });

  it("renders Markdown safely and offers Open in panel for Uno apps", () => {
    const html = renderToStaticMarkup(
      <BotMessageContent
        text={
          "## Done\n\nSee [Pult](https://pult.uno4.me) and [GitHub](https://github.com).\n\n```bash\nls\n```\n\n[bad](javascript:alert(1))"
        }
      />,
    );
    expect(html).toContain('role="heading"');
    expect(html).toContain('data-testid="bot-open-in-panel"');
    expect(html.match(/bot-open-in-panel/g)?.length).toBe(1);
    expect(html).toContain("Copy");
    expect(html).not.toMatch(/href="javascript/);
  });
});

describe("Task bar and trace", () => {
  const task = (id: string, status: BotTask["status"]): BotTask => ({
    id,
    bot_id: "cooper",
    title: id,
    mode: "focused",
    status,
    role_tier: "coder",
    rules: [],
    summary: "",
    created_at: "2026-12-10T00:00:00Z",
    updated_at: "2026-12-10T00:00:00Z",
  });

  it("folds tasks into one line with the waiting one first", () => {
    expect(summarizeTaskBar([task("Build", "running"), task("Rollout", "waiting_user")])).toEqual({
      lead: "1 needs input, 1 active",
      titles: "Rollout, Build",
      needsInput: true,
    });
    expect(summarizeTaskBar([task("Build", "running")]).needsInput).toBe(false);
  });

  it("renders trace steps in plain words with where and how long", () => {
    const entries: TaskTraceEntry[] = [
      { step: 1, kind: "think", provider: "gemini" },
      {
        step: 2,
        kind: "exec",
        label: "Read the DKIM record",
        hand: "computer:395",
        hand_label: "uno-work",
        command: "dig TXT resend._domainkey.uno.place",
        exit_code: 0,
        duration_ms: 420,
      },
      { step: 3, kind: "error", label: "Deploy failed", exit_code: 1 },
    ];
    expect(traceStepTitle(entries[0]!)).toBe("Thinking · Gemini");
    const html = renderToStaticMarkup(<TraceSteps entries={entries} computers={[]} />);
    expect(html).toContain('data-testid="bot-task-trace"');
    expect(html).toContain("Read the DKIM record");
    expect(html).toContain("uno-work · 420 ms");
    expect(html).toContain("dig TXT resend._domainkey.uno.place");
    expect(html).toContain("exit 1");
    expect(html).not.toContain("computer:395");
  });
});

describe("Composer and import", () => {
  it("attaches only text files and sends them as fenced blocks", () => {
    expect(isAttachableTextFile({ name: "notes.md", type: "" })).toBe(true);
    expect(isAttachableTextFile({ name: "data.json", type: "application/json" })).toBe(true);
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
    expect(
      starterPromptsFor({ id: "seersite", name: "Seersite", projects: ["seersite"] }),
    ).toContain("Summarize what changed in seersite this week");
    expect(starterPromptsFor({ id: "uno", name: "Uno", projects: [] })[0]).toContain("Remind me");
  });

  it("builds the import from SOUL.md and the memory files", () => {
    expect(importInputFromFiles("Seersite", { "USER.md": "only memory" })).toBeNull();
    expect(
      importInputFromFiles("Seersite", {
        "SOUL.md": "Seersite lead",
        "NOTES.md": "Ship the Vault tree",
        "ROUTING.md": "",
      }),
    ).toEqual({
      name: "Seersite",
      soul_md: "Seersite lead",
      memory_md: "## NOTES.md\n\nShip the Vault tree",
    });
    expect(importInputFromFiles("Old", { "AGENTS.md": "Agent rules" })?.soul_md).toBe(
      "Agent rules",
    );
  });
});
