import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { BotInboxItem, BotProfile, BotTask } from "../../uno2/types";
import { uno2QueryKeys } from "../../uno2/useUno2Data";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

// The direct-thread box is the v1 Home composer itself; a marker here.
vi.mock("../computer/home/HomeComposer", () => ({
  HomeComposer: (props: { toolbarStart?: ReactNode; placeholder?: string }) => (
    <div data-testid="v1-home-composer" data-placeholder={props.placeholder}>
      {props.toolbarStart}
    </div>
  ),
}));

const { activeBotTasks, BotInProgressCards, BotNeedsYouRows, botNeedsYouItems } =
  await import("./HomeBotSections");
const {
  DIRECT_THREAD,
  OPEN_CHAT_HINT,
  botChipClickAction,
  defaultComposerTarget,
  HomeUniversalComposer,
} = await import("./HomeUniversalComposer");

const NOW = Date.parse("2026-12-10T12:00:00Z");

function inboxItem(patch: Partial<BotInboxItem> = {}): BotInboxItem {
  return {
    id: "task:cooper:t1",
    kind: "needs_input",
    bot_id: "cooper",
    bot_name: "Cooper",
    task_id: "t1",
    title: "Roll out the DNS change",
    summary: "Switch all regions now or one first?",
    options: [
      { label: "One region first", recommended: true },
      { label: "All at once", value: "all" },
    ],
    created_at: "2026-12-10T11:50:00Z",
    updated_at: "2026-12-10T11:55:00Z",
    ...patch,
  };
}

function bot(id: string, name: string): BotProfile {
  return {
    id,
    name,
    emoji: "",
    role: "",
    projects: [],
    allowed_computers: [],
    model_roles: {} as BotProfile["model_roles"],
    engine: "fluid",
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
  };
}

function task(id: string, status: BotTask["status"], updated: string): BotTask {
  return {
    id,
    bot_id: "cooper",
    title: `Task ${id}`,
    mode: "focused",
    status,
    role_tier: "coder",
    target_hand: "ephemeral",
    rules: [],
    summary: "",
    created_at: updated,
    updated_at: updated,
  };
}

function render(node: ReactNode, queryClient = new QueryClient()) {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

describe("bots in Home's Needs you", () => {
  it("lists only the questions that wait, the same ones the sidebar counts", () => {
    const items = botNeedsYouItems({
      items: [
        inboxItem(),
        inboxItem({ id: "task:uno:t2", kind: "completed", task_id: "t2" }),
        inboxItem({ id: "task:uno:t3", kind: "failed", task_id: "t3" }),
      ],
      waiting_count: 1,
      unread_count: 2,
    });
    expect(items.map((item) => item.task_id)).toEqual(["t1"]);
  });

  it("keeps the reply box behind a quiet Reply when the question has options", () => {
    const html = render(<BotNeedsYouRows items={[inboxItem()]} now={NOW} />);
    expect(html).toContain('data-testid="home-bot-question-t1"');
    expect(html).toContain("Cooper");
    expect(html).toContain("Roll out the DNS change");
    expect(html).toContain("Switch all regions now or one first?");
    expect(html).toContain("5 min");
    expect(html).toContain('data-testid="home-bot-choice"');
    expect(html).toContain("One region first");
    expect(html).toContain("All at once");
    expect(html).toContain('data-testid="home-bot-reply-toggle"');
    expect(html).not.toContain('data-testid="home-bot-reply"');
    expect(html).toContain('data-testid="home-bot-open"');
    expect(html).not.toMatch(/border-l-[2-9]|border-s-[2-9]|shadow-\[inset/);
  });

  it("shows the reply box at once when the question has no options", () => {
    const html = render(<BotNeedsYouRows items={[inboxItem({ options: [] })]} now={NOW} />);
    expect(html).toContain('placeholder="Reply to Cooper"');
    expect(html).toContain('data-testid="home-bot-reply"');
    expect(html).not.toContain('data-testid="home-bot-reply-toggle"');
    expect(html).not.toContain('data-testid="home-bot-choice"');
    expect(html).toContain('data-testid="home-bot-open"');
  });

  it("renders nothing when no bot waits", () => {
    expect(render(<BotNeedsYouRows items={[]} now={NOW} />)).toBe("");
  });
});

describe("bots in Home's In progress", () => {
  it("keeps running and queued tasks across bots, newest first", () => {
    const cooper = bot("cooper", "Cooper");
    const uno = bot("uno", "Uno");
    const rows = activeBotTasks([cooper, uno], {
      cooper: [
        task("a", "running", "2026-12-10T11:00:00Z"),
        task("b", "done", "2026-12-10T11:59:00Z"),
        task("c", "waiting_user", "2026-12-10T11:58:00Z"),
      ],
      uno: [task("d", "queued", "2026-12-10T11:30:00Z")],
    });
    expect(rows.map((row) => `${row.bot.id}:${row.task.id}`)).toEqual(["uno:d", "cooper:a"]);
    expect(activeBotTasks([cooper], undefined)).toEqual([]);
  });

  it("renders each task with its bot, status and where it runs", () => {
    const html = render(
      <BotInProgressCards
        tasks={[
          { bot: bot("cooper", "Cooper"), task: task("a", "running", "2026-12-10T11:58:00Z") },
        ]}
        now={NOW}
      />,
    );
    expect(html).toContain('data-testid="home-bot-task-a"');
    expect(html).toContain("Task a");
    expect(html).toContain("Running · ");
    expect(html).toContain("2 min");
  });
});

describe("Home's universal composer", () => {
  it("writes to the main bot by default, else a direct thread", () => {
    const bots = [bot("uno", "Uno"), bot("cooper", "Cooper")];
    expect(defaultComposerTarget(bots, "seersite")).toBe("cooper");
    expect(defaultComposerTarget(bots, "uno")).toBe("uno");
    expect(defaultComposerTarget([], "cooper")).toBe(DIRECT_THREAD);
  });

  it("opens on the bot's box with a quiet target pill", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, [bot("cooper", "Cooper"), bot("uno", "Uno")]);
    const html = render(
      <HomeUniversalComposer
        environmentId={null}
        defaultFolder={null}
        onStart={async () => undefined}
        onDropProject={() => undefined}
      />,
      queryClient,
    );
    expect(html).toContain('data-testid="home-universal-composer"');
    expect(html).toContain('placeholder="Message Cooper"');
    expect(html).toContain('data-testid="home-composer-target"');
    expect(html).not.toContain('data-testid="v1-home-composer"');
    // The main bot is lit; a bot's chip opens its conversation (not a radio).
    expect(html).toContain('aria-current="true"');
    // The lit chip says a second click opens its chat; the others say who you'd write to.
    expect(html).toContain(`aria-description="${OPEN_CHAT_HINT}"`);
    expect(html).toContain('title="Write to Uno"');
    expect(html).not.toContain('role="radio"');
    // The quiet line: the model doing its work and its plan, never Sonnet.
    expect(html).toContain('data-testid="home-bot-model"');
    expect(html).toContain("Opus 5.5 · Uno AI");
    expect(html).not.toMatch(/sonnet/i);
  });

  it("opens the picked bot's chat on a second click, picks on the first", () => {
    expect(botChipClickAction("cooper", "cooper")).toBe("open-chat");
    expect(botChipClickAction("cooper", "mia")).toBe("select");
    expect(botChipClickAction(DIRECT_THREAD, "mia")).toBe("select");
  });

  it("falls back to a direct thread when the bots can't be reached", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.bots })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new Error("HTTP 502"),
        data: undefined,
      });
    const html = render(
      <HomeUniversalComposer
        environmentId={null}
        defaultFolder={null}
        onStart={async () => undefined}
        onDropProject={() => undefined}
      />,
      queryClient,
    );
    expect(html).toContain('data-testid="v1-home-composer"');
    expect(html).toContain('data-placeholder="What do you want to build?"');
    // The pill still says where the message goes.
    expect(html).toContain("Direct thread");
  });
});
