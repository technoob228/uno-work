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
  it("renders a calm conversation with one active-tasks line and a memory toggle", async () => {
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

    expect(html).toContain("Jarvis");
    expect(html).toContain("2 active");
    expect(html).toContain("Fix VPS version check, Uno Cut 4K proxy");
    expect(html).toContain("Gemini · ");
    expect(html).toContain("Memory");
    expect(html).toContain('aria-label="Bot options"');
    expect(html).toContain('placeholder="Message Jarvis"');
    expect(html).not.toContain("engine: fluid");
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });
});
