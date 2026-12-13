/**
 * Work 2.0 Settings, five pages (Pass 4): Account without the link farm,
 * "Add source" signing in for real, Computers opening the exact computer,
 * Connectors listing live bots, App as one page with tabs.
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const flags = vi.hoisted(() => ({ unoWorkV2: true, plugins: false }));
const agentRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
const machineRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
const createSource = vi.hoisted(() => vi.fn());
const primary = vi.hoisted(() => ({ id: "env-mac" as string | null }));
const unoKey = vi.hoisted(() => ({ value: "" }));
const boxFlow = vi.hoisted(() => ({
  stage: null as string | null,
  submit: vi.fn(),
}));

vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useRouter: () => ({ routesByPath: {} }),
}));

vi.mock("../../hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) =>
    key === "unoWorkV2" ? flags.unoWorkV2 : key === "plugins" ? flags.plugins : false,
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
  usePrimaryEnvironmentId: () => primary.id,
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
  useUnoAiKey: () => unoKey.value,
  AiProvidersSignInSection: (props: { showBalance?: boolean }) => (
    <div data-testid="per-computer-agents-stub" data-balance={String(props.showBalance)} />
  ),
}));

vi.mock("../useCreateUnoBoxFlow", () => ({
  useCreateUnoBoxFlow: () => ({
    stage: boxFlow.stage,
    error: null,
    clearError: vi.fn(),
    stillStarting: null,
    creating: boxFlow.stage !== null,
    retrying: false,
    isPending: boxFlow.stage !== null,
    submit: boxFlow.submit,
    retryNow: vi.fn(),
  }),
}));

// Settings → AI reads the Settings scope; outside the Settings shell, a fake one.
vi.mock("../settings/SettingsScopeContext", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../settings/SettingsScopeContext")>();
  return {
    ...actual,
    useSettingsScope: () =>
      actual.useOptionalSettingsScope() ?? { allEnvironments: [], selectScope: vi.fn() },
  };
});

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
const { AddAISourceBody, aiSourceKindPostsRecord, SignInProviderPanel } =
  await import("./AISourcesView");
const {
  buildApiSourceInput,
  buildSubscriptionSourceInput,
  nextTokenVmName,
  subscriptionHostsFrom,
} = await import("./AddAISourceDialog");
const { UnifiedAiSettings } = await import("./UnifiedAiSettings");
const { createDemoAISourcesStore } = await import("../../uno2/aiSourcesClient");
const { uno2QueryKeys } = await import("../../uno2/useUno2Data");
const {
  computerSettingsSearch,
  matchMachineRow,
  parseComputersSettingsTab,
  resolveSelectedComputer,
  UnifiedComputersSettings,
} = await import("./UnifiedComputersSettings");
const { botConnectorsLine } = await import("../settings/ConnectorsSettings");
const { appSettingsTabs, parseAppSettingsTab, UnifiedAppSettings } =
  await import("./UnifiedAppSettings");

const render = (node: ReactNode, client?: QueryClient) =>
  renderToStaticMarkup(
    <QueryClientProvider
      client={client ?? new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      {node}
    </QueryClientProvider>,
  );

async function demoSourcesClient(): Promise<QueryClient> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryData(uno2QueryKeys.aiSources, await createDemoAISourcesStore().getSnapshot());
  return client;
}

/** The order two markers appear in rendered HTML. */
function indexOf(html: string, marker: string): number {
  const index = html.indexOf(marker);
  expect(index, `${marker} is rendered`).toBeGreaterThan(-1);
  return index;
}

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
  primary.id = "env-mac";
  unoKey.value = "";
  boxFlow.stage = null;
  boxFlow.submit.mockReset();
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

describe("Settings → AI: two rails (Work 2.0)", () => {
  it("shows API & Uno AI, then Personal subscription, then routing, then per-computer agents", async () => {
    const html = render(<UnifiedAiSettings />, await demoSourcesClient());

    // Header, tabs and Add source stay.
    expect(html).toContain('data-testid="settings-ai-tabs"');
    expect(html).toContain('data-testid="add-ai-source-btn"');

    const list = indexOf(html, 'data-testid="ai-sources-list-section"');
    const api = indexOf(html, 'data-testid="ai-rail-api"');
    const subscription = indexOf(html, 'data-testid="ai-rail-subscription"');
    const routing = indexOf(html, 'data-testid="ai-sources-policy-section"');
    const agents = indexOf(html, 'data-testid="per-computer-agents-stub"');
    expect(list).toBeLessThan(api);
    expect(api).toBeLessThan(subscription);
    expect(subscription).toBeLessThan(routing);
    expect(routing).toBeLessThan(agents);

    expect(html).toContain("API &amp; Uno AI");
    expect(html).toContain("0 VMs");
    expect(html).toContain(
      "No always-on computer needed — tasks run directly in disposable cloud sandboxes with temporary tokens.",
    );
    expect(html).toContain("Personal subscription");
    expect(html).toContain(
      "Claude or ChatGPT plans on a Sterile Token VM (dedicated IP) or your Mac — zero user code runs here.",
    );
    expect(html).toContain('data-testid="ai-rail-api-add"');
    expect(html).toContain('data-testid="ai-rail-subscription-add"');

    // API rail rows vs subscription rail rows.
    const apiRail = html.slice(api, subscription);
    expect(apiRail).toContain("Personal Ultra");
    expect(apiRail).toContain("Work API key · API key ···k9a2");
    expect(apiRail).toContain("Shared backup");
    expect(apiRail).not.toContain("Work Max");
    const subscriptionRail = html.slice(subscription, routing);
    expect(subscriptionRail).toContain(
      "Work Max · harness-box · Dedicated IP · Sterile · Remote sandbox",
    );
    expect(subscriptionRail).toContain("Personal Pro · MacBook Pro · Cooling down, 14m left");

    for (const role of ["Quick replies", "Coding", "Deep thinking", "Memory"]) {
      expect(html).toContain(role);
    }
    // The balance moved onto the API rail; the agents section doesn't repeat it.
    expect(html).toContain('data-balance="false"');
    expect(html).not.toMatch(/remote_cow|harness_host|oauth_gateway|token_vm/);
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("puts the Uno AI balance on the API rail when the computer has a Uno key", async () => {
    unoKey.value = "uno-key";
    const html = render(<UnifiedAiSettings />, await demoSourcesClient());
    const api = indexOf(html, 'data-testid="ai-rail-api"');
    const balance = indexOf(html, 'data-testid="ai-rail-uno-balance"');
    expect(balance).toBeGreaterThan(api);
    expect(balance).toBeLessThan(indexOf(html, 'data-testid="ai-rail-subscription"'));
  });

  it("shows one quiet empty row per rail with nothing connected", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(uno2QueryKeys.aiSources, {
      sources: [],
      policy: undefined,
    });
    const html = render(<UnifiedAiSettings />, client);
    expect(html).toContain('data-testid="ai-rail-api-empty"');
    expect(html).toContain("No API keys yet");
    expect(html).toContain('data-testid="ai-rail-subscription-empty"');
    expect(html).toContain("No personal subscriptions yet");
    expect(html).toContain("Connect subscription");
  });
});

describe("Add source → two rails", () => {
  it("opens on API key / Uno AI with provider, key, model and roles", () => {
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="source-rail-api"/);
    expect(html).toContain('data-testid="source-rail-subscription"');
    expect(html).toContain("0 VMs · disposable sandboxes");
    expect(html).toContain("Sterile Token VM · dedicated IP, or your Mac");
    for (const label of ["Anthropic", "OpenAI", "Gemini", "OpenRouter", "Uno AI", "Custom"]) {
      expect(html).toContain(`>${label}</option>`);
    }
    expect(html).toContain('placeholder="sk-… (stored encrypted)"');
    expect(html).toContain('type="password"');
    expect(html).toContain("Quick replies");
    expect(html).toContain("Add source");
    expect(html).not.toContain('data-testid="subscription-host-picker"');
    expect(html).not.toMatch(/border-l-\d|[А-Яа-яЁё]/);
  });

  it("opens on Personal subscription: hosts, real sign-in, save for routing", () => {
    const TOKEN_VM_ROW = {
      ...BOX_ROW,
      key: "env-token-vm",
      environmentId: "env-token-vm",
      label: "token-vm",
      status: "online",
      box: { id: 99, name: "token-vm", status: "running", workMachine: true },
    };
    machineRows.rows = [BOX_ROW, MAC_ROW, TOKEN_VM_ROW];
    agentRows.rows = [
      {
        agent: { driver: "claudeAgent", label: "Claude" },
        entry: { driverKind: "claudeAgent" },
        row: { state: "setup", paneKind: "signin", detail: null, canSignOut: false },
      },
    ];
    const html = render(<AddAISourceBody initialRail="subscription" onClose={vi.fn()} />);
    expect(html).toMatch(/aria-checked="true"[^>]*data-testid="source-rail-subscription"/);
    expect(html).toContain(
      "Zero user code runs on your Token VM — bash, builds, and files run in isolated cloud sandboxes.",
    );
    // Dedicated Token VMs first, then Macs, then general cloud computers.
    const tokenVm = indexOf(html, 'data-testid="subscription-host-env-token-vm"');
    const mac = indexOf(html, 'data-testid="subscription-host-env-mac"');
    const generalBox = indexOf(html, 'data-testid="subscription-host-env-box"');
    expect(tokenVm).toBeLessThan(mac);
    expect(mac).toBeLessThan(generalBox);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="subscription-host-env-token-vm"/);
    expect(html).toContain("Sterile Token VM · Dedicated IP");
    expect(html).toContain("Your Mac · Residential IP");
    expect(html).toContain(
      'Office box</span><span class="text-muted-foreground"> · Cloud computer',
    );
    expect(html).toContain('data-testid="subscription-host-create"');
    // Real sign-in for Claude / ChatGPT only.
    expect(html).toContain('data-testid="provider-setup-pane-stub" data-kind="signin"');
    expect(html).toContain('data-testid="signin-provider-claudeAgent"');
    expect(html).toContain('data-testid="signin-provider-codex"');
    expect(html).not.toContain('data-testid="signin-provider-grok"');
    expect(html).toContain("Plan (optional)");
    expect(html).toContain("Save subscription source");
    expect(createSource).not.toHaveBeenCalled();
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("offers a one-click Sterile Token VM when there is no host yet", () => {
    const html = render(<AddAISourceBody initialRail="subscription" onClose={vi.fn()} />);
    expect(html).toMatch(/aria-pressed="true"[^>]*data-testid="subscription-host-create"/);
    expect(html).toContain('data-testid="token-vm-creator"');
    expect(html).toContain('value="token-vm"');
    expect(html).toContain("Create Sterile Token VM");
    expect(html).toContain("Dedicated clean IP · always-on · runs AI auth only");
    expect(html).toContain("Pick a host or create a Token VM first.");
  });

  it("shows live progress while the Token VM is made", () => {
    boxFlow.stage = "starting";
    const html = render(<AddAISourceBody initialRail="subscription" onClose={vi.fn()} />);
    expect(html).toContain("Starting…");
  });

  it("says how to create a Token VM when signed out", () => {
    primary.id = null;
    const html = render(<AddAISourceBody initialRail="subscription" onClose={vi.fn()} />);
    expect(html).toContain('data-testid="token-vm-creator-signed-out"');
    expect(html).toContain(
      "Sign in to your Uno account to create a Sterile Token VM, or pick an existing host above.",
    );
  });

  it("builds an API key source and a subscription source on the picked host", () => {
    expect(
      buildApiSourceInput({
        provider: "openai",
        accountTag: " ",
        apiKey: " sk-1 ",
        defaultModel: "gpt-5.3-codex",
        baseUrl: "https://ignored",
        roles: ["coder"],
      }),
    ).toEqual({
      label: "OpenAI · Personal",
      provider: "openai",
      kind: "api_key",
      account_tag: "personal",
      priority: 10,
      roles: ["coder"],
      default_model: "gpt-5.3-codex",
      api_key: "sk-1",
    });
    expect(
      buildApiSourceInput({
        provider: "custom",
        accountTag: "Work",
        apiKey: "k",
        defaultModel: "m",
        baseUrl: " https://llm.example/v1 ",
        roles: ["voice"],
      }).base_url,
    ).toBe("https://llm.example/v1");

    const [host] = subscriptionHostsFrom([
      {
        id: "env-box",
        name: "token-vm",
        kind: "cloud_vm",
        status: "online",
        protocol: null,
        serverVersion: null,
        detail: "",
        capabilities: [],
        environmentId: "env-box",
        boxId: 42,
        source: "daemon",
      },
    ]);
    expect(
      buildSubscriptionSourceInput({
        driver: "codex",
        accountTag: "Work",
        plan: "Pro",
        roles: ["coder", "deep"],
        host: host!,
      }),
    ).toEqual({
      label: "ChatGPT · Work Pro",
      provider: "openai",
      kind: "harness_host",
      account_tag: "work",
      priority: 10,
      roles: ["coder", "deep"],
      default_model: "gpt-5.3-codex",
      harness_host_box_id: 42,
      computer_id: "env-box",
      harness_host_label: "token-vm",
    });
  });

  it("names a new Token VM without clashing", () => {
    expect(nextTokenVmName([])).toBe("token-vm");
    expect(nextTokenVmName(["Token-VM", "token-vm-2"])).toBe("token-vm-3");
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

  it("keeps General, Appearance, Keyboard, Extensions and Browser on one App page", () => {
    expect(parseAppSettingsTab("appearance")).toBe("appearance");
    expect(parseAppSettingsTab("keyboard")).toBe("keyboard");
    expect(parseAppSettingsTab("extensions")).toBe("extensions");
    expect(parseAppSettingsTab("browser")).toBe("browser");
    expect(parseAppSettingsTab("labs")).toBe("general");
    expect(parseAppSettingsTab(undefined)).toBe("general");
    const ids = (options: Parameters<typeof appSettingsTabs>[0]) =>
      appSettingsTabs(options).map((tab) => tab.id);
    // Extensions is on by default (the `plugins` flag), Browser only with the companion.
    expect(ids({})).toEqual(["general", "appearance", "keyboard", "extensions"]);
    expect(ids({ plugins: false })).toEqual(["general", "appearance", "keyboard"]);
    expect(ids({ plugins: true, browserCompanion: true })).toEqual([
      "general",
      "appearance",
      "keyboard",
      "extensions",
      "browser",
    ]);
    expect(appSettingsTabs().map((tab) => tab.label)).toEqual([
      "General",
      "Appearance",
      "Keyboard",
      "Extensions",
    ]);
  });

  it("shows the look on the Appearance tab", () => {
    const html = render(<UnifiedAppSettings tab="appearance" />);
    expect(html).toContain('data-testid="settings-app-tabs"');
    expect(html).toContain(">Appearance<");
    expect(html).toContain('data-testid="look-section"');
    expect(html).toContain('data-testid="look-customize-sidebar"');
    // Plugins off: no Extensions tab.
    expect(html).not.toContain(">Extensions<");
  });

  it("shows plugins on the Extensions tab, inside the App page", () => {
    flags.plugins = true;
    try {
      const html = render(<UnifiedAppSettings tab="extensions" />);
      expect(html).toContain(">Extensions<");
      expect(html).toContain("Plugins");
      expect(html).not.toContain('data-testid="look-section"');
      // Embedded: one page container (the App page's), not a second one inside it.
      expect(html.match(/max-w-3xl/g)).toHaveLength(1);
    } finally {
      flags.plugins = false;
    }
  });
});
