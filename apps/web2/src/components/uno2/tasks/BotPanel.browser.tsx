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
const { forgetChosenFilters } = await import("./taskFilter");

const AT = new Date().toISOString();
const BOT = { id: "scout", name: "Scout", emoji: "", role: "", projects: [], engine: "fluid" };
const FERN = { ...BOT, id: "fern", name: "Fern" };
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

let tasks: BotTask[];
/** The first task whole: only here are the words of its report. */
let whole: BotTask;
let messages: readonly BotMessage[];
/** Before a doc is there: a slow network. */
let docComes: Promise<void>;
/** How long every answer takes. */
let answersInMs: number;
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
  whole = { ...PRICES, report: { ...PRICES.report!, text: "## Prices\n\nAll 14 match." } };
  messages = [said(1, { text: "Hello" })];
  docComes = Promise.resolve();
  answersInMs = 0;
  sent = [];
  queries = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  window.localStorage.clear();
  window.sessionStorage.clear();
  useTasksTabStore.setState({ cards: {}, news: {}, drafts: {} });
  forgetChosenFilters();
  useBotReviewPanelStore.getState().closeReview();
  Object.assign(panelAttention, { touchMs: null, keyMs: null, overFrame: false, byBot: null });
  fetchImpl.mockReset();
  fetchImpl.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    if (answersInMs > 0) await new Promise((done) => setTimeout(done, answersInMs));
    if (init?.method && init.method !== "GET") {
      const body = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
      sent.push({ path, body });
      if (!path.endsWith("/messages")) return json({ ok: true, task: tasks[0] });
      const reply = said(100 + sent.length, { text: "On it" });
      messages = [...messages, reply];
      return json({ reply, spawned_tasks: [], steered_tasks: [], memory_updates: [] });
    }
    if (path === "/v1/bots") return json({ bots: [BOT, FERN] });
    if (path === "/v1/inbox") return json({ items: [] });
    if (path.endsWith("/tasks")) return json({ tasks });
    if (path.endsWith("/stream")) return json({ messages, active_tasks: [] });
    if (path.endsWith("/docs")) return json({ docs: [] });
    if (path.endsWith("/docs/doc-letter")) {
      await docComes;
      return json({ doc: LETTER });
    }
    if (path.endsWith("/tasks/prices")) return json({ task: whole });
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

/** To the window of another bot. */
let goTo: (botId: string) => void;
function Chat() {
  const [botId, setBotId] = useState("scout");
  goTo = setBotId;
  return <FluidBotView botId={botId} />;
}

function App() {
  const [router] = useState(() =>
    createRouter({
      routeTree: createRootRoute({
        component: () => (
          <PreviewPaneProvider>
            <SidebarProvider className="h-dvh! min-h-0!" defaultOpen={false}>
              <Chat />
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
const fetched = (end: string) =>
  fetchImpl.mock.calls.filter(([input]) => new URL(String(input)).pathname.endsWith(end)).length;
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

  it("a report that came while the card was open is read at once", async () => {
    const { report: _report, headline: _headline, deliverables: _made, ...asked } = PRICES;
    const done = whole;
    whole = { ...asked, status: "running" };
    tasks = [whole];
    answersInMs = 40;
    await openPanel();
    await byId("task-row-prices").click();
    await byId("task-details-toggle").click();
    await expect.poll(() => fetched("/tasks/prices")).toBe(1);

    // Over a moment later: the window looks at its lists, not at every task whole.
    const over = { updated_at: new Date(Date.parse(AT) + 60_000).toISOString() };
    whole = { ...done, ...over };
    tasks = [{ ...PRICES, ...over }];
    await queries.refetchQueries({ queryKey: ["uno2", "bots", "scout", "tasks"], exact: true });
    await byId("task-report").click();
    await expect.element(page.getByText("All 14 match.")).toBeVisible();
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
  const engineSays = (seq: number, id: string) =>
    ({ ...said(seq, { text: `[Task done] ${id}`, task_ids: [id] }), sender: "system" }) as BotMessage;

  it("a finished task has no line of its own there: the one under the box opens its card", async () => {
    tasks = [PRICES];
    messages = [said(1, { text: "On it", task_ids: ["prices"] }), engineSays(2, "prices")];
    await render(<App />);
    const line = byId("bot-task-line");
    await expect.element(line).toHaveTextContent("Ready: Pricing page");
    expect(document.querySelector('[data-testid^="task-report-"]')).toBeNull();
    expect(document.querySelector('[data-testid^="task-link"]')).toBeNull();
    expect(page.getByText("[Task done]").elements()).toHaveLength(0);
    await line.click();
    await expect.poll(() => shown("task-page")?.textContent).toContain("The pricing page is ready");
  });

  it("the row under the beginning of a long result opens all of it, not the card", async () => {
    const row = { task_id: "prices", title: "Pricing page", state: "done", line: "The beginning" } as const;
    messages = [
      said(1, {
        text: "All 14 prices match.",
        digest: { updated_at: AT, items: [row] },
        panel_action: { action: "open", kind: "report", title: "Report", task_id: "prices" },
      }),
      // Without a report to open the row leads to the task, as before.
      said(2, { text: "The same.", digest: { updated_at: AT, items: [row] } }),
    ];
    await render(<App />);
    const pressRow = (at: number) =>
      userEvent.click(document.querySelectorAll('[data-testid="bot-digest-prices"]')[at]!);
    await expect.element(byId("bot-digest-prices").first()).toBeVisible();
    await pressRow(0);
    await expect.element(page.getByText("All 14 match.")).toBeVisible();
    expect(shown("task-page")).toBeUndefined();
    await pressRow(1);
    await expect.poll(() => shown("task-page")?.textContent).toContain("The pricing page is ready");
  });

  it("a report opened by the bot itself is a result already seen", async () => {
    tasks = [task("map", { title: "Map" })];
    await render(<App />);
    await expect.element(byId("bot-task-line")).toHaveTextContent("Working on: Map");
    tasks = [PRICES, task("map", { title: "Map" })];
    await lookAgain();
    await expect.element(byId("bot-task-line")).toHaveTextContent("Ready: Pricing page");
    messages = [
      ...messages,
      said(2, {
        text: "The report",
        panel_action: { action: "open", kind: "report", title: "Report", task_id: "prices" },
      }),
    ];
    await lookAgain();
    await expect.element(byId("bot-task-line")).toHaveTextContent("Working on: Map");
  });

  it("the line, the face and the Tasks tab say one number; the line opens the list, not the last card", async () => {
    tasks = [
      PRICES,
      ...["a", "b", "c"].map((id) => task(id, { status: "waiting_user", needs_you: ALLOW })),
      task("letter", { status: "waiting_user", waiting_question: "Which one?" }),
    ];
    await openPanel();
    await byId("task-row-prices").click();
    await expect.element(byId("task-page")).toBeVisible();
    const line = byId("bot-task-line");
    await expect.element(line).toHaveTextContent("2 things need you");
    await expect.element(byId("panel-tasks-count")).toHaveTextContent("2");
    expect(document.querySelector('[title="2 things need you"]')).not.toBeNull();
    await line.click();
    await expect.element(byId("task-row-prices")).toBeVisible();
    expect(shown("task-page")).toBeUndefined();
  });

  it("the line opens the list from a closed panel that was left on a card", async () => {
    tasks = [PRICES, task("photos", { title: "Menu photos" }), task("zones", { title: "Zones" })];
    await openPanel();
    await byId("task-row-photos").click();
    await byId("toggle-bot-panel").click();
    await expect.element(byId("bot-task-line")).toHaveTextContent("Working on 2 tasks");
    await byId("bot-task-line").click();
    await expect.element(byId("task-row-photos")).toBeVisible();
  });
});

describe("which tasks the list shows", () => {
  const over = (id: string) =>
    task(id, { status: "done", title: `Old ${id}`, result: "Done", closed_at: AT });
  const filter = (id: string) => byId(`task-filter-${id}`);

  it("what goes on is first; Done says that something needs the person and leads there", async () => {
    tasks = [
      PRICES,
      task("map", { title: "Map" }),
      over("a"),
      over("b"),
      task("gate", { status: "waiting_user", needs_you: ALLOW }),
    ];
    await openPanel();
    await expect.element(filter("active")).toHaveAttribute("aria-checked", "true");
    await expect.element(filter("active")).toHaveTextContent("Active3");
    await expect.element(filter("all")).toHaveTextContent("All5");
    await expect.element(filter("done")).toHaveTextContent("Done2");
    await expect.element(byId("tasks-needs-you")).toBeVisible();
    expect(shown("task-row-a")).toBeUndefined();

    await filter("all").click();
    await expect.element(byId("task-row-a")).toBeVisible();
    await expect.element(byId("task-row-map")).toBeVisible();
    await expect.element(byId("tasks-needs-you")).toBeVisible();

    await filter("done").click();
    await expect.element(byId("task-row-b")).toBeVisible();
    expect(shown("task-row-map")).toBeUndefined();
    expect(shown("tasks-needs-you")).toBeUndefined();
    await byId("tasks-needs-elsewhere").click();
    await expect.element(byId("tasks-needs-you")).toBeVisible();
    await expect.element(filter("active")).toHaveAttribute("aria-checked", "true");
  });

  it("each bot remembers its own, also when the window is opened again", async () => {
    tasks = [task("map"), over("a")];
    await openPanel();
    await filter("done").click();
    goTo("fern");
    await byId("toggle-bot-panel").click();
    await expect.element(filter("active")).toHaveAttribute("aria-checked", "true");
    forgetChosenFilters();
    goTo("scout");
    await expect.element(filter("done")).toHaveAttribute("aria-checked", "true");
    await expect.element(byId("task-row-a")).toBeVisible();
  });

  it("the line under the chat never leads to a list that hides what it says", async () => {
    tasks = [
      over("a"),
      task("gate", { status: "waiting_user", needs_you: ALLOW }),
      task("letter", { status: "waiting_user", waiting_question: "Which one?" }),
    ];
    await openPanel();
    await filter("done").click();
    await expect.element(byId("tasks-needs-elsewhere")).toHaveTextContent("2 things need you");
    await expect.element(byId("bot-task-line")).toHaveTextContent("2 things need you");
    await byId("bot-task-line").click();
    await expect.element(byId("tasks-needs-you")).toBeVisible();
  });

  it("a failure that Done doesn't show stays news", async () => {
    tasks = [over("a"), task("map")];
    await openPanel();
    await filter("done").click();
    tasks = [over("a"), task("map", { status: "failed", error: "No network" })];
    await lookAgain();
    await expect.element(byId("bot-task-line")).toHaveTextContent("Didn't finish");
    await new Promise((done) => setTimeout(done, 300));
    await expect.element(byId("bot-task-line")).toBeVisible();
    await filter("active").click();
    await expect.poll(() => shown("bot-task-line")).toBeUndefined();
  });

  it("goes by the arrows, and says in words when there is nothing", async () => {
    tasks = [];
    await openPanel();
    await expect.element(byId("tasks-empty")).toHaveTextContent("Nothing is going on");
    (filter("active").element() as HTMLElement).focus();
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(byId("tasks-empty")).toHaveTextContent("No tasks yet");
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(byId("tasks-empty")).toHaveTextContent("Nothing is finished yet");
    expect(document.activeElement).toBe(filter("done").element());
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(filter("active")).toHaveAttribute("aria-checked", "true");
  });
});

describe("the box under the list", () => {
  const box = () => shown("task-feedback") as HTMLTextAreaElement;

  it("gives the bot a task once, and the bot knows where it was written", async () => {
    await openPanel();
    expect(box().placeholder).toBe("Give Scout a task or a note…");
    answersInMs = 300;
    await writtenInPanel("Order more flour{Enter}{Enter}");
    await new Promise((done) => setTimeout(done, 700));
    expect(sent.map(({ body }) => [body["text"], body["active_panel"]])).toEqual([
      ["Order more flour", { source: "task", kind: "list", title: "Tasks" }],
    ]);
    expect(box().value).toBe("");
    await expect.element(byId("task-list")).toBeVisible();
  });

  it("keeps the words that weren't taken, and each bot has its own", async () => {
    await openPanel();
    const answer = fetchImpl.getMockImplementation()!;
    fetchImpl.mockImplementation(async (input, init) =>
      init?.method === "POST" ? json({ error: "no" }, 503) : answer(input, init),
    );
    await writtenInPanel("Order more flour{Enter}");
    await expect.poll(() => box().value).toBe("Order more flour");
    goTo("fern");
    await byId("toggle-bot-panel").click();
    await expect.poll(() => box()?.placeholder).toContain("Give Fern");
    expect(box().value).toBe("");
    goTo("scout");
    await expect.poll(() => box()?.value).toBe("Order more flour");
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

  it("of three questions two are seen, the third is one press away", async () => {
    tasks = [1, 2, 3].map((n) => task(`w${n}`, { status: "waiting_user", waiting_question: `${n}?` }));
    await openPanel();
    const needs = byId("tasks-needs-you");
    await expect.poll(() => needs.element().querySelectorAll("li").length).toBe(2);
    await needs.getByText("1 more").click();
    expect(needs.element().querySelectorAll("li")).toHaveLength(3);
  });

  it("a button names the question it answers, and goes once however it is pressed", async () => {
    tasks = [
      task("ask", {
        status: "waiting_user",
        needs_you: {
          id: "q",
          kind: "answer",
          text: "Which opening?",
          since: AT,
          action: { type: "answer", question_id: "card_7", options: [{ label: "Warm" }] },
        },
      }),
    ];
    answersInMs = 60;
    await openPanel();
    await userEvent.dblClick(byId("tasks-needs-you").getByRole("button", { name: "Warm" }));
    await new Promise((done) => setTimeout(done, 400));
    expect(sent.map(({ body }) => body)).toEqual([{ text: "Warm", question_id: "card_7" }]);
  });

  describe("a letter to allow", () => {
    const TEXT = `${"A line of the letter.\n".repeat(140)}The end of it.`;
    const FIELDS = ["To: anna@kim.example", "Subject: Monday", "In reply to: “Call” from Anna Kim"];
    const question = `Send this email?\n${FIELDS.join("\n")}\n\nMessage:\n${TEXT}`;
    const options = [
      {
        label: "Allow once",
        description: "Good for 30 minutes",
        value: "approve_connector_action@card_1",
        recommended: true,
      },
      { label: "Decline", value: "deny_connector_action@card_1" },
    ];
    const shows = {
      ask: "Send this email?",
      kind: "mail" as const,
      lang: "en" as const,
      rows: FIELDS.map((field) => field.split(": ") as [string, string]),
      texts: [["Message", TEXT]] as [string, string][],
    };
    const card = (meta: object): BotMessage =>
      said(2, { cards: [{ kind: "choice", id: "card_1", question, options, meta }] });
    beforeEach(() => {
      tasks = [
        task("letter", {
          status: "waiting_user",
          waiting_question: question,
          waiting_options: options,
          question_id: "card_1",
          needs_you: {
            id: "card_1",
            kind: "answer",
            text: "Send this email?",
            detail: question.slice("Send this email?\n".length),
            since: AT,
            action: { type: "answer", question_id: "card_1", options },
          },
        }),
      ];
    });

    it("is drawn as in the chat, its buttons in sight, and pressed as before", async () => {
      messages = [card({ kind: "connector_approval", shows })];
      await openPanel();
      await byId("tasks-needs-you").getByRole("button", { name: "Task letter" }).click();
      await expect.element(byId("task-page")).toBeVisible();
      const needs = byId("task-needs");
      await expect.element(needs.getByTestId("action-shown")).toBeVisible();
      await expect.element(needs).toHaveTextContent("The end of it.");
      expect(needs.element().textContent).not.toContain("Recommended");
      const inSight = (name: string) => {
        const { bottom } = needs.getByRole("button", { name }).element().getBoundingClientRect();
        return bottom < shown("task-feedback")!.getBoundingClientRect().top;
      };
      expect([inSight("Allow once"), inSight("Decline")]).toEqual([true, true]);
      await needs.getByTestId("action-text-toggle").click();
      await expect
        .element(needs.getByTestId("action-text-toggle"))
        .toHaveAttribute("aria-expanded", "true");
      await needs.getByRole("button", { name: "Allow once" }).click();
      await expect
        .poll(() => sent.map(({ body }) => body))
        .toEqual([{ text: "approve_connector_action@card_1" }]);
    });

    it("is read in words, whole, when the chat has no parts of it", async () => {
      messages = [card({ kind: "connector_approval" })];
      await openPanel();
      const needs = byId("tasks-needs-you");
      await expect.element(needs.getByTestId("need-detail")).toHaveTextContent("The end of it.");
      expect(needs.element().querySelector('[data-testid="action-shown"]')).toBeNull();
      expect(needs.element().textContent).not.toContain("Recommended");
    });
  });

  it("the next question of an older service is not answered by the button of the last one", async () => {
    const options = [{ label: "Yes" }, { label: "No" }];
    const asks = (waiting_question: string) =>
      task("ask", { status: "waiting_user", waiting_question, waiting_options: options });
    tasks = [asks("Send the letter?")];
    await openPanel();
    const needs = byId("tasks-needs-you");
    await needs.getByRole("button", { name: "Yes" }).click();
    await expect.element(needs.getByRole("button", { name: "No" })).toBeDisabled();
    // The window looks again only when the task already asks something else.
    tasks = [asks("To the partners too?")];
    await lookAgain();
    await expect.element(needs).toHaveTextContent("To the partners too?");
    await expect.element(needs.getByRole("button", { name: "No" })).toBeEnabled();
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

describe("words on their way", () => {
  const box = () => shown("task-feedback") as HTMLTextAreaElement;

  it("go once however fast Enter is, and what is written meanwhile stays", async () => {
    // An older service: they go to the task itself.
    tasks = [task("old", { title: "Old task" })];
    await openPanel();
    await byId("task-row-old").click();
    answersInMs = 300;
    await writtenInPanel("Keep it short{Enter}{Enter}");
    await userEvent.keyboard("and warm");
    await new Promise((done) => setTimeout(done, 900));
    expect(sent.map(({ body }) => body["text"])).toEqual(["Keep it short"]);
    expect(box().value).toBe("and warm");
  });

  it("go once when the card is left and opened again while they are on their way", async () => {
    tasks = [task("old", { title: "Old task" })];
    await openPanel();
    await byId("task-row-old").click();
    answersInMs = 1500;
    await writtenInPanel("Keep it short{Enter}");
    await byId("task-back").click();
    await byId("task-row-old").click();
    expect(box().value).toBe("");
    await userEvent.click(box());
    await userEvent.keyboard("{Enter}");
    await new Promise((done) => setTimeout(done, 1_800));
    expect(sent.map(({ body }) => body["text"])).toEqual(["Keep it short"]);
  });

  it("come back before what is written meanwhile when they aren't taken", async () => {
    tasks = [task("old", { title: "Old task" })];
    await openPanel();
    await byId("task-row-old").click();
    const answer = fetchImpl.getMockImplementation()!;
    fetchImpl.mockImplementation(async (input, init) => {
      if (init?.method !== "POST") return answer(input, init);
      await new Promise((done) => setTimeout(done, 300));
      return json({ error: "no" }, 503);
    });
    await writtenInPanel("Keep it short{Enter}");
    await userEvent.keyboard("and warm");
    await expect.poll(() => box().value, { timeout: 3_000 }).toBe("Keep it short\nand warm");
  });

  it("about a page open beside two bots are kept for the one they were written to", async () => {
    const look = (seq: number) =>
      said(seq, {
        text: "Look",
        panel_action: { action: "open", title: "Preview", url: "https://shop.example/prices" },
      });
    await openPanel();
    // Not the hand that has just opened the panel.
    panelAttention.touchMs = null;
    messages = [...messages, look(2)];
    await lookAgain();
    await expect.poll(() => shown("panel-composer")).toBeTruthy();
    await expect.poll(() => box().placeholder).toContain("Ask Scout about this page");
    await writtenInPanel("A bigger title");

    goTo("fern");
    await expect.element(byId("fluid-bot-view")).toHaveTextContent("Fern");
    await lookAgain();
    messages = [...messages, look(3)];
    await lookAgain();
    await expect.poll(() => shown("task-feedback") && box().placeholder).toContain("Ask Fern");
    expect(box().value).toBe("");

    goTo("scout");
    await expect.poll(() => shown("task-feedback") && box().placeholder).toContain("Ask Scout");
    expect(box().value).toBe("A bigger title");
  });
});

it("closed by its cross in full screen it stays closed", async () => {
  await openPanel();
  useBotReviewPanelStore.getState().openTask({ botId: "scout", taskId: "prices" });
  await expect.poll(() => shown("task-page")).toBeTruthy();
  // Beside the chat the chat's own button closes it; alone it has a cross.
  await page.getByRole("button", { name: /^(Full screen|Focus preview)$/ }).click();
  await page.getByRole("button", { name: "Close panel" }).click();
  await new Promise((done) => setTimeout(done, 500));
  expect(document.querySelector("aside")!.getAttribute("aria-hidden")).toBe("true");
});

it("a document stays on top in its bot when Tasks are asked for in another's", async () => {
  await openPanel();
  panelAttention.touchMs = null;
  messages = [
    ...messages,
    said(2, {
      text: "Look",
      panel_action: { action: "open", title: "Holiday letter", doc_id: "doc-letter" },
    }),
  ];
  await lookAgain();
  await expect.element(page.getByText("the ovens are on")).toBeVisible();
  goTo("fern");
  await expect.element(byId("fluid-bot-view")).toHaveTextContent("Fern");
  useBotReviewPanelStore.getState().openReview();
  await expect.poll(() => shown("task-list")).toBeTruthy();
  goTo("scout");
  await expect.element(page.getByText("the ovens are on")).toBeVisible();
});

it("many tabs: Tasks and the open one stand whole, all of them are in the list", async () => {
  await openPanel();
  messages = [
    ...messages,
    ...Array.from({ length: 6 }, (_, i) =>
      said(2 + i, {
        text: "Look",
        panel_action: {
          action: "open",
          title: `Page of the shop number ${i}`,
          url: `https://shop.example/${i}`,
        },
      }),
    ),
  ];
  await lookAgain();
  await byId("bot-panel-all-tabs").click();
  const items = () => [...document.querySelectorAll('[role="menuitem"]')];
  await expect.poll(() => items().length).toBe(6);
  await userEvent.click(items()[4]!);
  const open = '[data-preview-tab] [role="tab"][aria-selected="true"]';
  await expect
    .poll(() => document.querySelector(open)?.textContent)
    .toBe("Page of the shop number 4");
  const row = byId("bot-panel-tab-strip").element().getBoundingClientRect();
  const tab = document.querySelector(open)!.getBoundingClientRect();
  expect(tab.left).toBeGreaterThanOrEqual(row.left - 1);
  expect(tab.right).toBeLessThanOrEqual(row.right + 1);
  await byId("panel-tasks-tab").click();
  await expect.element(byId("task-row-prices")).toBeVisible();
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

  it("nor when the document was slow and the person began to write meanwhile", async () => {
    let arrive = () => {};
    docComes = new Promise((done) => (arrive = done));
    await render(<App />);
    const box = byId("bot-message-input");
    await expect.element(box).toBeVisible();
    messages = [
      ...messages,
      said(2, {
        text: "The letter is ready",
        panel_action: { action: "open", doc_id: LETTER.id, title: LETTER.title } as never,
      }),
    ];
    await lookAgain();
    await expect.poll(() => fetched("/docs/doc-letter")).toBe(1);
    await userEvent.type(box, "And what about");
    arrive();
    await new Promise((done) => setTimeout(done, 1_200));
    expect(document.querySelector("aside")!.getAttribute("aria-hidden")).toBe("true");
    await userEvent.type(box, " the flowers{Enter}");
    await expect.element(page.getByText("the ovens are on")).toBeVisible();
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

it("what the person finds in a panel they had closed is theirs to read", async () => {
  await openPanel();
  await byId("toggle-bot-panel").click();
  // Long ago.
  panelAttention.touchMs = null;
  messages = [
    ...messages,
    said(2, {
      text: "Look at the prices",
      panel_action: { action: "open", kind: "file", title: "price-list.csv", url: CSV } as never,
    }),
  ];
  await lookAgain();
  await expect.element(page.getByText("Look at the prices")).toBeVisible();
  expect(document.querySelector("aside")!.getAttribute("aria-hidden")).toBe("true");
  await byId("toggle-bot-panel").click();
  await expect.element(page.getByText("Apple pie")).toBeVisible();

  messages = [
    ...messages,
    said(3, {
      text: "And the letter",
      panel_action: { action: "open", doc_id: LETTER.id, title: LETTER.title } as never,
    }),
  ];
  await lookAgain();
  await expect.element(byId("panel-news")).toHaveTextContent("Scout opened Holiday letter");
  await expect.element(page.getByText("Apple pie")).toBeVisible();
});

it("a parallel job is found as a job again, whatever part of it was read last", async () => {
  const part = (index: number, title: string) =>
    task(`p${index}`, { title, burst_id: "b", burst_index: index, burst_title: "Twelve prices" });
  tasks = [part(0, "First six"), part(1, "Last six")];
  messages = [said(1, { text: "On it", task_ids: ["p0", "p1"] })];
  await openPanel();
  await byId("task-row-p0").click();
  await byId("task-parts").getByText("First six").click();
  await expect.element(byId("task-back")).toHaveTextContent("All parts");
  // Left for the list by the tab, not by the way back.
  await byId("panel-tasks-tab").click();
  await expect.element(byId("task-row-p0")).toBeVisible();
  await byId("bot-task-line").click();
  await expect.element(byId("task-parts")).toBeVisible();
  await expect.element(byId("task-back")).toHaveTextContent("Tasks");
});

it("a direction with a hundred tasks leaves room for the others", async () => {
  const at = (minutes: number) => new Date(Date.parse(AT) - minutes * 60_000).toISOString();
  tasks = [
    ...Array.from({ length: 100 }, (_, i) =>
      task(`w${i}`, { created_at: at(i), workstream: { id: "photos", title: "Menu photos" } }),
    ),
    { ...PRICES, created_at: at(200) },
  ];
  await openPanel();
  const photos = byId("tasks-stream-photos");
  await expect.element(photos).toHaveTextContent("100 working");
  expect(photos.element().querySelectorAll("li")).toHaveLength(6);
  await expect.element(byId("task-row-prices")).toBeInViewport();
  await photos.getByText("94 more").click();
  expect(photos.element().querySelectorAll("li")).toHaveLength(100);
});

it("a headline is words, whatever marks are in it", async () => {
  const url = "https://shop.example/";
  tasks = [
    task("code", {
      status: "done",
      headline: "Fixed __init__ of Vec<T> in 2 * 3 * 4",
      deliverables: [{ id: "d", kind: "site", title: "Shop", url }],
    }),
  ];
  await openPanel();
  await byId("task-row-code").click();
  await expect
    .element(byId("task-lead"))
    .toHaveTextContent("Fixed __init__ of Vec<T> in 2 * 3 * 4");
});

it("words kept for a question are in sight again and don't take the cursor", async () => {
  tasks = [
    task("ask", {
      status: "waiting_user",
      needs_you: {
        id: "q",
        kind: "answer",
        text: "Which opening?",
        since: AT,
        action: { type: "answer", question_id: "q", options: [{ label: "Warm" }] },
      },
    }),
  ];
  await openPanel();
  await byId("need-own-words").click();
  await expect.poll(() => document.activeElement === shown("task-feedback")).toBe(true);
  await userEvent.keyboard("The first oven");
  await byId("toggle-bot-panel").click();
  await byId("toggle-bot-panel").click();
  await expect
    .poll(() => (shown("task-feedback") as HTMLTextAreaElement | undefined)?.value)
    .toBe("The first oven");
  expect(document.activeElement).not.toBe(shown("task-feedback"));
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

describe("many hands in one task", () => {
  const asks = (id: string, text: string, extra: Partial<BotTask> = {}) =>
    task(id, {
      status: "waiting_user",
      needs_you: {
        id: `ask-${id}`,
        kind: "answer",
        text,
        since: AT,
        action: { type: "answer", question_id: `card_${id}` },
      },
      ...extra,
    });

  it("what a part of a job asks has a box of its own; the one below is about the job", async () => {
    const part = { burst_id: "b", burst_title: "Two pages" };
    tasks = [
      { ...PRICES, id: "p0", title: "Prices", burst_index: 0, ...part },
      asks("p1", "Which photo?", { title: "Photos", burst_index: 1, ...part }),
      asks("p2", "Which font?", { title: "Letters", burst_index: 2, ...part }),
    ];
    await openPanel();
    // It leads to the card of the whole job.
    await byId("need-task").first().click();
    await expect.element(byId("task-parts")).toBeVisible();
    const box = (nth: number) =>
      document.querySelectorAll('[data-testid="task-needs"] textarea')[nth]!;
    const steered = () =>
      sent
        .filter(({ path }) => path.endsWith("/steer"))
        .map(({ path, body }) => [path.split("/").at(-2), body["question_id"], body["text"]]);
    await userEvent.click(box(1));
    await userEvent.keyboard("The round one{Enter}");
    await expect.poll(steered).toEqual([["p2", "card_p2", "The round one"]]);
    await userEvent.click(box(0));
    await userEvent.keyboard("The one with the oven{Enter}");
    await expect.poll(steered).toHaveLength(2);
    expect(steered()[1]).toEqual(["p1", "card_p1", "The one with the oven"]);

    await byId("panel-composer").getByRole("textbox").click();
    await userEvent.keyboard("Both by Friday{Enter}");
    await expect
      .poll(lastWords)
      .toMatchObject({ text: "Both by Friday", active_panel: { source: "task", task_id: "p0" } });
  });

  it("what a hidden helper needs is asked by the task the person knows", async () => {
    tasks = [
      task("shop", { title: "The new shop" }),
      asks("photo", "Which gallery stays?", { parent_task_id: "shop", title: "Inner work" }),
    ];
    await openPanel();
    await expect.element(byId("panel-tasks-count")).toHaveTextContent("1");
    await expect.element(byId("tasks-needs-you")).toHaveTextContent("Which gallery stays?");
    await expect.element(byId("need-task")).toHaveTextContent("The new shop");
    expect(document.body.textContent).not.toContain("Inner work");
    // Words about the task are begun before its helper asks: they stay what they are.
    const [asking] = tasks.splice(1);
    await lookAgain();
    await byId("task-row-shop").click();
    await writtenInPanel("Make it blue");
    tasks.push(asking!);
    await lookAgain();
    await expect.element(byId("task-needs")).toHaveTextContent("Which gallery stays?");
    const below = byId("panel-composer").getByRole("textbox");
    await expect.element(below).toHaveValue("Make it blue");

    await userEvent.click(document.querySelector('[data-testid="task-needs"] textarea')!);
    await userEvent.keyboard("The new one{Enter}");
    await expect
      .poll(() => sent.map(({ path, body }) => [path, body["question_id"]]))
      .toEqual([["/v1/bots/scout/tasks/photo/steer", "card_photo"]]);
    await below.click();
    await userEvent.keyboard("{Enter}");
    await expect
      .poll(lastWords)
      .toMatchObject({ text: "Make it blue", active_panel: { source: "task", task_id: "shop" } });
  });

  it("twenty questions leave room for the work; the one being answered stays in sight", async () => {
    tasks = [
      ...Array.from({ length: 20 }, (_, i) => asks(`q${i}`, `Photo for window ${i}?`)),
      task("work", { title: "Menu photos" }),
    ];
    await openPanel();
    const needs = byId("tasks-needs-you");
    expect(needs.element().querySelectorAll("li")).toHaveLength(2);
    await expect.element(needs).toHaveTextContent("18 more");
    await expect.element(byId("panel-tasks-count")).toHaveTextContent("20");
    await expect.element(byId("task-row-work")).toBeInViewport();
    const last = needs.element().querySelectorAll("li")[1]!;
    const question = last.querySelector("p")!.textContent!;
    await userEvent.click(last.querySelector("textarea")!);
    await userEvent.keyboard("The oven");
    // Something that holds up more work comes before it.
    tasks = [
      ...tasks,
      ...["a", "b", "c"].map((id) => task(id, { status: "waiting_user", needs_you: ALLOW })),
    ];
    await lookAgain();
    await expect.element(needs).toHaveTextContent("3 tasks wait for this");
    await userEvent.keyboard(" photo");
    expect(needs.element().textContent).toContain(question);
    expect((document.activeElement as HTMLTextAreaElement).value).toBe("The oven photo");
  });

  it("three hundred goes are who worked and how much; each of them is one press away", async () => {
    tasks = [
      { ...PRICES, status: "running", runs_total: 300 },
      ...Array.from({ length: 5 }, (_, i) => task(`t${i}`)),
    ];
    whole = {
      ...tasks[0]!,
      runs: Array.from({ length: 300 }, (_, i) => ({
        id: `r${i}`,
        status: i < 280 ? "done" : "running",
        model: i % 2 ? "claude-opus-5-6" : "gemini-4-neon",
        started_at: AT,
        part: `Page ${i}`,
        computer: { id: `w${i % 40}`, name: `worker-${i % 40}`, kind: "temporary" },
        usage: { tokens_in: 900, tokens_out: 100 },
      })),
      deliverables: Array.from({ length: 60 }, (_, i) => ({
        id: `d${i}`,
        kind: "site",
        title: `Page ${i}`,
        url: `https://shop.example/${i}`,
      })),
    } as BotTask;
    tasks = [{ ...tasks[0]!, deliverables: whole.deliverables! }, ...tasks.slice(1)];
    await openPanel();
    await byId("task-row-prices").click();
    expect(byId("task-artifacts").element().querySelectorAll("li")).toHaveLength(6);
    await expect.element(byId("task-details-toggle")).toBeInViewport();
    await expect.element(byId("task-details-toggle")).toHaveTextContent("40 computers");
    await byId("task-details-toggle").click();
    const crews = () => document.querySelectorAll('[data-testid="task-crew"]');
    await expect.poll(() => crews().length).toBe(2);
    expect(crews()[0]!.textContent).toContain("150 parts");
    expect(crews()[0]!.textContent).toContain("10 working");
    expect(document.querySelector('[data-testid="task-run"]')).toBeNull();
    await byId("task-runs-toggle").click();
    expect(document.querySelectorAll('[data-testid="task-run"]')).toHaveLength(300);
  });
});
