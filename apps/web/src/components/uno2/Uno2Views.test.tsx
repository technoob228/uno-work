import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoAISourcesStore } from "../../uno2/aiSourcesClient";
import { uno2QueryKeys } from "../../uno2/useUno2Data";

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

vi.mock("../computer/useProgramTiles", () => ({
  useProgramTiles: () => ({ tiles: [], loading: false, hasStore: true }),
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
  it("renders AISourcesView with multi-account providers, cooldown spillover and role policies", async () => {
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

    expect(html).toContain("AI Sources — единый пул токенов");
    expect(html).toContain("Мультиаккаунт");
    expect(html).toContain("Подключить Харнесс-узел");
    expect(html).toContain("Политика маршрутизации по ролям");
    expect(html).toContain("Голос бота (voice)");
    expect(html).toContain("Исполнитель кода (coder)");
    expect(html).toContain("Глубокий анализ (deep)");
    expect(html).toContain("Дистилляция памяти (distill)");
    expect(html).toContain("Перелив");
  });

  it("renders ComputersView with hand_protocol_v1, status badges and 1-command connect", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <ComputersView />
      </QueryClientProvider>,
    );

    expect(html).toContain("Компьютеры — подключённые руки");
    expect(html).toContain("hand_protocol_v1");
    expect(html).toContain("Подключить компьютер (1 команда)");
    expect(html).toContain("MacBook Pro");
    expect(html).toContain("contabo-eu");
  });

  it("renders FluidAppsView featuring Uno Cut with fluid capabilities", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidAppsView />
      </QueryClientProvider>,
    );

    expect(html).toContain("Приложения — Флюидный компьютер");
    expect(html).toContain("Uno Cut");
    expect(html).toContain("Рендер-ферма");
    expect(html).toContain("Spark");
    expect(html).toContain("Локальные файлы");
  });
});
