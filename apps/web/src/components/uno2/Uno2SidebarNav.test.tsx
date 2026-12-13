import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { workspacePresetTemplate } from "../../uno2/workspaceUiModel";
import { resetWorkspaceUiStoreForTests, useWorkspaceUiStore } from "../../uno2/workspaceUiStore";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useRouter: () => ({ history: { push: vi.fn() } }),
  useLocation: (opts?: { select?: (loc: { pathname: string }) => unknown }) =>
    opts?.select ? opts.select({ pathname: "/" }) : { pathname: "/" },
}));

vi.mock("../../hooks/useHtmlRenderTheme", async () => {
  const { HTML_RENDER_DEFAULT_FONTS, htmlRenderTheme } = await import("@t3tools/shared/htmlRender");
  const { UNO_LIGHT_THEME_COLORS } = await import("@t3tools/shared/themePalettes");
  return {
    useHtmlRenderTheme: () =>
      htmlRenderTheme(UNO_LIGHT_THEME_COLORS, "light", HTML_RENDER_DEFAULT_FONTS),
  };
});

vi.mock("../ui/sidebar", () => ({
  SidebarContent: ({
    children,
    className,
    ...rest
  }: {
    children?: ReactNode;
    className?: string;
    "data-testid"?: string;
  }) => (
    <div className={className} {...rest}>
      {children}
    </div>
  ),
  SidebarGroup: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
  useSidebar: () => ({ isMobile: false, setOpenMobile: vi.fn(), setOpen: vi.fn() }),
}));

vi.mock("../files/filesPanelTab", () => ({
  useOpenFilesInPanel: () => () => false,
}));

vi.mock("../computer/home/HomeThreads", () => ({
  useHomeThreads: () => ({ threads: [], now: Date.parse("2026-12-10T14:00:00Z") }),
  useSkippedQuestionThreads: () => new Set<string>(),
  useOpenThread: () => vi.fn(),
}));

vi.mock("../../spaces", () => ({
  useSpaceScope: () => null,
}));

vi.mock("../../deployApprovals/deployApprovalsStore", () => ({
  useDeployLiveCount: () => 0,
}));

vi.mock("../../chatRequests/chatRequestsStore", () => ({
  useChatRequestsWaitingCount: () => 0,
}));

vi.mock("../../team/teamStore", () => ({
  useTeamInboxWaitingCount: () => 0,
}));

vi.mock("../sidebar/SidebarDComputers", () => ({
  useConnectedSidebarDComputers: () => [],
  useOptionalSidebarDComputers: () => [],
  useSidebarDComputers: () => [],
}));

vi.mock("../../navigation/useOpenApp", () => ({
  useOpenApp: () => ({ openHere: vi.fn(), openBeside: vi.fn() }),
  openInNewTab: vi.fn(),
}));

vi.mock("../sidebar/SidebarPinned", () => ({
  SidebarPinned: () => <div data-testid="sidebar-pinned-stub" />,
}));

vi.mock("./Uno2SidebarDialogs", () => ({
  BotDialogsHost: () => null,
}));

const { Uno2SidebarNav } = await import("./Uno2SidebarNav");

const SIDE_STRIPE = /border-l-[2-9]|border-s-[2-9]|shadow-\[inset/;

const INITIAL_STATE = {
  ui: useWorkspaceUiStore.getInitialState().ui,
  editingSidebar: useWorkspaceUiStore.getInitialState().editingSidebar,
  catalogOpen: useWorkspaceUiStore.getInitialState().catalogOpen,
  dismissedBannerAt: useWorkspaceUiStore.getInitialState().dismissedBannerAt,
};

function setWorkspaceState(
  updater: (
    state: ReturnType<typeof useWorkspaceUiStore.getState>,
  ) => Partial<ReturnType<typeof useWorkspaceUiStore.getState>>,
) {
  const patch = updater(useWorkspaceUiStore.getState());
  Object.assign(useWorkspaceUiStore.getInitialState(), patch);
  useWorkspaceUiStore.setState(patch);
}

async function seededClient(): Promise<QueryClient> {
  const demo = createDemoFluidBotsStore();
  const bots = await demo.listBots();
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.bots, bots);
  queryClient.setQueryData(uno2QueryKeys.inbox, await demo.getInbox());
  const tasksEntries = await Promise.all(
    bots.map(async (bot) => [bot.id, await demo.listTasks(bot.id)] as const),
  );
  queryClient.setQueryData(
    [...uno2QueryKeys.allBotTasks, bots.map((b) => b.id).join(",")],
    Object.fromEntries(tasksEntries),
  );
  const cooperDocs = await demo.listDocs("cooper");
  queryClient.setQueryData(uno2QueryKeys.botDocs("cooper"), cooperDocs);
  for (const summary of cooperDocs) {
    queryClient.setQueryData(
      uno2QueryKeys.botDoc("cooper", summary.id),
      await demo.getDoc("cooper", summary.id),
    );
  }
  return queryClient;
}

function renderSidebar(queryClient: QueryClient): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Uno2SidebarNav
        workbenchSlot={<div data-testid="workbench-slot-stub" />}
        onNewThread={vi.fn()}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  Object.assign(useWorkspaceUiStore.getInitialState(), INITIAL_STATE);
  resetWorkspaceUiStoreForTests();
});

afterEach(() => {
  Object.assign(useWorkspaceUiStore.getInitialState(), INITIAL_STATE);
  resetWorkspaceUiStoreForTests();
});

describe("Uno2SidebarNav (block-driven customization)", () => {
  it("renders the calm default sidebar with zero edit chrome or side stripes", async () => {
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="uno2-nav-home"');
    expect(html).toContain('data-testid="uno2-nav-apps"');
    expect(html).toContain('data-testid="uno2-nav-files"');
    expect(html).toContain('data-testid="uno2-bot-row-cooper"');
    expect(html).toContain('data-testid="uno2-workbench-section"');
    expect(html).toContain('data-testid="uno2-sidebar-settings"');
    expect(html).toContain('data-testid="uno2-sidebar-customize"');
    expect(html).not.toContain('data-testid="sidebar-edit-bar"');
    expect(html).not.toContain('data-testid="sidebar-layout-undo"');
    expect(html).not.toContain('data-testid="block-needs-you"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("renders Founder preset with movable Needs you at top and Threads hidden", async () => {
    const founder = workspacePresetTemplate("founder");
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        preset: "founder",
        sidebar: founder.sidebar,
      },
    }));
    const html = renderSidebar(await seededClient());
    const needsIdx = html.indexOf('data-testid="block-needs-you"');
    const botsIdx = html.indexOf('data-testid="uno2-nav-bots"');
    expect(needsIdx).toBeGreaterThan(-1);
    expect(botsIdx).toBeGreaterThan(needsIdx);
    // Cooper's waiting rollout question shows right inside the sidebar's Needs you block.
    expect(html).toContain('data-testid="sidebar-needs-you-bot-task_cooper_rollout"');
    expect(html).not.toContain('data-testid="uno2-workbench-section"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("shows the instant 'Updated by Cooper · Undo' banner when a bot changed the workspace", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        can_undo: true,
        changed_by: {
          kind: "bot",
          label: "Cooper",
          summary: "Applied founder preset",
          at: "2026-12-13T18:00:00Z",
        },
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="sidebar-layout-undo"');
    expect(html).toContain("Updated by Cooper");
    expect(html).toContain('data-testid="sidebar-layout-undo-btn"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("renders pinned bot-doc HTML mini-widgets and markdown doc cards cleanly", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        sidebar: [
          ...state.ui.sidebar,
          {
            id: "doc:doc_status_widget",
            type: "bot-doc",
            bot_id: "cooper",
            doc_id: "doc_status_widget",
            label: "Release Readiness.html",
            size: "m",
          },
          {
            id: "doc:doc_launch_plan",
            type: "bot-doc",
            bot_id: "cooper",
            doc_id: "doc_launch_plan",
            label: "Launch Plan.md",
            size: "m",
          },
        ],
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="block-bot-doc-doc_status_widget"');
    expect(html).toContain("Release Readiness.html");
    expect(html).toContain('data-testid="block-bot-doc-doc_launch_plan"');
    expect(html).toContain("Launch Plan.md");
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("renders inline edit mode with presets, drag frames, S/M/L resize, hide/remove, and Add block", async () => {
    setWorkspaceState((state) => ({
      editingSidebar: true,
      ui: {
        ...state.ui,
        sidebar: [
          { id: "places", type: "places", label: "Places" },
          { id: "bots", type: "bots", label: "Bots" },
          {
            id: "doc:doc_status_widget",
            type: "bot-doc",
            bot_id: "cooper",
            doc_id: "doc_status_widget",
            label: "Release Readiness.html",
            size: "m",
          },
          { id: "threads", type: "threads", label: "Threads", hidden: true },
        ],
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="sidebar-edit-bar"');
    expect(html).toContain('data-testid="sidebar-edit-done"');
    expect(html).toContain('data-testid="sidebar-edit-reset"');
    expect(html).toContain('data-testid="sidebar-blocks-editor"');
    expect(html).toContain('data-testid="sidebar-add-block"');
    for (const preset of ["Default", "Founder", "Developer", "Minimal"]) {
      expect(html).toContain(preset);
    }
    expect(html).toContain('data-testid="block-frame-places"');
    expect(html).toContain("always on");
    expect(html).toContain('data-testid="block-size-doc:doc_status_widget-s"');
    expect(html).toContain('data-testid="block-size-doc:doc_status_widget-m"');
    expect(html).toContain('data-testid="block-size-doc:doc_status_widget-l"');
    expect(html).toContain('data-testid="block-toggle-hidden-threads"');
    expect(html).toContain('data-testid="block-remove-doc:doc_status_widget"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });
});
