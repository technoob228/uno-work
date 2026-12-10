import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { createDemoFluidBotsStore, FluidBotsAuthRequiredError } from "../../uno2/fluidBotsClient";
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

  it("shows a calm access-key card (not sample bots) when the live service answers 401", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.bots })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new FluidBotsAuthRequiredError(401, false),
        data: undefined,
      });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );

    expect(html).toContain('data-testid="bot-access-key-card"');
    expect(html).toContain("Enter bot access key");
    expect(html).toContain('type="password"');
    expect(html).toContain("Remember on this device");
    expect(html).not.toContain("Jarvis");
    expect(html).not.toContain("Message ");
    expect(html).not.toContain("That key didn&#x27;t work");
    expect(html).not.toMatch(/border-l-|border-s-\d|inset \d+px 0 0/);
  });

  it("says when a sent key was refused", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: uno2QueryKeys.bots })
      .setState({
        status: "error",
        fetchStatus: "idle",
        error: new FluidBotsAuthRequiredError(401, true),
        data: undefined,
      });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <FluidBotView />
      </QueryClientProvider>,
    );
    expect(html).toContain("didn&#x27;t work");
  });
});
