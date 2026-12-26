import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore, FluidBotsAuthRequiredError } from "../../uno2/fluidBotsClient";
import { uno2QueryKeys } from "../../uno2/useUno2Data";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("../sidebar/SidebarShowButton", () => ({
  SidebarShowButton: () => null,
}));

vi.mock("../ui/sidebar", () => ({
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  useOptionalSidebar: () => null,
}));

vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => null }));

vi.mock("../../deployApprovals/deployApprovalsStore", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../deployApprovals/deployApprovalsStore")>();
  const store = Object.assign(
    <T,>(
      selector?: (state: ReturnType<typeof actual.useDeployApprovalsStore.getState>) => T,
    ) => {
      const state = actual.useDeployApprovalsStore.getState();
      return selector ? selector(state) : state;
    },
    actual.useDeployApprovalsStore,
  );
  return { ...actual, useDeployApprovalsStore: store };
});

const { BotThinkingIndicator, FluidBotView, liveReplyVisible, messageFallbackLine } =
  await import("./FluidBotView");
const { clearAllAwaitingRepliesForTests, markBotAwaitingReply } =
  await import("../../uno2/botStreamState");
const { parseDeployApprovals } = await import("../../deployApprovals/deployApprovals.logic");
const { setDeployApprovalsEnabled, useDeployApprovalsStore } =
  await import("../../deployApprovals/deployApprovalsStore");
const { PreviewPaneProvider } = await import("../preview/PreviewPaneContext");

async function scoutClient() {
  const demo = createDemoFluidBotsStore();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
  queryClient.setQueryData(uno2QueryKeys.botStream("scout"), await demo.getStream("scout"));
  queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), await demo.listTasks("scout"));
  queryClient.setQueryData(uno2QueryKeys.botDocs("scout"), await demo.listDocs("scout"));
  return { demo, queryClient };
}

describe("FluidBotView", () => {
  it("renders Scout's conversation with cards, one task line, Settings and Memory", async () => {
    const demo = createDemoFluidBotsStore();
    const bots = await demo.listBots();
    const stream = await demo.getStream("scout");
    const tasks = await demo.listTasks("scout");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(uno2QueryKeys.bots, bots);
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), stream);
    queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), tasks);
    queryClient.setQueryData([...uno2QueryKeys.allBotTasks, bots.map((bot) => bot.id).join(",")], {
      scout: tasks,
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );

    expect(html).toContain("Scout");
    // One folded task line: the waiting question first.
    expect(html).toContain("Needs your answer: ");
    expect(html).toContain('data-testid="bot-choice-card-card_scout_preorders"');
    expect(html).toContain("Recommended");
    expect(html).toContain('data-testid="bot-report-card-');
    expect(html).toContain("Gemini · ");
    // Settings and Memory live in ⋯ now; no Docs / Settings / Memory buttons in the header.
    expect(html).not.toContain('data-testid="open-bot-settings"');
    expect(html).not.toContain('data-testid="toggle-bot-memory"');
    expect(html).not.toContain('data-testid="bot-docs-menu"');
    expect(html).toContain('aria-label="Bot options"');
    // No role text in the header, and one status there: the Tasks pill.
    expect(html).not.toContain("online side");
    expect(html).toContain('placeholder="Message Scout"');
    // ProjectScopeMenu ("All projects" dropdown) is removed from BotComposer.
    expect(html).not.toContain('data-testid="bot-project-picker"');
    expect(html).toContain('data-testid="bot-attach-file"');
    // Desktop Tabs compatibility: SidebarInset uses h-full min-h-0, not h-dvh.
    expect(html).toContain("h-full min-h-0");
    expect(html).not.toContain("h-dvh");
    // User bubble contrast uses bg-secondary + border, never invisible bg-muted/60.
    expect(html).toContain("bg-secondary");
    // No jargon or decoration in the chrome.
    expect(html).not.toMatch(/engine: fluid|MEMORY:INDEX|hand_protocol|computer:142/);
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("opens the last bot you talked to on /bots, the main one when there is none", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );
    expect(html).toContain('placeholder="Message Uno"');
  });

  it("shows starter prompts in an empty conversation", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
    queryClient.setQueryData(uno2QueryKeys.botStream("juniper"), {
      messages: [],
      active_tasks: [],
    });
    queryClient.setQueryData(uno2QueryKeys.botTasks("juniper"), []);

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="juniper" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-starters"');
    expect(html).toContain("Ask Juniper anything");
    expect(html).not.toContain("no threads to pick");
    expect(html).toContain("Summarize what changed in menu this week");
  });

  it("shows a calm access-key card (not sample bots) when the live service answers 401", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.bots })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new FluidBotsAuthRequiredError(401, false),
        data: undefined,
      });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );

    expect(html).toContain('data-testid="bot-access-key-card"');
    expect(html).toContain("Enter bot access key");
    expect(html).toContain('type="password"');
    expect(html).toContain("Remember in this browser");
    expect(html).not.toContain("Scout");
    expect(html).not.toContain("Message ");
    expect(html).not.toContain("That key didn&#x27;t work");
    expect(html).not.toMatch(/border-l-|border-s-\d|inset \d+px 0 0/);
  });

  it("says when a sent key was refused", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.bots })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new FluidBotsAuthRequiredError(401, true),
        data: undefined,
      });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );
    expect(html).toContain("didn&#x27;t work");
  });

  it("shows a calm error card with Try again when the bot service is down — never samples", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.bots })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new Error("HTTP 503: upstream unavailable"),
        data: undefined,
      });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-service-error"');
    expect(html).toContain("Couldn&#x27;t reach your bots.");
    expect(html).toContain("Uno isn’t answering right now.");
    expect(html).not.toContain("HTTP 503");
    expect(html).toContain('data-testid="bot-retry"');
    expect(html).toContain("Try again");
    expect(html).not.toContain("sample bots");
    expect(html).not.toContain("Scout");
  });

  it("is a co-working canvas: the panel toggle with its docs, a board and the doc it made", async () => {
    const { queryClient } = await scoutClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <PreviewPaneProvider>
          <FluidBotView botId="scout" />
        </PreviewPaneProvider>
      </QueryClientProvider>,
    );
    // Docs moved into the panel itself: no ⌄ beside the toggle.
    expect(html).not.toContain('data-testid="bot-panel-docs"');
    expect(html).toContain('data-testid="toggle-bot-panel"');
    expect(html).toMatch(
      /data-testid="toggle-bot-panel"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*data-testid="toggle-bot-panel"/,
    );
    expect(html).toContain('data-testid="bot-block-board-block_scout_launch_board"');
    expect(html).toContain('data-testid="bot-block-artifact-block_scout_launch_plan"');
    expect(html).toContain("Document · v2 · Updated");
    // The overnight report brings its table and a follow-up.
    expect(html).toContain("Restore drill");
    // Nothing is open on the right yet, so nothing rides along with a message.
    expect(html).not.toContain("Working on:");
    // A clean header: no computer chip or terminal next to the bot.
    expect(html).not.toContain("computer-connection-chip");
    expect(html).not.toContain('data-testid="home-terminal"');
    expect(html).not.toMatch(/bot_doc|remote_cow|computer:142/);
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("hides the panel and its docs outside Work's panel (docs only open there)", async () => {
    const { queryClient } = await scoutClient();
    queryClient.setQueryData(uno2QueryKeys.botDocs("scout"), []);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).not.toContain('data-testid="toggle-bot-panel"');
    expect(html).not.toContain('data-testid="bot-panel-docs"');
    expect(html).not.toContain('data-testid="bot-docs-menu"');
  });

  it("shows the bot's face, not a letter, in the header", async () => {
    const { queryClient } = await scoutClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="assistant-avatar"');
    expect(html).toContain("🧭");
  });

  it("shows a calm stream error card with Retry (never StarterPrompts) when streamQuery fails", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
    queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), []);
    queryClient.setQueryData(uno2QueryKeys.botDocs("scout"), []);
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.botStream("scout") })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new Error("HTTP 502: bad gateway"),
        data: undefined,
      });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-stream-error"');
    expect(html).toContain('data-testid="bot-stream-retry"');
    expect(html).not.toContain('data-testid="bot-starters"');
  });

  it("shows the live Thinking indicator when awaiting a queued reply (reply: null)", async () => {
    const { queryClient } = await scoutClient();
    markBotAwaitingReply("scout", { baselineBotSeq: 99 });
    try {
      const html = renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <FluidBotView botId="scout" />
        </QueryClientProvider>,
      );
      expect(html).toContain('data-testid="bot-thinking-indicator"');
      expect(html).toContain("Thinking · ");
    } finally {
      clearAllAwaitingRepliesForTests();
    }
    // Standalone indicator shows "still working" past 15 seconds.
    const old = new Date(Date.now() - 20_000).toISOString();
    const reassuring = renderToStaticMarkup(<BotThinkingIndicator startedAt={old} />);
    expect(reassuring).toContain("still working");
  });

  it("offers Load earlier messages pagination when >= 50 messages are loaded", async () => {
    const { queryClient } = await scoutClient();
    const fifty = Array.from({ length: 50 }, (_, index) => ({
      id: `m_${index + 1}`,
      seq: index + 1,
      sender: index % 2 === 0 ? ("user" as const) : ("bot" as const),
      text: `Message ${index + 1}`,
      created_at: "2026-12-13T09:00:00Z",
    }));
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
      messages: fifty,
      active_tasks: [],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-load-earlier"');
    expect(html).toContain("Load earlier messages");
  });

  it("keeps tasks out of the conversation, answers in words stay, choice card text is not doubled", async () => {
    const { demo, queryClient } = await scoutClient();
    const stream = await demo.getStream("scout");
    const tasks = await demo.listTasks("scout");
    const now = "2026-12-13T09:00:00Z";
    queryClient.setQueryData(uno2QueryKeys.botTasks("scout"), [
      ...tasks,
      {
        id: "task_finished_1",
        bot_id: "scout",
        title: "Verify backups",
        mode: "focused",
        status: "done",
        role_tier: "coder",
        rules: [],
        summary: "All good: docs/backups.md",
        created_at: now,
        updated_at: now,
      },
      {
        id: "task_words",
        bot_id: "scout",
        title: "Today's chats",
        mode: "focused",
        status: "done",
        role_tier: "coder",
        rules: [],
        summary: "Two talks today.\n\n- Prices\n- Letters",
        created_at: now,
        updated_at: now,
      },
    ]);
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
      ...stream,
      messages: [
        {
          id: "sys_task_done",
          seq: 100,
          sender: "system",
          text: "**Verify backups**\nAll good: docs/backups.md, says the engine",
          task_ids: ["task_finished_1"],
          created_at: now,
        },
        {
          id: "sys_task_words",
          seq: 100,
          sender: "system",
          text: "**Today's chats**\nTwo talks today.\n\n- Prices\n- Letters",
          task_ids: ["task_words"],
          created_at: now,
        },
        {
          id: "bot_choice_dup",
          seq: 101,
          sender: "bot",
          text: "[Verify backups] Proceed with cleanup?",
          cards: [
            {
              kind: "choice",
              id: "c_done",
              question: "Proceed with cleanup?",
              task_id: "task_finished_1",
              options: [{ label: "Yes" }, { label: "No" }],
            },
          ],
          created_at: now,
        },
      ],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    // The end of a task is not a line of the chat: the panel and the line under the box have it.
    expect(html).not.toContain('data-testid="bot-message-sys_task_done"');
    expect(html).not.toMatch(/data-testid="task-(?:report|link)-/);
    expect(html).not.toContain("says the engine");
    // An answer in words is read whole, with its lists and without a heading of its own.
    expect(html).toMatch(/<p>Two talks today\.<\/p>\s*<ul>\s*<li>Prices/);
    expect(html).not.toContain("<strong>Today");
    // Duplicate question is rendered ONCE (inside the card), and terminal task locks card as Closed.
    expect(html.match(/Proceed with cleanup\?/g)?.length).toBe(1);
    expect(html).toContain('data-testid="bot-choice-closed"');
    expect(html).toContain("Closed");
  });

  it("renders a system message with cards and blocks like a report, a bare one as a caption", async () => {
    const { demo, queryClient } = await scoutClient();
    const stream = await demo.getStream("scout");
    const now = "2026-12-13T09:00:00Z";
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
      ...stream,
      messages: [
        {
          id: "sys_plain",
          bot_id: "scout",
          seq: 100,
          sender: "system",
          text: "Scout was renamed",
          created_at: now,
        },
        {
          id: "sys_report",
          bot_id: "scout",
          seq: 101,
          sender: "system",
          text: "Scheduled: morning check",
          created_at: now,
          cards: [{ kind: "report", id: "rep_sys", title: "Morning check", summary: "All green." }],
          blocks: [
            {
              kind: "artifact",
              id: "art_sys",
              doc_id: "doc_order_numbers",
              title: "Order numbers",
              doc_kind: "csv",
              version: 1,
            },
          ],
        },
      ],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain("Scout was renamed");
    expect(html).not.toContain('data-testid="bot-message-sys_plain"');
    expect(html).toContain('data-testid="bot-message-sys_report"');
    expect(html).toContain("Scheduled: morning check");
    expect(html).toContain('data-testid="bot-report-card-rep_sys"');
    expect(html).toContain('data-testid="bot-block-artifact-art_sys"');
  });

  it("renders user attached fenced files as compact file chips instead of dumping raw code", async () => {
    const { demo, queryClient } = await scoutClient();
    const stream = await demo.getStream("scout");
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
      ...stream,
      messages: [
        {
          id: "u_with_file",
          seq: 50,
          sender: "user",
          text: "Review this config\n\n**config.yaml**\n```yaml\nport: 8080\nhost: 127.0.0.1\n```",
          created_at: "2026-12-13T09:00:00Z",
        },
      ],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain("Review this config");
    expect(html).toContain('data-testid="bot-user-attachment-chip"');
    expect(html).toContain("config.yaml");
    expect(html).not.toContain("host: 127.0.0.1");
  });

  it("keeps the live reply until the finished one is in the list, in the same render", () => {
    const list = [{ id: "u1" }, { id: "b2" }];
    expect(liveReplyVisible(null, list)).toBe(false);
    expect(liveReplyVisible({ replyId: null }, list)).toBe(true);
    expect(liveReplyVisible({ replyId: "b3" }, list)).toBe(true);
    expect(liveReplyVisible({ replyId: "b2" }, list)).toBe(false);
  });

  it("says where an answer came from when the plan couldn't answer", () => {
    const route = { provider: "uno-spark-ai", model: "m" };
    expect(messageFallbackLine({ route })).toBeNull();
    expect(
      messageFallbackLine({
        route: {
          ...route,
          fallback: { mode: "auto", reason: "SOURCE_COOLDOWN: limit until 14:20" },
        },
      }),
    ).toBe("Answered by Uno AI · your plan is resting until 14:20");
    expect(messageFallbackLine({ route: { ...route, fallback: { mode: "auto" } } })).toBe(
      "Answered by Uno AI · your plan couldn't answer",
    );
    expect(messageFallbackLine({ route: { ...route, fallback: { mode: "ask" } } })).toBeNull();
  });

  it("shows what a prepared bot will be able to reach before Create is pressed", async () => {
    const { queryClient } = await scoutClient();
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
      active_tasks: [],
      next_seq: 2,
      has_more: false,
      messages: [
        {
          id: "m-new",
          seq: 1,
          sender: "bot",
          text: "Ready.",
          cards: [
            {
              kind: "choice",
              id: "c-new",
              question: "Create the bot Garden?",
              options: [
                { label: "Create", value: "create_bot", recommended: true },
                { label: "Not now", value: "cancel" },
              ],
              meta: {
                kind: "create_bot",
                bot: {
                  name: "Garden",
                  role: "Browser lead",
                  instruction: "Runs the browser project.",
                  projects: ["garden"],
                  project_titles: ["Garden"],
                },
              },
            },
          ],
          created_at: "2026-12-22T16:42:30Z",
        },
      ],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <PreviewPaneProvider>
          <FluidBotView botId="scout" />
        </PreviewPaneProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain("prepared-bot-card");
    for (const shown of [
      "Create the bot “Garden”?",
      "Browser lead",
      "Runs the browser project.",
      "Uno cloud",
      "Not now",
    ])
      expect(html).toContain(shown);
  });

  it("renders schedule confirmation, onboarding Save/Edit, and secret grant cards", async () => {
    const { queryClient } = await scoutClient();
    queryClient.setQueryData(uno2QueryKeys.botStream("scout"), {
      active_tasks: [],
      next_seq: 3,
      has_more: false,
      messages: [
        {
          id: "m-sched",
          seq: 1,
          sender: "bot",
          text: "Confirm schedule:",
          cards: [
            {
              kind: "choice",
              id: "c-sched",
              question: "Turn on Morning digest?",
              options: [
                { label: "Confirm", value: "confirm_schedule", recommended: true },
                { label: "Change", value: "edit_schedule" },
              ],
              meta: {
                kind: "confirm_schedule",
                schedule: {
                  name: "Morning digest",
                  cron: "0 6 * * *",
                  timezone: "Europe/Moscow",
                  label: "Daily at 09:00",
                  quiet_when_empty: true,
                },
              },
            },
          ],
          created_at: "2026-12-15T09:00:00Z",
        },
        {
          id: "m-onb",
          seq: 2,
          sender: "bot",
          text: "Review intro:",
          cards: [
            {
              kind: "choice",
              id: "c-onb",
              question: "Save instructions?",
              options: [
                { label: "Save", value: "save_onboarding", recommended: true },
                { label: "Edit", value: "edit_onboarding" },
              ],
              meta: {
                kind: "confirm_onboarding",
                instruction: "Help with daily priorities and never send external emails.",
              },
            },
          ],
          created_at: "2026-12-15T09:01:00Z",
        },
        {
          id: "m-sec",
          seq: 3,
          sender: "bot",
          text: "Need key access:",
          cards: [
            {
              kind: "choice",
              id: "c-sec",
              question: "Allow STRIPE_KEY?",
              options: [
                { label: "Grant", value: "grant_secrets", recommended: true },
                { label: "Deny", value: "deny_secrets" },
              ],
              meta: {
                kind: "grant_secrets",
                project: "uno-team",
                names: ["STRIPE_KEY"],
              },
            },
          ],
          created_at: "2026-12-15T09:02:00Z",
        },
      ],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="scout" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="schedule-confirm-details"');
    expect(html).toContain("Daily at 09:00");
    expect(html).not.toContain("Europe/Moscow");
    if (new Date().getTimezoneOffset() !== -180) {
      expect(html).toContain("Moscow time");
    }
    expect(html).toContain('data-testid="onboarding-draft-preview"');
    expect(html).toContain("never send external emails");
    expect(html).toContain('data-testid="grant-secrets-details"');
    expect(html).toContain("STRIPE_KEY");
  });

  it("mounts the compact deploy approval card directly above BotComposer only for approvers with pending requests", async () => {
    const { queryClient } = await scoutClient();

    try {
      // Non-approver / empty store: zero visual noise.
      setDeployApprovalsEnabled(false);
      const quietHtml = renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <FluidBotView botId="scout" />
        </QueryClientProvider>,
      );
      expect(quietHtml).not.toContain('data-testid="deploy-approvals-composer"');

      // Approver with 2 pending requests: 1 compact card + «ещё 1» right above BotComposer.
      useDeployApprovalsStore.setState({
        enabled: true,
        gate: parseDeployApprovals({
          approver: true,
          frozen: false,
          web: true,
          passkeys: 1,
          requests: [
            {
              id: 77,
              machine: "box-395",
              summary: "fishcode: deploy button MVP",
              minutes: 30,
              status: "requested",
              approve_url: "https://gate.uno4.work/r/77?do=a",
            },
            {
              id: 76,
              machine: "box-395",
              summary: "uno-work: second pending",
              minutes: 15,
              status: "requested",
              approve_url: "https://gate.uno4.work/r/76?do=a",
            },
          ],
        }),
        stopped: false,
        busy: {},
        fastUntil: 0,
        enrollBusy: false,
        enrollSent: false,
        enrollSentAt: 0,
        enrollError: null,
        focused: null,
      });

      const html = renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <FluidBotView botId="scout" />
        </QueryClientProvider>,
      );
      const cardPos = html.indexOf('data-testid="deploy-approvals-composer"');
      const composerPos = html.indexOf('placeholder="Message Scout"');
      expect(cardPos).toBeGreaterThan(-1);
      expect(composerPos).toBeGreaterThan(cardPos);
      expect(html).toContain("Открыть на 30 мин");
      expect(html).toContain("ещё 1");
      expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
    } finally {
      setDeployApprovalsEnabled(false);
    }
  });
});
