/**
 * The bell in the 2.0 sidebar (22.12: "agents say it is in the Inbox, and
 * there is no Inbox; the thing with a dot does nothing when I click it").
 */
import "../../index.css";

import { EnvironmentId, type InboxItem } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { beforeEach, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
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

function show(items: InboxItem[], variant: "row" | "rail" = "row") {
  useInboxStore.getState().setSnapshot(env, { items, unread: items.length });
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <SidebarProvider>
        <div className="flex h-[640px] w-64 justify-end bg-sidebar p-2">
          <InboxBell variant={variant} />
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
});

it("a dot for news opens the list, and goes out once the list was seen", async () => {
  await page.viewport(760, 700);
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
  await page.viewport(760, 700);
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
