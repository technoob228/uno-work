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

const { BotThinkingIndicator, FluidBotView, liveReplyVisible, messageFallbackLine } =
  await import("./FluidBotView");
const { clearAllAwaitingRepliesForTests, markBotAwaitingReply } =
  await import("../../uno2/botStreamState");
const { PreviewPaneProvider } = await import("../preview/PreviewPaneContext");

async function cooperClient() {
  const demo = createDemoFluidBotsStore();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
  queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), await demo.getStream("cooper"));
  queryClient.setQueryData(uno2QueryKeys.botTasks("cooper"), await demo.listTasks("cooper"));
  queryClient.setQueryData(uno2QueryKeys.botDocs("cooper"), await demo.listDocs("cooper"));
  return { demo, queryClient };
}

describe("FluidBotView", () => {
  it("renders Cooper's conversation with cards, one task line, Settings and Memory", async () => {
    const demo = createDemoFluidBotsStore();
    const bots = await demo.listBots();
    const stream = await demo.getStream("cooper");
    const tasks = await demo.listTasks("cooper");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(uno2QueryKeys.bots, bots);
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), stream);
    queryClient.setQueryData(uno2QueryKeys.botTasks("cooper"), tasks);
    queryClient.setQueryData([...uno2QueryKeys.allBotTasks, bots.map((bot) => bot.id).join(",")], {
      cooper: tasks,
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );

    expect(html).toContain("Cooper");
    // One folded task line: the waiting question first.
    expect(html).toContain("Needs your answer: ");
    expect(html).toContain('data-testid="bot-choice-card-card_cooper_rollout"');
    expect(html).toContain("Recommended");
    expect(html).toContain('data-testid="bot-report-card-');
    expect(html).toContain("Gemini · ");
    // Settings and Memory live in ⋯ now; no Docs / Settings / Memory buttons in the header.
    expect(html).not.toContain('data-testid="open-bot-settings"');
    expect(html).not.toContain('data-testid="toggle-bot-memory"');
    expect(html).not.toContain('data-testid="bot-docs-menu"');
    expect(html).toContain('aria-label="Bot options"');
    // No role text in the header, and one status there: the Tasks pill.
    expect(html).not.toContain("Main Uno orchestrator");
    expect(html).toContain('placeholder="Message Cooper"');
    // ProjectScopeMenu ("All projects" dropdown) is removed from BotComposer.
    expect(html).not.toContain('data-testid="bot-project-picker"');
    expect(html).toContain('data-testid="bot-attach-file"');
    // Desktop Tabs compatibility: SidebarInset uses h-full min-h-0, not h-dvh.
    expect(html).toContain("h-full min-h-0");
    expect(html).not.toContain("h-dvh");
    // User bubble contrast uses bg-secondary + border, never invisible bg-muted/60.
    expect(html).toContain("bg-secondary");
    // No jargon or decoration in the chrome.
    expect(html).not.toMatch(/engine: fluid|MEMORY:INDEX|hand_protocol|computer:395/);
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("opens the last bot you talked to on /bots, Cooper when there is none", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );
    expect(html).toContain('placeholder="Message Cooper"');
  });

  it("shows starter prompts in an empty conversation", async () => {
    const demo = createDemoFluidBotsStore();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, await demo.listBots());
    queryClient.setQueryData(uno2QueryKeys.botStream("seersite"), {
      messages: [],
      active_tasks: [],
    });
    queryClient.setQueryData(uno2QueryKeys.botTasks("seersite"), []);

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="seersite" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-starters"');
    expect(html).toContain("Ask Seersite anything");
    expect(html).not.toContain("no threads to pick");
    expect(html).toContain("Summarize what changed in seersite this week");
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
    expect(html).not.toContain("Cooper");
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
    expect(html).not.toContain('data-testid="bot-service-unreachable"');
    expect(html).not.toContain("sample bots");
    expect(html).not.toContain("Cooper");
  });

  it("is a co-working canvas: the panel toggle with its docs, a board and the doc it made", async () => {
    const { queryClient } = await cooperClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <PreviewPaneProvider>
          <FluidBotView botId="cooper" />
        </PreviewPaneProvider>
      </QueryClientProvider>,
    );
    // Docs moved into the panel itself: no ⌄ beside the toggle.
    expect(html).not.toContain('data-testid="bot-panel-docs"');
    expect(html).toContain('data-testid="toggle-bot-panel"');
    expect(html).toMatch(
      /data-testid="toggle-bot-panel"[^>]*aria-pressed="false"|aria-pressed="false"[^>]*data-testid="toggle-bot-panel"/,
    );
    expect(html).toContain('data-testid="bot-block-board-block_cooper_launch_board"');
    expect(html).toContain('data-testid="bot-block-artifact-block_cooper_launch_plan"');
    expect(html).toContain("Document · v2 · Updated");
    // The overnight report brings its table and a follow-up.
    expect(html).toContain("Restore drill");
    // Nothing is open on the right yet, so nothing rides along with a message.
    expect(html).not.toContain("Working on:");
    // A clean header: no computer chip or terminal next to the bot.
    expect(html).not.toContain("computer-connection-chip");
    expect(html).not.toContain('data-testid="home-terminal"');
    expect(html).not.toMatch(/bot_doc|remote_cow|computer:395/);
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("hides the panel and its docs outside Work's panel (docs only open there)", async () => {
    const { queryClient } = await cooperClient();
    queryClient.setQueryData(uno2QueryKeys.botDocs("cooper"), []);
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    expect(html).not.toContain('data-testid="toggle-bot-panel"');
    expect(html).not.toContain('data-testid="bot-panel-docs"');
    expect(html).not.toContain('data-testid="bot-docs-menu"');
  });

  it("shows the bot's face, not a letter, in the header", async () => {
    const { queryClient } = await cooperClient();
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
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
    queryClient.setQueryData(uno2QueryKeys.botTasks("cooper"), []);
    queryClient.setQueryData(uno2QueryKeys.botDocs("cooper"), []);
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.botStream("cooper") })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new Error("HTTP 502: bad gateway"),
        data: undefined,
      });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-stream-error"');
    expect(html).toContain('data-testid="bot-stream-retry"');
    expect(html).not.toContain('data-testid="bot-starters"');
  });

  it("shows the live Thinking indicator when awaiting a queued reply (reply: null)", async () => {
    const { queryClient } = await cooperClient();
    markBotAwaitingReply("cooper", { baselineBotSeq: 99 });
    try {
      const html = renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <FluidBotView botId="cooper" />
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
    const { queryClient } = await cooperClient();
    const fifty = Array.from({ length: 50 }, (_, index) => ({
      id: `m_${index + 1}`,
      seq: index + 1,
      sender: index % 2 === 0 ? ("user" as const) : ("bot" as const),
      text: `Message ${index + 1}`,
      created_at: "2026-12-13T09:00:00Z",
    }));
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
      messages: fifty,
      active_tasks: [],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="bot-load-earlier"');
    expect(html).toContain("Load earlier messages");
  });

  it("shows a finished task as its card and deduplicates choice card text", async () => {
    const { demo, queryClient } = await cooperClient();
    const stream = await demo.getStream("cooper");
    const tasks = await demo.listTasks("cooper");
    const now = "2026-12-13T09:00:00Z";
    queryClient.setQueryData(uno2QueryKeys.botTasks("cooper"), [
      ...tasks,
      {
        id: "task_finished_1",
        bot_id: "cooper",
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
        bot_id: "cooper",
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
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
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
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    // The end of a task is its card; the engine's own words about it are not printed.
    expect(html).toContain('data-testid="bot-message-sys_task_done"');
    expect(html).toContain('data-testid="task-report-task_finished_1"');
    expect(html).toContain("All good");
    expect(html).not.toContain("says the engine");
    // An answer in words is read whole, with its lists and without a heading of its own.
    expect(html).toMatch(/<p>Two talks today\.<\/p>\s*<ul>\s*<li>Prices/);
    expect(html).toContain('data-testid="task-link-task_words"');
    expect(html).not.toContain("<strong>Today");
    // Duplicate question is rendered ONCE (inside the card), and terminal task locks card as Closed.
    expect(html.match(/Proceed with cleanup\?/g)?.length).toBe(1);
    expect(html).toContain('data-testid="bot-choice-closed"');
    expect(html).toContain("Closed");
  });

  it("renders a system message with cards and blocks like a report, a bare one as a caption", async () => {
    const { demo, queryClient } = await cooperClient();
    const stream = await demo.getStream("cooper");
    const now = "2026-12-13T09:00:00Z";
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
      ...stream,
      messages: [
        {
          id: "sys_plain",
          bot_id: "cooper",
          seq: 100,
          sender: "system",
          text: "Cooper was renamed",
          created_at: now,
        },
        {
          id: "sys_report",
          bot_id: "cooper",
          seq: 101,
          sender: "system",
          text: "Scheduled: morning check",
          created_at: now,
          cards: [{ kind: "report", id: "rep_sys", title: "Morning check", summary: "All green." }],
          blocks: [
            {
              kind: "artifact",
              id: "art_sys",
              doc_id: "doc_rollout_metrics",
              title: "Rollout metrics",
              doc_kind: "csv",
              version: 1,
            },
          ],
        },
      ],
    });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    expect(html).toContain("Cooper was renamed");
    expect(html).not.toContain('data-testid="bot-message-sys_plain"');
    expect(html).toContain('data-testid="bot-message-sys_report"');
    expect(html).toContain("Scheduled: morning check");
    expect(html).toContain('data-testid="bot-report-card-rep_sys"');
    expect(html).toContain('data-testid="bot-block-artifact-art_sys"');
  });

  it("renders user attached fenced files as compact file chips instead of dumping raw code", async () => {
    const { demo, queryClient } = await cooperClient();
    const stream = await demo.getStream("cooper");
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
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
        <FluidBotView botId="cooper" />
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
    const { queryClient } = await cooperClient();
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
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
          <FluidBotView botId="cooper" />
        </PreviewPaneProvider>
      </QueryClientProvider>,
    );
    expect(html).toContain("prepared-bot-card");
    for (const shown of [
      "Create the bot “Garden”?",
      "Browser lead",
      "Runs the browser project.",
      "None, it works in Uno cloud",
      "Not now",
    ])
      expect(html).toContain(shown);
  });

  it("renders schedule confirmation, onboarding Save/Edit, and secret grant cards", async () => {
    const { queryClient } = await cooperClient();
    queryClient.setQueryData(uno2QueryKeys.botStream("cooper"), {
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
        <FluidBotView botId="cooper" />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="schedule-confirm-details"');
    expect(html).toContain("Daily at 09:00");
    expect(html).toContain("Europe/Moscow");
    expect(html).toContain('data-testid="onboarding-draft-preview"');
    expect(html).toContain("never send external emails");
    expect(html).toContain('data-testid="grant-secrets-details"');
    expect(html).toContain("STRIPE_KEY");
  });
});
