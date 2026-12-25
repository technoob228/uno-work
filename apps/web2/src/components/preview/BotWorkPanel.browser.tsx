/**
 * The right panel of two bots with a fake bot service at the wire: whose words
 * go where, what a press sends, and what the bot may open while someone works.
 */
import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotDoc, BotMessage, BotPanelAction, BotTask } from "../../uno2/types";

const { fetchImpl } = vi.hoisted(() => ({ fetchImpl: vi.fn<typeof fetch>() }));
vi.mock("../../uno2/fluidBotsClient", async (original) => {
  const actual = await original<typeof import("../../uno2/fluidBotsClient")>();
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

const { toastManager } = await import("../ui/toast");
const { SidebarProvider } = await import("../ui/sidebar");
const { PreviewPane } = await import("./PreviewPane");
const { PreviewPaneProvider } = await import("./PreviewPaneContext");
const { useBotWorkspacePanel } = await import("../uno2/useBotWorkspacePanel");
const { useBotReviewPanelStore } = await import("../../uno2/botReviewPanelStore");
const { useBotWorkPanelStore } = await import("../../uno2/botWorkPanelStore");
const { usePanelDrafts } = await import("../../uno2/panelDrafts");

const AT = "2026-12-24T09:00:00Z";
const task = (bot_id: string, id: string, more: Partial<BotTask>): BotTask =>
  ({
    id,
    bot_id,
    title: `Task ${id}`,
    mode: "focused",
    status: "running",
    role_tier: "coder",
    rules: [],
    summary: "",
    created_at: AT,
    updated_at: AT,
    ...more,
  }) as BotTask;
const access = {
  id: "acc",
  kind: "access",
  text: "Allow commands on studio",
  since: AT,
  action: { type: "press_card", card_id: "acc", label: "Allow", value: "allow_access" },
} as const;
const doc = (id: string): BotDoc => ({
  id,
  bot_id: "scout",
  title: `${id}.md`,
  kind: "markdown",
  content: `# ${id}\n\nWords of ${id}.`,
  version: 1,
  updated_by: "bot",
  created_at: AT,
  updated_at: AT,
});

let tasks: Record<string, BotTask[]>;
let posts: { readonly path: string; readonly body: Record<string, unknown> }[];
/** What the service does with a request before it answers; a status refuses it. */
let before: (path: string, method: string) => Promise<number | void> | number | void;
let toasts: string[];

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

beforeEach(async () => {
  await page.viewport(1280, 800);
  window.localStorage.clear();
  useBotReviewPanelStore.getState().reset();
  useBotWorkPanelStore.getState().reset();
  usePanelDrafts.setState({ drafts: {}, answering: {} });
  posts = [];
  toasts = [];
  before = () => undefined;
  tasks = {
    scout: [
      task("scout", "blocked", { status: "waiting_user", needs_you: access }),
      task("scout", "done", { status: "done", result: "Live: https://example.com/page" }),
    ],
    fern: [task("fern", "other", { status: "waiting_user", needs_you: access })],
  };
  vi.spyOn(toastManager, "add").mockImplementation((toast) => {
    toasts.push(String(toast.title));
    return "toast";
  });
  fetchImpl.mockReset();
  fetchImpl.mockImplementation(async (input, init) => {
    const path = new URL(String(input)).pathname;
    const method = init?.method ?? "GET";
    if (method === "POST") posts.push({ path, body: JSON.parse(String(init?.body)) });
    const status = await before(path, method);
    if (status) return json({ error: "no" }, status);
    if (path === "/v1/bots") {
      const bots = ["scout", "fern"].map((id) => ({ id, name: id, emoji: "", projects: [] }));
      return json({ bots });
    }
    const [, , , bot = "", what, id] = path.split("/");
    if (what === "tasks" && !id) return json({ tasks: tasks[bot] });
    if (what === "stream") return json({ messages: [], active_tasks: [] });
    if (what === "docs" && id) return json({ doc: doc(id) });
    if (what === "docs") return json({ docs: [] });
    if (what === "schedules") return json({ schedules: [] });
    if (what === "messages") {
      return json({ reply: null, spawned_tasks: [], steered_tasks: [], memory_updates: [] });
    }
    if (path.endsWith("/steer")) return json({ task: tasks[bot]?.find((item) => item.id === id) });
    return json({ error: "NOT_FOUND" }, 404);
  });
});

let say: (action: BotPanelAction) => void;
let goTo: (bot: string) => void;
let openPanel: () => void;

function Window() {
  const [bot, setBot] = useState("scout");
  const [messages, setMessages] = useState<readonly BotMessage[]>([]);
  const panel = useBotWorkspacePanel({ botId: bot, environmentId: null, messages });
  goTo = (next) => {
    setBot(next);
    // Each bot has its own panel, closed until it is opened there.
    window.setTimeout(() => openPanel(), 50);
  };
  openPanel = () => panel.setOpen(true);
  // As the bot's window does: Tasks asked for open the panel.
  const tasksAsked = useBotReviewPanelStore((state) => state.open);
  useEffect(() => {
    if (tasksAsked && !panel.open) panel.setOpen(true);
  }, [panel, tasksAsked]);
  say = (panel_action) =>
    setMessages((all) => [
      ...all,
      {
        seq: all.length + 1,
        id: `m${all.length}`,
        sender: "bot",
        text: "",
        created_at: AT,
        panel_action,
      },
    ]);
  return <span data-testid="chat-context">{panel.activePanel?.title ?? "nothing"}</span>;
}

function Harness() {
  const [queries] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queries}>
      <PreviewPaneProvider>
        <SidebarProvider defaultOpen={false}>
          <main className="flex-1">
            <Window />
          </main>
          <PreviewPane />
        </SidebarProvider>
      </PreviewPaneProvider>
    </QueryClientProvider>
  );
}

const show = async () => {
  const router = createRouter({
    routeTree: createRootRoute({ component: Harness }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const screen = await render(<RouterProvider router={router} />);
  await expect.element(screen.getByTestId("chat-context")).toBeInTheDocument();
  openPanel();
  await expect.element(screen.getByTestId("task-row-done")).toBeVisible();
  return screen;
};
const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
const listBox = "panel-composer-input";
const sent = () => posts.filter(({ path }) => path.endsWith("/messages"));

describe("Allow", () => {
  it("goes once for a double click, to the bot that asked", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/messages") ? pause(200).then(() => undefined) : undefined);
    const button = screen.getByTestId("needs-you-allow-acc").element() as HTMLButtonElement;
    button.click();
    button.click();
    await pause(500);
    expect(sent().map(({ path }) => path)).toEqual(["/v1/bots/scout/messages"]);
    goTo("fern");
    await expect.element(screen.getByTestId("needs-you-allow-acc")).toBeEnabled();
  });

  it("stays with its button when the service failed", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/messages") ? 500 : undefined);
    await screen.getByTestId("needs-you-allow-acc").click();
    await expect.poll(() => toasts).toHaveLength(1);
    await expect.element(screen.getByTestId("needs-you-allow-acc")).toBeEnabled();
  });
});

it("closes when it was opened for Tasks", async () => {
  const screen = await show();
  useBotReviewPanelStore.getState().openReview();
  await pause(100);
  await screen.getByRole("button", { name: "Close panel" }).click();
  await pause(300);
  expect(document.querySelector("aside")!.getAttribute("aria-hidden")).toBe("true");
});

describe("words written in the panel", () => {
  it("wait for their bot and never show in another's box", async () => {
    const screen = await show();
    await screen.getByTestId(listBox).fill("for scout");
    goTo("fern");
    await expect.element(screen.getByTestId("task-row-other")).toBeVisible();
    await expect.element(screen.getByTestId(listBox)).toHaveValue("");
    goTo("scout");
    await expect.element(screen.getByTestId(listBox)).toHaveValue("for scout");
  });

  it("go once, leave the box free, and let the bot answer with a card", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/messages") ? pause(300).then(() => undefined) : undefined);
    const box = screen.getByTestId(listBox);
    await box.fill("first");
    const enter = () =>
      box
        .element()
        .dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    enter();
    enter();
    await expect.element(box).toHaveValue("");
    await userEvent.type(box, "second");
    await pause(500);
    expect(sent()).toHaveLength(1);
    expect(sent()[0]!.body.ui_can).toContain("access");
    await expect.element(box).toHaveValue("second");
  });

  it("go out while the bot still thinks over the ones before", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/messages") ? pause(1500).then(() => undefined) : undefined);
    const box = screen.getByTestId(listBox);
    await box.fill("first");
    await userEvent.keyboard("{Enter}");
    await box.fill("second");
    await userEvent.keyboard("{Enter}");
    await expect.element(box).toHaveValue("");
    expect(sent().map(({ body }) => body.text)).toEqual(["first", "second"]);
  });

  it("stay whole when they begin like those on their way", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/messages") ? pause(1500).then(() => undefined) : undefined);
    const box = screen.getByTestId(listBox);
    await box.fill("ok");
    await userEvent.keyboard("{Enter}");
    await userEvent.type(box, "ok, and the photos");
    await expect.element(screen.getByText("Sent to scout")).toBeVisible();
    await expect.element(box).toHaveValue("ok, and the photos");
  });

  it("come back when they didn't go out", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/messages") ? 503 : undefined);
    await screen.getByTestId(listBox).fill("important");
    await userEvent.keyboard("{Enter}");
    await expect.poll(() => toasts).toHaveLength(1);
    await expect.element(screen.getByTestId(listBox)).toHaveValue("important");
  });
});

describe("what the bot opens by itself", () => {
  const open = (id: string): BotPanelAction => ({ action: "open", doc_id: id, title: `${id}.md` });

  it("doesn't replace a task being read; the offer opens it", async () => {
    const screen = await show();
    await screen.getByTestId("task-row-done").click();
    say(open("plan"));
    await screen.getByTestId("panel-agent-notice-open").click();
    await expect.element(screen.getByText("Words of plan.")).toBeVisible();
  });

  it("looks at what the person does when the document has loaded, not when it was asked for", async () => {
    const screen = await show();
    let load = () => undefined as void;
    const loaded = new Promise<void>((done) => (load = done));
    before = (path) => (path.endsWith("/docs/plan") ? loaded : undefined);
    say(open("plan"));
    await userEvent.type(screen.getByTestId(listBox), "I am writing");
    load();
    await expect.element(screen.getByTestId("panel-agent-open-notice")).toBeVisible();
    await expect.element(screen.getByTestId(listBox)).toHaveValue("I am writing");
  });

  it("isn't offered when it couldn't be loaded", async () => {
    const screen = await show();
    before = (path) => (path.endsWith("/docs/gone") ? 404 : undefined);
    say(open("plan"));
    await expect.element(screen.getByText("Words of plan.")).toBeVisible();
    await screen.getByTestId("panel-tab-tasks-default").click();
    await screen.getByTestId("task-row-done").click();
    say(open("gone"));
    await pause(500);
    await expect.element(screen.getByTestId("task-page")).toBeVisible();
    expect(screen.getByTestId("panel-agent-open-notice").elements()).toHaveLength(0);
  });

  it("stays open in its bot when Tasks were asked for in another's", async () => {
    const screen = await show();
    say(open("plan"));
    await expect.element(screen.getByText("Words of plan.")).toBeVisible();
    goTo("fern");
    await expect.element(screen.getByTestId("task-row-other")).toBeVisible();
    useBotReviewPanelStore.getState().openReview();
    await pause(100);
    goTo("scout");
    await expect.element(screen.getByText("Words of plan.")).toBeVisible();
  });
});

describe("an answer to a task", () => {
  const steers = () => posts.filter(({ path }) => path.endsWith("/steer"));
  const slowly = (status?: number) => {
    before = (path) =>
      path.endsWith("/steer") ? pause(400).then(() => status ?? undefined) : undefined;
  };
  const choice = {
    id: "opening",
    kind: "answer",
    text: "Which opening?",
    since: AT,
    action: { type: "answer", question_id: "q7", options: [{ label: "Warm" }, { label: "Short" }] },
  } as const;
  const ask = (more: Partial<BotTask>) => {
    tasks.scout = [...tasks.scout!, task("scout", "letter", { status: "waiting_user", ...more })];
  };
  const box = "task-feedback";
  const enter = (field: Element) =>
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
    );

  it.each([
    ["an older bot", { waiting_question: "Which one?" }, undefined],
    ["a newer bot", { needs_you: choice }, "q7"],
  ] as const)("in words goes once for two Enters: %s", async (_name, more, question) => {
    ask(more as Partial<BotTask>);
    const screen = await show();
    await screen.getByTestId("task-row-letter").click();
    slowly();
    await screen.getByTestId(box).fill("the warm one");
    const field = screen.getByTestId(box).element();
    enter(field);
    enter(field);
    await pause(900);
    expect(steers().map(({ body }) => [body.text, body.question_id])).toEqual([
      ["the warm one", question],
    ]);
  });

  it("goes once when the task is left and opened again while it is on its way", async () => {
    ask({ needs_you: choice });
    const screen = await show();
    await screen.getByTestId("task-row-letter").click();
    before = (path) => (path.endsWith("/steer") ? pause(1500).then(() => undefined) : undefined);
    await screen.getByTestId(box).fill("the warm one");
    enter(screen.getByTestId(box).element());
    await screen.getByTestId("task-back").click();
    await screen.getByTestId("task-row-letter").click();
    enter(screen.getByTestId(box).element());
    await pause(1800);
    expect(steers()).toHaveLength(1);
    await expect.element(screen.getByTestId(box)).toHaveValue("");
  });

  it("by a button goes once and names its question", async () => {
    ask({ needs_you: choice });
    const screen = await show();
    slowly();
    const button = screen.getByTestId("needs-you-option-opening").first().element() as HTMLElement;
    button.click();
    button.click();
    await pause(700);
    expect(steers().map(({ body }) => [body.text, body.question_id])).toEqual([["Warm", "q7"]]);
  });

  it("comes back when it was refused, together with what was written meanwhile", async () => {
    ask({ needs_you: choice });
    const screen = await show();
    await screen.getByTestId("task-row-letter").click();
    slowly(500);
    await screen.getByTestId(box).fill("the warm one");
    enter(screen.getByTestId(box).element());
    await screen.getByTestId(box).fill("and a photo");
    await expect.poll(() => toasts).toHaveLength(1);
    const words = () => (screen.getByTestId(box).element() as HTMLTextAreaElement).value;
    await expect.poll(words).toContain("the warm one");
    expect(words()).toContain("and a photo");
  });

  it("isn't lost when the task was left before it was refused", async () => {
    ask({ needs_you: choice });
    const screen = await show();
    await screen.getByTestId("task-row-letter").click();
    slowly(500);
    await screen.getByTestId(box).fill("the warm one");
    enter(screen.getByTestId(box).element());
    await screen.getByTestId("task-back").click();
    await expect.poll(() => toasts).toHaveLength(1);
    await screen.getByTestId("task-row-letter").click();
    await expect.element(screen.getByTestId(box)).toHaveValue("the warm one");
  });
});

it("one page open beside two bots has words of its own for each", async () => {
  const screen = await show();
  const site: BotPanelAction = { action: "open", url: "https://example.com/menu", title: "Menu" };
  say(site);
  await expect.element(screen.getByTestId("panel-composer-context")).toBeVisible();
  await screen.getByTestId(listBox).fill("for scout");
  goTo("fern");
  await expect.element(screen.getByTestId("task-row-other")).toBeVisible();
  say(site);
  await expect.element(screen.getByTestId("panel-composer-context")).toBeVisible();
  await expect.element(screen.getByTestId(listBox)).toHaveValue("");
});
