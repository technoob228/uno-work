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
vi.mock("./ConnectComputerDialog", () => ({ ConnectComputerDialog: () => null }));

// Connectors: the list itself, stubbed — the page passes how it is worded.
vi.mock("../setup/steps/ConnectorsStep", () => ({
  ConnectorsList: (props: { accountLevel?: boolean }) => (
    <div data-testid="connectors-list" data-account-level={String(props.accountLevel === true)} />
  ),
}));

const { AccountSettings } = await import("../settings/AccountSettings");
const { AddAISourceBody, aiSourceKindPostsRecord, SignInProviderPanel } =
  await import("./AISourcesView");
const {
  API_PROVIDERS,
  canSubmitConnect,
  signInCapableHosts,
  signInPanelState,
  buildApiSourceInput,
  buildCloudSessionSourceBody,
  buildSubscriptionSourceInput,
  describeSubscriptionHost,
  nextTokenVmName,
  subscriptionHostsFrom,
  subscriptionPlaceLine,
} = await import("./AddAISourceDialog");
const { aiComputerLabel, UnifiedAiSettings } = await import("./UnifiedAiSettings");
const { createDemoAISourcesStore } = await import("../../uno2/aiSourcesClient");
const { uno2QueryKeys } = await import("../../uno2/useUno2Data");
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
        entry: { driverKind: "claudeAgent", enabled: true },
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
        entry: { driverKind: "claudeAgent", enabled: true },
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

  it("offers Turn on where the agent is off, naming the place (no 'Agents below')", () => {
    const html = render(
      <SignInProviderPanel
        environmentId={"env-mac" as never}
        drivers={["claudeAgent"]}
        driver="claudeAgent"
        placeName="MacBook"
      />,
    );
    expect(html).toContain('data-testid="ai-source-signin-off"');
    expect(html).toContain("Claude is off on MacBook.");
    expect(html).toContain('data-testid="ai-source-signin-turn-on"');
    expect(html).toContain(">Turn on<");
    expect(html).not.toMatch(/Agents below|this computer/);
  });

  it("says Turning on while the agent is being switched on", () => {
    turnOnAgent.turningOn = "claudeAgent";
    const html = render(
      <SignInProviderPanel
        environmentId={"env-mac" as never}
        drivers={["claudeAgent"]}
        driver="claudeAgent"
        placeName="MacBook"
      />,
    );
    expect(html).toContain("Turning on…");
  });

  it("waits for a place that hasn't answered, and offers another one when it is asleep", () => {
    turnOnAgent.ready = false;
    const connecting = render(
      <SignInProviderPanel
        environmentId={"env-box" as never}
        drivers={["claudeAgent"]}
        driver="claudeAgent"
        placeName="Uno cloud"
      />,
    );
    expect(connecting).toContain("Connecting to Uno cloud…");
    const asleep = render(
      <SignInProviderPanel
        environmentId={"env-box" as never}
        drivers={["claudeAgent"]}
        driver="claudeAgent"
        placeName="Office box"
        placeOnline={false}
        onChangePlace={vi.fn()}
      />,
    );
    expect(asleep).toContain("Office box is asleep or offline.");
    expect(asleep).toContain('data-testid="ai-source-signin-elsewhere"');
    expect(asleep).toContain("Choose another place");
  });

  it("ends every sign-in state in a sign-in or one sentence with an action", () => {
    const row = (state: string, paneKind: "install" | "signin" | null) =>
      ({ state, paneKind, detail: "Claude Max" }) as never;
    expect(
      signInPanelState({ environmentId: null, reachable: true, entry: null, row: null }).kind,
    ).toBe("no-computer");
    expect(
      signInPanelState({ environmentId: "e", reachable: false, entry: null, row: null }).kind,
    ).toBe("waiting");
    expect(
      signInPanelState({ environmentId: "e", reachable: true, entry: null, row: null }).kind,
    ).toBe("off");
    expect(
      signInPanelState({
        environmentId: "e",
        reachable: true,
        entry: { enabled: false },
        row: row("none", null),
      }).kind,
    ).toBe("off");
    expect(
      signInPanelState({
        environmentId: "e",
        reachable: true,
        entry: { enabled: true },
        row: row("none", null),
      }).kind,
    ).toBe("blocked");
    expect(
      signInPanelState({
        environmentId: "e",
        reachable: true,
        entry: { enabled: true },
        row: row("setup", "signin"),
      }),
    ).toEqual({ kind: "pane", paneKind: "signin" });
    expect(
      signInPanelState({
        environmentId: "e",
        reachable: true,
        entry: { enabled: true },
        row: row("connected", null),
      }),
    ).toEqual({ kind: "connected", detail: "Claude Max" });
  });
});

/** Words the person must never see on Settings → AI's first level (Misha 14.12). */
const SYSTEM_WORDS =
  /Token VM|Sterile|sandbox|harness|0 VMs|Personal subscription|API &amp; Uno AI|Spark|tier|rail/i;

describe("Settings → AI: one list (Work 2.0)", () => {
  it("shows Your AI with one Connect, a row per account and Advanced folded", async () => {
    const html = render(<UnifiedAiSettings />, await demoSourcesClient());

    expect(html).toContain('data-testid="connect-ai-btn"');
    expect(html).toContain('data-testid="your-ai-section"');
    // No tabs, no computer picker, no rails, no routing, no per-computer sign-ins up top.
    expect(html).not.toContain('data-testid="settings-ai-tabs"');
    expect(html).not.toContain('data-testid="settings-ai-computer"');
    expect(html).not.toContain('data-testid="ai-rail-api"');
    expect(html).not.toContain('data-testid="ai-sources-policy-section"');
    expect(html).not.toContain("Think");
    expect(html).not.toContain('data-testid="per-computer-agents-stub"');
    expect(html).toMatch(/aria-expanded="false"[^>]*data-testid="settings-ai-advanced-toggle"/);

    // Rows: provider · plan, where Uno keeps it, Resting while its limit is out.
    expect(html).toContain("Claude · Work Max");
    expect(html).toContain("Kept in Uno cloud");
    expect(html).toContain("Claude · Personal Pro");
    expect(html).toContain("On MacBook Pro");
    expect(html).toContain("Resting · 14m");
    expect(html).toContain("OpenAI · Work API key");
    expect(html).toContain("API key ···k9a2");
    expect(html).toContain("Gemini · Personal Ultra");
    // Uno AI is a row of its own, with the account's balance.
    expect(html).toContain('data-testid="ai-source-uno"');
    // What Uno tries first is on top.
    expect(indexOf(html, "Personal Ultra")).toBeLessThan(indexOf(html, "Shared backup"));

    expect(html).not.toMatch(SYSTEM_WORDS);
    expect(html).not.toMatch(/remote_cow|harness_host|oauth_gateway|token_vm/);
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
    expect(html).not.toMatch(/border-l-\d|inset 2px 0 0/);
  });

  it("shows only the default model up front in Advanced, the rest in named folded groups", async () => {
    const html = render(<UnifiedAiSettings initialAdvancedOpen />, await demoSourcesClient());
    const advanced = indexOf(html, 'data-testid="settings-ai-advanced-body"');
    expect(indexOf(html, 'data-testid="your-ai-section"')).toBeLessThan(advanced);
    const body = html.slice(advanced);
    expect(body).toContain('data-testid="default-model-roles-stub"');
    for (const [group, title] of [
      ["settings-ai-signins", "Sign-ins on your computer"],
      ["settings-ai-routing", "Default routing"],
      ["settings-ai-plans", "Chat access and plan limits"],
      ["settings-ai-skills", "Skills, agents and keys"],
    ] as const) {
      expect(body).toMatch(new RegExp(`aria-expanded="false"[^>]*data-testid="${group}-toggle"`));
      expect(body).toContain(title);
    }
    // Nothing inside a closed group is mounted.
    for (const marker of [
      "per-computer-agents-stub",
      "ai-sources-policy-section",
      "new-chat-access-stub",
      "ai-plans-stub",
      "skills-stub",
      "harnesses-stub",
      "provider-keys-stub",
    ]) {
      expect(body).not.toContain(`data-testid="${marker}"`);
    }
    expect(body).not.toContain("this computer");
  });

  it("keeps sign-ins per computer, default routing, plans and skills inside the groups", async () => {
    const html = render(
      <UnifiedAiSettings initialAdvancedOpen initialGroupsOpen />,
      await demoSourcesClient(),
    );
    const body = html.slice(indexOf(html, 'data-testid="settings-ai-advanced-body"'));
    // Sign-in and sign-out per CLI, with the computer's Uno AI balance.
    expect(body).toContain('data-testid="per-computer-agents-stub" data-balance="true"');
    // No computer picker up top: another computer is a quiet link in its group.
    expect(body).not.toContain('data-testid="settings-ai-computer"');
    // The account's default routing with its Think levels.
    expect(body).toContain('data-testid="ai-sources-policy-section"');
    for (const role of ["Quick replies", "Coding", "Deep thinking", "Memory"]) {
      expect(body).toContain(role);
    }
    expect(body).toContain("Think");
    for (const marker of [
      "default-model-roles-stub",
      "new-chat-access-stub",
      "ai-plans-stub",
      "skills-stub",
      "harnesses-stub",
      "provider-keys-stub",
    ]) {
      expect(body).toContain(`data-testid="${marker}"`);
    }
  });

  it("names the computer, never 'this computer' in the browser", () => {
    expect(aiComputerLabel({ fromSettings: "Office box", fromMachines: "x", desktop: false })).toBe(
      "Office box",
    );
    expect(
      aiComputerLabel({ fromSettings: undefined, fromMachines: "MacBook", desktop: false }),
    ).toBe("MacBook");
    expect(
      aiComputerLabel({ fromSettings: undefined, fromMachines: undefined, desktop: false }),
    ).toBe("your computer");
    expect(
      aiComputerLabel({ fromSettings: undefined, fromMachines: undefined, desktop: true }),
    ).toBe("this computer");
  });

  it("says one sentence and offers Connect with nothing connected", () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    client.setQueryData(uno2QueryKeys.aiSources, { sources: [], policy: undefined });
    const html = render(<UnifiedAiSettings />, client);
    expect(html).toContain('data-testid="your-ai-empty"');
    expect(html).toContain("Connect your Claude, ChatGPT or Gemini plan, or an API key.");
    expect(html).toContain('data-testid="your-ai-empty-connect"');
    expect(html).not.toMatch(SYSTEM_WORDS);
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
const SIGN_IN_ROW = {
  agent: { driver: "claudeAgent", label: "Claude" },
  entry: { driverKind: "claudeAgent", enabled: true },
  row: { state: "setup", paneKind: "signin", detail: null, canSignOut: false },
};
const SIGNED_IN_ROW = {
  ...SIGN_IN_ROW,
  row: { state: "connected", paneKind: null, detail: "Claude Max", canSignOut: true },
};
const SUBMIT_DISABLED = /data-testid="add-ai-source-submit"[^>]*disabled=""/;

describe("Connect: Claude · ChatGPT · Gemini · API key", () => {
  it("opens on Claude and offers a one-click Set up when there is nowhere to keep it", () => {
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    for (const id of ["claude", "chatgpt", "gemini", "api"]) {
      expect(html).toContain(`data-testid="connect-choice-${id}"`);
    }
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="connect-choice-claude"/);
    // No picker with one choice in it: just the Set up.
    expect(html).not.toContain('data-testid="subscription-host-picker"');
    expect(html).toContain('data-testid="token-vm-creator"');
    expect(html).toContain("First, Uno sets up a private place for it in Uno cloud.");
    expect(html).toContain(">Set up<");
    // The name is picked for the person: no field for it.
    expect(html).not.toContain('aria-label="Token VM name"');
    // Nothing signed in yet: Connect can't save an empty plan.
    expect(html).toContain(">Connect<");
    expect(html).toMatch(SUBMIT_DISABLED);
    expect(html).not.toMatch(SYSTEM_WORDS);
    expect(html).not.toMatch(/Options|Personal|own IP|border-l-\d|[А-Яа-яЁё]/);
  });

  it("picks where to keep a plan itself and says it in one line with Change", () => {
    machineRows.rows = [BOX_ROW, MAC_ROW, TOKEN_VM_ROW];
    agentRows.rows = [SIGN_IN_ROW];
    const html = render(<AddAISourceBody initialChoice="claude" onClose={vi.fn()} />);
    expect(html).toContain("Uno keeps this sign-in in Uno cloud.");
    expect(html).toContain('data-testid="subscription-place-change"');
    // The picker stays folded until Change.
    expect(html).not.toContain('data-testid="subscription-host-picker"');
    // Real sign-in for the chosen plan only.
    expect(html).toContain('data-testid="provider-setup-pane-stub" data-kind="signin"');
    expect(html).not.toContain('data-testid="signin-provider-codex"');
    // Not signed in yet: Connect waits.
    expect(html).toMatch(SUBMIT_DISABLED);
    // The account's name, the plan and its jobs are folded under "Name and use".
    expect(html).toMatch(/aria-expanded="false"[^>]*data-testid="add-source-options-toggle"/);
    expect(html).toContain("Name and use");
    expect(html).not.toContain("Plan (optional)");
    expect(html).not.toContain("Personal");
    expect(createSource).not.toHaveBeenCalled();
    expect(html).not.toMatch(SYSTEM_WORDS);
  });

  it("turns Connect on once the plan is signed in", () => {
    machineRows.rows = [MAC_ROW];
    agentRows.rows = [SIGNED_IN_ROW];
    const html = render(<AddAISourceBody initialChoice="claude" onClose={vi.fn()} />);
    expect(html).toContain("Signed in · Claude Max");
    expect(html).not.toMatch(SUBMIT_DISABLED);
  });

  it("offers Turn on in the dialog when the agent is off on the place", () => {
    machineRows.rows = [MAC_ROW];
    const html = render(<AddAISourceBody initialChoice="claude" onClose={vi.fn()} />);
    expect(html).toContain("Claude is off on MacBook.");
    expect(html).toContain('data-testid="ai-source-signin-turn-on"');
    expect(html).toMatch(SUBMIT_DISABLED);
    expect(html).not.toMatch(/Agents below|this computer/);
  });

  it("signs Gemini in with its own plan", () => {
    machineRows.rows = [MAC_ROW];
    const html = render(<AddAISourceBody initialChoice="gemini" onClose={vi.fn()} />);
    expect(html).toMatch(/aria-selected="true"[^>]*data-testid="connect-choice-gemini"/);
    expect(html).toContain("Antigravity (Gemini) is off on MacBook.");
    expect(html).toContain("Uno keeps this sign-in on MacBook.");
  });

  it("takes an API key with provider, model and key", () => {
    const html = render(<AddAISourceBody initialChoice="api" onClose={vi.fn()} />);
    expect(API_PROVIDERS.map((option) => option.label)).toEqual([
      "Anthropic",
      "OpenAI",
      "Gemini",
      "OpenRouter",
      "Uno AI",
      "Custom",
    ]);
    // One shared Select, not the browser's own.
    expect(html).not.toContain("<select");
    expect(html).toContain('data-testid="aisrc-provider"');
    expect(html).toContain("Anthropic");
    expect(html).toContain('value="claude-opus-5.5"');
    expect(html).not.toMatch(/sonnet/i);
    expect(html).toContain('placeholder="sk-… (stored encrypted)"');
    expect(html).toContain('type="password"');
    expect(html).toContain(">Add key<");
    // No key typed yet.
    expect(html).toMatch(SUBMIT_DISABLED);
    expect(html).not.toContain('data-testid="subscription-host-picker"');
  });

  it("saves only what works: a typed key, or a plan that is signed in", () => {
    const base = { apiKey: "", signedIn: false, busy: false };
    expect(canSubmitConnect({ ...base, isApiKey: true })).toBe(false);
    expect(canSubmitConnect({ ...base, isApiKey: true, apiKey: " sk-1 " })).toBe(true);
    expect(canSubmitConnect({ ...base, isApiKey: false })).toBe(false);
    expect(canSubmitConnect({ ...base, isApiKey: false, signedIn: true })).toBe(true);
    expect(canSubmitConnect({ ...base, isApiKey: false, signedIn: true, busy: true })).toBe(false);
  });

  it("offers only places a sign-in can open on", () => {
    const place = (id: string, environmentId: string | null) => ({
      id,
      name: id,
      kind: "mac" as const,
      environmentId: environmentId as never,
      boxId: null,
    });
    const hosts = signInCapableHosts(
      [place("a", "env-a"), place("helper-mac", null), place("env-active", null)],
      "env-active" as never,
    );
    expect(hosts.map((host) => [host.id, host.environmentId])).toEqual([
      ["a", "env-a"],
      ["env-active", "env-active"],
    ]);
  });

  it("shows live progress while the place is set up", () => {
    boxFlow.stage = "starting";
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain("Starting…");
  });

  it("says how to set up when signed out, with an API key as the way out", () => {
    primary.id = null;
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain('data-testid="token-vm-creator-signed-out"');
    expect(html).toContain("Sign in to your Uno account to keep a plan in Uno cloud.");
    expect(html).toContain('data-testid="token-vm-creator-use-key"');
  });

  describe("the account's personal cloud session (new way)", () => {
    const READY = { state: "ready", cleanIp: true, includedInPlan: true, plan: "Plus" };
    const NO_SYSTEM_WORDS = /\bVM\b|\bmachine\b|\bbox\b|token-vm|this computer/i;

    it("says nothing about a place until the console says which way", () => {
      cloudWay.path = null;
      const html = render(<AddAISourceBody onClose={vi.fn()} />);
      expect(html).toContain('data-testid="cloud-session-checking"');
      expect(html).not.toContain('data-testid="token-vm-creator"');
      expect(html).not.toContain('data-testid="cloud-session-creator"');
      expect(html).toMatch(SUBMIT_DISABLED);
    });

    it("sets up the session through the console, never as a computer", () => {
      cloudWay.path = { kind: "session", session: null };
      const html = render(<AddAISourceBody onClose={vi.fn()} />);
      expect(html).toContain('data-testid="cloud-session-creator"');
      expect(html).toContain("Uno sets up a personal cloud session with clean IP for it.");
      expect(html).toContain(">Set up<");
      expect(html).not.toContain('data-testid="token-vm-creator"');
      expect(boxFlow.submit).not.toHaveBeenCalled();
      expect(html).not.toMatch(SYSTEM_WORDS);
      expect(html).not.toMatch(NO_SYSTEM_WORDS);
    });

    it("keeps the plan in the session first, in the agreed words, with a Sign in", () => {
      cloudWay.path = { kind: "session", session: READY };
      machineRows.rows = [MAC_ROW];
      agentRows.rows = [SIGN_IN_ROW];
      const html = render(<AddAISourceBody onClose={vi.fn()} />);
      expect(html).toContain(
        "Personal cloud session with clean IP (included in Plus) — auth only, your code never runs here",
      );
      expect(html).toContain('data-testid="cloud-session-sign-in"');
      expect(html).toContain("Sign in to Claude in your personal cloud session.");
      // Nothing signed in yet: Connect waits.
      expect(html).toMatch(SUBMIT_DISABLED);
      expect(html).not.toContain('data-testid="provider-setup-pane-stub"');
      expect(html).not.toMatch(NO_SYSTEM_WORDS);
    });

    it("says it is starting in a calm line, with nothing to press", () => {
      cloudWay.path = { kind: "session", session: { ...READY, state: "starting" } };
      const html = render(<AddAISourceBody onClose={vi.fn()} />);
      expect(html).toContain("Starting your cloud session…");
      expect(html).not.toContain('data-testid="cloud-session-open-sign-in"');
    });

    it("on the new way a computer named token-vm is just a computer", () => {
      cloudWay.path = { kind: "session", session: READY };
      const named = [
        {
          id: "env-token-vm",
          name: "token-vm",
          kind: "cloud_vm",
          status: "online",
          protocol: "hand_protocol_v1",
          serverVersion: null,
          detail: "",
          capabilities: ["exec"],
          environmentId: "env-token-vm",
          boxId: 99,
          source: "daemon",
        },
      ] as never;
      expect(subscriptionHostsFrom(named, { byName: false })[0]?.kind).toBe("cloud_vm");
      // The old way keeps reading the name, as before.
      expect(subscriptionHostsFrom(named)[0]?.kind).toBe("token_vm");
    });

    it("saves the plan with no machine id", () => {
      const body = buildCloudSessionSourceBody({
        driver: "claudeAgent",
        accountTag: "",
        plan: "Max",
        roles: ["coder"],
      });
      expect(body).toEqual({
        label: "Claude · Personal Max",
        provider: "anthropic",
        account_tag: "personal",
        roles: ["coder"],
        default_model: "claude-opus-5.5",
      });
      expect(JSON.stringify(body)).not.toMatch(/box|computer_id|harness/);
    });

    it("Settings → Computers lists every computer by name and drops the sign-in note", () => {
      machineRows.rows = [MAC_ROW, TOKEN_VM_ROW];
      const legacy = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
      expect(legacy).toContain("Your AI sign-ins are kept in Uno cloud on their own");
      expect(legacy).not.toContain('aria-label="token-vm options"');
      cloudWay.path = { kind: "session", session: READY };
      const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
      expect(html).not.toContain("Your AI sign-ins are kept in Uno cloud on their own");
    });
  });

  it("names places in plain words", () => {
    expect(describeSubscriptionHost("token_vm")).toBe("Uno cloud");
    expect(describeSubscriptionHost("mac")).toBe("Your Mac");
    expect(subscriptionPlaceLine(null)).toBe(
      "Uno keeps this sign-in in Uno cloud once it is set up.",
    );
    expect(
      subscriptionPlaceLine({
        id: "m",
        name: "Studio",
        kind: "mac",
        environmentId: null,
        boxId: null,
      }),
    ).toBe("Uno keeps this sign-in on Studio.");
  });

  it("builds an API key source and a plan source on the picked place", () => {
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
    expect(
      buildSubscriptionSourceInput({
        driver: "antigravity",
        accountTag: "",
        plan: "",
        roles: ["voice"],
        host: host!,
      }),
    ).toMatchObject({
      label: "Gemini · Personal",
      provider: "gemini",
      default_model: "gemini-3-flash",
    });
    expect(
      buildSubscriptionSourceInput({
        driver: "claudeAgent",
        accountTag: "",
        plan: "Max",
        roles: ["coder"],
        host: host!,
      }).default_model,
    ).toBe("claude-opus-5.5");
  });

  it("names a new place without clashing", () => {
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
    // Use and Settings live in each row's ··· (closed here): at most two buttons in sight.
    expect(html).not.toContain('data-testid="computer-settings-env-box"');
    expect(html).toContain('aria-label="Office box options"');
    // A sleeping cloud computer wakes; the active Mac has no "Use" and opens a Terminal.
    expect(html).toContain('data-testid="computer-wake-env-box"');
    expect(html).not.toContain('data-testid="computer-use-env-mac"');
    expect(html).toContain('data-testid="computer-terminal-env-mac"');
    expect(html).not.toMatch(/[А-Яа-яЁё]/);
  });

  it("offers connecting your own Mac or PC here, once the account has it", () => {
    machineRows.rows = [MAC_ROW];
    expect(render(<UnifiedComputersSettings tab="all" machine={undefined} />)).not.toContain(
      'data-testid="settings-connect-own-computer"',
    );
    myComputers.enabled = true;
    const html = render(<UnifiedComputersSettings tab="all" machine={undefined} />);
    expect(html).toContain('data-testid="settings-connect-own-computer"');
    expect(html).toContain("Connect your own Mac or PC");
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
