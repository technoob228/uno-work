import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoAISourcesStore } from "../../uno2/aiSourcesClient";
import { shouldShowSampleComputers, uno2QueryKeys } from "../../uno2/useUno2Data";

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
}));

vi.mock("../sidebar/SidebarShowButton", () => ({
  SidebarShowButton: () => null,
}));

vi.mock("../ui/sidebar", () => ({
  SidebarInset: ({ children, className }: { children?: ReactNode; className?: string }) => (
    <div className={className}>{children}</div>
  ),
}));

const programTiles = vi.hoisted(() => ({ tiles: [] as unknown[] }));

vi.mock("../computer/useProgramTiles", () => ({
  useProgramTiles: () => ({ tiles: programTiles.tiles, loading: false, hasStore: true }),
}));

vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => [],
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
const { ComputersView } = await import("./ComputersView");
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

  it("renders FluidAppsView: apps on your computers, then Uno apps", () => {
    programTiles.tiles = [
      {
        key: "store:nextcloud",
        name: "Files & documents",
        icon: null,
        iconImage: null,
        status: "running",
        caption: "Running",
        openUrl: "https://files.box-395.uno4.me",
        online: true,
        machineApp: null,
        storeApp: null,
        install: null,
      },
    ];
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidAppsView />
      </QueryClientProvider>,
    );
    programTiles.tiles = [];

    expect(html).toContain("On your computers");
    expect(html).toContain("1 running");
    expect(html).toContain('data-testid="open-program-store:nextcloud"');
    expect(html).toContain("Uno Cut");
    expect(html).toContain("Mac files · Cloud render · Storage");
    // Uno Cut is no longer a bot: without a running copy it says so plainly.
    expect(html).toContain('data-testid="fluid-app-soon-uno-cut"');
    expect(html).toContain("Sites &amp; hosting");
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("says plainly when nothing runs on the computer", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidAppsView />
      </QueryClientProvider>,
    );
    expect(html).toContain('data-testid="apps-none-running"');
  });
});

describe("tileForFluidApp", () => {
  it("matches a running Uno Cut by key or name, never a stopped one", async () => {
    const { tileForFluidApp } = await import("./FluidAppsView");
    const app = { id: "uno-cut", name: "Uno Cut" };
    expect(
      tileForFluidApp(app, [
        { key: "machine:uno-cut", name: "Cut", openUrl: "http://x", status: "running" },
      ])?.key,
    ).toBe("machine:uno-cut");
    expect(
      tileForFluidApp(app, [
        { key: "m:1", name: "uno cut", openUrl: "http://x", status: "running" },
      ])?.key,
    ).toBe("m:1");
    expect(
      tileForFluidApp(app, [
        { key: "machine:uno-cut", name: "Uno Cut", openUrl: "http://x", status: "stopped" },
      ]),
    ).toBeNull();
    expect(
      tileForFluidApp(app, [
        { key: "machine:uno-cut", name: "Uno Cut", openUrl: null, status: "running" },
      ]),
    ).toBeNull();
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
