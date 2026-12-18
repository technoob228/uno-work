/**
 * Work 2.0 Home's Resources (Misha 14.12): a row per computer with CPU ·
 * Memory · Disk micro bars, a Plan row, the base machines hidden — and the
 * apps' ⋯ (sidebar and Launchpad) that make an app something you can act on.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import type { ConnectedComputer } from "../../uno2/types";

const summary = vi.hoisted(() => ({ computers: [] as unknown[], ephemeralRunningCount: 0 }));

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => vi.fn() }));

vi.mock("../../uno2/useUno2Computers", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../uno2/useUno2Computers")>()),
  useConnectedComputersSummary: () => ({
    computers: summary.computers,
    ephemeralRunningCount: summary.ephemeralRunningCount,
    archivedCount: 0,
  }),
}));

vi.mock("../../uno2/useUno2Data", () => ({
  useFluidBots: () => ({ bots: [] }),
  useAllBotTasksMap: () => ({ data: undefined }),
}));

vi.mock("../computer/home/ComputersOverview", () => ({
  useLive: () => ({
    connection: { status: { kind: "connected", line: "", chip: null } },
    up: true,
    cpu: 12,
    mem: 40,
    disk: 93,
    memLine: null,
    diskLine: null,
    strained: "disk",
    running: [],
  }),
  dotClass: (_live: unknown, asleep: boolean) => (asleep ? "bg-info" : "bg-warning"),
  statusWords: () => "Disk almost full",
}));

vi.mock("../myuno/myUnoQueries", () => ({
  accountReachable: () => true,
  subscriptionQuery: () => ({
    queryKey: ["subscription"],
    queryFn: async () => SUBSCRIPTION,
  }),
}));

const SUBSCRIPTION = {
  plan: "plus",
  usage: { runningRamMb: 2048, runningVcpu: 1, diskGbUsed: 30 },
  limits: { peakRamMb: 8192, peakVcpu: 4, diskGb: 60, cloudGb: 0 },
  diskGbOverride: null,
};

const {
  AccountResourcesWidget,
  knownBars,
  planResourceBars,
  resourceComputers,
  RESOURCES_MAX_ROWS,
  summarizeTemporaryComputeToday,
} = await import("./AccountResourcesWidget");
const { appMenuItems, findAppTile, programTileActions } = await import("./AppActions");

function computer(id: string, extra: Partial<ConnectedComputer> = {}): ConnectedComputer {
  return {
    id,
    name: id,
    kind: "cloud_vm",
    status: "online",
    protocol: null,
    serverVersion: null,
    detail: "",
    capabilities: [],
    environmentId: `env-${id}`,
    boxId: null,
    source: "daemon",
    ...extra,
  } as ConnectedComputer;
}

const render = (node: ReactNode, client: QueryClient) =>
  renderToStaticMarkup(<QueryClientProvider client={client}>{node}</QueryClientProvider>);

describe("Resources on Home", () => {
  it("hides the machines that keep AI sign-ins and puts working computers first", () => {
    const list = resourceComputers([
      computer("asleep", { status: "idle" }),
      computer("token-vm"),
      computer("ai-host", { isHarnessHost: true }),
      computer("mac", { kind: "mac" }),
    ]);
    expect(list.map((entry) => entry.id)).toEqual(["mac", "asleep"]);
  });

  it("reads the plan's memory and disk bars from Plan & billing's lines", () => {
    expect(
      planResourceBars([
        { key: "compute", label: "", value: "", pct: 25 },
        { key: "disk", label: "", value: "", pct: 50 },
        { key: "cloud", label: "", value: "", pct: 90 },
      ]),
    ).toEqual({ memory: 25, disk: 50 });
    expect(planResourceBars([{ key: "cloud", label: "", value: "", pct: 1 }])).toBeNull();
  });

  it("draws only the readings there are, never an empty bar", () => {
    expect(
      knownBars([
        { label: "CPU", pct: null },
        { label: "Memory", pct: 0 },
        { label: "Disk", pct: undefined },
      ]),
    ).toEqual([{ label: "Memory", pct: 0 }]);
  });

  it("shows each computer by name with its state, CPU and memory bars, Asleep without bars, and the Plan", () => {
    summary.computers = [
      computer("office"),
      computer("laptop", { status: "idle", kind: "mac" }),
      computer("token-vm"),
    ];
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(["subscription"], SUBSCRIPTION);
    const html = render(<AccountResourcesWidget />, client);

    expect(html).toContain(">Resources<");
    const office = html.slice(html.indexOf('data-testid="resources-computer-office"'));
    expect(office).toContain('data-testid="load-reading-CPU"');
    expect(office).toContain('data-testid="load-reading-Memory"');
    expect(office.slice(0, office.indexOf("resources-computer-laptop"))).not.toContain(
      "load-reading-Disk",
    );
    expect(html).toContain("Disk almost full");
    // Names only: no "this machine" / "selected computer" in a browser.
    expect(html).not.toMatch(/this machine|this computer|selected computer/i);
    const laptop = html.slice(
      html.indexOf('data-testid="resources-computer-laptop"'),
      html.indexOf('data-testid="resources-plan"'),
    );
    expect(laptop).toContain("Asleep");
    expect(laptop).not.toContain("load-reading");
    expect(html).not.toContain("token-vm");
    const plan = html.slice(html.indexOf('data-testid="resources-plan"'));
    expect(plan).toContain(">Plan<");
    expect(plan).toContain('data-testid="load-reading-Memory" data-pct="25"');
    expect(plan).toContain('data-testid="load-reading-Disk" data-pct="50"');
    expect(plan).not.toContain("load-reading-CPU");
    // None of the old copy, no stripes.
    expect(html).not.toMatch(/serverless|sandbox|harness|Subscriptions/i);
    expect(html).not.toMatch(/border-l-\d|inset 2px 0 0/);
  });

  it("folds the rest into +N and says so when nothing is connected", () => {
    summary.computers = Array.from({ length: RESOURCES_MAX_ROWS + 2 }, (_, index) =>
      computer(`c${index}`),
    );
    const client = new QueryClient();
    expect(render(<AccountResourcesWidget />, client)).toContain("+2 more");
    summary.computers = [];
    summary.ephemeralRunningCount = 0;
    expect(render(<AccountResourcesWidget />, client)).toContain("No computers connected");
  });

  it("marks Always on persistent computers and summarizes today's temporary compute runs", () => {
    const nowMs = Date.parse("2026-12-16T15:00:00Z");
    const today = summarizeTemporaryComputeToday({
      ephemeralRunningCount: 1,
      nowMs,
      tasksByBot: {
        cooper: [
          {
            id: "t1",
            bot_id: "cooper",
            title: "Cloud check",
            mode: "micro",
            status: "done",
            role_tier: "coder",
            target_hand: "ephemeral",
            rules: [],
            summary: "",
            created_at: "2026-12-16T10:00:00Z",
            updated_at: "2026-12-16T10:02:00Z",
          },
          {
            id: "t2",
            bot_id: "cooper",
            title: "Running cloud task",
            mode: "micro",
            status: "running",
            role_tier: "coder",
            target_hand: "spark",
            rules: [],
            summary: "",
            created_at: "2026-12-16T14:55:00Z",
            updated_at: "2026-12-16T14:59:00Z",
          },
          {
            id: "t3",
            bot_id: "cooper",
            title: "Persistent computer task",
            mode: "micro",
            status: "done",
            role_tier: "coder",
            target_hand: "computer:395",
            rules: [],
            summary: "",
            created_at: "2026-12-16T12:00:00Z",
            updated_at: "2026-12-16T12:05:00Z",
          },
        ],
      },
    });
    expect(today).toEqual({ runsToday: 2, activeNow: 1, text: "1 active · 2 today" });

    summary.computers = [computer("vpn-box", { alwaysOn: true })];
    summary.ephemeralRunningCount = 2;
    const client = new QueryClient();
    const html = render(<AccountResourcesWidget />, client);
    expect(html).toContain("Always on");
    expect(html).toContain('data-testid="resources-on-demand"');
    expect(html).toContain("2 active now");
    summary.ephemeralRunningCount = 0;
  });
});

describe("an app's ⋯", () => {
  const tile = (extra: Record<string, unknown> = {}) =>
    ({
      key: "manifest:notes",
      name: "Notes",
      icon: null,
      iconImage: null,
      status: "running",
      caption: "",
      openUrl: "http://localhost:3000",
      online: false,
      machineApp: {
        id: "manifest:notes",
        source: "manifest",
        canStart: true,
        canStop: true,
        canRemove: true,
      },
      storeApp: null,
      install: null,
      ...extra,
    }) as never;

  const handlers = {
    open: vi.fn(),
    power: vi.fn(),
    busy: false,
    details: vi.fn(),
    remove: vi.fn(),
  };

  it("offers Open, Stop, Details and Remove for a running app of the person's", () => {
    const actions = programTileActions(tile(), handlers);
    expect(appMenuItems(actions)).toEqual(["Open", "Stop", "Details…", "Remove…"]);
    actions.power?.onToggle();
    expect(handlers.power).toHaveBeenCalledWith("manifest:notes", "stop");
  });

  it("offers Start for a stopped app and no Remove where v1 has none", () => {
    const stopped = tile({
      status: "stopped",
      openUrl: null,
      machineApp: { id: "port:8080", source: "port", canStart: true, canStop: false },
    });
    expect(appMenuItems(programTileActions(stopped, handlers))).toEqual(["Start", "Details…"]);
  });

  it("adds Hide only where the menu has it", () => {
    expect(
      appMenuItems({
        onOpen: vi.fn(),
        power: { running: true, busy: false, onToggle: vi.fn() },
        onHide: vi.fn(),
        onDetails: vi.fn(),
        onRemove: null,
      }),
    ).toEqual(["Open", "Stop", "Hide", "Details…"]);
  });

  it("finds a computer's app by its tile key or its id on the computer", () => {
    const store = tile({ key: "store:7", machineApp: { id: "docker:nextcloud" } });
    expect(findAppTile([store], "store:7")).toBe(store);
    expect(findAppTile([store], "docker:nextcloud")).toBe(store);
    expect(findAppTile([store], "nope")).toBeNull();
  });
});
