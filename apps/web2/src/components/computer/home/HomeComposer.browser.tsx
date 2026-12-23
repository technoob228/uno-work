import "../../../index.css";

import {
  EnvironmentId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { render } from "vitest-browser-react";

import { useComposerDraftStore } from "../../../composerDraftStore";
import { useComposerStashStore } from "../../../composerStashStore";
import { isMacPlatform } from "../../../lib/utils";
import { reloadLosesWork } from "../../../reloadHold";

/**
 * Cap walkthrough 28.10, P2 (Misha): "after signing in to our Claude, Home
 * shows a white box with a few buttons, but I can't pick a model or the
 * reasoning. Why can't I pick?" The newcomer's first screen (`minimal`) hid
 * both. It shows them now — and with the person's Claude plan signed in,
 * Claude is what's picked.
 */

const providers = vi.hoisted(() => ({ list: [] as ServerProvider[] }));

vi.mock("../../../environments/runtime", () => {
  const primaryConnection = {
    kind: "primary" as const,
    environmentId: EnvironmentId.make("environment-local"),
    client: { server: { getConfig: vi.fn(), updateSettings: vi.fn() }, providerSetup: {} },
    ensureBootstrapped: async () => undefined,
    reconnect: async () => undefined,
    dispose: async () => undefined,
  };
  return {
    getEnvironmentHttpBaseUrl: () => "http://localhost:3000",
    resetSavedEnvironmentRegistryStoreForTests: vi.fn(),
    resetSavedEnvironmentRuntimeStoreForTests: vi.fn(),
    resetEnvironmentServiceForTests: vi.fn(),
    startEnvironmentConnectionService: vi.fn(),
    addSavedEnvironment: vi.fn(),
    connectDesktopSshEnvironment: vi.fn(),
    disconnectSavedEnvironment: vi.fn(),
    reconnectSavedEnvironment: vi.fn(),
    removeSavedEnvironment: vi.fn(),
    getSavedEnvironmentRecord: () => null,
    getSavedEnvironmentRuntimeState: () => null,
    hasSavedEnvironmentRegistryHydrated: () => true,
    listSavedEnvironmentRecords: () => [],
    resolveEnvironmentHttpUrl: (_environmentId: unknown, path: string) =>
      new URL(path, "http://localhost:3000").toString(),
    waitForSavedEnvironmentRegistryHydration: async () => undefined,
    ensureEnvironmentConnectionBootstrapped: async () => undefined,
    getPrimaryEnvironmentConnection: () => primaryConnection,
    readEnvironmentConnection: () => primaryConnection,
    requireEnvironmentConnection: () => primaryConnection,
    subscribeEnvironmentConnections: () => () => {},
    useSavedEnvironmentRegistryStore: (
      selector: (state: { byId: Record<string, never> }) => unknown,
    ) => selector({ byId: {} }),
    useSavedEnvironmentRuntimeStore: (
      selector: (state: { byId: Record<string, never> }) => unknown,
    ) => selector({ byId: {} }),
  };
});

vi.mock("../../../environments/settings/serverSettings", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useEnvironmentProviders: () => providers.list,
}));

// Not someone who came for their own agent: the plain rule applies.
vi.mock("./useOwnAgentStart", () => ({ useOwnAgentStart: () => null }));

const { HomeComposer } = await import("./HomeComposer");

const reasoning = createModelCapabilities({
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "low", label: "Low" },
        { id: "high", label: "High", isDefault: true },
        { id: "ultrathink", label: "Ultrathink" },
      ],
      currentValue: "high",
      promptInjectedValues: ["ultrathink"],
    },
  ],
});

function harness(input: {
  readonly id: string;
  readonly name: string;
  readonly auth: ServerProvider["auth"];
  readonly models: ReadonlyArray<{ slug: string; name: string }>;
}): ServerProvider {
  return {
    driver: ProviderDriverKind.make(input.id),
    instanceId: ProviderInstanceId.make(input.id),
    displayName: input.name,
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: input.auth,
    checkedAt: new Date().toISOString(),
    slashCommands: [],
    skills: [],
    models: input.models.map((model) => ({
      ...model,
      isCustom: false,
      capabilities: reasoning,
    })),
  };
}

const uno = harness({
  id: "uno",
  name: "Uno",
  auth: { status: "authenticated" },
  models: [{ slug: "uno/smart", name: "Smart" }],
});
const claudeWith = (auth: ServerProvider["auth"]) =>
  harness({
    id: "claudeAgent",
    name: "Claude",
    auth,
    models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
  });

async function mountFirstScreen() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <HomeComposer
        environmentId={EnvironmentId.make("environment-local")}
        starters={[]}
        onStart={vi.fn()}
        minimal
        placeholder="Describe it in your own words…"
      />
    </QueryClientProvider>,
  );
}

async function mountHome(onStart = vi.fn(async () => undefined)) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const screen = await render(
    <QueryClientProvider client={client}>
      <HomeComposer
        environmentId={EnvironmentId.make("environment-local")}
        starters={[]}
        onStart={onStart}
      />
    </QueryClientProvider>,
  );
  return { screen, onStart, box: screen.getByTestId("home-composer") };
}

const MOD = isMacPlatform(navigator.platform) ? "Meta" : "Control";
const withMod = (key: string) => userEvent.keyboard(`{${MOD}>}${key}{/${MOD}}`);

afterEach(() => {
  document.body.innerHTML = "";
  useComposerStashStore.setState({ entries: [] });
  // A level picked in one test is a sticky pick; the next test starts without it.
  useComposerDraftStore.setState({
    stickyModelSelectionByProvider: {},
    stickyActiveProvider: null,
  });
});

describe("Home's first screen after signing in to Claude", () => {
  it("shows the model and its reasoning, Claude picked", async () => {
    providers.list = [
      uno,
      claudeWith({ status: "authenticated", type: "max", label: "Claude Max Subscription" }),
    ];
    const screen = await mountFirstScreen();
    const chips = screen.getByTestId("home-composer-chips");
    await expect.element(chips).toBeVisible();
    await expect.element(chips.getByText("Claude Opus 5.5")).toBeVisible();
    await expect.element(screen.getByTestId("model-effort-suffix")).toHaveTextContent("High");
    // Still the simple screen: no folder or permissions chips.
    await expect.element(screen.getByTestId("home-folder-chip")).not.toBeInTheDocument();
    await expect.element(screen.getByTestId("home-permissions")).not.toBeInTheDocument();
  });

  it("after the first screen: the model carries its level, context and permissions", async () => {
    providers.list = [
      uno,
      claudeWith({ status: "authenticated", type: "max", label: "Claude Max Subscription" }),
    ];
    const { screen } = await mountHome();
    const chips = screen.getByTestId("home-composer-chips");
    await expect.element(chips.getByText("Claude Opus 5.5")).toBeVisible();
    await expect.element(screen.getByTestId("model-effort-suffix")).toHaveTextContent("High");
    await chips.getByText("Claude Opus 5.5").click();
    await expect.element(screen.getByText("Reasoning")).toBeVisible();
    await screen.getByTestId("model-picker-permissions").click();
    await expect.element(screen.getByTestId("model-picker-permission-full-access")).toBeVisible();
    // Open, its portal outlives the page's cleanup and breaks the next test.
    await userEvent.keyboard("{Escape}");
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByTestId("model-effort-column")).not.toBeInTheDocument();
  });

  it("the reasoning column works like T3 Code's: Default badge, no Ultrathink, keys, stays open", async () => {
    providers.list = [
      uno,
      claudeWith({ status: "authenticated", type: "max", label: "Claude Max Subscription" }),
    ];
    const { screen } = await mountHome();
    const chips = screen.getByTestId("home-composer-chips");
    await chips.getByText("Claude Opus 5.5").click();
    const column = screen.getByTestId("model-effort-column");
    await expect.element(column).toBeVisible();
    // The header names the model the levels belong to.
    await expect.element(column.getByText("Opus 5.5")).toBeVisible();
    // Ultrathink is a word in the prompt, not a level (upstream #28044).
    await expect
      .element(screen.getByTestId("model-effort-effort-ultrathink"))
      .not.toBeInTheDocument();
    // The default level that isn't picked carries a "Default" badge (upstream #28162).
    await screen.getByTestId("model-effort-effort-low").click();
    await expect
      .element(screen.getByTestId("model-effort-effort-high"))
      .toHaveTextContent("HighDefault");
    // Picking a level keeps the picker open (upstream #28076).
    await expect.element(column).toBeVisible();
    await expect.element(screen.getByTestId("model-effort-suffix")).toHaveTextContent("Low");
    // Down moves between levels.
    await userEvent.keyboard("{ArrowDown}");
    await expect.element(screen.getByTestId("model-effort-effort-high")).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(column).not.toBeInTheDocument();
  });

  it("without a Claude plan: Uno · Smart, and the model can still be changed", async () => {
    providers.list = [uno, claudeWith({ status: "authenticated", type: "unoAi", label: "Uno AI" })];
    const screen = await mountFirstScreen();
    const chips = screen.getByTestId("home-composer-chips");
    await expect.element(chips.getByText("Smart")).toBeVisible();
    await expect.element(chips.getByText("Claude Opus 5.5")).not.toBeInTheDocument();
  });
});

describe("Home's first screen: the pills under the box", () => {
  it("Move my projects here sits right after Add a project and opens the developer way", async () => {
    providers.list = [uno];
    const onUploadProject = vi.fn();
    const onMoveProjects = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const screen = await render(
      <QueryClientProvider client={client}>
        <HomeComposer
          environmentId={EnvironmentId.make("environment-local")}
          starters={[{ id: "site", label: "A site for my business", prompt: "Make a site" }]}
          onStart={vi.fn()}
          onUploadProject={onUploadProject}
          onMoveProjects={onMoveProjects}
          minimal
        />
      </QueryClientProvider>,
    );
    const row = screen.getByTestId("home-starters");
    await expect
      .element(row.getByTestId("home-move-projects"))
      .toHaveTextContent("Move my projects here");
    const order = [...row.element().querySelectorAll("button")].map(
      (button) => button.textContent?.trim() ?? "",
    );
    expect(order.indexOf("Move my projects here")).toBe(order.indexOf("Add a project") + 1);
    await row.getByTestId("home-move-projects").click();
    expect(onMoveProjects).toHaveBeenCalledTimes(1);
    expect(onUploadProject).not.toHaveBeenCalled();
  });

  it("not offered where the screen doesn't pass it", async () => {
    providers.list = [uno];
    const screen = await mountFirstScreen();
    await expect.element(screen.getByTestId("home-move-projects")).not.toBeInTheDocument();
  });
});

describe("the page after an update", () => {
  it("doesn't load again by itself while a file waits in the box", async () => {
    providers.list = [uno];
    const { box } = await mountHome();
    expect(reloadLosesWork()).toBe(false);
    const clipboardData = new DataTransfer();
    clipboardData.items.add(new File(["%PDF"], "contract.pdf", { type: "application/pdf" }));
    box
      .element()
      .dispatchEvent(new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true }));
    await expect.element(page.getByText("contract.pdf")).toBeVisible();
    expect(reloadLosesWork()).toBe(true);
    await page.getByRole("button", { name: "Remove contract.pdf" }).click();
    await expect.poll(() => reloadLosesWork()).toBe(false);
  });
});

describe("Home's box and the chat box's shortcuts", () => {
  it("Enter opens the chat with the task, as before", async () => {
    providers.list = [uno];
    const { box, onStart } = await mountHome();
    await box.fill("Check the backups");
    await userEvent.keyboard("{Enter}");
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    const options = onStart.mock.calls[0]?.at(1) as { inBackground?: boolean } | undefined;
    expect(options?.inBackground).toBeUndefined();
  });

  it("⌘Enter starts the task in the background", async () => {
    providers.list = [uno];
    const { box, onStart } = await mountHome();
    await box.fill("Check the backups");
    await withMod("{Enter}");
    await vi.waitFor(() => expect(onStart).toHaveBeenCalledTimes(1));
    const [prompt, options] = onStart.mock.calls[0] as unknown as [
      string,
      { inBackground?: boolean },
    ];
    expect(prompt).toBe("Check the backups");
    expect(options.inBackground).toBe(true);
  });

  it("⌘S sets the task aside and brings it back on the empty box", async () => {
    providers.list = [uno];
    const { box } = await mountHome();
    await box.fill("Write the changelog");
    await withMod("s");
    await expect.element(box).toHaveValue("");
    expect(useComposerStashStore.getState().entries.map((entry) => entry.text)).toEqual([
      "Write the changelog",
    ]);

    await withMod("s");
    await expect.element(box).toHaveValue("Write the changelog");
    expect(useComposerStashStore.getState().entries).toEqual([]);
  });
});
