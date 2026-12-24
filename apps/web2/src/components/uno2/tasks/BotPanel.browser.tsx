/**
 * A bot's panel as the person meets it: the chat with the real panel beside it.
 * The bot service is a fake at the wire, so what these tests read in a request
 * is what the bot gets.
 */
import "../../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../../uno2/fluidBotsClient";
import type { BotMessage, BotTask, NeedsYou } from "../../../uno2/types";

const { fetchImpl } = vi.hoisted(() => ({ fetchImpl: vi.fn<typeof fetch>() }));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  Link: ({ children }: { children?: ReactNode }) => <a>{children}</a>,
}));
vi.mock("../../sidebar/SidebarShowButton", () => ({ SidebarShowButton: () => null }));
vi.mock("../WorkspaceComputerControls", async (original) => ({
  ...(await original<typeof import("../WorkspaceComputerControls")>()),
  useWorkspaceEnvironmentId: () => null,
}));
vi.mock("../../../uno2/fluidBotsClient", async (original) => {
  const actual = await original<typeof import("../../../uno2/fluidBotsClient")>();
  let client: FluidBotsClient | undefined;
  return {
    ...actual,
    getSharedFluidBotsClient: () =>
      (client ??= actual.createFluidBotsClient({
        baseUrl: "https://bots.test",
        fallbackToDemo: false,
        fetchImpl,
      })),
  };
});

const { PreviewPane } = await import("../../preview/PreviewPane");
const { PreviewPaneProvider } = await import("../../preview/PreviewPaneContext");
const { SidebarProvider } = await import("../../ui/sidebar");
const { useBotReviewPanelStore } = await import("../../../uno2/botReviewPanelStore");
const { FluidBotView } = await import("../FluidBotView");
const { panelAttention } = await import("./panelAttention");
const { useTasksTabStore } = await import("./tasksTabStore");

const AT = new Date().toISOString();
const BOT = { id: "scout", name: "Scout", emoji: "", role: "", projects: [], engine: "fluid" };
const CSV = "/v1/artifacts/scout/files/price-list.csv";

const task = (id: string, extra: Partial<BotTask> = {}): BotTask => ({
  id,
  bot_id: "scout",
  title: `Task ${id}`,
  mode: "focused",
  status: "running",
  role_tier: "coder",
  rules: [],
  summary: "",
  created_at: AT,
  updated_at: AT,
  ...extra,
});
const ALLOW: NeedsYou = {
  id: "access-1",
  kind: "access",
  text: "Allow running commands on “demo-work”",
  detail: "It runs commands and changes files in the bakery-shop folder.",
  since: AT,
  action: {
    type: "press_card",
    card_id: "card-allow",
    label: "Allow",
    value: "allow_access",
    decline: { label: "Not now", value: "deny_access" },
  },
};
const PRICES = task("prices", {
  title: "Pricing page",
  status: "done",
  headline: "The pricing page is ready",
  workstream: { id: "project:shop", title: "Online shop" },
  deliverables: [{ id: "d1", kind: "file", title: "price-list.csv", url: CSV }],
  report: { title: "Pricing page: what was done", updated_at: AT },
});
const LETTER = {
  id: "doc-letter",
  bot_id: "scout",
  title: "Holiday letter",
  kind: "markdown",
  content: "Dear neighbours, the ovens are on.",
  version: 1,
  updated_by: "bot",
  created_at: AT,
  updated_at: AT,
};
const said = (seq: number, extra: Partial<BotMessage>): BotMessage => ({
  id: `m${seq}`,
  seq,
  sender: "bot",
  text: "",
  created_at: AT,
  ...extra,
});

let tasks: readonly BotTask[];
let messages: readonly BotMessage[];
/** Every write: where to, and what the bot would read. */
let sent: { readonly path: string; readonly body: Record<string, unknown> }[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

let queries: QueryClient;
beforeEach(async () => {
  tasks = [PRICES];
  messages = [said(1, { text: "Hello" })];
  sent = [];
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.localStorage.clear();
  window.sessionStorage.clear();
  useTasksTabStore.setState({ cards: {}, news: {}, drafts: {} });
  useBotReviewPanelStore.getState().closeReview();
  Object.assign(panelAttention, { touchMs: null, keyMs: null, overFrame: false, byBot: null });
  fetchImpl.mockReset();
  fetchImpl.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (init?.method && init.method !== "GET") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      sent.push({ path, body });
      if (!path.endsWith("/messages")) return json({ ok: true, task: tasks[0] });
      const reply = said(100 + sent.length, { text: "On it" });
      messages = [...messages, reply];
      return json({ reply, spawned_tasks: [], steered_tasks: [], memory_updates: [] });
    }
    if (path === "/v1/bots") return json({ bots: [BOT] });
    if (path === "/v1/inbox") return json({ items: [] });
    if (path.endsWith("/tasks")) return json({ tasks });
    if (path.endsWith("/stream")) return json({ messages, active_tasks: [] });
    if (path.endsWith("/docs")) return json({ docs: [] });
    if (path.endsWith("/docs/doc-letter")) return json({ doc: LETTER });
    if (path.endsWith("/tasks/prices")) {
      // Only the whole task has the words of its report.
      return json({
        task: { ...PRICES, report: { ...PRICES.report, text: "## Prices\n\nAll 14 match." } },
      });
    }
    return json({ error: "NOT_FOUND" }, 404);
  });
  // The files of the bot service are read past the client.
  vi.spyOn(window, "fetch").mockImplementation(async (input) =>
    String(input instanceof Request ? input.url : input).includes("/v1/artifacts/")
      ? new Response("Item,Price\nApple pie,24.00", { headers: { "Content-Type": "text/csv" } })
      : json({}, 404),
  );
  // Below 768 px the panel is a phone's sheet and what the bot opens waits.
  await page.viewport(1280, 800);
});

function App() {
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({
        component: () => (
          <PreviewPaneProvider>
            <SidebarProvider className="h-dvh! min-h-0!" defaultOpen={false}>
              <FluidBotView botId="scout" />
              <PreviewPane />
            </SidebarProvider>
          </PreviewPaneProvider>
        ),
      }),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    }),
  );
  return (
    <QueryClientProvider client={queries}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
}

const byId = (id: string) => page.getByTestId(id);
/** What is on top in the panel: the box under the tabs stays there, hidden. */
const shown = (id: string) =>
  [...document.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`)].find(
    (node) => node.offsetParent !== null,
  );
const openPanel = async () => {
  await render(<App />);
  await byId("toggle-bot-panel").click();
  await expect.element(byId("panel-tasks-tab")).toBeVisible();
};
/** The window looks again, as it does by itself every few seconds. */
const lookAgain = () => queries.invalidateQueries();
const writtenInPanel = async (words: string) => {
  const box = shown("task-feedback")!;
  await userEvent.click(box);
  await userEvent.type(box, words);
};
const lastWords = () => sent.findLast(({ path }) => path.endsWith("/messages"))?.body;

describe("Tasks is the first tab", () => {
  it("the panel opens with it, a file opens beside it, closing the file leads back", async () => {
    await openPanel();
    const tab = byId("panel-tasks-tab");
    await expect.element(tab).toHaveAttribute("aria-selected", "true");
    await expect.element(byId("tasks-stream-project:shop")).toHaveTextContent("Pricing page");

    await byId("task-chip-file").click();
    await expect.element(page.getByText("Apple pie")).toBeVisible();
    await expect.element(tab).toHaveAttribute("aria-selected", "false");

    await userEvent.keyboard("{Escape}");
    await page.getByRole("button", { name: /Close price-list/ }).click();
    await expect.element(tab).toHaveAttribute("aria-selected", "true");
    await expect.element(byId("task-row-prices")).toBeVisible();
  });

  it("a report in words opens in a tab of its own; the bar above it leads to its task", async () => {
    await openPanel();
    await byId("task-chip-report").click();
    await expect.element(page.getByText("All 14 match.")).toBeVisible();
    await byId("result-task").click();
    await expect.poll(() => shown("task-page")?.textContent).toContain("The pricing page is ready");
    await expect.element(byId("panel-tasks-tab")).toHaveAttribute("aria-selected", "true");
  });

  it("a document has the same way back in its own bar", async () => {
    tasks = [
      task("letter", {
        title: "Write to the regulars",
        status: "done",
        headline: "The letter is ready",
        report: { title: "Holiday letter", doc_id: LETTER.id, updated_at: AT },
      }),
    ];
    await openPanel();
    await byId("task-chip-report").click();
    await expect.element(page.getByText("the ovens are on")).toBeVisible();
    await byId("bot-doc-bar").getByTestId("result-task").click();
    await expect.poll(() => shown("task-page")?.textContent).toContain("The letter is ready");
  });

  it("a picture that didn't load is a row that opens it, not a dead mark", async () => {
    vi.spyOn(window, "fetch").mockImplementation(async () => json({}, 503));
    const url = "/v1/artifacts/scout/files/poster.png";
    tasks = [
      task("poster", {
        status: "done",
        headline: "The poster is ready",
        deliverables: [{ id: "p", kind: "image", title: "Poster for the window", url }],
      }),
    ];
    await openPanel();
    await byId("task-row-poster").click();
    await byId("task-proof-file").click();
    await expect.element(byId("panel-tasks-tab")).toHaveAttribute("aria-selected", "false");
  });
});

describe("tasks in the chat", () => {
  it("one is a line that opens its card on the right", async () => {
    messages = [said(1, { text: "On it", task_ids: ["prices"] })];
    await render(<App />);
    const line = byId("task-link-prices");
    await expect.element(line).toHaveTextContent("Pricing pageThe pricing page is ready");
    await line.click();
    await expect.poll(() => shown("task-page")?.textContent).toContain("The pricing page is ready");
  });

  it("several of one message are one line too; it opens the list", async () => {
    tasks = [PRICES, task("photos", { title: "Menu photos" }), task("zones", { title: "Zones" })];
    messages = [said(1, { text: "On it", task_ids: ["prices", "photos", "zones"] })];
    await render(<App />);
    const line = byId("task-links-all");
    await expect.element(line).toHaveTextContent("3 tasks");
    await expect.element(line).toHaveTextContent("Pricing page, Menu photos, Zones");
    await expect.element(line).toHaveTextContent("2 working · 1 ready");
    expect(document.querySelector('[data-testid^="task-link-"]')).toBeNull();
    await line.click();
    await expect.element(byId("task-row-photos")).toBeVisible();
  });
});

describe("what needs the person", () => {
  it("eight tasks behind one Allow are one row; one press sends its card once", async () => {
    tasks = Array.from({ length: 8 }, (_, index) =>
      task(`w${index}`, { status: "waiting_user", needs_you: ALLOW }),
    );
    await openPanel();
    await expect.element(byId("panel-tasks-count")).toHaveTextContent("1");
    const rows = byId("tasks-needs-you").element().querySelectorAll("li");
    expect(rows).toHaveLength(1);
    expect(rows[0]!.textContent).toContain("8 tasks wait for this");
    // What the press allows stands beside it, whole.
    expect(rows[0]!.textContent).toContain(ALLOW.detail);
    expect(document.body.textContent).not.toMatch(/try again/i);

    await byId("need-press").click();
    await expect.element(byId("need-pressed")).toBeVisible();
    await expect.poll(lastWords).toMatchObject({ text: "allow_access", card_id: "card-allow" });
    expect(sent.filter(({ path }) => path.endsWith("/messages"))).toHaveLength(1);
    // They go on by themselves: nothing is left to press.
    tasks = tasks.map(({ needs_you: _need, ...rest }) => ({ ...rest, status: "running" }));
    await lookAgain();
    await expect.element(byId("tasks-needs-you")).not.toBeInTheDocument();
  });

  it("what waits by itself isn't there", async () => {
    tasks = [
      task("limit", {
        status: "queued",
        waiting: { reason: "limit", text: "Claude is at its limit, goes on at 18:00" },
      }),
    ];
    await openPanel();
    await expect.element(byId("task-row-limit")).toHaveTextContent("goes on at 18:00");
    expect(document.querySelector('[data-testid="tasks-needs-you"]')).toBeNull();
    expect(document.querySelector('[data-testid="panel-tasks-count"]')).toBeNull();
  });
});

describe("words written in the panel", () => {
  it("from a card name the task, from a file the file with its text and its task", async () => {
    await openPanel();
    await byId("task-row-prices").click();
    await expect.element(byId("task-page")).toBeVisible();
    await writtenInPanel("Add the photos{Enter}");
    await expect.poll(lastWords).toMatchObject({
      text: "Add the photos",
      active_panel: { source: "task", task_id: "prices", title: "Pricing page" },
    });
    // They are in the chat: the box is free at once.
    await expect.poll(() => (shown("task-feedback") as HTMLTextAreaElement).value).toBe("");

    await byId("task-proof-file").click();
    await expect.element(page.getByText("Apple pie")).toBeVisible();
    await writtenInPanel("Apple pie is 25 now{Enter}");
    await expect.poll(lastWords).toMatchObject({
      text: "Apple pie is 25 now",
      active_panel: {
        source: "url",
        url: CSV,
        title: "price-list.csv",
        task_id: "prices",
        content_excerpt: "Item,Price\nApple pie,24.00",
      },
    });
  });

  it("go to the task itself where the service has none of the new fields", async () => {
    tasks = [task("old", { title: "Old task" })];
    await openPanel();
    await byId("task-row-old").click();
    await writtenInPanel("Keep it short{Enter}");
    await expect
      .poll(() => sent.map(({ path }) => path))
      .toEqual(["/v1/bots/scout/tasks/old/steer"]);
    expect(sent[0]!.body).toMatchObject({ text: "Keep it short" });
  });
});

describe("what the bot opens by itself", () => {
  const opens = (seq: number) =>
    said(seq, {
      text: "Look at the prices",
      panel_action: { action: "open", kind: "file", title: "price-list.csv", url: CSV } as never,
    });

  it("comes on top while the person only watches", async () => {
    await openPanel();
    await expect.element(byId("task-row-prices")).toBeVisible();
    // The press that opened the panel is over.
    panelAttention.touchMs = null;
    messages = [...messages, opens(2)];
    await lookAgain();
    await expect.element(page.getByText("Apple pie")).toBeVisible();
    expect(document.querySelector('[data-testid="panel-news"]')).toBeNull();
  });

  it("doesn't open a closed panel under the hands of the person who writes", async () => {
    await render(<App />);
    const box = byId("bot-message-input");
    await userEvent.type(box, "And what about");
    messages = [...messages, opens(2)];
    await lookAgain();
    await expect.element(page.getByText("Look at the prices")).toBeVisible();
    await new Promise((done) => setTimeout(done, 1_200));
    expect(document.querySelector("aside")!.getAttribute("aria-hidden")).toBe("true");
    // The words are sent: now it can come.
    await userEvent.type(box, " the flowers{Enter}");
    await expect.element(page.getByText("Apple pie")).toBeVisible();
  });

  it("waits beside while the person writes, with a word about it", async () => {
    await openPanel();
    await byId("task-row-prices").click();
    await writtenInPanel("Half a sentence");
    messages = [...messages, opens(2)];
    await lookAgain();
    await expect.element(byId("panel-news")).toHaveTextContent("Scout opened price-list.csv");
    // Nothing moved: the card, the words and the cursor are where they were.
    expect(shown("task-page")).toBeTruthy();
    expect(document.activeElement).toBe(shown("task-feedback"));
    await userEvent.keyboard(" more");
    expect((shown("task-feedback") as HTMLTextAreaElement).value).toBe("Half a sentence more");

    await byId("panel-news-show").click();
    await expect.element(page.getByText("Apple pie")).toBeVisible();
    await expect.element(byId("panel-news")).not.toBeInTheDocument();
    // And back: the words are still there.
    await byId("panel-tasks-tab").click();
    await expect
      .poll(() => (shown("task-feedback") as HTMLTextAreaElement).value)
      .toBe("Half a sentence more");
  });
});

it("an address that must not open is a name, not a button", async () => {
  tasks = [
    task("odd", {
      status: "done",
      headline: "Ready",
      deliverables: [
        { id: "a", kind: "site", title: "Script", url: "javascript:alert(1)" },
        { id: "b", kind: "site", title: "Plain", url: "http://shop.example/" },
        { id: "c", kind: "teapot" as never, title: "Fine", url: "https://shop.example/" },
      ],
    }),
  ];
  await openPanel();
  await byId("task-row-odd").click();
  await expect.element(byId("task-artifacts")).toBeVisible();
  const rows = [...byId("task-artifacts").element().querySelectorAll("li")];
  expect(rows.map((row) => row.querySelector("button") !== null)).toEqual([false, false, true]);
});
