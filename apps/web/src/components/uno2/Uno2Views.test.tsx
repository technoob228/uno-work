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
  AppsGrid: (props: { onOpenStore?: () => void; onOpenDetails?: () => void }) => (
    <div
      data-testid="apps-grid-stub"
      data-inline-store={String(typeof props.onOpenStore === "function")}
      data-inline-details={String(typeof props.onOpenDetails === "function")}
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
    openDetails: vi.fn(),
    setStoreOpen: vi.fn(),
    storeAvailable: true,
    appsQuery: { isFetched: true },
    dialogs: <div data-testid="program-dialogs-stub" />,
  }),
}));

vi.mock("./WorkspaceComputerControls", () => ({
  WorkspaceComputerControls: (props: { terminal?: boolean }) => (
    <div data-testid="workspace-computer-controls" data-terminal={String(props.terminal)} />
  ),
}));

vi.mock("../../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: null }),
}));

const machineRows = vi.hoisted(() => ({ rows: [] as unknown[] }));

vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => machineRows.rows,
}));

vi.mock("../../environments/primary", () => ({
  usePrimaryEnvironmentDescriptor: () => null,
}));

vi.mock("../../environments/runtime", () => ({
  useSavedEnvironmentRuntimeStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
}));

vi.mock("../../computersLifecycle/useComputers", () => ({
  useMyComputersHostId: () => null,
}));

vi.mock("../../localComputer/useMyComputers", () => ({
  useMyComputers: () => ({ enabled: false, computers: [], updatedAt: 0, settled: true }),
}));

const { AISourcesView } = await import("./AISourcesView");
const { ComputersView, describeBackgroundBoxes } = await import("./ComputersView");
const { FluidAppsView } = await import("./FluidAppsView");

describe("Uno Work 2.0 screens", () => {
  it("renders AISourcesView with accounts and four routing rows", async () => {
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

    expect(html).toContain(
      "Connect your accounts once and use them across every bot and computer.",
    );
    expect(html).toContain("Add source");
    expect(html).toContain("Work Max");
    expect(html).toContain("Cooling down");
    expect(html).toContain("Quick replies");
    expect(html).toContain("Coding");
    expect(html).toContain("Deep thinking");
    expect(html).toContain("Memory");
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("splits AISourcesView into the API rail and the subscription rail", async () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(
      uno2QueryKeys.aiSources,
      await createDemoAISourcesStore().getSnapshot(),
    );

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AISourcesView />
      </QueryClientProvider>,
    );

    const api = html.indexOf('data-testid="ai-rail-api"');
    const subscription = html.indexOf('data-testid="ai-rail-subscription"');
    const routing = html.indexOf('data-testid="ai-sources-policy-section"');
    expect(html.indexOf('data-testid="ai-sources-list-section"')).toBeGreaterThan(-1);
    expect(api).toBeGreaterThan(-1);
    expect(subscription).toBeGreaterThan(api);
    expect(routing).toBeGreaterThan(subscription);
    expect(html.slice(api, subscription)).toContain("OpenAI");
    expect(html.slice(subscription, routing)).toContain(
      "Work Max · harness-box · Dedicated IP · Sterile · Remote sandbox",
    );
    expect(html.slice(subscription, routing)).toContain(
      "Personal Pro · MacBook Pro · Cooling down",
    );
    expect(html).toContain("Add API key");
    expect(html).toContain("Connect subscription");
    expect(html).not.toMatch(/remote_cow|harness_host|oauth_gateway|token_vm/);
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
    expect(html).toContain("MacBook Pro");
    expect(html).toContain("contabo-eu");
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
    expect(html).toContain('data-testid="program-dialogs-stub"');
    // The computer and its Terminal, one click away in the top bar.
    expect(html).toContain('data-testid="workspace-computer-controls" data-terminal="true"');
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
  it("never mix with real computers or a signed-in account", () => {
    expect(shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: false })).toBe(true);
    expect(shouldShowSampleComputers({ liveComputerCount: 1, accountConnected: false })).toBe(
      false,
    );
    expect(shouldShowSampleComputers({ liveComputerCount: 0, accountConnected: true })).toBe(false);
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
      "5 temporary sandboxes running · 15 archived",
    );
    expect(describeBackgroundBoxes({ ephemeralRunningCount: 1, archivedCount: 0 })).toBe(
      "1 temporary sandbox running",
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
      expect(html).toContain("5 temporary sandboxes running · 15 archived");
      expect(html).toContain("https://console.uno.place/");
      expect(html).not.toContain("MacBook Pro");
    } finally {
      machineRows.rows = [];
    }
  });
});
