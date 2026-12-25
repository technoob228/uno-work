import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { PinnedItem } from "../uno2/types";

const routerState = vi.hoisted(() => ({ pathname: "/bots/uno", navigate: vi.fn() }));

vi.mock("@tanstack/react-router", () => ({
  Link: ({ children }: { children?: unknown }) => children ?? null,
  useNavigate: () => routerState.navigate,
  useLocation: (options: { select: (location: { pathname: string }) => unknown }) =>
    options.select({ pathname: routerState.pathname }),
}));
vi.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: undefined, isPending: false, isError: false }),
  useQueryClient: () => ({}),
}));
vi.mock("../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: "uno-work" }),
}));
vi.mock("../hooks/useFeatureFlags", () => ({
  useFeatureFlag: () => true,
}));
vi.mock("../components/preview/PreviewPaneContext", () => ({
  detectFileKind: () => "unknown",
  makeBotDocFile: vi.fn(),
  makeFilesTabFile: vi.fn(),
  useOptionalPreviewPane: () => null,
}));
vi.mock("../components/uno2/usePanelOpener", () => ({
  absoluteUrl: (url: string) => url,
  openExternal: vi.fn(),
  usePanelOpener: () => vi.fn(),
}));
vi.mock("../navigation/useOpenApp", () => ({
  openInNewTab: vi.fn(),
  useOpenApp: () => ({ openHere: vi.fn() }),
}));
vi.mock("../navigation/useFileComputers", () => ({
  findComputerWithFile: vi.fn(),
  useFileComputers: () => [],
}));
vi.mock("./catalog", () => ({
  liveAppUrl: () => null,
  useCatalogBotDocs: () => [],
  useConnectedMachineApps: () => [],
  usePinnableApps: () => [],
}));

const {
  CLOSED_HOVER_CLICK_POPOVER,
  HomePinnedWidget,
  PinnedSidebarBlock,
  stopActivationKeyPropagation,
  transitionHoverClickPopover,
  widgetIdOfPin,
} = await import("./PinnedBlock");
const { resetWorkspaceUiStoreForTests, useWorkspaceUiStore } =
  await import("../uno2/workspaceUiStore");

const WIDGET_PINS: readonly PinnedItem[] = [
  {
    id: "w-limits",
    kind: "app",
    app_id: "uno-widget:plan-limits",
    label: "AI plan limits",
    created_at: "2026-12-24T00:00:00Z",
  },
  {
    id: "w-spend",
    kind: "app",
    app_id: "uno-widget:ai-spend",
    label: "Uno AI",
    created_at: "2026-12-24T00:00:00Z",
  },
  {
    id: "w-cloud",
    kind: "app",
    app_id: "uno-widget:cloud",
    label: "Cloud",
    created_at: "2026-12-24T00:00:00Z",
  },
  {
    id: "w-sites",
    kind: "app",
    app_id: "uno-widget:sites",
    label: "Sites",
    created_at: "2026-12-24T00:00:00Z",
  },
];

describe("transitionHoverClickPopover", () => {
  it("opens on hover and closes on hover leave when not clicked", () => {
    const hovered = transitionHoverClickPopover(CLOSED_HOVER_CLICK_POPOVER, true, "trigger-hover");
    expect(hovered).toEqual({ next: { open: true, pinned: false }, cancel: false });

    const left = transitionHoverClickPopover(hovered.next, false, "trigger-hover");
    expect(left).toEqual({ next: CLOSED_HOVER_CLICK_POPOVER, cancel: false });
  });

  it("keeps the popover open when clicked while hover-open (even if Base UI requests close after 500ms)", () => {
    const hovered = { open: true, pinned: false } as const;

    // Patient-click window expired -> Base UI sends nextOpen=false with reason=trigger-press.
    const clickedLate = transitionHoverClickPopover(hovered, false, "trigger-press");
    expect(clickedLate).toEqual({ next: { open: true, pinned: true }, cancel: true });

    // Within patient-click window -> Base UI sends nextOpen=true with reason=trigger-press.
    const clickedEarly = transitionHoverClickPopover(hovered, true, "trigger-press");
    expect(clickedEarly).toEqual({ next: { open: true, pinned: true }, cancel: false });

    // Moving the pointer away after clicking must NOT close it.
    const leftAfterClick = transitionHoverClickPopover(clickedLate.next, false, "trigger-hover");
    expect(leftAfterClick).toEqual({ next: { open: true, pinned: true }, cancel: true });
  });

  it("never demotes a click-pinned popover when re-hovered, and closes on second click, Escape, or outside press", () => {
    const pinned = { open: true, pinned: true } as const;

    expect(transitionHoverClickPopover(pinned, true, "trigger-hover")).toEqual({
      next: pinned,
      cancel: false,
    });
    expect(transitionHoverClickPopover(pinned, false, "trigger-press")).toEqual({
      next: CLOSED_HOVER_CLICK_POPOVER,
      cancel: false,
    });
    expect(transitionHoverClickPopover(pinned, false, "escape-key")).toEqual({
      next: CLOSED_HOVER_CLICK_POPOVER,
      cancel: false,
    });
    expect(transitionHoverClickPopover(pinned, false, "outside-press")).toEqual({
      next: CLOSED_HOVER_CLICK_POPOVER,
      cancel: false,
    });
    expect(transitionHoverClickPopover(pinned, false, "focus-out")).toEqual({
      next: CLOSED_HOVER_CLICK_POPOVER,
      cancel: false,
    });
  });

  it("leaves another pin's click-locked popover alone on hover, and takes its place on click", () => {
    expect(
      transitionHoverClickPopover(CLOSED_HOVER_CLICK_POPOVER, true, "trigger-hover", true),
    ).toEqual({ next: CLOSED_HOVER_CLICK_POPOVER, cancel: true });
    expect(
      transitionHoverClickPopover(CLOSED_HOVER_CLICK_POPOVER, true, "trigger-press", true),
    ).toEqual({ next: { open: true, pinned: true }, cancel: false });
  });

  it("opens and pins on direct click or keyboard activation from closed state", () => {
    expect(transitionHoverClickPopover(CLOSED_HOVER_CLICK_POPOVER, true, "trigger-press")).toEqual({
      next: { open: true, pinned: true },
      cancel: false,
    });
  });
});

describe("stopActivationKeyPropagation", () => {
  it("stops Enter and Space so ancestor sortable KeyboardSensor cannot hijack activation", () => {
    for (const key of ["Enter", " "]) {
      const stopPropagation = vi.fn();
      stopActivationKeyPropagation({ key, stopPropagation });
      expect(stopPropagation).toHaveBeenCalledTimes(1);
    }
    for (const key of ["Escape", "Tab", "ArrowDown"]) {
      const stopPropagation = vi.fn();
      stopActivationKeyPropagation({ key, stopPropagation });
      expect(stopPropagation).not.toHaveBeenCalled();
    }
  });
});

describe("widgetIdOfPin", () => {
  it("recognizes all four built-in pinnable widgets and ignores regular pins", () => {
    expect(WIDGET_PINS.map(widgetIdOfPin)).toEqual(["plan-limits", "ai-spend", "cloud", "sites"]);
    expect(
      widgetIdOfPin({
        id: "a1",
        kind: "app",
        app_id: "board",
        label: "Board",
        created_at: "2026-12-24T00:00:00Z",
      }),
    ).toBeNull();
    expect(
      widgetIdOfPin({
        id: "u1",
        kind: "app",
        app_id: "uno-widget:unknown",
        label: "Unknown",
        created_at: "2026-12-24T00:00:00Z",
      }),
    ).toBeNull();
    expect(
      widgetIdOfPin({
        id: "f1",
        kind: "file",
        path: "/tmp/a.md",
        label: "a.md",
        created_at: "2026-12-24T00:00:00Z",
      }),
    ).toBeNull();
  });
});

describe("PinnedSidebarBlock and HomePinnedWidget", () => {
  beforeEach(() => {
    resetWorkspaceUiStoreForTests();
    const { ui } = useWorkspaceUiStore.getState();
    const next = { ...ui, pinned_items: WIDGET_PINS };
    Object.assign(useWorkspaceUiStore.getInitialState(), { ui: next });
    useWorkspaceUiStore.setState({ ui: next });
  });

  it("renders all four pinned built-in widgets as popover triggers in sidebar and Home without side stripes", () => {
    const sidebarHtml = renderToStaticMarkup(<PinnedSidebarBlock />);
    const homeHtml = renderToStaticMarkup(<HomePinnedWidget />);

    for (const pin of WIDGET_PINS) {
      expect(sidebarHtml).toContain(`data-testid="pinned-row-${pin.id}"`);
      expect(sidebarHtml).toContain(`aria-label="${pin.label}"`);
      expect(homeHtml).toContain(`data-testid="home-pinned-${pin.id}"`);
      expect(homeHtml).toContain(`aria-label="${pin.label}"`);
    }
    expect(sidebarHtml).toContain('data-slot="popover-trigger"');
    expect(homeHtml).toContain('data-slot="popover-trigger"');
    expect(sidebarHtml).not.toMatch(/border-l-(?:2|4|8|\[)/);
    expect(homeHtml).not.toMatch(/border-l-(?:2|4|8|\[)/);
  });
});
