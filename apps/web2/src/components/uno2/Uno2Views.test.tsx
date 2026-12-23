import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoAISourcesStore } from "../../uno2/aiSourcesClient";
import {
  partitionAccountComputers,
  shouldShowSampleComputers,
  uno2QueryKeys,
} from "../../uno2/useUno2Data";

const routeSearch = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

// Settings → AI reads plan limits from every computer (Home's "AI plan limits").
vi.mock("../../planRoom/usePlanComputers", () => ({
  usePlanComputers: () => ({ computers: [], pending: false }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => routeSearch.value,
  useRouter: () => ({ routesByPath: { "/drive": {} } }),
}));

vi.mock("../sidebar/SidebarShowButton", () => ({
  SidebarShowButton: () => null,
}));

vi.mock("../ui/sidebar", () => ({
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

// Apps (`/apps`): the real Launchpad grid and sites list, with the App Store
// and an app's settings mounted in place — each stubbed to a marker here.
vi.mock("../sites/AppsGrid", () => ({
  AppsGrid: (props: {
    onOpenStore?: () => void;
    onOpenDetails?: () => void;
    tileMenu?: unknown;
  }) => (
    <div
      data-testid="apps-grid-stub"
      data-inline-store={String(typeof props.onOpenStore === "function")}
      data-inline-details={String(typeof props.onOpenDetails === "function")}
      data-tile-menu={String(typeof props.tileMenu === "function")}
    />
  ),
}));

vi.mock("../sites/SitesListView", () => ({
  SitesList: () => <div data-testid="sites-list-stub" />,
}));

vi.mock("../sites/useWorkSites", () => ({
  useWorkSites: () => ({
    data: { availability: "ok", sites: [{ slug: "a" }, { slug: "b" }] },
    isLoading: false,
    isError: false,
  }),
}));

vi.mock("../computer/useComputerProgramsDialogs", () => ({
  useComputerProgramsDialogs: () => ({
    tiles: [],
    openDetails: vi.fn(),
    openTile: vi.fn(),
    detailsKey: null,
    setStoreOpen: vi.fn(),
    storeAvailable: true,
    appsQuery: { isFetched: true },
    machineAppsQuery: { isFetched: true, data: { apps: [] } },
    appAction: { mutate: vi.fn(), isPending: false },
    primary: { run: vi.fn() },
    remove: { pending: false, error: null, onReset: vi.fn(), onRemove: vi.fn() },
    dialogs: <div data-testid="program-dialogs-stub" />,
  }),
}));

vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => null }));

vi.mock("../../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: null }),
}));

const machineRows = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => machineRows.rows,
  useMachineLabels: () => new Map(),
}));

vi.mock("../../environments/primary", () => ({
  usePrimaryEnvironmentDescriptor: () => null,
  usePrimaryEnvironmentId: () => null,
}));

vi.mock("../../environments/runtime", () => ({
  useSavedEnvironmentRuntimeStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
  useSavedEnvironmentRegistryStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
}));

vi.mock("../../computersLifecycle/useComputers", () => ({
  useMyComputersHostId: () => null,
}));

vi.mock("../../localComputer/useMyComputers", () => ({
  useMyComputers: () => ({ enabled: false, computers: [], updatedAt: 0, settled: true }),
  usePairStatus: () => ({ data: undefined }),
  useRefreshMyComputers: () => () => {},
}));

const { AISourcesView } = await import("./AISourcesView");
const { ComputersView, describeBackgroundBoxes } = await import("./ComputersView");
const { FluidAppsView, otherAppComputers } = await import("./FluidAppsView");

describe("Uno Work 2.0 screens", () => {
  it("renders AISourcesView as one Your AI list: Uno AI, plans by account, keys — no routing", async () => {
    const demo = createDemoAISourcesStore();
    const snapshot = await demo.getSnapshot();
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(uno2QueryKeys.aiSources, snapshot);

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AISourcesView />
      </QueryClientProvider>,
    );

    expect(html).toContain("Your AI plans and how Uno uses them.");
    expect(html).toContain('data-testid="your-ai-section"');
    expect(html).toContain('data-testid="your-ai-uno"');
    expect(html).toContain("Claude Max");
    expect(html).toContain("Resting");
    // Routing is "How Uno uses them" on Settings → AI only.
    expect(html).not.toMatch(/Use first|Use later|Default routing|Think/);
    expect(html).not.toMatch(/Token VM|Sterile|sandbox|0 VMs|Personal subscription/);
    expect(html).not.toMatch(/remote_cow|harness_host|oauth_gateway|token_vm/);
    expect(html).not.toMatch(/this (machine|computer|mac|device)/i);
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("renders ComputersView as one list without protocol jargon", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <ComputersView />
      </QueryClientProvider>,
    );

    expect(html).toContain("Computers");
    expect(html).toContain("Connect computer");
    expect(html).not.toContain("hand_protocol_v1");
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
    expect(html).toContain("No computers yet");
    expect(html).not.toContain("MacBook Pro");
    expect(html).not.toContain("contabo-eu");
    expect(html).not.toMatch(
      /this (machine|computer|mac|device)('s)?|selected (computer|machine)/i,
    );
  });

  it("renders Apps as the real Launchpad grid with the store and settings in place", () => {
    routeSearch.value = {};
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidAppsView />
      </QueryClientProvider>,
    );

    expect(html).toContain('data-testid="apps-grid-stub"');
    expect(html).toContain('data-inline-store="true"');
    expect(html).toContain('data-inline-details="true"');
    // Every tile has the same ⋯ as the sidebar's apps.
    expect(html).toContain('data-tile-menu="true"');
    expect(html).toContain('data-testid="program-dialogs-stub"');
    // A clean header: the computer lives in Settings, Terminal in ⌘K.
    expect(html).not.toContain("workspace-computer-controls");
    expect(html).not.toContain('data-testid="home-terminal"');
    expect(html).not.toContain('data-testid="computer-connection-chip"');
    // Calm segmented tabs, Sites with its live count; Apps is the one open.
    expect(html).toMatch(
      /data-testid="apps-sites-tab-apps"[^>]*aria-selected="true"|aria-selected="true"[^>]*data-testid="apps-sites-tab-apps"/,
    );
    expect(html).toMatch(/Sites<span[^>]*>2<\/span>/);
    expect(html).not.toContain('data-testid="sites-list-stub"');
    // No showcase apps, no loud gradient box in the header.
    expect(html).not.toMatch(/Uno Cut|Uno Docs|Device Deck/);
    expect(html).not.toContain("bg-gradient-to-br");
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("lists the apps of every other connected computer, not the base machines", () => {
    const base = {
      kind: "cloud_vm",
      status: "online",
      protocol: null,
      serverVersion: null,
      detail: "",
      capabilities: [],
      boxId: null,
      source: "daemon",
    } as const;
    const others = otherAppComputers(
      [
        { ...base, id: "a", name: "this", environmentId: "env-a" },
        { ...base, id: "b", name: "office", environmentId: "env-b" },
        { ...base, id: "c", name: "token-vm", environmentId: "env-c" },
        { ...base, id: "d", name: "asleep", environmentId: "env-d", status: "idle" },
        { ...base, id: "e", name: "thin", environmentId: null, source: "thin-connect" },
      ],
      "env-a",
    );
    expect(others.map((computer) => computer.name)).toEqual(["office"]);
  });

  it("shows the sites on ?tab=sites, inside Apps", () => {
    routeSearch.value = { tab: "sites" };
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidAppsView />
      </QueryClientProvider>,
    );
    routeSearch.value = {};
    expect(html).toContain('data-testid="sites-list-stub"');
    expect(html).not.toContain('data-testid="apps-grid-stub"');
    // The dialogs stay mounted on either tab.
    expect(html).toContain('data-testid="program-dialogs-stub"');
  });
});

describe("sample computers", () => {
  it("never show without ?demo=1 and never mix with real computers or a signed-in account", () => {
    expect(shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: false })).toBe(
      false,
    );
    expect(
      shouldShowSampleComputers({
        liveComputerCount: 0,
        accountConnected: false,
        samplesOnly: true,
      }),
    ).toBe(true);
    expect(
      shouldShowSampleComputers({
        liveComputerCount: 1,
        accountConnected: false,
        samplesOnly: true,
      }),
    ).toBe(false);
    expect(
      shouldShowSampleComputers({
        liveComputerCount: 0,
        accountConnected: true,
        samplesOnly: true,
      }),
    ).toBe(false);
  });
});

type TestBoxRow = {
  readonly key: string;
  readonly environmentId: string | null;
  readonly label: string;
  readonly detail: string;
  readonly kind: "uno_box" | "computer" | "server";
  readonly status: "online" | "offline" | "sleeping" | "unknown";
  readonly box: {
    readonly id: number;
    readonly status: string;
    readonly workMachine?: boolean;
  } | null;
  readonly isSavedConnection: boolean;
  readonly isPrimary: boolean;
};

function boxRow(
  id: number,
  box: { readonly status: string; readonly workMachine?: boolean },
  extra: Partial<TestBoxRow> = {},
): TestBoxRow {
  const lifecycle = box.status.toLowerCase();
  return {
    key: `box:${id}`,
    environmentId: null,
    label: `box-${id}`,
    detail: "",
    kind: "uno_box",
    status: lifecycle === "running" ? "online" : lifecycle === "stopped" ? "sleeping" : "offline",
    box: { id, ...box },
    isSavedConnection: false,
    isPrimary: false,
    ...extra,
  };
}

// Misha's account on 10.12: 33 boxes, most of them archived or sandboxes.
const ACCOUNT_ROWS: readonly TestBoxRow[] = [
  boxRow(1, { status: "running", workMachine: true }, { label: "uno-work" }),
  boxRow(2, { status: "stopped", workMachine: true }, { label: "office" }),
  boxRow(3, { status: "running" }, { label: "legacy-vps" }),
  // A non-Work box this UI is connected to is still a computer of the person.
  boxRow(4, { status: "running", workMachine: false }, { label: "kept", isSavedConnection: true }),
  ...Array.from({ length: 5 }, (_, index) =>
    boxRow(100 + index, { status: "running", workMachine: false }),
  ),
  ...Array.from({ length: 2 }, (_, index) =>
    boxRow(200 + index, { status: "stopped", workMachine: false }),
  ),
  ...Array.from({ length: 15 }, (_, index) =>
    boxRow(300 + index, { status: index % 2 === 0 ? "archived" : "ARCHIVED", workMachine: true }),
  ),
  ...Array.from({ length: 3 }, (_, index) => boxRow(400 + index, { status: "deleted" })),
  {
    key: "mac",
    environmentId: "env-mac",
    label: "MacBook",
    detail: "",
    kind: "computer",
    status: "online",
    box: null,
    isSavedConnection: true,
    isPrimary: true,
  },
];

describe("account computers", () => {
  it("keeps real computers and counts archived boxes and running sandboxes apart", () => {
    const partition = partitionAccountComputers(ACCOUNT_ROWS);
    expect(partition.computers.map((row) => row.label)).toEqual([
      "uno-work",
      "office",
      "legacy-vps",
      "kept",
      "MacBook",
    ]);
    expect(partition.ephemeralRunningCount).toBe(5);
    expect(partition.archivedCount).toBe(15);
  });

  it("keeps the primary box even when the console calls it a plain server", () => {
    const partition = partitionAccountComputers([
      boxRow(9, { status: "running", workMachine: false }, { isPrimary: true }),
    ]);
    expect(partition.computers).toHaveLength(1);
    expect(partition.ephemeralRunningCount).toBe(0);
  });

  it("says what is in the background in one quiet line, or nothing", () => {
    expect(describeBackgroundBoxes({ ephemeralRunningCount: 5, archivedCount: 15 })).toBe(
      "5 tasks running in Uno cloud · 15 archived",
    );
    expect(describeBackgroundBoxes({ ephemeralRunningCount: 1, archivedCount: 0 })).toBe(
      "1 task running in Uno cloud",
    );
    expect(describeBackgroundBoxes({ ephemeralRunningCount: 0, archivedCount: 0 })).toBeNull();
  });

  it("renders ComputersView with real computers only and one line about the rest", () => {
    machineRows.rows = [...ACCOUNT_ROWS];
    try {
      const html = renderToStaticMarkup(
        <QueryClientProvider client={new QueryClient()}>
          <ComputersView />
        </QueryClientProvider>,
      );
      expect(html).toContain("4 of 5 online");
      expect(html).toContain("uno-work");
      expect(html).not.toContain("box-100");
      expect(html).not.toContain("box-300");
      expect(html).toContain("5 tasks running in Uno cloud · 15 archived");
      expect(html).toContain("https://console.uno.place/");
      expect(html).not.toContain("MacBook Pro");
    } finally {
      machineRows.rows = [];
    }
  });
});
