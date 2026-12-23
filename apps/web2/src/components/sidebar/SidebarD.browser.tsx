import "../../index.css";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type Locator, page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

/**
 * Sidebar D's own pieces in a real browser: the places (Needs you only when
 * something waits), the collapsed rail and its slide-out timing, the expand
 * button and the account menu. The chat list itself is Sidebar.tsx (its
 * grouping is unit-tested in sidebarD.test.ts).
 */

const navigate = vi.fn();
const goHome = vi.fn();
let pathname = "/computer";
let unread = 0;
let needsYou = 0;

vi.mock("@tanstack/react-router", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useNavigate: () => navigate,
  useLocation: (options?: { select?: (location: { pathname: string }) => unknown }) =>
    options?.select ? options.select({ pathname }) : { pathname },
}));
vi.mock("../../navigation/useGoHome", () => ({ useGoHome: () => goHome }));
// Files in a chat opens as a panel tab (filesPanelTab.ts, its own tests); here
// only whether the sidebar asks the panel first.
let filesInPanel = false;
const openFilesInPanel = vi.fn(() => filesInPanel);
vi.mock("../files/filesPanelTab", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useOpenFilesInPanel: () => openFilesInPanel,
}));
vi.mock("../../inbox/inboxStore", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useInboxUnreadCount: () => unread,
  useInboxNeedsYouCount: () => needsYou,
  useInboxEntries: () => [],
}));
// The icon row on top is the assistants update's (0.0.161); without it the
// places are rows. These tests are about the icon row.
vi.mock("../assistants/useAssistantTeam", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useTeamShown: () => true,
}));

const { SidebarProvider } = await import("../ui/sidebar");
const { SidebarDAccountMenu, SidebarDPlaces, SidebarDRail, UnoFace } =
  await import("./SidebarDParts");
const { sidebarDPanel, useSidebarDPanelDismiss, useSidebarDStore } =
  await import("./sidebarDState");
const { readDevMode, setDevMode } = await import("../../devMode");

/** What Sidebar.tsx does around the rail: Esc and a click into the page hide the panel. */
function PanelDismiss() {
  const open = useSidebarDStore((state) => state.panelOpen);
  useSidebarDPanelDismiss({ active: open, panelRef: { current: null } });
  return null;
}

function mount(children: React.ReactNode, onOpenChange = vi.fn()) {
  const client = new QueryClient();
  return render(
    <QueryClientProvider client={client}>
      <SidebarProvider open={false} onOpenChange={onOpenChange}>
        {children}
      </SidebarProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  pathname = "/computer";
  unread = 0;
  needsYou = 0;
  navigate.mockReset();
  goHome.mockReset();
  filesInPanel = false;
  openFilesInPanel.mockClear();
  sidebarDPanel.closeNow();
});
afterEach(() => {
  sidebarDPanel.closeNow();
});

const rect = (locator: Locator) => locator.element().getBoundingClientRect();
const tooltip = () => document.querySelector('[data-slot="tooltip-popup"]');

describe("sidebar D places", () => {
  it("shows Home, Files and Apps & sites as icons in one row, no Needs you when nothing waits", async () => {
    const screen = await mount(<SidebarDPlaces />);
    // Icons, named for the screen reader and on hover (Misha 28.10).
    await expect
      .element(screen.getByTestId("sidebar-nav-files"))
      .toHaveAttribute("aria-label", "Files");
    await expect
      .element(screen.getByTestId("sidebar-nav-apps"))
      .toHaveAttribute("aria-label", "Apps & sites");
    // Just icons until hovered: the names take no room.
    const widths = ["sidebar-nav-home", "sidebar-nav-files", "sidebar-nav-apps"].map(
      (id) => screen.getByTestId(id).element().getBoundingClientRect().width,
    );
    // 28 px each (Misha 29.10: denser, so the names have room).
    expect(widths).toEqual([28, 28, 28]);
    const tops = ["sidebar-nav-home", "sidebar-nav-files", "sidebar-nav-apps"].map(
      (id) => screen.getByTestId(id).element().getBoundingClientRect().top,
    );
    expect(new Set(tops).size).toBe(1);
    // The Inbox is always in the row (T65, Misha 24.11), with no badge when nothing waits.
    await expect.element(screen.getByTestId("sidebar-needs-you")).toBeVisible();
    await expect
      .element(screen.getByTestId("sidebar-needs-you"))
      .toHaveAttribute("aria-label", "Inbox");
    // No Assistants and no Sites row of their own any more.
    expect(screen.getByText("Assistants").query()).toBeNull();
  });

  it("has Home on top, lit on the start screen, and it goes Home", async () => {
    const screen = await mount(<SidebarDPlaces />);
    await expect
      .element(screen.getByTestId("sidebar-nav-home"))
      .toHaveAttribute("aria-current", "page");
    await screen.getByTestId("sidebar-nav-home").click();
    expect(goHome).toHaveBeenCalled();
  });

  it('no badge on the Inbox for unread news alone (no "Needs you 0")', async () => {
    unread = 3;
    needsYou = 0;
    const screen = await mount(<SidebarDPlaces />);
    await expect.element(screen.getByTestId("sidebar-needs-you")).toBeVisible();
    await expect.element(screen.getByTestId("sidebar-needs-you")).toHaveTextContent("");
  });

  it("names a place on hover: the name grows out of the icon, the icons to its right move over", async () => {
    const screen = await mount(<SidebarDPlaces />);
    const apps = screen.getByTestId("sidebar-nav-apps");
    const files = screen.getByTestId("sidebar-nav-files");
    const gap = rect(apps).left - rect(files).right;
    await expect.element(files).toHaveAttribute("data-name-fits", "true");
    await userEvent.hover(files);
    // "Files" in full; Apps & sites, to its right, moved over with it.
    await expect.poll(() => rect(files).width).toBeGreaterThan(50);
    expect(rect(apps).left - rect(files).right).toBeCloseTo(gap, 0);
    await expect.element(files).toHaveTextContent("Files");
    // A name in full instead of a tooltip.
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(tooltip()).toBeNull();
    // The row has no room for "Apps & sites": its name on hover is "Apps".
    await userEvent.hover(apps);
    await expect.element(apps).toHaveTextContent("Apps");
    await expect.element(apps).not.toHaveTextContent("Apps & sites");
    await expect.element(apps).toHaveAttribute("aria-label", "Apps & sites");
    await expect.poll(() => files.element().getBoundingClientRect().width).toBe(28);
  });

  it("a name the row has no room for isn't cut: a tooltip names the icon instead", async () => {
    // A narrow sidebar with Needs you up (Misha 29.10: "Fil…" on the stand).
    needsYou = 1;
    const screen = await mount(
      <div style={{ width: 200 }}>
        <SidebarDPlaces />
      </div>,
    );
    const files = screen.getByTestId("sidebar-nav-files");
    const dev = screen.getByTestId("sidebar-nav-dev-mode");
    await expect.element(screen.getByTestId("sidebar-needs-you")).toBeVisible();
    await expect.element(dev).toHaveAttribute("data-name-fits", "false");
    // "Dev mode" doesn't fit beside the rest: it stays an icon and a tooltip names it.
    await userEvent.hover(dev);
    await expect.poll(tooltip, { timeout: 3_000 }).not.toBeNull();
    expect(tooltip()!.textContent).toBe("Dev mode");
    expect(rect(dev).width).toBe(28);
    // "Files" still fits: in full, no tooltip; nothing leaves the row.
    await expect.element(files).toHaveAttribute("data-name-fits", "true");
    await userEvent.hover(files);
    await expect.poll(() => rect(files).width).toBeGreaterThan(50);
    await expect.poll(tooltip).toBeNull();
    const row = screen.getByTestId("sidebar-places").element().getBoundingClientRect();
    expect(rect(dev).right).toBeLessThanOrEqual(row.right);
  });

  it("turns Dev mode on and off from the end of the row", async () => {
    setDevMode(false);
    const screen = await mount(<SidebarDPlaces />);
    const dev = screen.getByTestId("sidebar-nav-dev-mode");
    await expect.element(dev).toHaveAttribute("aria-label", "Dev mode");
    await expect.element(dev).toHaveAttribute("aria-pressed", "false");
    await dev.click();
    expect(readDevMode()).toBe(true);
    await expect.element(dev).toHaveAttribute("aria-pressed", "true");
    await dev.click();
    expect(readDevMode()).toBe(false);
    await expect.element(dev).toHaveAttribute("aria-pressed", "false");
  });

  it("counts what waits on Needs you", async () => {
    unread = 2;
    needsYou = 2;
    const again = await mount(<SidebarDPlaces />);
    await expect
      .element(again.getByTestId("sidebar-needs-you"))
      .toHaveAttribute("aria-label", "Inbox · 2 waiting for you");
    await expect.element(again.getByTestId("sidebar-needs-you")).toHaveTextContent("2");
  });

  it("opens Files and Apps & sites as places", async () => {
    const screen = await mount(<SidebarDPlaces />);
    await screen.getByTestId("sidebar-nav-apps").click();
    expect(navigate).toHaveBeenCalledWith({ to: "/sites" });
    await screen.getByTestId("sidebar-nav-files").click();
    expect(navigate).toHaveBeenCalledWith({ to: "/files" });
  });

  it("in a chat, opens Files on the right instead of leaving the chat", async () => {
    filesInPanel = true;
    const screen = await mount(<SidebarDPlaces />);
    await screen.getByTestId("sidebar-nav-files").click();
    expect(openFilesInPanel).toHaveBeenCalledTimes(1);
    expect(navigate).not.toHaveBeenCalled();
    // Apps & sites still opens as a place.
    await screen.getByTestId("sidebar-nav-apps").click();
    expect(navigate).toHaveBeenCalledWith({ to: "/sites" });
  });

  it("lights Apps & sites on its page", async () => {
    pathname = "/sites";
    const screen = await mount(<SidebarDPlaces />);
    await expect
      .element(screen.getByTestId("sidebar-nav-apps"))
      .toHaveAttribute("aria-current", "page");
  });
});

describe("sidebar D collapsed rail", () => {
  it("slides the chats panel out after resting on Uno, and back after leaving", async () => {
    const screen = await mount(<SidebarDRail isElectron={false} />);
    await expect.element(screen.getByTestId("sidebar-rail")).toBeVisible();
    await userEvent.hover(screen.getByTestId("sidebar-rail-uno"));
    expect(useSidebarDStore.getState().panelOpen).toBe(false);
    await vi.waitFor(() => expect(useSidebarDStore.getState().panelOpen).toBe(true), {
      timeout: 1000,
    });
    await userEvent.hover(screen.getByTestId("sidebar-rail-files"));
    await vi.waitFor(() => expect(useSidebarDStore.getState().panelOpen).toBe(false), {
      timeout: 1500,
    });
  });

  it("Esc hides the panel while the pointer still rests on the icon that opened it", async () => {
    const screen = await mount(
      <>
        <SidebarDRail isElectron={false} />
        <PanelDismiss />
      </>,
    );
    const uno = screen.getByTestId("sidebar-rail-uno");
    await uno.hover();
    await vi.waitFor(() => expect(useSidebarDStore.getState().panelOpen).toBe(true));
    // The icon's tooltip is open now: it used to swallow Esc.
    await expect.element(page.getByText("Uno and its chats")).toBeVisible();
    await userEvent.keyboard("{Escape}");
    await vi.waitFor(() => expect(useSidebarDStore.getState().panelOpen).toBe(false));
  });

  it("opens the panel at once on a click on Chats; files just open", async () => {
    const screen = await mount(<SidebarDRail isElectron={false} />);
    await screen.getByTestId("sidebar-rail-chats").click();
    expect(useSidebarDStore.getState().panelOpen).toBe(true);
    await screen.getByTestId("sidebar-rail-files").click();
    expect(navigate).toHaveBeenCalledWith({ to: "/files" });
    // Opening a place closes the panel.
    expect(useSidebarDStore.getState().panelOpen).toBe(false);
  });

  it("expands back to the full sidebar", async () => {
    const onOpenChange = vi.fn();
    const screen = await mount(<SidebarDRail isElectron={false} />, onOpenChange);
    await screen.getByTestId("sidebar-expand").click();
    expect(onOpenChange).toHaveBeenCalledWith(true);
  });

  it("New chat goes to the start screen", async () => {
    const screen = await mount(<SidebarDRail isElectron={false} />);
    await screen.getByTestId("sidebar-rail-new-chat").click();
    expect(goHome).toHaveBeenCalled();
  });
});

describe("sidebar D account menu", () => {
  it("holds Settings and Help (the old footer)", async () => {
    const screen = await mount(<SidebarDAccountMenu computerName="uno-work" variant="header" />);
    // In a browser 2.0 is the person's whole workspace, not one computer: without
    // an account name the button says so, never the computer's name.
    await expect.element(screen.getByTestId("sidebar-account")).toHaveTextContent("Uno Work");
    await expect.element(screen.getByTestId("sidebar-account")).not.toHaveTextContent("uno-work");
    await screen.getByTestId("sidebar-account").click();
    const menu = page.getByTestId("sidebar-account-menu");
    await expect.element(menu).toHaveTextContent("Settings");
    await expect.element(menu).toHaveTextContent("Help");
    await page.getByRole("menuitem", { name: "Settings" }).click();
    expect(navigate).toHaveBeenCalledWith({ to: "/settings" });
  });
});

describe("Uno's face", () => {
  it("draws the face with an online dot", async () => {
    const screen = await render(<UnoFace online title="Uno" />);
    await expect.element(screen.getByRole("img", { name: "Uno" })).toBeVisible();
  });
});
