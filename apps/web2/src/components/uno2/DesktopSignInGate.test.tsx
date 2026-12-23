/**
 * Desktop stage sign-in gate in `?demo=1`: a sample tab must neither query the
 * real desktop Uno account nor cover samples with a sign-in screen.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const statusSpy = vi.hoisted(() => vi.fn(async () => ({ signedIn: false as const })));
const sampleState = vi.hoisted(() => ({ active: false }));

vi.mock("../../uno2/sampleData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../uno2/sampleData")>();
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
      if (
        Array.isArray(options.queryKey) &&
        options.queryKey[0] === "account" &&
        options.queryKey[1] === "desktop-status"
      ) {
        if (options.enabled !== false) {
          void options.queryFn?.();
          return {
            data: { signedIn: false },
            isPending: false,
            isError: false,
            refetch: vi.fn(),
          };
        }
        return {
          data: undefined,
          isPending: false,
          isError: false,
          refetch: vi.fn(),
        };
      }
      return actual.useQuery(options as never);
    },
  };
});

vi.mock("../../env", () => ({
  isElectron: true,
  isMacPlatform: () => true,
  isWebApp: false,
}));

vi.mock("../../unoChannel", () => ({
  isStageChannel: () => true,
  setServerUpdateChannel: () => {},
  useIsStageChannel: () => true,
}));

vi.mock("../../environments/primary", () => ({
  usePrimaryEnvironmentId: () => null,
  usePrimaryEnvironmentDescriptor: () => null,
  isLoopbackHostname: () => false,
}));

vi.mock("../../uno2/useUno2Data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../uno2/useUno2Data")>();
  return {
    ...actual,
    useFluidBots: () => ({
      bots: [],
      isLoading: false,
      isError: false,
      connecting: false,
    }),
    useAllBotTasksMap: () => new Map(),
    useBotStream: () => ({ messages: [], status: "idle" }),
    useConnectedComputers: () => [],
  };
});

vi.mock("../../uno2/sharedBoardApi", () => ({
  useAccountSharedBoard: () => ({ board: null, isLoading: false }),
}));

vi.mock("./HomeBotSections", () => ({
  useBotNeedsYouItems: () => [],
}));

vi.mock("./useReportSummonProjectRoot", () => ({
  useReportSummonProjectRoot: () => {},
}));

import { shouldUseDesktopStageSignInGate } from "./DesktopSignInGate";
import { SummonBar } from "./SummonBar";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  sampleState.active = false;
});

function stubDesktopWindow(search: string) {
  vi.stubGlobal("window", {
    location: { search, hostname: "", href: `uno-work://app/index.html${search}#/summon` },
    addEventListener: () => {},
    removeEventListener: () => {},
    desktopBridge: {
      unoAccount: {
        status: statusSpy,
        signIn: vi.fn(async () => ({ signedIn: false })),
        signOut: vi.fn(async () => {}),
      },
    },
  });
}

describe("desktop stage sign-in gate in ?demo=1", () => {
  it("Quick Bar does not query the desktop account or show Sign in to Uno when opened with ?demo=1", () => {
    sampleState.active = true;
    stubDesktopWindow("?demo=1");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <SummonBar />
      </QueryClientProvider>,
    );

    expect(statusSpy).not.toHaveBeenCalled();
    expect(html).not.toContain("Sign in to Uno");
  });

  it("Quick Bar still gates on desktop sign-in when opened without ?demo=1", () => {
    sampleState.active = false;
    stubDesktopWindow("");
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const html = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <SummonBar />
      </QueryClientProvider>,
    );

    expect(statusSpy).toHaveBeenCalledTimes(1);
    expect(html).toContain("Sign in to Uno");
  });

  it("root stage sign-in gate stays off in ?demo=1 and turns on without it", () => {
    sampleState.active = true;
    expect(
      shouldUseDesktopStageSignInGate({
        isElectron: true,
        stageChannel: true,
        hasDesktopAccount: true,
        pathname: "/",
      }),
    ).toBe(false);

    sampleState.active = false;
    expect(
      shouldUseDesktopStageSignInGate({
        isElectron: true,
        stageChannel: true,
        hasDesktopAccount: true,
        pathname: "/",
      }),
    ).toBe(true);
    expect(
      shouldUseDesktopStageSignInGate({
        isElectron: true,
        stageChannel: true,
        hasDesktopAccount: true,
        pathname: "/pair",
      }),
    ).toBe(false);
  });
});
