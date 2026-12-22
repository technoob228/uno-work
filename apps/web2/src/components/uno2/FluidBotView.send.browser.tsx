import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import type { FluidBotsClient } from "../../uno2/fluidBotsClient";
import { handOffHomeMessage } from "../../uno2/homeMessageHandoff";

const { never, sendMessage, getStream } = vi.hoisted(() => ({
  never: new Promise<never>(() => undefined),
  sendMessage: vi.fn<FluidBotsClient["sendMessage"]>(),
  getStream: vi.fn<FluidBotsClient["getStream"]>(),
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
  const client: FluidBotsClient = { ...demo, getStream, sendMessage };
  return { ...actual, getSharedFluidBotsClient: () => client };
});

const { FluidBotView } = await import("./FluidBotView");

const open = () =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <FluidBotView botId="cooper" />
    </QueryClientProvider>,
  );

beforeEach(() => {
  sendMessage.mockReset();
  sendMessage.mockImplementation(() => never);
  getStream.mockReset();
  getStream.mockImplementation(() => never);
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
    await expect.element(screen.getByTestId("not-sent")).toHaveTextContent(
      "Can't reach bot service",
    );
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
        { id: "m1", seq: 1, sender: "bot", text: "A long answer", created_at: "2026-12-22T01:00:00Z" },
      ],
      active_tasks: [],
    }));
    const screen = await open();
    const answer = screen.getByText("A long answer");
    await expect.element(answer).toBeVisible();
    const stream = screen.getByTestId("bot-stream").element();
    const before = { top: answer.element().getBoundingClientRect().top, height: stream.clientHeight };
    await userEvent.type(screen.getByTestId("bot-message-input"), "and now this{Enter}");
    const thinking = screen.getByTestId("bot-thinking-indicator");
    await expect.element(thinking).toBeVisible();
    expect(stream.contains(thinking.element())).toBe(false);
    expect(stream.clientHeight).toBe(before.height);
    expect(answer.element().getBoundingClientRect().top).toBe(before.top);
  });

  it("typed on Home shows in the chat it opened", async () => {
    handOffHomeMessage("cooper", "from home");
    const screen = await open();
    await expect.element(screen.getByText("from home")).toBeVisible();
    expect(sendMessage).toHaveBeenCalledTimes(1);
  });
});
