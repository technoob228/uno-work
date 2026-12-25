import "../../index.css";

import { onlineManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../uno2/fluidBotsClient";
import type { BotMessage, BotTask } from "../../uno2/types";
import { handOffHomeMessage } from "../../uno2/homeMessageHandoff";

const { never, sendMessage, getStream, listTasks } = vi.hoisted(() => ({
  never: new Promise<never>(() => undefined),
  sendMessage: vi.fn<FluidBotsClient["sendMessage"]>(),
  getStream: vi.fn<FluidBotsClient["getStream"]>(),
  listTasks: vi.fn<FluidBotsClient["listTasks"]>(),
}));

vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<typeof import("@tanstack/react-router")>()),
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  Link: ({ children }: { children?: ReactNode }) => <a>{children}</a>,
}));
vi.mock("../sidebar/SidebarShowButton", () => ({ SidebarShowButton: () => null }));
vi.mock("../ui/sidebar", async (original) => ({
  ...(await original<typeof import("../ui/sidebar")>()),
  SidebarInset: ({ children }: { children?: ReactNode }) => (
    <div style={{ height: 640, display: "flex", flexDirection: "column" }}>{children}</div>
  ),
  useSidebar: () => ({ state: "expanded", open: true, isMobile: false, openMobile: false }),
}));
vi.mock("./WorkspaceComputerControls", async (original) => ({
  ...(await original<typeof import("./WorkspaceComputerControls")>()),
  useWorkspaceEnvironmentId: () => null,
}));
vi.mock("../../uno2/fluidBotsClient", async (original) => {
  const actual = await original<typeof import("../../uno2/fluidBotsClient")>();
  const demo = actual.createFluidBotsClient({ baseUrl: "" });
  // The slowest case: the history is still on its way and the bot hasn't answered.
  const client: FluidBotsClient = { ...demo, getStream, sendMessage, listTasks };
  return { ...actual, getSharedFluidBotsClient: () => client };
});

const { FluidBotView } = await import("./FluidBotView");

const open = (client = new QueryClient({ defaultOptions: { queries: { retry: false } } })) =>
  render(
    <QueryClientProvider client={client}>
      <FluidBotView botId="scout" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  sendMessage.mockReset();
  sendMessage.mockImplementation(() => never);
  getStream.mockReset();
  getStream.mockImplementation(() => never);
  listTasks.mockReset();
  listTasks.mockImplementation(async () => []);
  sessionStorage.clear();
});

describe("a sent message", () => {
  it("shows at once, before the history and the answer, and goes out once", async () => {
    const screen = await open();
    const input = screen.getByTestId("bot-message-input");
    await userEvent.type(input, "ship the release{Enter}{Enter}");
    await expect.element(screen.getByText("ship the release")).toBeVisible();
    await expect.element(input).toHaveValue("");
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });

  it("one that didn't go out stays in the chat and goes again on Send again", async () => {
    sendMessage.mockImplementationOnce(() => Promise.reject(new Error("Can't reach bot service")));
    getStream.mockImplementation(async () => ({ messages: [], active_tasks: [] }));
    const screen = await open();
    const input = screen.getByTestId("bot-message-input");
    await userEvent.type(input, "ship the release{Enter}");
    await expect
      .element(screen.getByTestId("not-sent"))
      .toHaveTextContent("Can't reach bot service");
    await expect.element(screen.getByText("ship the release")).toBeVisible();
    // The box is free for the next message meanwhile.
    await expect.element(input).toHaveValue("");
    await screen.getByTestId("send-again").click();
    await expect.element(screen.getByTestId("not-sent")).not.toBeInTheDocument();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage.mock.calls[1]?.[1]).toMatchObject({ text: "ship the release" });
    expect(screen.getByText("ship the release").elements()).toHaveLength(1);
  });

  it("one that failed after the person left and came back says so in the chat", async () => {
    let fail = (_: Error) => {};
    sendMessage.mockImplementationOnce(() => new Promise((_, reject) => (fail = reject)));
    getStream.mockImplementation(async () => ({ messages: [], active_tasks: [] }));
    const first = await open();
    await userEvent.type(first.getByTestId("bot-message-input"), "ship the release{Enter}");
    await expect.poll(() => sendMessage.mock.calls.length).toBe(1);
    await first.unmount();
    const screen = await open();
    await expect.element(screen.getByTestId("bot-message-input")).toBeVisible();
    fail(new Error("Can't reach bot service"));
    await expect.element(screen.getByTestId("not-sent")).toBeVisible();
    expect(screen.getByText("ship the release").elements()).toHaveLength(1);
  });

  it("what the bot is doing stands under the box and never moves the conversation", async () => {
    getStream.mockImplementation(async () => ({
      messages: [
        {
          id: "m1",
          seq: 1,
          sender: "bot",
          text: "A long answer",
          created_at: "2026-12-22T01:00:00Z",
        },
      ],
      active_tasks: [],
    }));
    const screen = await open();
    const answer = screen.getByText("A long answer");
    await expect.element(answer).toBeVisible();
    const stream = screen.getByTestId("bot-stream").element();
    const before = {
      top: answer.element().getBoundingClientRect().top,
      height: stream.clientHeight,
    };
    await userEvent.type(screen.getByTestId("bot-message-input"), "and now this{Enter}");
    const thinking = screen.getByTestId("bot-thinking-indicator");
    await expect.element(thinking).toBeVisible();
    expect(stream.contains(thinking.element())).toBe(false);
    expect(stream.clientHeight).toBe(before.height);
    expect(answer.element().getBoundingClientRect().top).toBe(before.top);
  });

  it("the answer comes where the bot's face already stands, and nothing moves when it lands", async () => {
    const said = (seq: number, sender: BotMessage["sender"], text: string) =>
      ({ id: `m${seq}`, seq, sender, text, created_at: "2026-12-22T01:00:00Z" }) as BotMessage;
    let talk = [said(1, "bot", "A long answer")];
    getStream.mockImplementation(async () => ({ messages: talk, active_tasks: [] }));
    let write = (_: string) => {};
    let finish = () => {};
    sendMessage.mockImplementationOnce(
      (_bot, input, options) =>
        new Promise((resolve) => {
          write = (words) => options?.onDelta?.(1, words);
          finish = () => {
            talk = [...talk, said(2, "user", input.text), said(3, "bot", "Sent to all of them.")];
            resolve({ user_message: talk[1], reply: talk[2] } as never);
          };
        }),
    );
    const screen = await open();
    await expect.element(screen.getByText("A long answer")).toBeVisible();
    await userEvent.type(screen.getByTestId("bot-message-input"), "send the letter{Enter}");
    const live = screen.getByTestId("bot-live-reply");
    const face = live.getByTestId("bot-face");
    const topOf = (element: Element) => element.getBoundingClientRect().top;
    await expect.element(face).toHaveAttribute("data-state", "thinking");
    const stood = topOf(face.element());

    write("Sent to ");
    await expect.element(face).toHaveAttribute("data-state", "writing");
    expect(topOf(face.element())).toBe(stood);
    const words = topOf(live.getByText("Sent to").element());

    finish();
    await expect.element(live).not.toBeInTheDocument();
    const answer = screen.getByTestId("bot-message-m3");
    await expect.element(answer.getByTestId("bot-face")).toHaveAttribute("data-state", "rest");
    expect(topOf(answer.getByTestId("bot-face").element())).toBe(stood);
    expect(topOf(answer.getByText("Sent to all of them.").element())).toBe(words);
  });

  it("a press in what the bot has drawn says where it was, and typed words don't", async () => {
    const shown: BotMessage = {
      id: "m1",
      seq: 1,
      sender: "bot",
      text: "When do we meet?",
      created_at: "2026-12-22T01:00:00Z",
      blocks: [
        {
          kind: "html",
          id: "blk_day",
          title: "Meeting",
          html: `<button data-uno-send="Meet on Tuesday" style="position:fixed;inset:0">Tuesday</button>`,
        },
        {
          kind: "form",
          id: "blk_form",
          title: "Who comes",
          submit_label: "Send the list",
          fields: [{ name: "who", label: "Who", kind: "text", default_value: "Ann" }],
        },
      ],
      cards: [
        {
          kind: "report",
          id: "card_plan",
          title: "Plan",
          summary: "One hour.",
          actions: [{ label: "Make it shorter" }],
        },
      ],
    };
    getStream.mockImplementation(async () => ({ messages: [shown], active_tasks: [] }));
    sendMessage.mockImplementation(async () => ({ reply: null, mode: "no_reply" }) as never);
    const screen = await open();
    const frame = screen.getByTestId("html-render-frame");
    // Drawn: the page has said how tall it is.
    await expect.poll(() => frame.element().getBoundingClientRect().height).toBe(120);
    await frame.click();
    await expect.poll(() => sendMessage.mock.calls.length).toBe(1);
    await screen.getByRole("button", { name: "Send the list" }).click();
    await expect.poll(() => sendMessage.mock.calls.length).toBe(2);
    await screen.getByRole("button", { name: "Make it shorter" }).click();
    await expect.poll(() => sendMessage.mock.calls.length).toBe(3);
    await userEvent.type(screen.getByTestId("bot-message-input"), "Meet on Tuesday{Enter}");
    await expect.poll(() => sendMessage.mock.calls.length).toBe(4);
    expect(sendMessage.mock.calls.map(([, input]) => [input.text, input.page])).toEqual([
      ["Meet on Tuesday", { message_id: "m1", block_id: "blk_day" }],
      ["**Who comes**\n- Who: Ann", { message_id: "m1", block_id: "blk_form" }],
      ["Make it shorter", { message_id: "m1", block_id: "card_plan" }],
      ["Meet on Tuesday", undefined],
    ]);
    for (const [, input] of sendMessage.mock.calls) expect(input.ui_can).toContain("page_words");
  });

  it("a button pressed with no network says it has not gone out, and goes out once with the network", async () => {
    const question: BotMessage = {
      id: "m1",
      seq: 1,
      sender: "bot",
      text: "Two ways to go.",
      created_at: "2026-12-22T01:00:00Z",
      cards: [
        {
          kind: "choice",
          id: "way",
          question: "Which way?",
          options: [{ label: "Short", value: "short" }, { label: "Long" }],
        },
      ],
    };
    getStream.mockImplementation(async () => ({ messages: [question], active_tasks: [] }));
    const screen = await open();
    const short = screen.getByRole("button", { name: "Short" });
    await expect.element(short).toBeVisible();
    onlineManager.setOnline(false);
    try {
      await short.click();
      await expect
        .element(screen.getByTestId("bot-quiet-line"))
        .toHaveTextContent("Not sent yet. Goes out when you're online.");
      expect(screen.getByTestId("bot-thinking-indicator").elements()).toHaveLength(0);
      expect(screen.getByTestId("bot-live-reply").elements()).toHaveLength(0);
      expect(sendMessage).not.toHaveBeenCalled();
    } finally {
      onlineManager.setOnline(true);
    }
    await expect.element(screen.getByTestId("bot-waits-for-network")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("bot-thinking-indicator")).toBeVisible();
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sendMessage.mock.calls[0]?.[1]).toMatchObject({ text: "short", card_id: "way" });
  });

  it("finished tasks leave the conversation alone, the line under the box tells, the end stays in view", async () => {
    const at = "2026-12-22T01:00:00Z";
    const said = (seq: number, text: string, more = {}) =>
      ({ id: `m${seq}`, seq, sender: "bot", text, created_at: at, ...more }) as BotMessage;
    const task = (id: string, status: BotTask["status"]) =>
      ({
        id,
        bot_id: "scout",
        title: `Job ${id}`,
        mode: "focused",
        status,
        role_tier: "coder",
        rules: [],
        // One made a file: there is something to look at. The other answered in words.
        summary:
          status === "done" ? `Five neighbours, 34 on average${id === "b" ? ": prices.md" : ""}` : "",
        created_at: at,
        updated_at: new Date().toISOString(),
      }) as BotTask;
    const talk = [
      ...Array.from({ length: 30 }, (_, i) => said(i, `Line ${i}`)),
      said(30, "On it", { task_ids: ["a"] }),
      said(31, "On that too", { task_ids: ["b"] }),
    ];
    const client = new QueryClient();
    listTasks.mockImplementation(async () => [task("a", "running"), task("b", "running")]);
    getStream.mockImplementation(async () => ({ messages: talk, active_tasks: [] }));
    const screen = await open(client);
    const line = screen.getByTestId("bot-task-line");
    await expect.element(line).toHaveTextContent("Working on 2 tasks");
    listTasks.mockImplementation(async () => [task("a", "done"), task("b", "done")]);
    getStream.mockImplementation(async () => ({
      messages: [
        ...talk,
        said(32, "Five neighbours, 34 on average", { sender: "system", task_ids: ["a"] }),
        said(33, "", { sender: "system", task_ids: ["b"] }),
      ],
      active_tasks: [],
    }));
    await client.invalidateQueries();
    await expect.element(screen.getByText("Five neighbours, 34 on average")).toBeVisible();
    await expect.element(line).toHaveTextContent("Ready: Job b");
    const stream = screen.getByTestId("bot-stream").element();
    expect(stream.textContent).not.toContain("Job ");
    const fromEnd = () => stream.scrollHeight - stream.clientHeight - stream.scrollTop;
    expect(stream.scrollHeight).toBeGreaterThan(stream.clientHeight);
    await expect.poll(fromEnd).toBeLessThan(2);
    // The browser may tell of a scroll before the view is back at the end: nobody has moved away.
    const card = document.createElement("div");
    card.style.height = "300px";
    stream.firstElementChild!.append(card);
    stream.dispatchEvent(new Event("scroll"));
    await expect.poll(fromEnd).toBeLessThan(2);
    await expect.element(screen.getByTestId("bot-scroll-to-bottom")).not.toBeInTheDocument();
  });

  // 23.12: its files were saved, the screen it is about was still being described.
  it("is written down for a reload while what it is about is still being looked at", async () => {
    let looked = () => {};
    handOffHomeMessage("scout", {
      preview: "what is this",
      typed: "what is this",
      text: Promise.resolve("what is this ![shot](/files/shot.png)"),
      seen: new Promise((resolve) => (looked = () => resolve(undefined))),
    });
    const screen = await open();
    await expect.element(screen.getByText("what is this")).toBeVisible();
    const writtenDown = () => sessionStorage.getItem("uno2:unsent-messages:scout") ?? "";
    // Whole, so the next page sends it by itself.
    await expect.poll(writtenDown).toMatch(/shot\.png.*"retry":true/);
    expect(sendMessage).not.toHaveBeenCalled();

    sendMessage.mockImplementationOnce(async () => ({ reply: null, mode: "no_reply" }) as never);
    looked();
    await expect.poll(() => sendMessage.mock.calls.length).toBe(1);
    await expect.poll(writtenDown).toBe("");
  });

  it("typed on Home shows in the chat it opened", async () => {
    handOffHomeMessage("scout", "from home");
    const screen = await open();
    await expect.element(screen.getByText("from home")).toBeVisible();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
