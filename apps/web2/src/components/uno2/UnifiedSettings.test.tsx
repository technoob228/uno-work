/**
 * Work 2.0 Settings (Pass 4): Account without the link farm, Computers
 * opening the exact computer,
 * Connectors listing live bots, App as one page with tabs. Settings → AI and
 * "Add AI plan" have their own file (UnifiedAiSettings.test.tsx).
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
const turnOnAgent = vi.hoisted(() => ({
  ready: true,
  turningOn: null as string | null,
  turnOn: vi.fn(async () => {}),
}));
const myComputers = vi.hoisted(() => ({ enabled: false }));
/** The one switch (uno2/cloudSession.logic.ts): the old way unless a test says otherwise. */
const cloudWay = vi.hoisted(() => ({
  path: { kind: "legacy" } as
    | { kind: "legacy" }
    | {
        kind: "session";
        session: { state: string; cleanIp: boolean; includedInPlan: boolean; plan: string } | null;
      }
    | null,
  signInEnvironmentId: null as string | null,
}));
const boxFlow = vi.hoisted(() => ({
  stage: null as string | null,
  submit: vi.fn(),
}));

// Settings → AI reads plan limits from every computer (Home's "AI plan limits").
vi.mock("../../planRoom/usePlanComputers", () => ({
  usePlanComputers: () => ({ computers: [], pending: false }),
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
  useMyComputers: () => ({
    enabled: myComputers.enabled,
    computers: [],
    updatedAt: 0,
    settled: true,
  }),
}));

vi.mock("../../environments/settings/serverSettings", () => ({
  useEnvironmentSettings: () => null,
  useEnvironmentProviders: () => [],
  useUpdateEnvironmentSettings: () => ({ updateSettings: vi.fn() }),
  updateEnvironmentSettings: vi.fn(async () => undefined),
  refreshEnvironmentProviders: vi.fn(async () => {}),
}));

vi.mock("../settings/AiProvidersSignIn", () => ({
  useAgentRows: () => agentRows.rows,
  useRecheckWhileSigningIn: () => {},
  useUnoAiKey: () => unoKey.value,
  useTurnOnAgent: (environmentId: string | null) => ({
    turnOn: turnOnAgent.turnOn,
    turningOn: turnOnAgent.turningOn,
    ready: environmentId !== null && turnOnAgent.ready,
  }),
  AiProvidersSignInSection: (props: { showBalance?: boolean }) => (
    <div data-testid="per-computer-agents-stub" data-balance={String(props.showBalance)} />
  ),
}));

vi.mock("../../uno2/useCloudSession", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../uno2/useCloudSession")>();
  const { isInvisibleBaseHost } = await import("../../uno2/useUno2Computers");
  return {
    ...actual,
    useCloudSessionPath: () => ({ path: cloudWay.path, refresh: vi.fn(async () => {}) }),
    useCloudSessionOn: () => cloudWay.path?.kind === "session",
    useInvisibleBaseHost:
      () => (computer: { readonly name: string; readonly isHarnessHost?: boolean | undefined }) =>
        cloudWay.path?.kind === "session"
          ? computer.isHarnessHost === true
          : isInvisibleBaseHost(computer),
    openCloudSessionSignIn: vi.fn(async () => "env-session"),
    closeCloudSessionSignIn: vi.fn(async () => {}),
    closeLeftoverCloudSessionSignIns: vi.fn(async () => {}),
  };
});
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
  accountReachable: () => true,
  balanceQuery: () => ({
    queryKey: ["balance"],
    queryFn: async () => null,
  }),
  subscriptionQuery: () => ({
    queryKey: ["subscription"],
    queryFn: async () => null,
  }),
}));
vi.mock("../settings/SettingsPanels", () => ({
  GeneralSettingsPanel: (props: { part?: string }) => (
    <div data-testid="general-panel-stub" data-part={props.part ?? "all"} />
  ),
  UnoGatewayBalance: () => null,
  ComputerSidebarSettingsRows: () => <div data-testid="computer-sidebar-rows-stub" />,
}));
// Settings → AI → Advanced: the v1 sections it keeps, stubbed to markers.
vi.mock("../settings/DefaultModelRoles", () => ({
  DefaultModelRoles: () => <div data-testid="default-model-roles-stub" />,
}));
vi.mock("../settings/NewChatDefaultsRows", () => ({
  NewChatAccessRow: () => <div data-testid="new-chat-access-stub" />,
  NewChatModelRow: () => <div data-testid="new-chat-model-stub" />,
}));
vi.mock("../settings/AiPlansSection", () => ({
  AiPlansSection: () => <div data-testid="ai-plans-stub" />,
}));
vi.mock("../settings/SkillsSettings", () => ({
  SkillsSettings: () => <div data-testid="skills-stub" />,
}));
vi.mock("../settings/HarnessesSettingsPanel", () => ({
  HarnessesSettingsPanel: () => <div data-testid="harnesses-stub" />,
}));
vi.mock("../settings/AiProviderKeysSection", () => ({
  AiProviderKeysSection: () => <div data-testid="provider-keys-stub" />,
}));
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
// Settings → Computers reads the same live strain as Home's Resources (QA 14.12).
vi.mock("../computer/home/ComputersOverview", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../computer/home/ComputersOverview")>()),
  useLive: (environmentId: string) => ({
    strained: environmentId === "env-mac" ? "disk" : null,
  }),
}));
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
vi.mock("../localComputer/AddComputerPanel", () => ({ AddComputerDialog: () => null }));

// Connectors: the list itself, stubbed — the page passes how it is worded.
vi.mock("../setup/steps/ConnectorsStep", () => ({
  ConnectorsList: (props: { accountLevel?: boolean }) => (
    <div data-testid="connectors-list" data-account-level={String(props.accountLevel === true)} />
  ),
}));

const { AccountSettings } = await import("../settings/AccountSettings");
const {
  computerSettingsSearch,
  matchMachineRow,
  parseComputersSettingsTab,
  resolveSelectedComputer,
  UnifiedComputersSettings,
} = await import("./UnifiedComputersSettings");
const { botConnectorsLine, ConnectorsSettings } = await import("../settings/ConnectorsSettings");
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
  myComputers.enabled = false;
  cloudWay.path = { kind: "legacy" };
  boxFlow.stage = null;
  boxFlow.submit.mockReset();
  turnOnAgent.ready = true;
  turnOnAgent.turningOn = null;
  turnOnAgent.turnOn.mockClear();
});

describe("Settings → Account (Work 2.0)", () => {
  it("has no link farm and one short line under the title", () => {
    const html = render(<AccountSettings />);
    expect(html).toContain("Your Uno account, plan and balance.");
    expect(html).not.toContain("every computer");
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

const TOKEN_VM_ROW = {
  ...BOX_ROW,
  key: "env-token-vm",
  environmentId: "env-token-vm",
  label: "token-vm",
  status: "online",
  box: { id: 99, name: "token-vm", status: "running", workMachine: true },
};

describe("Settings → Computers (Work 2.0)", () => {
  it("Settings → Computers lists every computer by name and drops the sign-in note", () => {
    machineRows.rows = [MAC_ROW, TOKEN_VM_ROW];
    const legacy = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(legacy).toContain("Your AI sign-ins are kept in Uno cloud on their own");
    expect(legacy).not.toContain('aria-label="token-vm options"');
    cloudWay.path = {
      kind: "session",
      session: { state: "ready", cleanIp: true, includedInPlan: true, plan: "Plus" },
    };
    const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(html).not.toContain("Your AI sign-ins are kept in Uno cloud on their own");
  });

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
    // Use and Settings live in each row's ··· (closed here): at most two buttons in sight.
    expect(html).not.toContain('data-testid="computer-settings-env-box"');
    expect(html).toContain('aria-label="Office box options"');
    // A sleeping cloud computer wakes; the active Mac has no "Use" and opens a Terminal.
    expect(html).toContain('data-testid="computer-wake-env-box"');
    expect(html).not.toContain('data-testid="computer-use-env-mac"');
    expect(html).toContain('data-testid="computer-terminal-env-mac"');
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("has one way to connect a computer: no second link, no tab named after one Mac", () => {
    machineRows.rows = [MAC_ROW];
    myComputers.enabled = true;
    const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(html).not.toContain('data-testid="settings-connect-own-computer"');
    expect(html).not.toContain("Connect your own Mac or PC");
    expect(html).not.toContain('data-testid="settings-computers-tabs"');
  });

  it("keeps the sidebar's computer options here, folded (not in App → General)", () => {
    machineRows.rows = [MAC_ROW, BOX_ROW];
    const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(html).toMatch(
      /aria-expanded="false"[^>]*data-testid="settings-computers-sidebar-toggle"/,
    );
    expect(html).not.toContain('data-testid="computer-sidebar-rows-stub"');
  });

  it("says Disk almost full for a computer whose disk is near full, as Home does", () => {
    machineRows.rows = [MAC_ROW, BOX_ROW];
    const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(html).toContain("Disk almost full");
  });

  it("shows the computer named in ?machine= on its own tab, by name", () => {
    machineRows.rows = [MAC_ROW, BOX_ROW];
    const html = render(<UnifiedComputersSettings tab="selected" machine="env-box" />);
    expect(html).toContain('data-testid="settings-selected-computer"');
    // A browser has no "this" or "selected" computer: the tab is the computer's name.
    expect(html).not.toMatch(/selected computer|this computer|this machine/i);
    expect(html).toContain("More for Office box");
    expect(html).toContain('data-testid="selected-computer-cloud-permissions"');
  });
});

describe("Settings → Connectors and App (Work 2.0)", () => {
  it("names a bot's connectors in plain words", () => {
    expect(botConnectorsLine(["gmail", "notion"])).toBe("Gmail & Calendar, Notion");
    expect(botConnectorsLine(["gmail:a@x.io", "google-drive:a@x.io", "gmail:b@y.io"])).toBe(
      "Gmail & Calendar (a@x.io, b@y.io), Google Drive (a@x.io)",
    );
    // The whole app opens every account of it.
    expect(botConnectorsLine(["gmail", "notion"], new Set(["gmail"]))).toBe(
      "Gmail & Calendar (all accounts), Notion",
    );
    expect(botConnectorsLine([])).toBe("No connectors yet");
    expect(botConnectorsLine(undefined)).toBe("No connectors yet");
  });

  it("shows only the account's services on Connectors, nothing about computers", () => {
    myComputers.enabled = true;
    const html = render(<ConnectorsSettings />);
    expect(html).toContain('data-testid="settings-connectors"');
    expect(html).toContain('data-account-level="true"');
    expect(html).not.toContain('data-testid="connectors-where"');
    expect(html).not.toContain('data-testid="connector-my-computer"');
    expect(html).not.toContain("Your own computer");
    expect(html).not.toMatch(/computer/i);
  });

  it("keeps v1 Connectors as it was", () => {
    flags.unoWorkV2 = false;
    const html = render(<ConnectorsSettings />);
    expect(html).toContain('data-testid="connectors-where"');
    expect(html).toContain('data-account-level="false"');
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

  it("shows only what everyone needs on General, the sidebar and chats folded", () => {
    const html = render(<UnifiedAppSettings tab="general" />);
    expect(html).toContain('data-testid="general-panel-stub" data-part="essentials"');
    expect(html).toMatch(/aria-expanded="false"[^>]*data-testid="settings-app-chats-toggle"/);
    expect(html).toContain("Sidebar and chats");
    expect(html).not.toContain('data-part="chats"');
    // Layout and legacy only in dev mode.
    expect(html).not.toContain('data-testid="settings-app-legacy"');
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
