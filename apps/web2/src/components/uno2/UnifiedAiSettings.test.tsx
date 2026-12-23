/**
 * Work 2.0 Settings → AI redone (Misha 14.12): three parts — Your AI, How Uno
 * uses them, Usage — and "Add AI plan" signing in only in the personal cloud
 * session (the Mac only as a quiet second choice in the desktop app).
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const agentRows = vi.hoisted(() => ({ rows: [] as unknown[] }));
const desktop = vi.hoisted(() => ({ on: false }));
const runtime = vi.hoisted(() => ({ byId: {} as Record<string, unknown> }));
/** What the person's own computer said about its sign-ins; null — nothing yet. */
const ownComputer = vi.hoisted(() => ({ config: { providers: [] } as object | null }));
const cloudWay = vi.hoisted(() => ({
  path: { kind: "legacy" } as
    | { kind: "legacy" }
    | {
        kind: "session";
        session: { state: string; cleanIp: boolean; includedInPlan: boolean; plan: string } | null;
      }
    | null,
}));

vi.mock("../../planRoom/usePlanComputers", () => ({
  usePlanComputers: () => ({ computers: [], pending: false }),
}));
vi.mock("@tanstack/react-router", () => ({
  useNavigate: () => vi.fn(),
  useSearch: () => ({}),
  useRouter: () => ({ routesByPath: {} }),
  Link: (props: { children: ReactNode }) => <a>{props.children}</a>,
}));
vi.mock("../../hooks/useFeatureFlags", () => ({
  useFeatureFlag: (key: string) => key === "unoWorkV2",
  useFeatureFlagOverrides: () => ({}),
}));
vi.mock("../../computersLifecycle/desktop", () => ({
  useComputersLifecycleDesktop: () => desktop.on,
}));
vi.mock("../../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: "env-mac", isCloud: false }),
}));
const machineRow = (key: string, label: string, kind: string, box: object | null) => ({
  key,
  label,
  kind,
  status: "online",
  detail: "",
  environmentId: key,
  box,
});
const machineRows = [
  machineRow("env-work", "uno-work", "uno_box", { id: 1, name: "uno-work", status: "running" }),
  machineRow("env-mac", "MacBook", "computer", null),
];
vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => machineRows,
  useMachineLabels: () =>
    new Map([
      ["env-work", "uno-work"],
      ["env-mac", "MacBook"],
    ]),
}));
vi.mock("../../environments/primary", () => ({
  usePrimaryEnvironmentDescriptor: () => null,
  usePrimaryEnvironmentId: () => "env-mac",
  isLoopbackHostname: () => false,
}));
vi.mock("../../rpc/serverState", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useServerConfig: () => ownComputer.config,
}));
vi.mock("../../environments/runtime", () => ({
  useSavedEnvironmentRuntimeStore: (selector: (s: { byId: Record<string, unknown> }) => unknown) =>
    selector({ byId: runtime.byId }),
}));
vi.mock("../../environments/settings/serverSettings", () => ({
  useEnvironmentSettings: () => null,
  useEnvironmentProviders: () => [],
  useUpdateEnvironmentSettings: () => ({ updateSettings: vi.fn() }),
  refreshEnvironmentProviders: vi.fn(async () => {}),
}));
vi.mock("../settings/AiProvidersSignIn", () => ({
  useAgentRows: () => agentRows.rows,
  useRecheckWhileSigningIn: () => {},
  useTurnOnAgent: (environmentId: string | null) => ({
    turnOn: vi.fn(),
    turningOn: null,
    ready: environmentId !== null,
  }),
}));
vi.mock("../../uno2/useCloudSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../uno2/useCloudSession")>()),
  useCloudSessionPath: () => ({ path: cloudWay.path, refresh: vi.fn(async () => {}) }),
  useCloudSessionOn: () => cloudWay.path?.kind === "session",
  openCloudSessionSignIn: vi.fn(async () => "env-session"),
  closeCloudSessionSignIn: vi.fn(async () => {}),
  closeLeftoverCloudSessionSignIns: vi.fn(async () => {}),
}));
vi.mock("../useCreateUnoBoxFlow", () => ({
  useCreateUnoBoxFlow: () => ({
    stage: null,
    error: null,
    clearError: vi.fn(),
    stillStarting: null,
    isPending: false,
    retrying: false,
    submit: vi.fn(),
    retryNow: vi.fn(),
  }),
}));
vi.mock("../settings/AskBeforeRow", () => ({
  AskBeforeSection: () => <div data-testid="ask-before-stub" />,
}));
vi.mock("../harness/useHarnessSetup", () => ({ useHarnessSetup: () => ({}) }));
vi.mock("../chat/ProviderSetupPane", () => ({
  ProviderSetupPane: (props: { kind: string }) => (
    <div data-testid="provider-setup-pane-stub" data-kind={props.kind} />
  ),
}));
vi.mock("../../account/unoAccount", () => ({
  accountTransport: () => "desktop",
  refreshAccountQueries: vi.fn(),
}));
vi.mock("../myuno/myUnoQueries", () => ({
  accountReachable: () => true,
  balanceQuery: () => ({ queryKey: ["balance"], queryFn: async () => null }),
  subscriptionQuery: () => ({ queryKey: ["subscription"], queryFn: async () => null }),
}));

const { UnifiedAiSettings, HowUnoUsesThem } = await import("./UnifiedAiSettings");
const { AddAISourceBody, SignInProviderPanel } = await import("./AISourcesView");
const { canSubmitConnect, buildCloudSessionSourceBody, legacySignInHost } =
  await import("./AddAISourceDialog");
const { uno2QueryKeys } = await import("../../uno2/useUno2Data");
const { DEFAULT_ACCOUNT_AI_PREFS } = await import("../../uno2/aiSetup.logic");
const { useAccountAiPrefsStore } = await import("../../uno2/useAiSetup");

/** What the checker in `bun lint` forbids, here at the level of what is drawn. */
const MACHINE_WORDS =
  /this (machine|computer|mac|device)('s)?|selected (computer|machine)|sign[- ]ins? on|AI provider key|\bVM\b|token-vm/i;
const ROUTING_DUPLICATES =
  /Default routing|Default model|Advanced|Use it for|Chat access|Skills, agents/;

function client(sources: unknown[] = []) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.aiSources, { sources, policy: undefined });
  return queryClient;
}

const render = (node: ReactNode, queryClient = client()) =>
  renderToStaticMarkup(<QueryClientProvider client={queryClient}>{node}</QueryClientProvider>);

/** A computer's provider snapshot with Claude and Gemini signed in (Misha's case). */
function provider(
  driver: string,
  email: string | null,
  models: { slug: string; name: string }[] = [],
) {
  return {
    instanceId: driver,
    driver,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", ...(email ? { email } : {}) },
    checkedAt: "2026-12-14T00:00:00Z",
    version: null,
    models: models.map((model) => ({ ...model, isCustom: false, capabilities: null })),
    slashCommands: [],
    skills: [],
  };
}

const cloudSource = (id: string, label: string, provider: string, tag: string) => ({
  id,
  label,
  provider,
  kind: "harness_host",
  account_tag: tag,
  priority: 10,
  enabled: true,
  roles: ["voice", "coder", "deep"],
  default_model: "",
  base_url: "",
  harness_host_box_id: null,
  host_kind: "token_vm",
  host_state: "ready",
  status: "ready",
  cooldown_until: null,
  last_error: "",
  created_at: "",
  updated_at: "",
});

beforeEach(() => {
  agentRows.rows = [];
  desktop.on = false;
  runtime.byId = {};
  ownComputer.config = { providers: [] };
  cloudWay.path = {
    kind: "session",
    session: { state: "ready", cleanIp: true, includedInPlan: true, plan: "Plus" },
  };
  useAccountAiPrefsStore.setState({ prefs: DEFAULT_ACCOUNT_AI_PREFS });
});

describe("Settings → AI: one screen, four parts", () => {
  it("shows Your AI, How Uno uses them, Permissions and a folded Usage — nothing else", () => {
    const html = render(<UnifiedAiSettings />);
    expect(html).toContain('data-testid="your-ai-section"');
    expect(html).toContain('data-testid="ai-how-uno-uses"');
    expect(html).toContain('data-testid="ask-before-stub"');
    expect(html).toMatch(/aria-expanded="false"[^>]*data-testid="settings-ai-usage-toggle"/);
    expect(html).toContain('data-testid="add-ai-plan-btn"');
    expect(html).not.toMatch(ROUTING_DUPLICATES);
    expect(html).not.toMatch(MACHINE_WORDS);
    expect(html).not.toMatch(/sonnet/i);
    // Uno AI is always a row; nothing else connected: one sentence and Add.
    expect(html).toContain('data-testid="your-ai-uno"');
    expect(html).toContain('data-testid="your-ai-empty"');
  });

  it("lists plans already signed in on the person's computers at once (no Connect needed)", () => {
    runtime.byId = {
      "env-work": {
        serverConfig: {
          providers: [
            provider("claudeAgent", "user@example.com"),
            provider("antigravity", "other@example.com"),
          ],
        },
      },
    };
    const html = render(<UnifiedAiSettings />);
    expect(html).toContain("Claude");
    expect(html).toContain("user@example.com");
    expect(html).toContain("Antigravity");
    expect(html).toContain("Ready · Signed in on uno-work");
    expect(html).not.toContain('data-testid="your-ai-empty"');
    // Picked by Uno: the Claude plan works; talking is each bot's own, not here.
    expect(html).not.toContain("Talks to you");
    expect(html).toContain('aria-label="Does the work: Opus 5.5 · Claude (user@example.com)"');
    // Two plans: one question how to juggle them.
    expect(html).toContain('data-testid="ai-juggle"');
    expect(html).toContain("Best for each job");
    expect(html).toContain("Save limits");
    expect(html).toContain("Prefer one");
  });

  it("shows no plans at all until the account answers, not the Mac's first", () => {
    ownComputer.config = null;
    runtime.byId = {
      "env-mac": { serverConfig: { providers: [provider("antigravity", "me@example.com")] } },
    };
    const waiting = render(
      <UnifiedAiSettings />,
      new QueryClient({ defaultOptions: { queries: { retry: false } } }),
    );
    expect(waiting).toContain('data-testid="your-ai-loading"');
    expect(waiting).not.toContain("me@example.com");
    expect(waiting).not.toContain('data-testid="your-ai-empty"');

    // Answered: a plan that is only on the Mac says so and offers to add it.
    const html = render(<UnifiedAiSettings />);
    expect(html).not.toContain('data-testid="your-ai-loading"');
    expect(html).toContain("On MacBook · bots can use it only through that computer");
    expect(html).toContain("Add for bots");
    expect(html).not.toContain("Ready · Signed in on MacBook");
  });

  it("a computer that is slow to connect holds only the rows it may change", () => {
    runtime.byId = { "env-work": { connectionState: "connecting", serverConfig: null } };
    const html = render(
      <UnifiedAiSettings />,
      client([cloudSource("w", "Claude · Work Max", "anthropic", "work")]),
    );
    // The plan saved on the account is here at once, and what it does for bots.
    expect(html).toContain("Ready · In your cloud session");
    expect(html).toContain('aria-label="Does the work: Opus 5.5 · Claude Max (work)"');
    expect(html).not.toContain('data-testid="your-ai-loading"');
    expect(html).toContain("Still checking uno-work");

    // Nothing saved: "Add it" isn't offered while the computer may have a plan.
    const nothingSaved = render(<UnifiedAiSettings />);
    expect(nothingSaved).toContain('data-testid="your-ai-loading"');
    expect(nothingSaved).not.toContain('data-testid="your-ai-empty"');
  });

  it("one plan: nothing to juggle", () => {
    const html = render(
      <UnifiedAiSettings />,
      client([cloudSource("w", "Claude · Work Max", "anthropic", "work")]),
    );
    expect(html).toContain("Claude Max");
    expect(html).toContain("Ready · In your cloud session");
    expect(html).toContain('aria-label="Does the work: Opus 5.5 · Claude Max (work)"');
    expect(html).not.toContain('data-testid="ai-juggle"');
  });

  it("shows the work rows ready to change at once — no Change button", () => {
    const html = render(<HowUnoUsesThem />);
    expect(html).not.toContain('data-testid="ai-setup-pick-chat"');
    for (const role of ["work", "hard"]) {
      expect(html).toContain(`data-testid="ai-setup-pick-${role}"`);
    }
    expect(html).toContain("Hard problems");
    expect(html).not.toContain('data-testid="ai-setup-change"');
    expect(html).not.toMatch(/>Change</);
  });
});

const SUBMIT_DISABLED = /data-testid="add-ai-source-submit"[^>]*disabled=""/;

describe("Add AI plan: one way in, the personal cloud session", () => {
  it("opens straight on Sign in in the cloud session — no place to pick, no Change", () => {
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain('data-testid="cloud-session-sign-in"');
    expect(html).toContain("Sign in to Claude once. Uno keeps it in your personal cloud session.");
    expect(html).toContain('data-testid="cloud-session-open-sign-in"');
    for (const marker of [
      "subscription-host-picker",
      "subscription-place-change",
      "add-source-keep-on-mac",
    ]) {
      expect(html).not.toContain(`data-testid="${marker}"`);
    }
    expect(html).toContain('data-testid="add-source-use-key"');
    expect(html).toMatch(SUBMIT_DISABLED);
    expect(html).not.toMatch(MACHINE_WORDS);
    expect(html).not.toMatch(/Use it for|Name and use/);
  });

  it("makes the session on the same Sign in when there is none yet", () => {
    cloudWay.path = { kind: "session", session: null };
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain('data-testid="cloud-session-open-sign-in"');
    expect(html).not.toContain(">Set up<");
    expect(html).not.toMatch(MACHINE_WORDS);
  });

  it("says it is starting in a calm line", () => {
    cloudWay.path = {
      kind: "session",
      session: { state: "starting", cleanIp: true, includedInPlan: true, plan: "" },
    };
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain("Starting your cloud session…");
  });

  it("only the desktop app offers to keep the plan on the Mac, quietly", () => {
    desktop.on = true;
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain('data-testid="add-source-keep-on-mac"');
    expect(html).toContain("Keep it on this Mac instead");
  });

  it("the old way: the account's one hidden sign-in place, never another computer", () => {
    cloudWay.path = { kind: "legacy" };
    const html = render(<AddAISourceBody onClose={vi.fn()} />);
    expect(html).toContain('data-testid="cloud-session-legacy-set-up"');
    expect(html).not.toMatch(MACHINE_WORDS);
    expect(
      legacySignInHost([
        { id: "mac", name: "MacBook Pro", capabilities: [], environmentId: "env-mac", boxId: null },
        { id: "tv", name: "token-vm", capabilities: [], environmentId: "env-tv", boxId: 7 },
      ]),
    ).toEqual({ id: "tv", name: "token-vm", environmentId: "env-tv", boxId: 7 });
    expect(
      legacySignInHost([
        { id: "mac", name: "MacBook Pro", capabilities: [], environmentId: "env-mac", boxId: null },
      ]),
    ).toBeNull();
  });

  it("an API key is a quiet way at the bottom, opened straight with 'api'", () => {
    const html = render(<AddAISourceBody onClose={vi.fn()} initialChoice="api" />);
    expect(html).toContain('data-testid="add-source-api"');
    expect(html).toContain("Back to AI plans");
    expect(html).toContain(">Add key<");
    expect(html).not.toMatch(/AI provider key/);
  });

  it("the sign-in itself, once open, names the cloud session, never a computer", () => {
    agentRows.rows = [
      {
        agent: { driver: "claudeAgent", label: "Claude" },
        entry: { driverKind: "claudeAgent", enabled: true },
        row: { state: "setup", paneKind: "signin", detail: null, canSignOut: false },
      },
    ];
    const pane = render(
      <SignInProviderPanel
        environmentId={"env-session" as never}
        drivers={["claudeAgent"]}
        driver="claudeAgent"
      />,
    );
    expect(pane).toContain('data-kind="signin"');
    const nowhere = render(<SignInProviderPanel environmentId={null} />);
    expect(nowhere).not.toMatch(/Computers|MACHINE/);
    expect(nowhere).not.toMatch(MACHINE_WORDS);
  });

  it("saves only what works, and a cloud plan carries no machine id", () => {
    expect(canSubmitConnect({ isApiKey: false, apiKey: "", signedIn: false, busy: false })).toBe(
      false,
    );
    expect(canSubmitConnect({ isApiKey: false, apiKey: "", signedIn: true, busy: false })).toBe(
      true,
    );
    expect(canSubmitConnect({ isApiKey: true, apiKey: "sk", signedIn: false, busy: false })).toBe(
      true,
    );
    const body = buildCloudSessionSourceBody({ driver: "claudeAgent", accountTag: "Work" });
    expect(body).toMatchObject({
      label: "Claude · Work",
      provider: "anthropic",
      account_tag: "work",
    });
    expect(JSON.stringify(body)).not.toMatch(/box|computer_id|harness/);
  });
});
