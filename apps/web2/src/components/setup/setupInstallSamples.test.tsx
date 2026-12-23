/**
 * `/setup` Install buttons and `useHarnessSetup.startInstall` must not install
 * anything real in a `?demo=1` tab.
 */
import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const sampleState = vi.hoisted(() => ({ active: false }));
const installStartSpy = vi.hoisted(() => vi.fn(async () => ({ jobId: "job-1" })));

vi.mock("../../uno2/sampleData", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../uno2/sampleData")>();
  return {
    ...actual,
    samplesOnly: () => sampleState.active,
  };
});

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({ step: "ai" }),
  Link: ({ children }: { children?: React.ReactNode }) => <a>{children}</a>,
}));

vi.mock("~/environments/runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/runtime")>();
  return {
    ...actual,
    getPrimaryEnvironmentConnection: () => ({
      client: {
        providerSetup: {
          installStart: installStartSpy,
          installStatus: vi.fn(),
          authStart: vi.fn(),
          authStatus: vi.fn(),
          authSubmitCode: vi.fn(),
          authSignOut: vi.fn(),
          authCancel: vi.fn(),
        },
      },
    }),
  };
});

vi.mock("~/environments/primary/context", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/environments/primary/context")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => "env-1",
    usePrimaryEnvironmentDescriptor: () => null,
    getPrimaryKnownEnvironment: () => ({ environmentId: "env-1" }),
  };
});

vi.mock("../../environments/primary", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../environments/primary")>();
  return {
    ...actual,
    usePrimaryEnvironmentId: () => "env-1",
    getPrimaryKnownEnvironment: () => ({ environmentId: "env-1" }),
  };
});

vi.mock("../../rpc/serverState", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../rpc/serverState")>();
  const uninstalled: ServerProvider[] = [
    {
      instanceId: "claudeAgent",
      driver: "claudeAgent",
      installed: false,
      enabled: true,
      models: [],
    } as unknown as ServerProvider,
    {
      instanceId: "codex",
      driver: "codex",
      installed: false,
      enabled: true,
      models: [],
    } as unknown as ServerProvider,
  ];
  return {
    ...actual,
    useServerProviders: () => uninstalled,
  };
});

vi.mock("../sidebar/SidebarShowButton", () => ({
  SidebarShowButton: () => null,
}));

vi.mock("./useSetupNavigation", () => ({
  useSetupNavigation: () => ({
    step: "ai",
    one: false,
    go: vi.fn(),
    completeStep: vi.fn(),
    skipStep: vi.fn(),
    skipSetup: vi.fn(),
  }),
}));

vi.mock("./useSetupProgress", () => ({
  useSetupProgress: () => ({
    flow: "ai",
    visited: [],
    skipped: [],
    done: [],
    answers: {},
    project: null,
  }),
  useUpdateSetupProgress: () => vi.fn(async () => {}),
}));

import { useHarnessSetup } from "../harness/useHarnessSetup";
import { AiStep } from "./steps/AiStep";
import { DevSignInStep } from "./steps/DevSignInStep";

function installButtonTags(html: string): string[] {
  return [...html.matchAll(/<button\b[^>]*>[^<]*Install<\/button>/g)].map((m) => m[0]);
}

afterEach(() => {
  vi.clearAllMocks();
  sampleState.active = false;
});

describe("/setup Install buttons in ?demo=1", () => {
  it("useHarnessSetup.startInstall does not call providerSetup.installStart in ?demo=1", async () => {
    let startInstall: ((driver: ProviderDriverKind) => Promise<void>) | null = null;
    function Probe() {
      startInstall = useHarnessSetup().startInstall;
      return null;
    }

    sampleState.active = true;
    renderToStaticMarkup(<Probe />);
    await startInstall!(ProviderDriverKind.make("claudeAgent"));
    expect(installStartSpy).not.toHaveBeenCalled();

    sampleState.active = false;
    renderToStaticMarkup(<Probe />);
    await startInstall!(ProviderDriverKind.make("claudeAgent"));
    expect(installStartSpy).toHaveBeenCalledWith({ driver: "claudeAgent" });
  });

  it("AiStep and DevSignInStep disable Install buttons in ?demo=1 and enable them outside", () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    sampleState.active = true;
    const aiSampleHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AiStep />
      </QueryClientProvider>,
    );
    const devSampleHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DevSignInStep />
      </QueryClientProvider>,
    );
    const aiSampleButtons = installButtonTags(aiSampleHtml);
    const devSampleButtons = installButtonTags(devSampleHtml);
    expect(aiSampleButtons.length).toBeGreaterThan(0);
    expect(devSampleButtons.length).toBeGreaterThan(0);
    for (const tag of [...aiSampleButtons, ...devSampleButtons]) {
      expect(tag).toContain('disabled=""');
    }

    sampleState.active = false;
    const aiLiveHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <AiStep />
      </QueryClientProvider>,
    );
    const devLiveHtml = renderToStaticMarkup(
      <QueryClientProvider client={queryClient}>
        <DevSignInStep />
      </QueryClientProvider>,
    );
    for (const tag of [...installButtonTags(aiLiveHtml), ...installButtonTags(devLiveHtml)]) {
      expect(tag).not.toContain('disabled=""');
    }
  });
});
