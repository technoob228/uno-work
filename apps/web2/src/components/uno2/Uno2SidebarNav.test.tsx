import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useChatBoxFiles } from "../chat/chatBoxFiles";
import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
import { uno2QueryKeys } from "../../uno2/useUno2Data";
import { workspacePresetTemplate } from "../../uno2/workspaceUiModel";
import { resetWorkspaceUiStoreForTests, useWorkspaceUiStore } from "../../uno2/workspaceUiStore";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => null,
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
  useOpenFullscreenFiles: () => vi.fn(),
}));

const inboxState = vi.hoisted(() => ({ waiting: [] as unknown[] }));
vi.mock("../computer/home/HomeThreads", () => ({
  useWaitingInboxItems: () => inboxState.waiting,
  WaitingThreadRows: () => null,
  useHomeThreads: () => ({ threads: [], now: Date.parse("2026-12-10T14:00:00Z") }),
  useSkippedQuestionThreads: () => new Set<string>(),
  useOpenThread: () => vi.fn(),
}));

vi.mock("../../spaces", () => ({
  useSpaceScope: () => null,
}));

const devModeState = vi.hoisted(() => ({ enabled: false }));
vi.mock("../../uno2/baseHosts", async (original) => ({
  ...(await original<typeof import("../../uno2/baseHosts")>()),
  useVisibleComputers: () => [{ id: "one", environmentId: "env", name: "Cloud", status: "online" }],
}));

vi.mock("../../devMode", () => ({
  useDevMode: () => devModeState.enabled,
}));

const deployApprovalsState = vi.hoisted(() => ({
  gate: null as { approver: boolean; frozen: boolean } | null,
  busy: {} as Readonly<Record<string, true>>,
}));
vi.mock("../../deployApprovals/deployApprovalsStore", () => ({
  useDeployLiveCount: () => 0,
  useDeployApprovalsStore: (
    selector: (state: {
      gate: { approver: boolean; frozen: boolean } | null;
      busy: Readonly<Record<string, true>>;
    }) => unknown,
  ) => selector(deployApprovalsState),
  freezeDeploys: vi.fn(),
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
const { Uno2SidebarRail } = await import("./Uno2SidebarRail");
const { localAppsGroupLabel, partitionSidebarApps, sidebarAppItems } = await import(
  "../../blocks/SidebarBlocks"
);
const { QuickPinPanel } = await import("../../blocks/QuickPinPopover");
const { detectPinKind, pinFromInput, pinInputDefaultLabel } = await import("../../blocks/pinInput");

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
  const scoutDocs = await demo.listDocs("scout");
  queryClient.setQueryData(uno2QueryKeys.botDocs("scout"), scoutDocs);
  for (const summary of scoutDocs) {
    queryClient.setQueryData(
      uno2QueryKeys.botDoc("scout", summary.id),
      await demo.getDoc("scout", summary.id),
    );
  }
  return queryClient;
}

/** One chat that waits for the person since yesterday. */
const OPEN = {
  now: Date.parse("2026-12-24T12:00:00Z"),
  chats: [
    {
      id: "c",
      environmentId: "env",
      projectId: "p",
      title: "Chat",
      createdAt: "2026-12-23T12:00:00Z",
      updatedAt: "2026-12-23T12:00:00Z",
      archivedAt: null,
      session: null,
      latestTurn: null,
      hasPendingApprovals: true,
    },
  ],
} as unknown as NonNullable<ComponentProps<typeof Uno2SidebarNav>["offer"]>;

function renderSidebar(
  queryClient: QueryClient,
  chats: { readonly ledChats?: number; readonly offer?: ComponentProps<typeof Uno2SidebarNav>["offer"] } = {},
): string {
  return renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <Uno2SidebarNav
        workbenchSlot={<div data-testid="workbench-slot-stub" />}
        onNewThread={vi.fn()}
        threadsControls={<span data-testid="threads-controls-marker" />}
        ledChats={chats.ledChats ?? 0}
        offer={chats.offer}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  devModeState.enabled = false;
  deployApprovalsState.gate = null;
  deployApprovalsState.busy = {};
  Object.assign(useWorkspaceUiStore.getInitialState(), INITIAL_STATE);
  resetWorkspaceUiStoreForTests();
});

afterEach(() => {
  devModeState.enabled = false;
  deployApprovalsState.gate = null;
  deployApprovalsState.busy = {};
  Object.assign(useWorkspaceUiStore.getInitialState(), INITIAL_STATE);
  resetWorkspaceUiStoreForTests();
});

describe("Uno2SidebarNav (block-driven customization)", () => {
  it("renders the calm default sidebar with Threads hidden until Dev Mode is on", async () => {
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="uno2-nav-home"');
    expect(html).toContain('data-testid="uno2-nav-apps"');
    expect(html).toContain('data-testid="uno2-nav-files"');
    expect(html).toContain('data-testid="uno2-bot-row-scout"');
    expect(html).not.toContain('data-testid="uno2-workbench-section"');
    expect(html).toContain('data-testid="uno2-sidebar-settings"');
    expect(html).toContain('data-testid="uno2-sidebar-customize"');
    expect(html).not.toContain('data-testid="sidebar-edit-bar"');
    expect(html).not.toContain('data-testid="sidebar-layout-undo"');
    expect(html).not.toContain('data-testid="block-needs-you"');
    expect(html).not.toMatch(SIDE_STRIPE);

    devModeState.enabled = true;
    const devHtml = renderSidebar(await seededClient());
    expect(devHtml).toContain('data-testid="uno2-workbench-section"');
    expect(devHtml).not.toMatch(SIDE_STRIPE);
  });

  it("shows Threads without Dev Mode when customized into the sidebar or after starting a Direct thread", async () => {
    // Customized sidebar (e.g. Pinned + Threads, version > 0) must honor the user's visible Threads block.
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        version: 12,
        sidebar: [
          { id: "places", type: "places", label: "Places" },
          { id: "bots", type: "bots", label: "Bots" },
          { id: "pinned", type: "pinned", label: "Pinned" },
          { id: "threads", type: "threads", label: "Threads" },
        ],
      },
    }));
    const customHtml = renderSidebar(await seededClient());
    expect(customHtml).toContain('data-testid="uno2-workbench-section"');

    // Fresh untouched default layout after starting a Direct thread must also keep Threads visible.
    resetWorkspaceUiStoreForTests();
    useWorkspaceUiStore.getState().ensureThreadsVisible();
    const afterDirectHtml = renderSidebar(await seededClient());
    expect(afterDirectHtml).toContain('data-testid="uno2-workbench-section"');
  });

  it("chats that bots lead: one folded line within reach, whatever the layout", async () => {
    const led = renderSidebar(await seededClient(), { ledChats: 6 });
    expect(led).toContain('data-testid="uno2-workbench-section"');
    expect(led).toContain(">Chats</span>");
    expect(led).not.toContain('data-testid="workbench-slot-stub"');
    expect(led).not.toMatch(/thread<|Threads</i);

    setWorkspaceState((state) => ({
      ui: { ...state.ui, version: 3, preset: "developer", ...workspacePresetTemplate("developer") },
    }));
    const slot = 'data-testid="workbench-slot-stub"';
    expect(renderSidebar(await seededClient())).toContain(slot);
    expect(renderSidebar(await seededClient(), { ledChats: 1 })).not.toContain(slot);
  });

  it("offers the open chats to the bots in one line, and only to somebody who has bots", async () => {
    const offer = 'data-testid="uno2-offer-pickup"';
    expect(renderSidebar(await seededClient())).not.toContain(offer);
    expect(renderSidebar(await seededClient(), { offer: OPEN })).toContain(offer);
    const nobody = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    nobody.setQueryData(uno2QueryKeys.bots, []);
    expect(renderSidebar(nobody, { offer: OPEN })).not.toContain(offer);
  });

  it("an account with no bots yet still sees its threads, open", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, []);
    const html = renderSidebar(queryClient);
    expect(html).toContain('data-testid="uno2-workbench-section"');
    expect(html).toContain('data-testid="workbench-slot-stub"');
  });

  it("folded Threads say how many drafts wait inside, and nothing when open or empty", async () => {
    devModeState.enabled = true;
    const initial = useComposerDraftStore.getInitialState();
    const before = initial.draftsByThreadKey;
    const files = useChatBoxFiles.getInitialState() as {
      gone: Record<string, ReadonlyArray<string>>;
    };
    const count = (html: string) => html.match(/uno2-threads-drafts">([^<]*)</)?.[1] ?? null;
    const leave = (...chats: string[]) => {
      const { setPrompt } = useComposerDraftStore.getState();
      for (const threadId of chats) {
        setPrompt({ environmentId: "env", threadId } as never, `words for ${threadId}`);
      }
      // The static render reads the first state of the store.
      initial.draftsByThreadKey = useComposerDraftStore.getState().draftsByThreadKey;
    };
    try {
      expect(count(renderSidebar(await seededClient()))).toBeNull();
      leave("one");
      expect(count(renderSidebar(await seededClient()))).toBe("1 draft");
      leave("two");
      expect(count(renderSidebar(await seededClient()))).toBe("2 drafts");
      // Only a file, which has to be attached again after a reload.
      files.gone = { "env:three": ["passport.pdf"] };
      expect(count(renderSidebar(await seededClient()))).toBe("3 drafts");

      // With no bots the section is open: the drafts are in sight, no number.
      const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      queryClient.setQueryData(uno2QueryKeys.bots, []);
      expect(count(renderSidebar(queryClient))).toBeNull();
    } finally {
      initial.draftsByThreadKey = before;
      files.gone = {};
      useComposerDraftStore.setState({ draftsByThreadKey: before });
    }
  });

  it("an account with no bots has a way back to the setup it put off", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(uno2QueryKeys.bots, []);
    expect(renderSidebar(queryClient)).toContain("Set up your bots");
    expect(renderSidebar(await seededClient())).not.toContain("Set up your bots");
  });

  it("renders Needs you on top where the person put it, Threads hidden", async () => {
    const founder = workspacePresetTemplate("founder");
    // Not there by default any more (Misha 14.12): the person added it on top.
    const sidebar = [
      { id: "needs-you", type: "needs-you" as const, label: "Needs you" },
      ...founder.sidebar,
    ];
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        sidebar,
        // Home without its own Needs you: the sidebar's is the only one.
        home: founder.home.filter((block) => block.type !== "needs-you"),
      },
    }));
    const html = renderSidebar(await seededClient());
    const needsIdx = html.indexOf('data-testid="block-needs-you"');
    const botsIdx = html.indexOf('data-testid="uno2-nav-bots"');
    expect(needsIdx).toBeGreaterThan(-1);
    expect(botsIdx).toBeGreaterThan(needsIdx);
    // Scout's waiting rollout question shows right inside the sidebar's Needs you block.
    expect(html).toContain('data-testid="sidebar-needs-you-bot-task_scout_preorders"');
    expect(html).not.toContain('data-testid="uno2-workbench-section"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("lists in Needs you what waits only in the Inbox", async () => {
    const founder = workspacePresetTemplate("founder");
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        sidebar: [{ id: "needs-you", type: "needs-you" as const, label: "Needs you" }, ...founder.sidebar],
        home: founder.home.filter((block) => block.type !== "needs-you"),
      },
    }));
    const client = await seededClient();
    expect(renderSidebar(client)).not.toContain("sidebar-needs-you-inbox-");
    inboxState.waiting = [
      {
        environmentId: "env",
        id: "inb_1",
        kind: "agent.approval",
        title: "Create a new Uno computer “stand”",
        body: "Over your plan limit",
        open: { kind: "thread", threadId: "t1" },
      },
    ];
    try {
      const html = renderSidebar(client);
      expect(html).toContain('data-testid="sidebar-needs-you-inbox-inb_1"');
      expect(html).toContain("Create a new Uno computer");
    } finally {
      inboxState.waiting = [];
    }
  });

  it("on Home, leaves Needs you to Home's own block: one copy on the page", async () => {
    const founder = workspacePresetTemplate("founder");
    const needsYou = { type: "needs-you" as const, label: "Needs you" };
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        sidebar: [{ id: "needs-you", ...needsYou }, ...founder.sidebar],
        home: [{ id: "home-needs-you", ...needsYou }, ...founder.home],
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).not.toContain('data-testid="block-needs-you"');
    expect(html).toContain('data-testid="uno2-nav-bots"');
  });

  it("shows Home, Apps and Files as one row of icons, sort and filter only with Threads open", async () => {
    const html = renderSidebar(await seededClient());
    const row = html.slice(html.indexOf('data-testid="uno2-places"'));
    for (const id of ["home", "apps", "files"]) {
      expect(row).toContain(`data-testid="uno2-nav-${id}"`);
    }
    expect(html).not.toContain('data-testid="threads-controls-marker"');
  });

  it("shows the instant 'Updated by Scout · Undo' banner when a bot changed the workspace", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        can_undo: true,
        changed_by: {
          kind: "bot",
          label: "Scout",
          summary: "Applied founder preset",
          at: "2026-12-13T18:00:00Z",
        },
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="sidebar-layout-undo"');
    expect(html).toContain("Updated by Scout");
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
            bot_id: "scout",
            doc_id: "doc_status_widget",
            label: "Opening Checklist.html",
            size: "m",
          },
          {
            id: "doc:doc_launch_plan",
            type: "bot-doc",
            bot_id: "scout",
            doc_id: "doc_launch_plan",
            label: "Launch Plan.md",
            size: "m",
          },
        ],
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="block-bot-doc-doc_status_widget"');
    expect(html).toContain("Opening Checklist.html");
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
            bot_id: "scout",
            doc_id: "doc_status_widget",
            label: "Opening Checklist.html",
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
    expect(html).toContain("ask any bot to restyle");
    expect(html).toContain('data-testid="block-frame-places"');
    expect(html).toContain("always on");
    expect(html).toContain('data-testid="block-size-doc:doc_status_widget-s"');
    expect(html).toContain('data-testid="block-size-doc:doc_status_widget-m"');
    expect(html).toContain('data-testid="block-size-doc:doc_status_widget-l"');
    expect(html).toContain('data-testid="block-toggle-hidden-threads"');
    expect(html).toContain('data-testid="block-remove-doc:doc_status_widget"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("hides Pinned while empty, outside edit mode", async () => {
    const html = renderSidebar(await seededClient());
    expect(html).not.toContain('data-testid="block-pinned"');
    expect(html).not.toContain('data-testid="pinned-quick-add"');
  });

  it("renders mixed pins as calm rows with monochrome kind icons and unpin controls", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        sidebar: [
          { id: "places", type: "places", label: "Places" },
          { id: "pinned", type: "pinned", label: "Pinned" },
          { id: "bots", type: "bots", label: "Bots" },
        ],
        pinned_items: [
          { id: "f1", kind: "file", label: "notes.md", path: "/srv/notes.md", created_at: "x" },
          { id: "d1", kind: "folder", label: "app", path: "~/projects/app", created_at: "x" },
          { id: "s1", kind: "site", label: "uno.place", url: "https://uno.place", created_at: "x" },
          {
            id: "b1",
            kind: "doc",
            label: "Launch Plan.md",
            bot_id: "scout",
            doc_id: "doc_launch_plan",
            created_at: "x",
          },
          { id: "a1", kind: "app", label: "Notes", app_id: "notes", created_at: "x" },
        ],
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="block-pinned"');
    expect(html).toContain('data-testid="pinned-quick-add"');
    for (const id of ["f1", "d1", "s1", "b1", "a1"]) {
      expect(html).toContain(`data-testid="pinned-row-${id}"`);
    }
    for (const kind of ["file", "folder", "site", "doc", "app"]) {
      expect(html).toContain(`data-pin-kind="${kind}"`);
    }
    for (const label of ["notes.md", "app", "uno.place", "Launch Plan.md", "Notes"]) {
      expect(html).toContain(`aria-label="Unpin ${label}"`);
    }
    expect(html).toContain('aria-label="Open uno.place in a new tab"');
    expect(html).not.toContain('aria-label="Open notes.md in a new tab"');
    expect(html).not.toContain('data-testid="pinned-sortable-list"');
    // Pinned sits right under Places, above Bots.
    const placesIdx = html.indexOf('data-testid="uno2-nav-files"');
    const pinnedIdx = html.indexOf('data-testid="block-pinned"');
    expect(pinnedIdx).toBeGreaterThan(placesIdx);
    expect(html.indexOf('data-testid="uno2-nav-bots"')).toBeGreaterThan(pinnedIdx);
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("shows the empty hint and + in edit mode, and drag handles once there are pins", async () => {
    setWorkspaceState((state) => ({
      editingSidebar: true,
      ui: {
        ...state.ui,
        sidebar: [
          { id: "places", type: "places", label: "Places" },
          { id: "pinned", type: "pinned", label: "Pinned" },
        ],
      },
    }));
    let html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="pinned-empty-hint"');
    expect(html).toContain('data-testid="pinned-quick-add"');
    expect(html).not.toContain('data-testid="pinned-sortable-list"');

    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        pinned_items: [
          { id: "s1", kind: "site", label: "uno.place", url: "https://uno.place", created_at: "x" },
          { id: "f1", kind: "file", label: "notes.md", path: "/srv/notes.md", created_at: "x" },
        ],
      },
    }));
    html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="pinned-sortable-list"');
    expect(html).toContain('aria-label="Move uno.place"');
    expect(html).toContain('aria-label="Unpin notes.md"');
    expect(html).not.toContain('data-testid="pinned-empty-hint"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("renders the quick-pin popover body: quick pick of bot docs, and the link-or-path form", async () => {
    const queryClient = await seededClient();
    const bots = queryClient.getQueryData<readonly { id: string }[]>(uno2QueryKeys.bots) ?? [];
    const demo = createDemoFluidBotsStore();
    queryClient.setQueryData(
      [...uno2QueryKeys.allBotDocs, bots.map((bot) => bot.id).join(",")],
      await Promise.all(bots.map(async (bot) => ({ bot, docs: await demo.listDocs(bot.id) }))),
    );
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        pinned_items: [
          {
            id: "b1",
            kind: "doc",
            label: "Launch Plan.md",
            bot_id: "scout",
            doc_id: "doc_launch_plan",
            created_at: "x",
          },
        ],
      },
    }));
    const render = (tab: "pick" | "link") =>
      renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <QuickPinPanel initialTab={tab} />
        </QueryClientProvider>,
      );
    const pick = render("pick");
    expect(pick).toContain('data-testid="quick-pin-panel"');
    expect(pick).not.toContain('data-testid="quick-pin-tab-link"');
    expect(pick).toContain('data-testid="quick-pin-row-doc:scout:doc_launch_plan"');
    expect(pick).toContain('aria-pressed="true"');
    expect(pick).toContain('aria-label="Pinned"');
    expect(pick).not.toContain('data-testid="quick-pin-empty"');
    expect(pick).not.toMatch(SIDE_STRIPE);
  });
});

describe("pinInput (quick pin: link or path)", () => {
  it("guesses the kind from what was typed", () => {
    expect(detectPinKind("https://uno.place")).toBe("site");
    expect(detectPinKind("uno.place/docs")).toBe("site");
    expect(detectPinKind("~/projects/app")).toBe("folder");
    expect(detectPinKind("/srv/app/")).toBe("folder");
    expect(detectPinKind("/srv/app/README.md")).toBe("file");
    expect(detectPinKind("~/.config")).toBe("folder");
    expect(detectPinKind("hello there")).toBeNull();
    expect(detectPinKind("  ")).toBeNull();
  });

  it("builds a safe pin, or says why it can't", () => {
    expect(pinFromInput("uno.place", "auto")).toEqual({
      ok: true,
      kind: "site",
      op: { kind: "site", url: "https://uno.place" },
    });
    expect(pinFromInput("~/projects/app", "auto", " App ")).toMatchObject({
      ok: true,
      op: { kind: "folder", path: "~/projects/app", label: "App" },
    });
    expect(pinFromInput("~/notes", "file")).toMatchObject({ ok: true, kind: "file" });
    expect(pinFromInput("", "auto")).toEqual({ ok: false, error: null });
    expect(pinFromInput("javascript:alert(1)", "site").ok).toBe(false);
    expect(pinFromInput("~/x", "site").ok).toBe(false);
    expect(pinFromInput("file:///etc", "folder").ok).toBe(false);
    expect(pinFromInput("/" + "a".repeat(600), "auto").ok).toBe(false);
    expect(pinInputDefaultLabel("https://uno.place/changelog", "auto")).toBe("uno.place/changelog");
    expect(pinInputDefaultLabel("~/projects/app/", "auto")).toBe("app");
  });
});

describe("the sidebar's apps", () => {
  const item = (id: string, app: Record<string, unknown>) =>
    ({
      blockId: id,
      environmentId: "env-a",
      computer: "Office",
      cloud: true,
      app: { id, name: id, status: "running", url: null, canStart: false, canStop: true, ...app },
    }) as never;

  it("lists running apps with an address and stopped ones that can start again", () => {
    const shown = sidebarAppItems([
      item("notes", { url: "https://notes.example" }),
      item("hidden", { url: "https://h.example", hidden: true }),
      item("no-address", {}),
      item("paused", { status: "stopped", canStart: true }),
      item("port", { status: "stopped", canStart: false }),
    ]);
    expect(shown.map((entry) => [(entry.item as { blockId: string }).blockId, entry.url])).toEqual([
      ["notes", "https://notes.example"],
      ["paused", null],
    ]);
  });

  it("partitions cloud apps first, keeps only local manifest apps, and drops Mac port junk", () => {
    const localItem = (id: string, app: Record<string, unknown>) =>
      ({
        blockId: id,
        environmentId: "env-mac",
        computer: "MacBook Air",
        cloud: false,
        app: {
          id,
          name: id,
          status: "running",
          url: `http://127.0.0.1:4000/${id}`,
          canStart: false,
          canStop: true,
          ...app,
        },
      }) as never;

    const partitioned = partitionSidebarApps([
      localItem("bb-port", { name: "bb", source: "port" }),
      localItem("python-port", { name: "Python", source: "port" }),
      localItem("cdp-junk", { name: "Content shell remote debugging", source: "port" }),
      localItem("docker-bg", { name: "redis", source: "docker" }),
      localItem("my-mac-app", { name: "My Tracker", source: "manifest" }),
      item("cloud-notes", { name: "Notetaker", source: "manifest", url: "https://notes.example" }),
      item("cloud-daemon", { name: "csdk-probe-daily", source: "systemd", url: "https://d.example" }),
      item("cloud-port", { name: "Port 35595", source: "port", url: "https://p.example" }),
      item("cloud-junk", {
        name: "Directory listing for /",
        source: "port",
        url: "https://junk.example",
      }),
    ]);

    expect(partitioned.cloudApps.map((entry) => entry.item.app.id)).toEqual(["cloud-notes"]);
    expect(partitioned.localApps.map((entry) => entry.item.app.id)).toEqual(["my-mac-app"]);
  });

  it("names the folded group after the computer, never this one", () => {
    const entry = (computer: string) =>
      ({ item: { computer, cloud: false, app: { id: computer } }, url: null }) as never;
    expect(localAppsGroupLabel([entry("MacBook Air"), entry("MacBook Air")], false)).toBe(
      "MacBook Air",
    );
    expect(localAppsGroupLabel([entry("MacBook Air"), entry("Studio PC")], false)).toBe(
      "On your computers",
    );
    expect(localAppsGroupLabel([entry("MacBook Air")], true)).toBe("Mac apps");
  });
  it("pins app icons into the top Home / Apps / Files row with overflow when many", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        pinned_items: [
          { id: "a1", kind: "app", label: "Notetaker", app_id: "notes", created_at: "x" },
          { id: "a2", kind: "app", label: "Taskboard", app_id: "tasks", created_at: "x" },
          { id: "a3", kind: "app", label: "Benchmarks", app_id: "bench", created_at: "x" },
          { id: "a4", kind: "app", label: "Hub", app_id: "hub", created_at: "x" },
          { id: "a5", kind: "app", label: "Extra", app_id: "extra", created_at: "x" },
        ],
      },
    }));
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="uno2-top-app-a1"');
    expect(html).toContain('data-testid="uno2-top-app-a2"');
    expect(html).toContain('data-testid="uno2-top-apps-more"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("orders bots by ui.bot_order and renders keyboard reorder menus for sections and bots", async () => {
    devModeState.enabled = true;
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        bot_order: ["juniper", "uno", "scout"],
      },
    }));
    const html = renderSidebar(await seededClient());
    const juniperIdx = html.indexOf('data-testid="uno2-bot-row-juniper"');
    const unoIdx = html.indexOf('data-testid="uno2-bot-row-uno"');
    const scoutIdx = html.indexOf('data-testid="uno2-bot-row-scout"');
    expect(juniperIdx).toBeGreaterThan(-1);
    expect(unoIdx).toBeGreaterThan(juniperIdx);
    expect(scoutIdx).toBeGreaterThan(unoIdx);
    expect(html).toContain('data-testid="uno2-bot-menu-scout"');
    expect(html).toContain('data-testid="uno2-section-menu-bots"');
    expect(html).toContain('data-testid="uno2-section-menu-threads"');
    expect(html).not.toMatch(SIDE_STRIPE);
  });

  it("collapsed rail shows Home, Search, Files, each bot avatar, pins, no terminal icon, and Electron-only top inset", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        bot_order: ["juniper", "scout", "uno"],
        pinned_items: [
          { id: "f1", kind: "file", label: "REPORT.md", path: "/srv/REPORT.md", created_at: "x" },
        ],
      },
    }));
    const queryClient = await seededClient();
    const renderRail = (isElectron: boolean) =>
      renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <Uno2SidebarRail isElectron={isElectron} width="56px" />
        </QueryClientProvider>,
      );

    const webHtml = renderRail(false);
    expect(webHtml).toContain('data-testid="uno2-rail-home"');
    expect(webHtml).toContain('data-testid="uno2-rail-search"');
    expect(webHtml).toContain('data-testid="uno2-rail-files"');
    expect(webHtml).toContain('data-testid="inbox-bell"');
    expect(webHtml).not.toContain('data-testid="deploy-freeze-rail-trigger"');
    expect(webHtml).not.toContain('data-testid="deploy-freeze-rail-status"');
    expect(webHtml).toContain('data-testid="uno2-rail-bot-juniper"');
    expect(webHtml).toContain('data-testid="uno2-rail-bot-scout"');
    expect(webHtml).toContain('data-testid="uno2-rail-pin-f1"');
    expect(webHtml).not.toContain('data-testid="uno2-rail-workbench"');
    expect(webHtml).not.toContain("pt-[60px]");
    expect(webHtml.indexOf('data-testid="uno2-rail-bot-juniper"')).toBeLessThan(
      webHtml.indexOf('data-testid="uno2-rail-bot-scout"'),
    );
    expect(webHtml).not.toMatch(SIDE_STRIPE);

    const elecHtml = renderRail(true);
    expect(elecHtml).toContain("pt-[60px]");

    deployApprovalsState.gate = { approver: true, frozen: false };
    const approverHtml = renderRail(false);
    expect(approverHtml).toContain('data-testid="deploy-freeze-rail-trigger"');
    expect(approverHtml).not.toMatch(SIDE_STRIPE);

    deployApprovalsState.gate = { approver: true, frozen: true };
    const frozenHtml = renderRail(false);
    expect(frozenHtml).toContain('data-testid="deploy-freeze-rail-status"');
    expect(frozenHtml).not.toMatch(SIDE_STRIPE);
  });

  it("has no counter among the places: they are dragged, and it slid from under the pointer", async () => {
    // The bell is in the header beside Search (22.12, `InboxBell.browser.tsx`).
    const html = renderSidebar(await seededClient());
    expect(html).toContain('data-testid="uno2-places"');
    expect(html).not.toContain('data-testid="inbox-bell"');
    expect(html).not.toContain("uno2-home-needs-you-count");
  });

  it("wraps pinned built-in widgets in top bar and collapsed rail as popover triggers instead of plain open buttons", async () => {
    setWorkspaceState((state) => ({
      ui: {
        ...state.ui,
        pinned_items: [
          {
            id: "w-limits",
            kind: "app",
            app_id: "uno-widget:plan-limits",
            label: "AI plan limits",
            created_at: "x",
          },
          {
            id: "w-spend",
            kind: "app",
            app_id: "uno-widget:ai-spend",
            label: "Uno AI",
            created_at: "x",
          },
          {
            id: "a-board",
            kind: "app",
            app_id: "board",
            url: "https://board.app.uno4.dev/",
            label: "Board",
            created_at: "x",
          },
        ],
      },
    }));
    const queryClient = await seededClient();
    const sidebarHtml = renderSidebar(queryClient);
    const railHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <Uno2SidebarRail isElectron={false} width="56px" />
      </QueryClientProvider>,
    );

    // Top bar: built-in widgets render as popover triggers with monochrome PinnedItemIcon.
    expect(sidebarHtml).toMatch(/data-testid="uno2-top-app-w-limits"[^>]*data-slot="popover-trigger"/);
    expect(sidebarHtml).toMatch(/data-testid="uno2-top-app-w-spend"[^>]*data-slot="popover-trigger"/);
    // Regular apps in top bar stay tooltip buttons (not widget popovers).
    expect(sidebarHtml).toMatch(/data-testid="uno2-top-app-a-board"[^>]*data-slot="tooltip-trigger"/);

    // Collapsed rail: built-in widgets render as popover triggers too.
    expect(railHtml).toMatch(/data-testid="uno2-rail-pin-w-limits"[^>]*data-slot="popover-trigger"/);
    expect(railHtml).toMatch(/data-testid="uno2-rail-pin-w-spend"[^>]*data-slot="popover-trigger"/);
    expect(railHtml).toMatch(/data-testid="uno2-rail-pin-a-board"[^>]*data-slot="tooltip-trigger"/);

    expect(sidebarHtml).not.toMatch(SIDE_STRIPE);
    expect(railHtml).not.toMatch(SIDE_STRIPE);
  });
});
