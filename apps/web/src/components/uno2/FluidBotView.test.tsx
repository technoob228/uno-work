import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore } from "../../uno2/fluidBotsClient";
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

const { FluidBotView } = await import("./FluidBotView");

describe("FluidBotView", () => {
  it("renders bot stream with model route pills, active tasks shelf and memory toggle", async () => {
    const demo = createDemoFluidBotsStore();
    const bots = await demo.listBots();
    const stream = await demo.getStream("jarvis");
    const tasks = await demo.listTasks("jarvis");

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(uno2QueryKeys.bots, bots);
    queryClient.setQueryData(uno2QueryKeys.botStream("jarvis"), stream);
    queryClient.setQueryData(uno2QueryKeys.botTasks("jarvis"), tasks);

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView botId="jarvis" />
      </QueryClientProvider>,
    );

    expect(html).toContain("Джарвис");
    expect(html).toContain("engine: fluid");
    expect(html).toContain("В работе сейчас");
    expect(html).toContain("Отвязать VPS от клиентского релиза 0.0.205");
    expect(html).toContain("Gemini · gemini-3-flash · voice");
    expect(html).toContain("Уточнить");
    expect(html).toContain("Отменить");
    expect(html).toContain("Память");
    expect(html).toContain("Новый бот");
    expect(html).toContain("Из Hermes");
  });
});
