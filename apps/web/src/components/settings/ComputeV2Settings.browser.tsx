import "../../index.css";

import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerConfig,
} from "@t3tools/contracts";
import { page } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { __resetLocalApiForTests } from "../../localApi";
import { AppAtomRegistryProvider, resetAppAtomRegistryForTests } from "../../rpc/atomRegistry";
import { resetServerStateForTests, setServerConfigSnapshot } from "../../rpc/serverState";
import { AssistantSettingsPanel } from "./AssistantSettingsPanel";
import { GeneralSettingsPanel } from "./SettingsPanels";

vi.mock("@tanstack/react-router", async (importOriginal) => {
  const original = await importOriginal<typeof import("@tanstack/react-router")>();
  return {
    ...original,
    Link: ({ children, ...props }: { children?: React.ReactNode }) => (
      <a href="#assistant" {...props}>
        {children}
      </a>
    ),
    useNavigate: () => vi.fn(),
  };
});

vi.mock("../../lib/managerApi", () => ({
  ManagerApiError: class extends Error {},
  listManagerTokens: async () => ({ tokens: [] }),
  revokeManagerToken: async () => ({ revoked: true }),
}));

vi.mock("../../environments/runtime", () => ({
  getEnvironmentHttpBaseUrl: () => "http://localhost:3000",
  getSavedEnvironmentRecord: () => null,
  getSavedEnvironmentRuntimeState: () => null,
  hasSavedEnvironmentRegistryHydrated: () => true,
  listSavedEnvironmentRecords: () => [],
  resetSavedEnvironmentRegistryStoreForTests: () => undefined,
  resetSavedEnvironmentRuntimeStoreForTests: () => undefined,
  resolveEnvironmentHttpUrl: (_environmentId: unknown, path: string) =>
    new URL(path, "http://localhost:3000").toString(),
  waitForSavedEnvironmentRegistryHydration: async () => undefined,
  addSavedEnvironment: vi.fn(),
  connectDesktopSshEnvironment: vi.fn(),
  disconnectSavedEnvironment: vi.fn(),
  ensureEnvironmentConnectionBootstrapped: async () => undefined,
  getPrimaryEnvironmentConnection: () => null,
  readEnvironmentConnection: () => null,
  reconnectSavedEnvironment: vi.fn(),
  removeSavedEnvironment: vi.fn(),
  requireEnvironmentConnection: () => null,
  resetEnvironmentServiceForTests: () => undefined,
  startEnvironmentConnectionService: () => undefined,
  subscribeEnvironmentConnections: () => () => {},
  useSavedEnvironmentRegistryStore: (
    selector: (state: { byId: Record<string, never> }) => unknown,
  ) => selector({ byId: {} }),
  useSavedEnvironmentRuntimeStore: (
    selector: (state: { byId: Record<string, never> }) => unknown,
  ) => selector({ byId: {} }),
}));

function createComputeTestServerConfig(): ServerConfig {
  return {
    environment: {
      environmentId: EnvironmentId.make("environment-local"),
      label: "Local environment",
      platform: { os: "darwin" as const, arch: "arm64" as const },
      serverVersion: "0.0.211",
      capabilities: { repositoryIdentity: true },
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie", "bearer-session-token"],
      sessionCookieName: "t3_session",
    },
    cwd: "/repo/project",
    keybindingsConfigPath: "/repo/project/.t3code-keybindings.json",
    keybindings: [],
    issues: [],
    providers: [
      {
        instanceId: ProviderInstanceId.make("uno"),
        driver: ProviderDriverKind.make("uno"),
        availability: "available",
        enabled: true,
        installed: true,
        version: "1.4.0",
        status: "ready",
        auth: { status: "authenticated", type: "apiKey", label: "Uno AI Gateway" },
        checkedAt: "2026-12-17T01:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [],
      },
      {
        instanceId: ProviderInstanceId.make("claudeAgent"),
        driver: ProviderDriverKind.make("claudeAgent"),
        availability: "available",
        enabled: true,
        installed: true,
        version: "2.1.0",
        status: "ready",
        auth: {
          status: "authenticated",
          type: "oauth",
          label: "Claude Max",
          email: "founder@uno.place",
        },
        checkedAt: "2026-12-17T01:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [],
      },
      {
        instanceId: ProviderInstanceId.make("codex"),
        driver: ProviderDriverKind.make("codex"),
        availability: "available",
        enabled: true,
        installed: true,
        version: "0.52.0",
        status: "ready",
        auth: {
          status: "authenticated",
          type: "chatgpt",
          label: "ChatGPT Plus",
          email: "founder@uno.place",
        },
        checkedAt: "2026-12-17T01:00:00.000Z",
        models: [],
        slashCommands: [],
        skills: [],
      },
    ],
    availableEditors: ["cursor"],
    observability: {
      logsDirectoryPath: "/repo/project/.t3/logs",
      localTracingEnabled: true,
      otlpTracesUrl: "",
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: DEFAULT_SERVER_SETTINGS,
  };
}

describe("Compute 2.0 Settings UI", () => {
  let mounted:
    | (Awaited<ReturnType<typeof render>> & {
        cleanup?: () => Promise<void>;
        unmount?: () => Promise<void>;
      })
    | null = null;

  afterEach(async () => {
    if (mounted) {
      const teardown = mounted.cleanup ?? mounted.unmount;
      await teardown?.call(mounted).catch(() => {});
    }
    mounted = null;
    document.body.innerHTML = "";
    resetServerStateForTests();
    resetAppAtomRegistryForTests();
    await __resetLocalApiForTests();
  });

  it("renders AI execution mode badges and fork in Providers settings and Add Provider dialog", async () => {
    setServerConfigSnapshot(createComputeTestServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <GeneralSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect
      .element(page.getByText("0 VM hosts · scales without ceiling").first())
      .toBeInTheDocument();
    await expect
      .element(page.getByText("Cloud subscription session (Clean IP, Plus+) or your Mac").first())
      .toBeInTheDocument();

    await page.getByLabelText("Add provider instance").click();
    await expect.element(page.getByText("AI execution mode")).toBeInTheDocument();
    await expect.element(page.getByText("0-host API")).toBeInTheDocument();
    await expect.element(page.getByText("OAuth session")).toBeInTheDocument();
  });

  it("renders Instant VM runtime controls, environment passport, and Bot-protected confirmation dialog", async () => {
    setServerConfigSnapshot(createComputeTestServerConfig());

    mounted = await render(
      <AppAtomRegistryProvider>
        <AssistantSettingsPanel />
      </AppAtomRegistryProvider>,
    );

    await expect.element(page.getByText("Instant VM runtime")).toBeInTheDocument();
    await expect
      .element(page.getByText("Startup environment passport preview"))
      .toBeInTheDocument();
    await expect.element(page.getByText("Bot-protected Persistent VMs")).toBeInTheDocument();

    await page.getByRole("button", { name: "Preview prompt" }).click();
    await expect.element(page.getByText("Confirm action on Bot-protected VM")).toBeInTheDocument();
    await expect.element(page.getByRole("button", { name: "Confirm & run" })).toBeInTheDocument();
  });
});
