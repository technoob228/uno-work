/**
 * The bell in the 2.0 sidebar (22.12: "agents say it is in the Inbox, and
 * there is no Inbox; the thing with a dot does nothing when I click it").
 */
import "../../index.css";

import { EnvironmentId, type InboxItem } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

vi.mock("@tanstack/react-router", { spy: true });
vi.mock("../../assistant/useAssistantChat", { spy: true });
vi.mock("../../inbox/useOpenInboxItem", { spy: true });
vi.mock("../../uno2/useUno2Data", { spy: true });

import { useNavigate } from "@tanstack/react-router";
import { useAssistantChat } from "../../assistant/useAssistantChat";
import { useInboxBellStore } from "../../inbox/inboxBellStore";
import { useInboxStore } from "../../inbox/inboxStore";
import { useOpenInboxItem } from "../../inbox/useOpenInboxItem";
import { parsePersonAsks } from "../../personAsks/personAsks.logic";
import { setPersonAsks } from "../../personAsks/personAsksStore";
import { useBotInbox } from "../../uno2/useUno2Data";
import { SidebarProvider } from "../ui/sidebar";
import { InboxBell } from "./InboxBell";

const env = EnvironmentId.make("env-1");
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
const item = (id: string, over: Partial<InboxItem>): InboxItem =>
  ({
    id,
    kind: "agent.done",
    source: { kind: "agent", id: "t1", name: "Release", icon: null },
    title: id,
    body: null,
    open: { kind: "thread", threadId: "t1" },
    createdAt: minutesAgo(5),
    updatedAt: minutesAgo(5),
    count: 1,
    readAt: null,
    snoozedUntil: null,
    ...over,
  }) as InboxItem;

const done = item("done", { title: "Release notes are ready", body: "The page is up and checked." });
const machines = item("machines", {
  title: "Created temporary computer “stand”",
  body: "Started by Cloud tests (4096 MB RAM, 2 vCPU, 20 GB disk).",
  count: 12,
});
const approval = item("approval", {
  kind: "agent.approval",
  title: "Create a new Uno computer “stand-50”",
  body: "The size is over your plan's limit.",
  open: null,
});

function show(items: InboxItem[], sidebarOpen = true) {
  useInboxStore.getState().setSnapshot(env, { items, unread: items.length });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SidebarProvider open={sidebarOpen}>
        <div className="flex h-[640px] w-64 items-start justify-end bg-sidebar p-2">
          {/* As the app mounts them: a folded sidebar stays mounted beside the rail. */}
          {sidebarOpen ? null : <InboxBell variant="rail" />}
          <InboxBell variant="header" />
        </div>
      </SidebarProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.mocked(useNavigate).mockReturnValue(vi.fn() as never);
  vi.mocked(useAssistantChat).mockReturnValue({ chat: null } as never);
  vi.mocked(useOpenInboxItem).mockReturnValue(vi.fn() as never);
  vi.mocked(useBotInbox).mockReturnValue({ inbox: { items: [] }, isError: false } as never);
  useInboxBellStore.setState({ open: false, seenAtMs: 0 });
  setPersonAsks([]);
});

/** As `GET /api/v1/work/asks` gives them: chats on computers this window isn't connected to. */
const accountAsks = parsePersonAsks({
  asks: [
    {
      id: "ask-1",
      kind: "approval",
      title: "Show Notes on the internet",
      detail: "Anyone with the link can open it.",
      status: "pending",
      computer: { id: 7, name: "Cloud 1", kind: "cloud" },
      thread: { id: "there-1", title: "Notes app" },
      parent: { computer_id: null, thread_id: "t1" },
      open_url: "https://work.example/env/there-1",
      console_url: "https://console.example/asks/ask-1",
      created_at: minutesAgo(12),
      expires_at: null,
    },
    {
      id: "ask-2",
      kind: "question",
      title: "Which plan do we show first?",
      detail: "Monthly / Yearly",
      status: "pending",
      computer: { id: null, name: "Laptop", kind: "desktop" },
      thread: { id: "there-2", title: "Pricing page" },
      parent: null,
      open_url: null,
      console_url: "https://console.example/asks/ask-2",
      created_at: minutesAgo(40),
      expires_at: null,
    },
    {
      // The Inbox above has this very chat's own item.
      id: "ask-3",
      kind: "approval",
      title: "Create a new Uno computer “stand-50”",
      detail: "",
      status: "pending",
      computer: { id: 8, name: "Cloud 2", kind: "cloud" },
      thread: { id: "t1", title: "Release" },
      parent: null,
      open_url: null,
      console_url: "https://console.example/asks/ask-3",
      created_at: minutesAgo(5),
      expires_at: null,
    },
  ],
});

it("a dot for news opens the list, and goes out once the list was seen", async () => {
  await page.viewport(1000, 700);
  await show([done, machines]);
  const bell = page.getByTestId("inbox-bell");
  await expect.element(bell).toHaveAttribute("aria-label", "Inbox · new");
  await expect.element(page.getByTestId("inbox-bell-news")).toBeVisible();
  await bell.click();
  const list = page.getByTestId("inbox-popover");
  await expect.element(list).toBeVisible();
  await expect.element(list.getByText("Release notes are ready")).toBeVisible();
  await expect.element(list.getByText("×12")).toBeVisible();
  await page.screenshot({ path: "/private/tmp/inbox-news.png" });
  await expect.element(bell).toHaveAttribute("aria-label", "Inbox");
});

it("a request that waits is counted, on top of the list and answered in place", async () => {
  await page.viewport(1000, 700);
  await show([done, machines, approval]);
  const bell = page.getByTestId("inbox-bell");
  await expect.element(bell).toHaveAttribute("aria-label", "Inbox · 1 waiting for you");
  await expect.element(page.getByTestId("inbox-bell-count")).toHaveTextContent("1");
  await bell.click();
  const rows = page.getByTestId("inbox-item");
  await expect.element(rows.first()).toHaveTextContent(/stand-50/);
  await expect.element(rows.first().getByRole("button", { name: "Allow" })).toBeVisible();
  await expect.element(rows.first().getByRole("button", { name: "Decline" })).toBeVisible();
  await page.screenshot({ path: "/private/tmp/inbox-waiting.png" });
});

it("on the collapsed rail the list opens and stays open", async () => {
  await page.viewport(1000, 700);
  await show([done, approval], false);
  const bell = page.getByTestId("inbox-bell");
  expect(bell.elements()).toHaveLength(1);
  await bell.click();
  const list = page.getByTestId("inbox-popover");
  await expect.element(list).toBeVisible();
  // Two bells with one open list shut it within a frame.
  await new Promise((resolve) => setTimeout(resolve, 400));
  await expect.element(list).toBeVisible();
  await expect.element(list.getByRole("button", { name: "Allow" })).toBeVisible();
});

it("keys and presses inside the list stay there: a filter picked by keyboard works", async () => {
  await page.viewport(1000, 700);
  await show([done, approval]);
  await page.getByTestId("inbox-bell").click();
  const list = page.getByTestId("inbox-popover");
  const chip = list.getByRole("tab", { name: /Needs you/ });
  (chip.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(chip).toHaveAttribute("aria-selected", "true");
  await expect.element(list.getByText("Release notes are ready")).not.toBeInTheDocument();
});

it("an approval nobody answered for days doesn't call", async () => {
  await page.viewport(1000, 700);
  await show([{ ...approval, updatedAt: minutesAgo(3 * 24 * 60) }]);
  await expect
    .element(page.getByTestId("inbox-bell"))
    .not.toHaveAttribute("aria-label", expect.stringContaining("waiting"));
});

it("what waits on the account's other computers is counted and listed once", async () => {
  await page.viewport(1000, 700);
  const opened = vi.spyOn(window, "open").mockReturnValue(null);
  setPersonAsks(accountAsks);
  await show([done, { ...approval, open: { kind: "thread", threadId: "t1" } } as InboxItem]);
  const bell = page.getByTestId("inbox-bell");
  // The Inbox item, and two of the three: the third is that same item.
  await expect.element(bell).toHaveAttribute("aria-label", "Inbox · 3 waiting for you");
  await bell.click();
  const list = page.getByTestId("inbox-popover");
  const row = list.getByTestId("person-ask-ask-1");
  await expect.element(row).toHaveTextContent(/Show Notes on the internet/);
  await expect.element(row).toHaveTextContent(/Notes app · Cloud 1/);
  await expect.element(list.getByTestId("person-ask-ask-2")).toHaveTextContent(/Laptop/);
  await expect.element(list.getByTestId("person-ask-ask-3")).not.toBeInTheDocument();
  // Not answerable from here: no Allow, but the way to the answer.
  await expect.element(row.getByRole("button", { name: "Allow" })).not.toBeInTheDocument();
  await page.screenshot({ path: "/private/tmp/person-asks-app/bell.png" });
  await row.getByRole("button", { name: "Answer" }).click();
  expect(opened).toHaveBeenCalledWith(
    "https://console.example/asks/ask-1",
    "_blank",
    "noopener,noreferrer",
  );

  // Answered elsewhere: the rows go and the number with them.
  setPersonAsks([]);
  await expect.element(bell).toHaveAttribute("aria-label", "Inbox · 1 waiting for you");
  opened.mockRestore();
});
