/**
 * Work 2.0 Settings, five pages (Pass 4): Account without the link farm,
 * "Add source" signing in for real, Computers opening the exact computer,
 * Connectors listing live bots, App as one page with tabs.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ unoWorkV2: true }));
const agentRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
const machineRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
const createSource = vi.hoisted(() => vi.fn());

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useRouter: () => ({ routesByPath: {} }),
}));

vi.mock("../../hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) => (key === "unoWorkV2" ? flags.unoWorkV2 : false),
  useFeatureFlagOverrides: () => ({}),
}));

vi.mock("../../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: "env-mac", isCloud: false }),
}));

vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => machineRows.rows,
  useMachineLabels: () => new Map(),
}));

vi.mock("../../environments/primary", () => ({
  usePrimaryEnvironmentDescriptor: () => null,
  usePrimaryEnvironmentId: () => "env-mac",
  isLoopbackHostname: () => false,
}));

vi.mock("../../environments/runtime", () => ({
  useSavedEnvironmentRuntimeStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
}));

vi.mock("../../computersLifecycle/useComputers", () => ({ useMyComputersHostId: () => null }));
vi.mock("../../localComputer/useMyComputers", () => ({
  useMyComputers: () => ({ enabled: false, computers: [], updatedAt: 0, settled: true }),
}));

vi.mock("../../environments/settings/serverSettings", () => ({
  useEnvironmentSettings: () => null,
  useUpdateEnvironmentSettings: () => ({ updateSettings: vi.fn() }),
  refreshEnvironmentProviders: vi.fn(async () => {}),
}));

vi.mock("../settings/AiProvidersSignIn", () => ({
  useAgentRows: () => agentRows.rows,
  useRecheckWhileSigningIn: () => {},
}));

vi.mock("../harness/useHarnessSetup", () => ({ useHarnessSetup: () => ({}) }));

vi.mock("../chat/ProviderSetupPane", () => ({
  ProviderSetupPane: (props: { kind: string }) => (
    <div data-testid="provider-setup-pane-stub" data-kind={props.kind} />
  ),
}));

vi.mock("../../uno2/useUno2Data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../uno2/useUno2Data")>();
  return {
    ...actual,
    useAISourcesMutations: () => ({
      createSource: { mutateAsync: createSource, isPending: false },
      updateSource: { mutateAsync: vi.fn(), isPending: false },
      deleteSource: { mutateAsync: vi.fn(), isPending: false },
      reportQuota: { mutateAsync: vi.fn(), isPending: false },
      updatePolicy: { mutateAsync: vi.fn(), isPending: false },
    }),
  };
});

// Account's own dependencies.
vi.mock("../../webMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../webMode")>()),
  isWebApp: false,
}));
vi.mock("../../account/unoAccount", () => ({
  accountTransport: () => "desktop",
  refreshAccountQueries: vi.fn(),
}));
vi.mock("../myuno/myUnoQueries", () => ({
  balanceQuery: () => ({
    queryKey: ["balance"],
    queryFn: async () => null,
  }),
  subscriptionQuery: () => ({
    queryKey: ["subscription"],
    queryFn: async () => null,
  }),
}));
vi.mock("../settings/SettingsPanels", () => ({ UnoGatewayBalance: () => null }));
vi.mock("../assistants/TeammateAccess", () => ({
  useConnectorItems: () => ({ items: [], loading: false }),
}));
vi.mock("../account/AccountSignInCta", () => ({ AccountSignInCta: () => null }));
vi.mock("../sidebar/SidebarDAccountButton", () => ({
  SidebarDAvatar: () => null,
  openExternal: vi.fn(),
}));

// Computers: the heavy per-computer pieces, stubbed.
vi.mock("../computer/useHomeLaunchers", () => ({
  useHomeLaunchers: () => ({ openTerminal: vi.fn() }),
}));
vi.mock("../computer/home/useHomeComputer", () => ({
  useHomeComputer: () => ({
    homeComputer: null,
    dialogs: null,
    stateQuery: { isError: false },
  }),
}));
vi.mock("../computer/home/ComputerPill", () => ({ ComputerDetails: () => null }));
vi.mock("../computer/EconomyControl", () => ({
  EconomyCard: () => null,
  useComputerEconomy: () => ({ economy: undefined }),
}));
vi.mock("../AddEnvModal", () => ({ AddEnvModal: () => null }));
vi.mock("../computersLifecycle/WhereAgentsRun", () => ({ WhereAgentsRunSection: () => null }));
vi.mock("../settings/ChatRequestsSettings", () => ({ ChatRequestsSettingsSection: () => null }));
vi.mock("../settings/UnoAgentAccessRow", () => ({ UnoAgentAccessRow: () => null }));
vi.mock("../../hooks/useSwitchEnvironment", () => ({ useSwitchEnvironment: () => vi.fn() }));
vi.mock("./WorkspaceComputerControls", () => ({ useWorkspaceEnvironmentId: () => "env-mac" }));
vi.mock("./ConnectComputerDialog", () => ({ ConnectComputerDialog: () => null }));

const { AccountSettings } = await import("../settings/AccountSettings");
const { aiSourceKindPostsRecord, SignInProviderPanel } = await import("./AISourcesView");
const {
  computerSettingsSearch,
  matchMachineRow,
  parseComputersSettingsTab,
  resolveSelectedComputer,
  UnifiedComputersSettings,
} = await import("./UnifiedComputersSettings");
const { botConnectorsLine } = await import("../settings/ConnectorsSettings");
const { appSettingsTabs, parseAppSettingsTab } = await import("./UnifiedAppSettings");

const render = (node: ReactNode) =>
  renderToStaticMarkup(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {node}
    </QueryClientProvider>,
  );

const MAC_ROW = {
  key: "env-mac",
  environmentId: "env-mac",
  label: "MacBook",
  kind: "computer",
  status: "online",
  detail: "",
  projects: [],
  box: null,
  inRegistry: true,
  isSavedConnection: false,
  isPrimary: true,
  isDefault: true,
  identity: {},
};
const BOX_ROW = {
  ...MAC_ROW,
  key: "env-box",
  environmentId: "env-box",
  label: "Office box",
  kind: "uno_box",
  status: "sleeping",
  box: { id: 42, name: "Office box", status: "sleeping", workMachine: true },
  isPrimary: false,
  isDefault: false,
  isSavedConnection: true,
};

beforeEach(() => {
  flags.unoWorkV2 = true;
  agentRows.rows = [];
  machineRows.rows = [];
  createSource.mockReset();
});

describe("Settings → Account (Work 2.0)", () => {
  it("has no link farm and one short line under the title", () => {
    const html = render(<AccountSettings />);
    expect(html).toContain(
      "Your Uno account, plan and balance — shared across every computer and bot.",
    );
    expect(html).not.toContain("On this account");
    expect(html).not.toContain('data-testid="settings-account-bots"');
    expect(html).not.toContain('data-testid="settings-account-ai-sources"');
    expect(html).not.toContain("Assistants &amp; phone");
  });

  it("keeps the v1 links with Work 2.0 off", () => {
    flags.unoWorkV2 = false;
    const html = render(<AccountSettings />);
    expect(html).toContain("On this account");
    expect(html).toContain("Assistants &amp; phone (legacy)");
  });
});

describe("Add source → Sign-in (no fake OAuth record)", () => {
  it("posts an account record only for API keys and AI hosts", () => {
    expect(aiSourceKindPostsRecord("oauth_gateway")).toBe(false);
    expect(aiSourceKindPostsRecord("api_key")).toBe(true);
    expect(aiSourceKindPostsRecord("harness_host")).toBe(true);
  });

  it("runs the real sign-in pane on the computer when not signed in", () => {
    agentRows.rows = [
      {
        agent: { driver: "claudeAgent", label: "Claude" },
        entry: { driverKind: "claudeAgent" },
        row: { state: "setup", paneKind: "signin", detail: null, canSignOut: false },
      },
    ];
    const html = render(<SignInProviderPanel environmentId={"env-mac" as never} />);
    expect(html).toContain('data-testid="provider-setup-pane-stub" data-kind="signin"');
    expect(html).toContain("Claude");
    expect(html).toContain("ChatGPT");
    expect(html).toContain("Antigravity (Gemini)");
    expect(html).toContain("Grok");
    expect(createSource).not.toHaveBeenCalled();
  });

  it("says Signed in when the subscription already is", () => {
    agentRows.rows = [
      {
        agent: { driver: "claudeAgent", label: "Claude" },
        entry: { driverKind: "claudeAgent" },
        row: { state: "connected", paneKind: null, detail: "Claude Max", canSignOut: true },
      },
    ];
    const html = render(<SignInProviderPanel environmentId={"env-mac" as never} />);
    expect(html).toContain('data-testid="ai-source-signin-connected"');
    expect(html).toContain("Signed in · Claude Max");
    expect(html).not.toContain("provider-setup-pane-stub");
  });

  it("points to Computers or an API key without a computer", () => {
    const html = render(<SignInProviderPanel environmentId={null} />);
    expect(html).toContain('data-testid="ai-source-signin-unavailable"');
    expect(html).toContain("Settings → Computers");
  });
});

describe("Settings → Computers (Work 2.0)", () => {
  it("opens the exact computer clicked", () => {
    expect(computerSettingsSearch("env-box")).toEqual({ tab: "selected", machine: "env-box" });
    expect(parseComputersSettingsTab("selected")).toBe("selected");
    expect(parseComputersSettingsTab("nonsense")).toBe("all");
  });

  it("picks ?machine= first, then the active computer, then the first", () => {
    const computers = [{ environmentId: "a" }, { environmentId: "b" }];
    expect(resolveSelectedComputer("b", "a", computers)).toBe("b");
    expect(resolveSelectedComputer("gone", "a", computers)).toBe("a");
    expect(resolveSelectedComputer(undefined, "zzz", computers)).toBe("a");
    expect(resolveSelectedComputer(undefined, null, [])).toBeNull();
  });

  it("matches a listed computer to its machine row by environment, then by box", () => {
    const rows = [MAC_ROW, BOX_ROW] as never;
    expect(matchMachineRow({ environmentId: "env-box", boxId: null }, rows)?.label).toBe(
      "Office box",
    );
    expect(matchMachineRow({ environmentId: null, boxId: 42 }, rows)?.label).toBe("Office box");
    expect(matchMachineRow({ environmentId: null, boxId: 7 }, rows)).toBeNull();
  });

  it("lists each computer with its real controls", () => {
    machineRows.rows = [MAC_ROW, BOX_ROW];
    const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(html).toContain("Your Mac, servers and cloud computers.");
    expect(html).toContain('data-testid="open-connect-computer-btn"');
    expect(html).toContain('data-testid="settings-create-cloud-computer"');
    expect(html).toContain('data-testid="computer-settings-env-box"');
    expect(html).toContain('data-testid="computer-settings-env-mac"');
    // A sleeping cloud computer wakes; the active Mac has no "Use" and opens a Terminal.
    expect(html).toContain('data-testid="computer-wake-env-box"');
    expect(html).not.toContain('data-testid="computer-use-env-mac"');
    expect(html).toContain('data-testid="computer-terminal-env-mac"');
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("shows the computer named in ?machine= on Selected computer", () => {
    machineRows.rows = [MAC_ROW, BOX_ROW];
    const html = render(<UnifiedComputersSettings tab="selected" machine="env-box" />);
    expect(html).toContain('data-testid="settings-selected-computer"');
    expect(html).toContain("More for Office box");
    expect(html).toContain('data-testid="selected-computer-cloud-permissions"');
  });
});

describe("Settings → Connectors and App (Work 2.0)", () => {
  it("names a bot's connectors in plain words", () => {
    expect(botConnectorsLine(["gmail", "notion"])).toBe("Gmail & Calendar, Notion");
    expect(botConnectorsLine([])).toBe("No connectors yet");
    expect(botConnectorsLine(undefined)).toBe("No connectors yet");
  });

  it("keeps General, Keyboard and Browser on one App page", () => {
    expect(parseAppSettingsTab("keyboard")).toBe("keyboard");
    expect(parseAppSettingsTab("browser")).toBe("browser");
    expect(parseAppSettingsTab("labs")).toBe("general");
    expect(appSettingsTabs(false).map((tab) => tab.id)).toEqual(["general", "keyboard"]);
    expect(appSettingsTabs(true).map((tab) => tab.id)).toEqual(["general", "keyboard", "browser"]);
  });
});
