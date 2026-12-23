/**
 * `?demo=1` must never send requests to the Uno Gateway (`/ai/status`,
 * `/credits`) or to screen description (`describeScreen`).
 */
import type { EnvironmentId } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const sampleState = vi.hoisted(() => ({ active: false }));
const fetchSpy = vi.hoisted(() =>
  vi.fn(
    async (_input: RequestInfo | URL, _init?: RequestInit) =>
      new Response(JSON.stringify({ llm_balance: 42 }), { status: 200 }),
  ),
);

vi.mock("./sampleData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./sampleData")>();
  return {
    ...actual,
    samplesOnly: () => sampleState.active,
  };
});

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQuery: (options: {
      readonly queryKey: unknown;
      readonly queryFn?: () => unknown;
      readonly enabled?: boolean;
    }) => {
      if (options.enabled !== false) {
        void options.queryFn?.();
      }
      return {
        data: undefined,
        isPending: true,
        isError: false,
        refetch: vi.fn(),
      };
    },
  };
});

import { UnoGatewayBalance } from "../components/settings/SettingsPanels";
import { readCameraSummary, readScreenSummary } from "../components/uno2/summonScreenSummary";
import { aiStatusQueryOptions } from "../lib/aiStatusReactQuery";
import { createLocalApi } from "../localApi";

const picture = {
  imageBase64: "AAAA",
  mimeType: "image/jpeg",
  sourceTitle: "Window",
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sampleState.active = false;
});

describe("Uno Gateway and describeScreen guards in ?demo=1", () => {
  it("UnoGatewayBalance sends no requests to Uno Gateway in ?demo=1 and renders nothing", () => {
    sampleState.active = true;
    vi.stubGlobal("fetch", fetchSpy);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <UnoGatewayBalance apiKey="sk-real-key" />
      </QueryClientProvider>,
    );

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(html).toBe("");
  });

  it("UnoGatewayBalance still queries Uno Gateway outside ?demo=1", () => {
    sampleState.active = false;
    vi.stubGlobal("fetch", fetchSpy);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <UnoGatewayBalance apiKey="sk-real-key" />
      </QueryClientProvider>,
    );

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    const urls = fetchSpy.mock.calls.map((call) => String(call[0]));
    expect(urls.some((url) => url.endsWith("/ai/status"))).toBe(true);
    expect(urls.some((url) => url.endsWith("/credits"))).toBe(true);
  });

  it("aiStatusQueryOptions disables polling the gateway via daemon in ?demo=1", () => {
    sampleState.active = true;
    expect(aiStatusQueryOptions("env-1" as EnvironmentId).enabled).toBe(false);

    sampleState.active = false;
    expect(aiStatusQueryOptions("env-1" as EnvironmentId).enabled).toBe(true);
  });

  it("readScreenSummary and readCameraSummary never call describeScreen in ?demo=1", async () => {
    sampleState.active = true;
    const describeSpy = vi.fn(async () => ({ description: "Sensitive screen" }));

    await readScreenSummary({
      text: "What is on my screen?",
      frontmost: null,
      screen: picture,
      describe: describeSpy,
      pointed: true,
    });
    await readCameraSummary({
      text: "What am I holding?",
      camera: picture,
      describe: describeSpy,
    });

    expect(describeSpy).not.toHaveBeenCalled();
  });

  it("localApi.server.describeScreen refuses without calling RPC in ?demo=1", async () => {
    sampleState.active = true;
    const rpcDescribe = vi.fn(async () => ({ description: "Sensitive screen" }));
    const api = createLocalApi({ server: { describeScreen: rpcDescribe } } as never);

    await expect(
      api.server.describeScreen!({
        imageBase64: "AAAA",
        mimeType: "image/jpeg",
        sourceTitle: "Window",
        promptHint: "What is on screen?",
      }),
    ).rejects.toThrow();
    expect(rpcDescribe).not.toHaveBeenCalled();

    sampleState.active = false;
    await api.server.describeScreen!({
      imageBase64: "AAAA",
      mimeType: "image/jpeg",
      sourceTitle: "Window",
      promptHint: "What is on screen?",
    });
    expect(rpcDescribe).toHaveBeenCalledTimes(1);
  });
});
