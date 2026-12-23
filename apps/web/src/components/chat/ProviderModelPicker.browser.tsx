import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { EnvironmentId } from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { GEMINI_ANTIGRAVITY_DETECTED_MESSAGE } from "@t3tools/shared/agentVersions";
import { page, userEvent } from "vitest/browser";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render } from "vitest-browser-react";

import { ProviderModelPicker } from "./ProviderModelPicker";
import { resetModelPickerFilterStoreForTests } from "./modelPickerFilterState";
import { getCustomModelOptionsByInstance } from "../../modelSelection";
import {
  deriveProviderInstanceEntries,
  sortProviderInstanceEntries,
} from "../../providerInstances";
import type { ModelEsque } from "./providerIconUtils";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  type UnifiedSettings,
} from "@t3tools/contracts/settings";
import { __resetLocalApiForTests } from "../../localApi";

// Install / sign-in RPCs the picker's setup panes call on the primary daemon.
// Hoisted so individual tests can script the job lifecycle.
const providerSetupRpc = vi.hoisted(() => ({
  installStart: vi.fn(),
  installStatus: vi.fn(),
  authStart: vi.fn(),
  authStatus: vi.fn(),
  authSubmitCode: vi.fn(),
}));

// Mock the environments/runtime module to provide a mock primary environment connection
vi.mock("../../environments/runtime", () => {
  const primaryConnection = {
    kind: "primary" as const,
    knownEnvironment: {
      id: "environment-local",
      label: "Local environment",
      source: "manual" as const,
      environmentId: EnvironmentId.make("environment-local"),
      target: {
        httpBaseUrl: "http://localhost:3000",
        wsBaseUrl: "ws://localhost:3000",
      },
    },
    environmentId: EnvironmentId.make("environment-local"),
    client: {
      server: {
        getConfig: vi.fn(),
        updateSettings: vi.fn(),
      },
      providerSetup: providerSetupRpc,
    },
    ensureBootstrapped: async () => undefined,
    reconnect: async () => undefined,
    dispose: async () => undefined,
  };

  return {
    getEnvironmentHttpBaseUrl: () => "http://localhost:3000",
    getSavedEnvironmentRecord: () => null,
    getSavedEnvironmentRuntimeState: () => null,
    hasSavedEnvironmentRegistryHydrated: () => true,
    listSavedEnvironmentRecords: () => [],
    resetSavedEnvironmentRegistryStoreForTests: vi.fn(),
    resetSavedEnvironmentRuntimeStoreForTests: vi.fn(),
    resolveEnvironmentHttpUrl: (_environmentId: unknown, path: string) =>
      new URL(path, "http://localhost:3000").toString(),
    waitForSavedEnvironmentRegistryHydration: async () => undefined,
    addSavedEnvironment: vi.fn(),
    disconnectSavedEnvironment: vi.fn(),
    ensureEnvironmentConnectionBootstrapped: async () => undefined,
    getPrimaryEnvironmentConnection: () => primaryConnection,
    readEnvironmentConnection: () => primaryConnection,
    reconnectSavedEnvironment: vi.fn(),
    removeSavedEnvironment: vi.fn(),
    requireEnvironmentConnection: () => primaryConnection,
    resetEnvironmentServiceForTests: vi.fn(),
    startEnvironmentConnectionService: vi.fn(),
    subscribeEnvironmentConnections: () => () => {},
    useSavedEnvironmentRegistryStore: (
      selector: (state: { byId: Record<string, never> }) => unknown,
    ) => selector({ byId: {} }),
    useSavedEnvironmentRuntimeStore: (
      selector: (state: { byId: Record<string, never> }) => unknown,
    ) => selector({ byId: {} }),
  };
});

function selectDescriptor(
  id: string,
  label: string,
  options: ReadonlyArray<{ id: string; label: string; isDefault?: boolean }>,
) {
  return {
    id,
    label,
    type: "select" as const,
    options: [...options],
    ...(options.find((option) => option.isDefault)?.id
      ? { currentValue: options.find((option) => option.isDefault)?.id }
      : {}),
  };
}

function booleanDescriptor(id: string, label: string) {
  return {
    id,
    label,
    type: "boolean" as const,
  };
}

const TEST_PROVIDERS: ReadonlyArray<ServerProvider> = [
  {
    driver: ProviderDriverKind.make("codex"),
    instanceId: ProviderInstanceId.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "0.116.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date().toISOString(),
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "gpt-5-codex",
        name: "GPT-5 Codex",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            selectDescriptor("reasoningEffort", "Reasoning", [
              { id: "low", label: "low" },
              { id: "medium", label: "medium", isDefault: true },
              { id: "high", label: "high" },
            ]),
            booleanDescriptor("fastMode", "Fast Mode"),
          ],
        }),
      },
      {
        slug: "gpt-5.3-codex",
        name: "GPT-5.3 Codex",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            selectDescriptor("reasoningEffort", "Reasoning", [
              { id: "low", label: "low" },
              { id: "medium", label: "medium", isDefault: true },
              { id: "high", label: "high" },
            ]),
            booleanDescriptor("fastMode", "Fast Mode"),
          ],
        }),
      },
    ],
  },
  {
    driver: ProviderDriverKind.make("claudeAgent"),
    instanceId: ProviderInstanceId.make("claudeAgent"),
    displayName: "Claude",
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date().toISOString(),
    slashCommands: [],
    skills: [],
    models: [
      {
        slug: "claude-opus-4-6",
        name: "Claude Opus 4.6",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            selectDescriptor("effort", "Reasoning", [
              { id: "low", label: "low" },
              { id: "medium", label: "medium", isDefault: true },
              { id: "high", label: "high" },
              { id: "max", label: "max" },
            ]),
            booleanDescriptor("thinking", "Thinking"),
          ],
        }),
      },
      {
        slug: "claude-sonnet-4-6",
        name: "Claude Sonnet 4.6",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            selectDescriptor("effort", "Reasoning", [
              { id: "low", label: "low" },
              { id: "medium", label: "medium", isDefault: true },
              { id: "high", label: "high" },
              { id: "max", label: "max" },
            ]),
            booleanDescriptor("thinking", "Thinking"),
          ],
        }),
      },
      {
        slug: "claude-haiku-4-5",
        name: "Claude Haiku 4.5",
        isCustom: false,
        capabilities: createModelCapabilities({
          optionDescriptors: [
            selectDescriptor("effort", "Reasoning", [
              { id: "low", label: "low" },
              { id: "medium", label: "medium", isDefault: true },
              { id: "high", label: "high" },
            ]),
            booleanDescriptor("thinking", "Thinking"),
          ],
        }),
      },
    ],
  },
];

const CODEX_INSTANCE_ID = ProviderInstanceId.make("codex");
const CLAUDE_INSTANCE_ID = ProviderInstanceId.make("claudeAgent");
const OPENCODE_INSTANCE_ID = ProviderInstanceId.make("opencode");
const UNO_INSTANCE_ID = ProviderInstanceId.make("uno");

function buildCodexProvider(models: ServerProvider["models"]): ServerProvider {
  return {
    driver: ProviderDriverKind.make("codex"),
    instanceId: ProviderInstanceId.make("codex"),
    displayName: "Codex",
    enabled: true,
    installed: true,
    version: "0.116.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date().toISOString(),
    models,
    slashCommands: [],
    skills: [],
  };
}

function buildOpenCodeProvider(models: ServerProvider["models"]): ServerProvider {
  return {
    driver: ProviderDriverKind.make("opencode"),
    instanceId: ProviderInstanceId.make("opencode"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: new Date().toISOString(),
    models,
    slashCommands: [],
    skills: [],
  };
}

/**
 * The picker reads the account's AI status through react-query (useAiStatus).
 * A fresh client per mount, no retries: the status simply stays unknown here.
 */
function withQueryClient(node: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{node}</QueryClientProvider>;
}

async function mountPicker(props: {
  activeInstanceId?: ProviderInstanceId;
  model: string;
  lockedProvider: ProviderDriverKind | null;
  lockedContinuationGroupKey?: string | null;
  providers?: ReadonlyArray<ServerProvider>;
  settings?: UnifiedSettings;
  triggerVariant?: "ghost" | "outline";
}) {
  const host = document.createElement("div");
  document.body.append(host);
  const onInstanceModelChange = vi.fn();
  const providers = props.providers ?? TEST_PROVIDERS;
  const activeInstanceId = props.activeInstanceId ?? CODEX_INSTANCE_ID;
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const renderPicker = (currentProviders: ReadonlyArray<ServerProvider>) => (
    <QueryClientProvider client={queryClient}>
      <ProviderModelPicker
        activeInstanceId={activeInstanceId}
        model={props.model}
        lockedProvider={props.lockedProvider}
        lockedContinuationGroupKey={props.lockedContinuationGroupKey ?? null}
        instanceEntries={sortProviderInstanceEntries(
          deriveProviderInstanceEntries(currentProviders),
        )}
        modelOptionsByInstance={getCustomModelOptionsByInstance(
          props.settings ?? DEFAULT_UNIFIED_SETTINGS,
          currentProviders,
          activeInstanceId,
          props.model,
        )}
        triggerVariant={props.triggerVariant}
        onInstanceModelChange={onInstanceModelChange}
      />
    </QueryClientProvider>
  );
  const screen = await render(renderPicker(providers), { container: host });

  return {
    onInstanceModelChange,
    /** Simulate the daemon re-probing providers (what a finished install triggers). */
    updateProviders: (nextProviders: ReadonlyArray<ServerProvider>) =>
      screen.rerender(renderPicker(nextProviders)),
    // Back-compat alias used by callers that still assert on the old callback
    // name. Delegates to the instance-aware mock so existing expectations work.
    get onProviderModelChange() {
      return onInstanceModelChange;
    },
    cleanup: async () => {
      await screen.unmount();
      host.remove();
    },
  };
}

function getModelPickerListElement() {
  const modelPickerList = document.querySelector<HTMLElement>(".model-picker-list");
  expect(modelPickerList).not.toBeNull();
  return modelPickerList!;
}

function getModelPickerListText() {
  return getModelPickerListElement().textContent ?? "";
}

/** The row's visible name, without the provider named for screen readers. */
function modelNameText(element: Element) {
  const copy = element.cloneNode(true) as Element;
  for (const hidden of copy.querySelectorAll(".sr-only")) hidden.remove();
  return copy.textContent?.trim() ?? "";
}

function getVisibleModelNames() {
  return Array.from(
    getModelPickerListElement().querySelectorAll<HTMLDivElement>("[data-model-picker-model-name]"),
  )
    .map((element) => modelNameText(element))
    .filter((text) => text.length > 0);
}

/** TEST_PROVIDERS with Claude in the given setup state. */
function withClaudeState(overrides: Partial<ServerProvider>): ServerProvider[] {
  return TEST_PROVIDERS.map((provider) =>
    provider.instanceId === CLAUDE_INSTANCE_ID ? { ...provider, ...overrides } : provider,
  );
}

const CLAUDE_NOT_INSTALLED = withClaudeState({
  installed: false,
  version: null,
  status: "error",
  auth: { status: "unknown" },
  models: [],
});

/** TEST_PROVIDERS plus a Gemini CLI that is not installed (T64). */
function withGeminiNotInstalled(message?: string): ServerProvider[] {
  return [
    ...TEST_PROVIDERS,
    {
      driver: ProviderDriverKind.make("gemini"),
      instanceId: ProviderInstanceId.make("gemini"),
      displayName: "Gemini CLI",
      enabled: true,
      installed: false,
      version: null,
      status: "error",
      auth: { status: "unknown" },
      checkedAt: new Date().toISOString(),
      slashCommands: [],
      skills: [],
      models: [],
      ...(message ? { message } : {}),
    } as ServerProvider,
  ];
}

/** VITE_T64_SHOTS=<dir> writes the before/after screenshots for the T64 report. */
const t64ShotDir = import.meta.env.VITE_T64_SHOTS as string | undefined;

const CLAUDE_NEEDS_SIGN_IN = withClaudeState({
  status: "error",
  auth: { status: "unauthenticated" },
});

function getSidebarButton(instanceId: string): HTMLButtonElement {
  const button = document.querySelector<HTMLButtonElement>(
    `button[data-model-picker-provider="${instanceId}"]`,
  );
  expect(button).not.toBeNull();
  return button!;
}

/**
 * Gemini CLI stays off the rail until it is in use (secondaryHarnesses.ts):
 * the search is the way to set it up.
 */
async function openGeminiSetup() {
  expect(getSidebarProviderOrder()).not.toContain("gemini");
  await page.getByPlaceholder("Search models...").fill("gemini");
  await vi.waitFor(() => {
    expect(document.querySelector('[data-model-picker-setup-row="gemini"]')).not.toBeNull();
  });
  // By keyboard: this file loads no styles, and the mouse waits for ever on the
  // full-size blurred Gemini icon while the page is still slow to draw it.
  await userEvent.keyboard("{ArrowDown}");
  await userEvent.keyboard("{Enter}");
}

function getSidebarProviderOrder() {
  return Array.from(document.querySelectorAll<HTMLElement>("[data-model-picker-provider]")).map(
    (element) => element.dataset.modelPickerProvider ?? "",
  );
}

describe("ProviderModelPicker", () => {
  beforeEach(async () => {
    // Reset test environment before each test
    resetModelPickerFilterStoreForTests();
    await __resetLocalApiForTests();
    for (const rpc of Object.values(providerSetupRpc)) {
      rpc.mockReset();
    }
  });

  afterEach(async () => {
    document.body.innerHTML = "";
    resetModelPickerFilterStoreForTests();
    await __resetLocalApiForTests();
  });

  it("shows provider sidebar in unlocked mode", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).not.toContain("GPT-5 Codex"); // the rail names Codex (0.0.155), its models stay out
        expect(text).toContain("Claude");
        expect(text).toContain("Claude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows favorites first in the provider sidebar", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(getSidebarProviderOrder().slice(0, 3)).toEqual([
          "favorites",
          "codex",
          "claudeAgent",
        ]);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("filters models by selected provider in sidebar", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      // Start with Claude models visible
      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).not.toContain("GPT-5 Codex");
        expect(text).toContain("Claude Opus 4.6");
      });

      // Click on Codex provider in sidebar
      await vi.waitFor(() => {
        expect(document.querySelector('[data-model-picker-provider="codex"]')).not.toBeNull();
      });
      await page.getByRole("button", { name: "Codex", exact: true }).click();

      // Now should only show Codex models
      await vi.waitFor(() => {
        const listText = getModelPickerListText();
        expect(listText).toContain("GPT-5 Codex");
        expect(listText).not.toContain("Claude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("uses client model visibility and ordering preferences", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
      settings: {
        ...DEFAULT_UNIFIED_SETTINGS,
        providerModelPreferences: {
          [CLAUDE_INSTANCE_ID]: {
            hiddenModels: ["claude-opus-4-6"],
            modelOrder: ["claude-haiku-4-5", "claude-sonnet-4-6"],
          },
        },
      },
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(getVisibleModelNames()).toEqual(["Claude Haiku 4.5", "Claude Sonnet 4.6"]);
        expect(getModelPickerListText()).not.toContain("Claude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("focuses the search input after selecting a sidebar provider", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(document.querySelector('[data-model-picker-provider="codex"]')).not.toBeNull();
      });
      await page.getByRole("button", { name: "Codex", exact: true }).click();

      await vi.waitFor(() => {
        const searchInput = document.querySelector<HTMLInputElement>(
          'input[placeholder="Search models..."]',
        );
        expect(searchInput).not.toBeNull();
        expect(document.activeElement).toBe(searchInput);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("leaves the search unfocused on a touch screen, so no keyboard covers the list", async () => {
    const realMatchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, "matchMedia").mockImplementation((query: string) => {
      if (query !== "(pointer: coarse)") return realMatchMedia(query);
      return {
        matches: true,
        addEventListener: () => {},
        removeEventListener: () => {},
      } as unknown as MediaQueryList;
    });
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(document.querySelector('[data-model-picker-provider="codex"]')).not.toBeNull();
      });
      await page.getByRole("button", { name: "Codex", exact: true }).click();
      await new Promise((resolve) => window.setTimeout(resolve, 50));

      const searchInput = document.querySelector<HTMLInputElement>(
        'input[placeholder="Search models..."]',
      );
      expect(searchInput).not.toBeNull();
      expect(document.activeElement).not.toBe(searchInput);
    } finally {
      await mounted.cleanup();
      vi.restoreAllMocks();
    }
  });

  it("shows locked provider header and only its models in locked mode", async () => {
    localStorage.setItem(
      "t3code:client-settings:v1",
      JSON.stringify({
        ...DEFAULT_CLIENT_SETTINGS,
        favorites: [
          { provider: "codex", model: "gpt-5-codex" },
          { provider: "claudeAgent", model: "claude-sonnet-4-6" },
        ],
      }),
    );

    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: ProviderDriverKind.make("claudeAgent"),
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        // Should show locked provider label
        expect(text).toContain("Claude");
        expect(getVisibleModelNames()).toEqual([
          "Claude Sonnet 4.6",
          "Claude Opus 4.6",
          "Claude Haiku 4.5",
        ]);
      });
    } finally {
      localStorage.removeItem("t3code:client-settings:v1");
      await mounted.cleanup();
    }
  });

  it("keeps an instance sidebar in locked mode when that provider has multiple instances", async () => {
    const defaultCodexModels: ServerProvider["models"] = [
      {
        slug: "gpt-work",
        name: "GPT Work",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [] }),
      },
    ];
    const personalCodexModels: ServerProvider["models"] = [
      {
        slug: "gpt-personal",
        name: "GPT Personal",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [] }),
      },
    ];
    const isolatedCodexModels: ServerProvider["models"] = [
      {
        slug: "gpt-isolated",
        name: "GPT Isolated",
        isCustom: false,
        capabilities: createModelCapabilities({ optionDescriptors: [] }),
      },
    ];
    const providers: ReadonlyArray<ServerProvider> = [
      {
        ...buildCodexProvider(defaultCodexModels),
        instanceId: "codex" as ProviderInstanceId,
        displayName: "Codex Work",
        accentColor: "#2563eb",
        continuation: { groupKey: "codex:home:/Users/julius/.codex" },
      },
      {
        ...buildCodexProvider(personalCodexModels),
        instanceId: "codex_personal" as ProviderInstanceId,
        displayName: "Codex Personal",
        accentColor: "#dc2626",
        continuation: { groupKey: "codex:home:/Users/julius/.codex" },
      },
      {
        ...buildCodexProvider(isolatedCodexModels),
        instanceId: "codex_isolated" as ProviderInstanceId,
        displayName: "Codex Isolated",
        accentColor: "#16a34a",
        continuation: { groupKey: "codex:home:/Users/julius/.codex_isolated" },
      },
      TEST_PROVIDERS[1]!,
    ];
    const mounted = await mountPicker({
      activeInstanceId: "codex" as ProviderInstanceId,
      model: "gpt-work",
      lockedProvider: ProviderDriverKind.make("codex"),
      lockedContinuationGroupKey: "codex:home:/Users/julius/.codex",
      providers,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(getSidebarProviderOrder()).toEqual(["codex", "codex_personal"]);
        expect(getModelPickerListText()).not.toContain("Codex Isolated");
        expect(
          document.querySelector<HTMLElement>('[data-model-picker-provider="codex_personal"]')
            ?.dataset.providerAccentColor,
        ).toBe("#dc2626");
        expect(getModelPickerListText()).toContain("Codex Work");
        expect(getVisibleModelNames()).toEqual(["GPT Work"]);
      });

      await page.getByRole("button", { name: "Codex Personal" }).click();

      await vi.waitFor(() => {
        expect(getModelPickerListText()).toContain("Codex Personal");
        expect(getVisibleModelNames()).toEqual(["GPT Personal"]);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("falls back to the active provider's first model when props.model belongs to another provider (#1982)", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const onInstanceModelChange = vi.fn();
    const modelOptionsByInstance = new Map<ProviderInstanceId, ReadonlyArray<ModelEsque>>([
      [
        "claudeAgent" as ProviderInstanceId,
        [
          { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
          { slug: "claude-sonnet-4-6", name: "Claude Sonnet 4.6" },
        ],
      ],
      ["codex" as ProviderInstanceId, [{ slug: "gpt-5-codex", name: "GPT-5 Codex" }]],
      ["cursor" as ProviderInstanceId, []],
      ["opencode" as ProviderInstanceId, []],
    ]);
    const instanceEntries = sortProviderInstanceEntries(
      deriveProviderInstanceEntries(TEST_PROVIDERS),
    );
    const screen = await render(
      withQueryClient(
        <ProviderModelPicker
          activeInstanceId={"claudeAgent" as ProviderInstanceId}
          model="gpt-5-codex"
          lockedProvider={null}
          instanceEntries={instanceEntries}
          modelOptionsByInstance={modelOptionsByInstance}
          onInstanceModelChange={onInstanceModelChange}
        />,
      ),
      { container: host },
    );

    try {
      const trigger = document.querySelector<HTMLElement>(
        '[data-chat-provider-model-picker="true"]',
      );
      expect(trigger).not.toBeNull();
      const label = trigger?.textContent ?? "";
      expect(label).not.toContain("gpt-5-codex");
      expect(label).toContain("Claude Opus 4.6");
    } finally {
      await screen.unmount();
      host.remove();
    }
  });

  it("uses the trigger label for locked opencode rows", async () => {
    const providers: ReadonlyArray<ServerProvider> = [
      buildOpenCodeProvider([
        {
          slug: "github-copilot/claude-opus-4.5",
          name: "Claude Opus 4.5",
          subProvider: "GitHub Copilot",
          shortName: "Opus 4.5",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
            ],
          }),
        },
      ]),
    ];
    const mounted = await mountPicker({
      activeInstanceId: OPENCODE_INSTANCE_ID,
      model: "github-copilot/claude-opus-4.5",
      lockedProvider: ProviderDriverKind.make("opencode"),
      providers,
    });

    try {
      await vi.waitFor(() => {
        const trigger = document.querySelector<HTMLElement>(
          '[data-chat-provider-model-picker="true"]',
        );
        expect(trigger?.textContent).toContain("GitHub Copilot");
        expect(trigger?.textContent).toContain("Opus 4.5");
      });

      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(getVisibleModelNames()).toEqual(["GitHub Copilot · Opus 4.5"]);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("searches models by name in flat list", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Claude Opus 4.6");
        expect(text).not.toContain("GPT-5 Codex");
      });

      // Find and type in search box
      const searchInput = page.getByPlaceholder("Search models...");
      await searchInput.fill("claude");

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Claude Opus 4.6");
        expect(text).not.toContain("GPT-5 Codex");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("supports arrow-key navigation in the model picker", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: ProviderDriverKind.make("claudeAgent"),
    });

    try {
      await page.getByRole("button").click();

      const searchInput = page.getByPlaceholder("Search models...");
      await userEvent.click(searchInput);
      await userEvent.keyboard("{ArrowDown}");
      await vi.waitFor(() => {
        const highlightedItem = document.querySelector<HTMLElement>(
          '[data-slot="combobox-item"][data-highlighted]',
        );
        expect(highlightedItem).not.toBeNull();
        expect(highlightedItem?.textContent).toContain("Claude Opus 4.6");
      });
      await userEvent.keyboard("{ArrowDown}");
      await vi.waitFor(() => {
        const highlightedItem = document.querySelector<HTMLElement>(
          '[data-slot="combobox-item"][data-highlighted]',
        );
        expect(highlightedItem).not.toBeNull();
        expect(highlightedItem?.textContent).toContain("Claude Sonnet 4.6");
      });
      await userEvent.keyboard("{Enter}");

      expect(mounted.onProviderModelChange).toHaveBeenCalledWith(
        "claudeAgent",
        "claude-sonnet-4-6",
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("hides the provider sidebar while searching", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(getSidebarProviderOrder().length).toBeGreaterThan(0);
      });

      await page.getByPlaceholder("Search models...").fill("cla");

      await vi.waitFor(() => {
        expect(getSidebarProviderOrder()).toEqual([]);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("closes the picker when escape is pressed in search", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      const searchInput = page.getByPlaceholder("Search models...");
      await searchInput.click();
      const searchInputElement = document.querySelector<HTMLInputElement>(
        'input[placeholder="Search models..."]',
      );
      expect(searchInputElement).not.toBeNull();
      searchInputElement!.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
      );

      await vi.waitFor(() => {
        expect(document.querySelector(".model-picker-list")).toBeNull();
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps Uno capability filters after selecting a model and reopening", async () => {
    const providers: ReadonlyArray<ServerProvider> = [
      {
        driver: ProviderDriverKind.make("uno"),
        instanceId: UNO_INSTANCE_ID,
        displayName: "Uno",
        enabled: true,
        installed: true,
        version: "1.0.0",
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: new Date().toISOString(),
        slashCommands: [],
        skills: [],
        models: [
          {
            slug: "openai/gpt-image-1",
            name: "GPT Image 1",
            subProvider: "openai",
            isCustom: false,
            capabilities: createModelCapabilities({
              optionDescriptors: [],
              metadata: {
                modalities: { input: ["text"], output: ["image"] },
                supports: { tools: false, streaming: false },
                tier: "strong",
              },
            }),
          },
          {
            slug: "openai/gpt-5",
            name: "GPT-5",
            subProvider: "openai",
            isCustom: false,
            capabilities: createModelCapabilities({
              optionDescriptors: [],
              metadata: {
                modalities: { input: ["text"], output: ["text"] },
                supports: { tools: true, streaming: true },
                tier: "frontier",
              },
            }),
          },
        ],
      },
    ];
    const mounted = await mountPicker({
      activeInstanceId: UNO_INSTANCE_ID,
      model: "openai/gpt-5",
      lockedProvider: null,
      providers,
    });

    try {
      await page.getByRole("button").click();
      await page.getByLabelText("Capabilities filter").click();
      await page.getByText("Image generation").click();
      await userEvent.keyboard("{Escape}");

      await vi.waitFor(() => {
        const listText = getModelPickerListText();
        expect(listText).toContain("GPT Image 1");
        expect(listText).not.toContain("GPT-5");
      });

      await page.getByText("GPT Image 1").click();
      await vi.waitFor(() => {
        expect(document.querySelector(".model-picker-list")).toBeNull();
      });

      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(page.getByLabelText("Capabilities filter").element().textContent).toContain(
          "Image generation",
        );
        const listText = getModelPickerListText();
        expect(listText).toContain("GPT Image 1");
        expect(listText).not.toContain("GPT-5");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("searches models by provider name", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Claude Opus 4.6");
        expect(text).not.toContain("GPT-5 Codex");
      });

      // Search by provider name
      const searchInput = page.getByPlaceholder("Search models...");
      await searchInput.fill("codex");

      await vi.waitFor(() => {
        const listText = getModelPickerListText();
        expect(listText).toContain("GPT-5 Codex");
        expect(listText).not.toContain("Claude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("matches fuzzy multi-token queries across provider and model text", async () => {
    const providers: ReadonlyArray<ServerProvider> = [
      buildCodexProvider([
        {
          slug: "gpt-5-codex",
          name: "GPT-5 Codex",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
              booleanDescriptor("fastMode", "Fast Mode"),
            ],
          }),
        },
      ]),
      buildOpenCodeProvider([
        {
          slug: "github-copilot/claude-opus-4.7",
          name: "Claude Opus 4.7",
          subProvider: "GitHub Copilot",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
            ],
          }),
        },
      ]),
    ];
    const mounted = await mountPicker({
      activeInstanceId: OPENCODE_INSTANCE_ID,
      model: "github-copilot/claude-opus-4.7",
      lockedProvider: null,
      providers,
    });

    try {
      await page.getByRole("button").click();
      await page.getByPlaceholder("Search models...").fill("coplt op");

      await vi.waitFor(() => {
        const listText = getModelPickerListText();
        expect(listText).toContain("Claude Opus 4.7");
        expect(listText).not.toContain("GPT-5 Codex");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("renders each search result with its own provider branding", async () => {
    const providers: ReadonlyArray<ServerProvider> = [
      buildOpenCodeProvider([
        {
          slug: "github-copilot/claude-opus-4.7",
          name: "Claude Opus 4.7",
          subProvider: "GitHub Copilot",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
            ],
          }),
        },
      ]),
      {
        ...TEST_PROVIDERS[1]!,
        models: [
          {
            slug: "claude-opus-4-6",
            name: "Claude Opus 4.6",
            isCustom: false,
            capabilities: createModelCapabilities({
              optionDescriptors: [
                selectDescriptor("effort", "Reasoning", [
                  { id: "low", label: "low" },
                  { id: "medium", label: "medium", isDefault: true },
                  { id: "high", label: "high" },
                  { id: "max", label: "max" },
                ]),
                booleanDescriptor("thinking", "Thinking"),
              ],
            }),
          },
        ],
      },
    ];
    const mounted = await mountPicker({
      activeInstanceId: OPENCODE_INSTANCE_ID,
      model: "github-copilot/claude-opus-4.7",
      lockedProvider: null,
      providers,
    });

    try {
      await page.getByRole("button").click();
      await page.getByPlaceholder("Search models...").fill("opus");

      await vi.waitFor(() => {
        const listText = getModelPickerListText();
        // Upstream's one-line row: the name, then the sub-provider as muted trailing text.
        expect(listText).toContain("GitHub Copilot");
        expect(listText).toContain("Claude");
        expect(listText).not.toContain("OpenCodeClaude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("toggles favorite stars when clicked", async () => {
    localStorage.removeItem("t3code:client-settings:v1");

    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Claude Opus 4.6");
      });

      const getFirstStarButton = () => {
        const starButton = document.querySelector<HTMLButtonElement>(
          'button[aria-label*="favorites"]',
        );
        expect(starButton).not.toBeNull();
        return starButton!;
      };

      const firstStar = getFirstStarButton();
      const initialAriaLabel = firstStar.getAttribute("aria-label");
      expect(
        initialAriaLabel === "Add to favorites" || initialAriaLabel === "Remove from favorites",
      ).toBe(true);

      await page.getByRole("button", { name: initialAriaLabel! }).first().click();

      const expectedAriaLabel =
        initialAriaLabel === "Add to favorites" ? "Remove from favorites" : "Add to favorites";

      await vi.waitFor(() => {
        expect(getFirstStarButton().getAttribute("aria-label")).toBe(expectedAriaLabel);
      });
    } finally {
      await mounted.cleanup();
      localStorage.removeItem("t3code:client-settings:v1");
    }
  });

  it("does not duplicate favorited models across favorites and all models sections", async () => {
    localStorage.removeItem("t3code:client-settings:v1");

    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Claude Opus 4.6");
      });

      const favoriteButton = page.getByRole("button", {
        name: "Add to favorites",
      });
      await favoriteButton.first().click();

      await vi.waitFor(async () => {
        const favoritedModelRows = Array.from(
          getModelPickerListElement().querySelectorAll<HTMLDivElement>(
            "[data-model-picker-model-name]",
          ),
        ).filter((element) => modelNameText(element) === "Claude Opus 4.6");
        expect(favoritedModelRows.length).toBe(1);
      });
    } finally {
      await mounted.cleanup();
      localStorage.removeItem("t3code:client-settings:v1");
    }
  });

  it("shows favorited models first within the selected provider list", async () => {
    localStorage.setItem(
      "t3code:client-settings:v1",
      JSON.stringify({
        ...DEFAULT_CLIENT_SETTINGS,
        favorites: [{ provider: "codex", model: "gpt-5.3-codex" }],
      }),
    );

    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
    });

    try {
      await page.getByRole("button").click();
      await page.getByRole("button", { name: "Codex", exact: true }).click();

      await vi.waitFor(() => {
        expect(getVisibleModelNames().slice(0, 2)).toEqual(["GPT-5.3 Codex", "GPT-5 Codex"]);
      });
    } finally {
      await mounted.cleanup();
      localStorage.removeItem("t3code:client-settings:v1");
    }
  });

  it("dispatches callback with correct provider and model when selected", async () => {
    const mounted = await mountPicker({
      activeInstanceId: CLAUDE_INSTANCE_ID,
      model: "claude-opus-4-6",
      lockedProvider: ProviderDriverKind.make("claudeAgent"),
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Claude Sonnet 4.6");
      });

      // Click on a model
      const modelRow = page.getByText("Claude Sonnet 4.6").first();
      await modelRow.click();

      // Verify callback was called with correct values
      expect(mounted.onProviderModelChange).toHaveBeenCalledWith(
        "claudeAgent",
        "claude-sonnet-4-6",
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("only shows codex spark when the server reports it", async () => {
    const providersWithoutSpark: ReadonlyArray<ServerProvider> = [
      buildCodexProvider([
        {
          slug: "gpt-5.3-codex",
          name: "GPT-5.3 Codex",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
              booleanDescriptor("fastMode", "Fast Mode"),
            ],
          }),
        },
      ]),
      TEST_PROVIDERS[1]!,
    ];
    const providersWithSpark: ReadonlyArray<ServerProvider> = [
      buildCodexProvider([
        {
          slug: "gpt-5.3-codex",
          name: "GPT-5.3 Codex",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
              booleanDescriptor("fastMode", "Fast Mode"),
            ],
          }),
        },
        {
          slug: "gpt-5.3-codex-spark",
          name: "GPT-5.3 Codex Spark",
          isCustom: false,
          capabilities: createModelCapabilities({
            optionDescriptors: [
              selectDescriptor("reasoningEffort", "Reasoning", [
                { id: "low", label: "low" },
                { id: "medium", label: "medium", isDefault: true },
                { id: "high", label: "high" },
              ]),
              booleanDescriptor("fastMode", "Fast Mode"),
            ],
          }),
        },
      ]),
      TEST_PROVIDERS[1]!,
    ];

    const hidden = await mountPicker({
      model: "gpt-5.3-codex",
      lockedProvider: null,
      providers: providersWithoutSpark,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("GPT-5.3 Codex");
        expect(text).not.toContain("GPT-5.3 Codex Spark");
      });
    } finally {
      await hidden.cleanup();
    }

    const visible = await mountPicker({
      model: "gpt-5.3-codex",
      lockedProvider: null,
      providers: providersWithSpark,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        expect(document.body.textContent ?? "").toContain("GPT-5.3 Codex Spark");
      });
    } finally {
      await visible.cleanup();
    }
  });

  it("shows disabled providers grayed out in sidebar", async () => {
    const disabledProviders = TEST_PROVIDERS.slice();
    const claudeIndex = disabledProviders.findIndex(
      (provider) => provider.instanceId === ProviderInstanceId.make("claudeAgent"),
    );
    if (claudeIndex >= 0) {
      const claudeProvider = disabledProviders[claudeIndex]!;
      disabledProviders[claudeIndex] = {
        ...claudeProvider,
        enabled: false,
        status: "disabled",
      };
    }

    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: disabledProviders,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("GPT-5 Codex");
        // Disabled provider should not have its models shown
        expect(text).not.toContain("Claude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("keeps a not-installed agent clickable and shows its install pane", async () => {
    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: CLAUDE_NOT_INSTALLED,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const claude = getSidebarButton("claudeAgent");
        expect(claude.disabled).toBe(false);
        expect(claude.dataset.modelPickerProviderState).toBe("Not installed");
        expect(claude.getAttribute("aria-label")).toBe("Claude, not installed");
      });

      await userEvent.click(getSidebarButton("claudeAgent"));

      await vi.waitFor(() => {
        const pane = document.querySelector<HTMLElement>('[data-model-picker-pane="install"]');
        expect(pane).not.toBeNull();
        expect(pane?.textContent).toContain("Install Claude on this computer");
        expect(pane?.textContent).toContain("no terminal");
        expect(document.body.textContent).not.toContain("No models found");
      });
      await expect
        .element(page.getByRole("button", { name: "Install", exact: true }))
        .toBeVisible();
      // Search still works from the pane: the input keeps focus.
      expect(document.activeElement).toBe(
        document.querySelector<HTMLInputElement>('input[placeholder="Search models..."]'),
      );
    } finally {
      await mounted.cleanup();
    }
  });

  it("runs the install in the pane and switches to the model list once the agent is ready", async () => {
    providerSetupRpc.installStart.mockResolvedValue({ jobId: "job-1" });
    providerSetupRpc.installStatus.mockResolvedValue({
      jobId: "job-1",
      driver: "claudeAgent",
      state: "running",
      log: "npm warn deprecated\nadded 12 packages",
      command: "npm install -g @anthropic-ai/claude-code",
    });

    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: CLAUDE_NOT_INSTALLED,
    });

    try {
      await page.getByRole("button").click();
      await userEvent.click(getSidebarButton("claudeAgent"));
      await page.getByRole("button", { name: "Install", exact: true }).click();

      // The first status poll lands a second after the job starts.
      await vi.waitFor(
        () => {
          expect(providerSetupRpc.installStart).toHaveBeenCalledWith({ driver: "claudeAgent" });
          const pane = document.querySelector<HTMLElement>('[data-model-picker-pane="install"]');
          expect(pane?.textContent).toContain("Installing…");
          // Last log line, not the whole log.
          expect(pane?.textContent).toContain("added 12 packages");
          expect(getSidebarButton("claudeAgent").dataset.modelPickerProviderState).toBe(
            "Installing…",
          );
        },
        { timeout: 5_000 },
      );
      await expect.element(page.getByRole("button", { name: "Show log" })).toBeVisible();

      providerSetupRpc.installStatus.mockResolvedValue({
        jobId: "job-1",
        driver: "claudeAgent",
        state: "succeeded",
        log: "added 12 packages",
        command: "npm install -g @anthropic-ai/claude-code",
      });
      await vi.waitFor(
        () => {
          expect(document.body.textContent).toContain("Installed. Loading models…");
        },
        { timeout: 5_000 },
      );

      // The daemon re-probes providers; Claude now reports installed + signed in.
      await mounted.updateProviders(TEST_PROVIDERS);

      await vi.waitFor(() => {
        expect(document.querySelector('[data-model-picker-pane="install"]')).toBeNull();
        expect(getVisibleModelNames()).toEqual([
          "Claude Opus 4.6",
          "Claude Sonnet 4.6",
          "Claude Haiku 4.5",
        ]);
        expect(getSidebarButton("claudeAgent").dataset.modelPickerProviderState).toBeUndefined();
      });
      // Focus returns to the search box so the new list is keyboard-ready.
      const searchInput = document.querySelector<HTMLInputElement>(
        'input[placeholder="Search models..."]',
      );
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(searchInput);
      });
      await userEvent.keyboard("{ArrowDown}");
      await vi.waitFor(() => {
        const highlighted = document.querySelector<HTMLElement>(
          '[data-slot="combobox-item"][data-highlighted]',
        );
        expect(highlighted?.textContent).toContain("Claude Opus 4.6");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows the error with Retry and the log when the install fails", async () => {
    providerSetupRpc.installStart.mockResolvedValue({ jobId: "job-2" });
    providerSetupRpc.installStatus.mockResolvedValue({
      jobId: "job-2",
      driver: "claudeAgent",
      state: "failed",
      log: "npm ERR! EACCES",
      command: "npm install -g @anthropic-ai/claude-code",
      error: "npm exited with code 1.",
    });

    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: CLAUDE_NOT_INSTALLED,
    });

    try {
      await page.getByRole("button").click();
      await userEvent.click(getSidebarButton("claudeAgent"));
      await page.getByRole("button", { name: "Install", exact: true }).click();

      await vi.waitFor(
        () => {
          const pane = document.querySelector<HTMLElement>('[data-model-picker-pane="install"]');
          expect(pane?.textContent).toContain("npm exited with code 1.");
        },
        { timeout: 5_000 },
      );
      await expect.element(page.getByRole("button", { name: "Retry" })).toBeVisible();
      await page.getByRole("button", { name: "Show log" }).click();
      await vi.waitFor(() => {
        expect(document.body.textContent).toContain("npm ERR! EACCES");
      });

      await page.getByRole("button", { name: "Retry" }).click();
      await vi.waitFor(() => {
        expect(providerSetupRpc.installStart).toHaveBeenCalledTimes(2);
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("without Node.js, the failed install says what to do: copy command, guide, Check again (T64)", async () => {
    providerSetupRpc.installStart.mockResolvedValue({ jobId: "job-3" });
    providerSetupRpc.installStatus.mockResolvedValue({
      jobId: "job-3",
      driver: "gemini",
      state: "failed",
      log: "Node.js was not found here: getting Node.js 24.22.3 for Uno Work from nodejs.org…\nCould not reach nodejs.org (fetch failed).\n",
      command: "Get Node.js for Uno Work",
      error: "Gemini CLI needs Node.js, and this Mac doesn't have it yet.",
      help: {
        title: "Gemini CLI needs Node.js, and this Mac doesn't have it yet.",
        detail: "Uno Work tried to download Node.js but could not reach nodejs.org.",
        command: "brew install gemini-cli",
        commandNote: "Paste it into Terminal, then press Check again.",
        docsUrl: "https://geminicli.com/docs/get-started/installation/",
        docsLabel: "Gemini CLI install guide",
      },
    });

    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: withGeminiNotInstalled(),
    });

    try {
      await page.getByRole("button").click();
      await openGeminiSetup();
      const pane = () =>
        document.querySelector<HTMLElement>('[data-model-picker-pane="install"]')?.textContent ??
        "";
      await vi.waitFor(() => {
        expect(pane()).toContain("Google's official open-source command-line agent");
      });
      if (t64ShotDir) await page.screenshot({ path: `${t64ShotDir}/after-0-gemini-install.png` });
      await page.getByRole("button", { name: "Install", exact: true }).click();

      await vi.waitFor(
        () => {
          expect(pane()).toContain("Gemini CLI needs Node.js, and this Mac doesn't have it yet.");
        },
        { timeout: 5_000 },
      );
      expect(pane()).not.toContain("PATH");
      expect(pane()).toContain("brew install gemini-cli");
      await expect
        .element(page.getByRole("link", { name: /Gemini CLI install guide/ }))
        .toBeVisible();
      if (t64ShotDir) await page.screenshot({ path: `${t64ShotDir}/after-1-no-node-card.png` });

      const writeText = vi.fn(async (_text: string) => {});
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      await page.getByRole("button", { name: "Copy command" }).click();
      await vi.waitFor(() => {
        expect(writeText).toHaveBeenCalledWith("brew install gemini-cli");
      });

      await page.getByRole("button", { name: "Try install again" }).click();
      await vi.waitFor(() => {
        expect(providerSetupRpc.installStart).toHaveBeenCalledTimes(2);
      });
      await vi.waitFor(
        () => {
          expect(pane()).toContain("Check again");
        },
        { timeout: 5_000 },
      );
      await page.getByRole("button", { name: "Check again" }).click();
      await vi.waitFor(() => {
        expect(pane()).not.toContain("needs Node.js");
        expect(pane()).toContain("Install");
      });
    } finally {
      await mounted.cleanup();
    }
  });

  it("points to Antigravity when it is already on the Mac (T64)", async () => {
    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: withGeminiNotInstalled(GEMINI_ANTIGRAVITY_DETECTED_MESSAGE),
    });
    try {
      await page.getByRole("button").click();
      await openGeminiSetup();
      await vi.waitFor(() => {
        expect(document.querySelector("[data-gemini-antigravity]")?.textContent).toBe(
          GEMINI_ANTIGRAVITY_DETECTED_MESSAGE,
        );
      });
      if (t64ShotDir) await page.screenshot({ path: `${t64ShotDir}/after-2-antigravity.png` });
    } finally {
      await mounted.cleanup();
    }
  });

  it("shows the sign-in pane inline for an installed agent without an account", async () => {
    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: CLAUDE_NEEDS_SIGN_IN,
    });

    try {
      await page.getByRole("button").click();

      await vi.waitFor(() => {
        const claude = getSidebarButton("claudeAgent");
        expect(claude.disabled).toBe(false);
        expect(claude.dataset.modelPickerProviderState).toBe("Sign in needed");
      });
      await userEvent.click(getSidebarButton("claudeAgent"));

      await vi.waitFor(() => {
        const pane = document.querySelector<HTMLElement>('[data-model-picker-pane="signin"]');
        expect(pane).not.toBeNull();
        expect(pane?.textContent).toContain("Use your own Claude account, or an API key.");
        expect(pane?.textContent).toContain("Or use an API key");
        expect(getModelPickerListText()).not.toContain("Claude Opus 4.6");
      });
      await expect
        .element(page.getByRole("button", { name: "Sign in with your account" }))
        .toBeVisible();
      // No dialog: the controls live in the picker itself.
      expect(document.body.textContent).not.toContain("Sign in to Claude");
    } finally {
      await mounted.cleanup();
    }
  });

  it("finds a not-installed agent by name in search and opens its install pane with the keyboard", async () => {
    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      providers: CLAUDE_NOT_INSTALLED,
    });

    try {
      await page.getByRole("button").click();
      await page.getByPlaceholder("Search models...").fill("claude");

      await vi.waitFor(() => {
        const row = document.querySelector<HTMLElement>(
          '[data-model-picker-setup-row="claudeAgent"]',
        );
        expect(row).not.toBeNull();
        expect(row?.textContent).toContain("Claude");
        expect(row?.textContent).toContain("Not installed");
        expect(document.body.textContent).not.toContain("No models found");
      });

      await userEvent.keyboard("{ArrowDown}");
      await userEvent.keyboard("{Enter}");

      await vi.waitFor(() => {
        expect(document.querySelector('[data-model-picker-pane="install"]')).not.toBeNull();
        expect(
          document.querySelector<HTMLInputElement>('input[placeholder="Search models..."]')?.value,
        ).toBe("");
        expect(getSidebarProviderOrder()).toContain("claudeAgent");
      });
      expect(mounted.onInstanceModelChange).not.toHaveBeenCalled();
    } finally {
      await mounted.cleanup();
    }
  });

  it("accepts outline trigger styling", async () => {
    const mounted = await mountPicker({
      model: "gpt-5-codex",
      lockedProvider: null,
      triggerVariant: "outline",
    });

    try {
      const button = document.querySelector("button");
      if (!(button instanceof HTMLButtonElement)) {
        throw new Error("Expected picker trigger button to be rendered.");
      }
      expect(button.className).toContain("border-input");
      expect(button.className).toContain("bg-popover");
    } finally {
      await mounted.cleanup();
    }
  });
});
