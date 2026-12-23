/**
 * `?demo=1` with a service and an account set up: the page shows made-up bots,
 * so nothing it does may reach the person's real ones.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchSpy = vi.fn(async () => new Response("{}", { status: 200 }));
const accountSpy = vi.fn(async () => ({ status: 200, body: {} }));
const streamSpy = vi.fn(async () => ({ streamId: "s1" }));
const desktopSetClientSettingsSpy = vi.fn(async () => {});
const desktopSetThemeSpy = vi.fn(async () => {});

function memoryStorage(data: Map<string, string>) {
  return {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => void data.set(key, value),
    removeItem: (key: string) => void data.delete(key),
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
}

/** The page opened at `search`, modules read anew, as after loading it. */
async function openPage(input: {
  readonly search: string;
  readonly hostname?: string;
  readonly desktop?: boolean;
  readonly local?: Map<string, string>;
}) {
  vi.resetModules();
  const local = input.local ?? new Map<string, string>();
  const session = new Map<string, string>();
  const location = {
    search: input.search,
    hostname: input.hostname ?? "app.uno4.work",
    href: `https://app.uno4.work/${input.search}`,
  };
  vi.stubGlobal("fetch", fetchSpy);
  vi.stubGlobal("localStorage", memoryStorage(local));
  vi.stubGlobal("sessionStorage", memoryStorage(session));
  vi.stubGlobal("location", location);
  vi.stubGlobal("window", {
    location,
    localStorage: memoryStorage(local),
    sessionStorage: memoryStorage(session),
    dispatchEvent: () => true,
    addEventListener: () => {},
    removeEventListener: () => {},
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    ...(input.desktop
      ? {
          desktopBridge: {
            getLocalEnvironmentBootstrap: () => null,
            getClientSettings: async () => null,
            setClientSettings: desktopSetClientSettingsSpy,
            setTheme: desktopSetThemeSpy,
            unoAccount: {
              request: accountSpy,
              streamStart: streamSpy,
              onStreamEvent: () => () => {},
            },
          },
        }
      : {}),
  });
  return {
    location,
    local,
    session,
    account: await import("../account/unoAccount"),
    bots: await import("./fluidBotsClient"),
    ai: await import("./aiSourcesClient"),
    jarvis: await import("../components/uno2/jarvisContract"),
    unsent: await import("./unsentBotMessages"),
  };
}

type Page = Awaited<ReturnType<typeof openPage>>;

const nothingWentOut = () => {
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(accountSpy).not.toHaveBeenCalled();
  expect(streamSpy).not.toHaveBeenCalled();
};

/** Reads and every kind of write, on the page's own clients and on ones given an address. */
async function useEverything(page: Page) {
  const { bots, ai } = page;
  for (const client of [
    bots.getSharedFluidBotsClient(),
    bots.createFluidBotsClient({
      baseUrl: "https://bots.example",
      apiKey: "k",
      fallbackToDemo: false,
    }),
    bots.createFluidBotsClient({ baseUrl: "/_bots" }),
  ]) {
    expect(client.getBaseUrl()).toBeNull();
    const [first] = await client.listBots();
    expect(first?.id).toBe("scout");
    const made = await client.createBot({ name: "Maya", role: "Orders" });
    await client.updateBot(made.id, { name: "Maya 2" });
    await client.sendMessage("uno", { text: "hi" });
    await client.sendMessage("uno", { text: "hi" }, { onDelta: () => undefined });
    await client.sendMessageStream("uno", { text: "hi" });
    await client.deleteBot(made.id);
    await client.getInbox();
    await client.patchWorkspaceUI({ preset: "founder" });
    await expect(
      client.requestEndpoint!("/v1/bots/uno/secrets", { method: "POST" }),
    ).rejects.toThrow();
    expect(client.getMode()).toBe("demo");
  }
  for (const client of [
    ai.getSharedAISourcesClient(),
    ai.createAISourcesClient({ baseUrl: "https://console.example", fallbackToDemo: false }),
  ]) {
    const { sources, policy } = await client.getSnapshot();
    expect(sources.length).toBeGreaterThan(0);
    await client.updatePolicy(policy);
    await client.updateSource(sources[0]!.id, { enabled: false });
    await client.createSource({
      label: "Key",
      provider: "openai",
      kind: "api_key",
      account_tag: "personal",
      priority: 10,
      roles: ["voice"],
      default_model: "gpt-5.3-codex",
      api_key: "sk-test",
    });
    await client.deleteSource(sources[0]!.id);
    expect(client.getMode()).toBe("demo");
  }
  // Past both clients: computers, files and proxies ask the account directly.
  expect(page.account.accountTransport()).toBe("none");
  await expect(page.account.accountRequest("POST", "/api/v1/boxes/1/sleep", {})).rejects.toThrow();
  await expect(
    page.jarvis.streamJarvisRequest({
      context: {} as Parameters<typeof page.jarvis.streamJarvisRequest>[0]["context"],
    }),
  ).rejects.toThrow("sample bots");
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

describe("?demo=1 with a live service and an account", () => {
  it("in the browser: reads, creates, sends and deletes without one request", async () => {
    const local = new Map([["uno2:fluid-bots-url", "https://bots.example"]]);
    await useEverything(await openPage({ search: "?demo=1", local }));
    nothingWentOut();
  });

  it("in the desktop app with an account: the same", async () => {
    await useEverything(await openPage({ search: "?demo=1", hostname: "", desktop: true }));
    nothingWentOut();
  });

  it("another screen without ?demo=1 in the address does not turn writing back on", async () => {
    const page = await openPage({ search: "?demo=1", desktop: true });
    page.location.search = "";
    await useEverything(page);
    nothingWentOut();
  });

  it("a message to a sample bot is never kept for the person's own bot of the same name", async () => {
    const page = await openPage({ search: "?demo=1" });
    const message = {
      id: "m1",
      text: "hi",
      created_at: "2026-12-23T10:00:00.000Z",
      baselineMaxSeq: 0,
    };
    page.unsent.keepWhileSending("uno", message);
    page.unsent.keepUnsentMessage("uno", { ...message, notSent: true });
    expect([...page.session.keys(), ...page.local.keys()]).toEqual([]);
    expect(page.unsent.readUnsentMessages("uno").map((message) => message.text)).toEqual(["hi"]);
  });

  it("leaves nothing in the browser, and takes nothing of the person's from it", async () => {
    const own: Array<[string, string]> = [
      ["uno2:last-bot-id", "uno"],
      ["uno:desktop-tabs", "[]"],
    ];
    const local = new Map(own);
    const page = await openPage({ search: "?demo=1", local });
    const data = await import("./useUno2Data");
    const tabs = await import("../navigation/desktopTabs");
    const drafts = await import("../documentBuffer/draftJournal");
    const stream = await import("./botStreamState");

    expect(data.readLastBotId()).toBe(data.DEFAULT_BOT_ID);
    data.writeLastBotId("scout");
    expect(data.readLastBotId()).toBe("scout");
    tabs.useDesktopTabsStore.getState().setTabs([
      {
        key: "file:scout",
        kind: "file",
        href: "/bots/scout",
        title: "Scout",
        icon: null,
        environmentId: null,
        threadId: null,
      },
    ]);
    stream.writeBotDraft("scout", "half a message");
    const doc = drafts.botDocId("scout", "plan");
    await drafts.writeDraft({ docId: doc, content: "my edit", updatedAt: 1 });
    expect((await drafts.readDraft(doc))?.content).toBe("my edit");

    expect([...local]).toEqual(own);
    expect([...page.session]).toEqual([]);

    // A file on the computer is real in this tab too: its draft is kept.
    drafts.writeDraftSync({ docId: drafts.fsDocId("env", "/a.md"), content: "x", updatedAt: 1 });
    expect([...local.keys()]).toContain("uno:draft:v1:env::/a.md");
  });

  it("a global key given to a sample bot is not kept on the Mac", async () => {
    await openPage({ search: "?demo=1" });
    const { updateSummonShortcutsInQueue } = await import("./useSummonShortcuts");
    type Bridge = Parameters<typeof updateSummonShortcutsInQueue>[0];
    const shortcuts = { botShortcuts: { uno: "F5" } } as unknown as Awaited<
      ReturnType<Bridge["getState"]>
    >["shortcuts"];
    const setShortcuts = vi.fn(async () => ({ shortcuts }) as never);
    await updateSummonShortcutsInQueue(
      { getState: async () => ({ shortcuts }) as never, setShortcuts },
      (current) => ({ ...current, botShortcuts: { ...current.botShortcuts, scout: "F6" } }),
    );
    expect(setShortcuts).toHaveBeenCalledWith({ botShortcuts: { uno: "F5" } });
  });

  it("the person's own layout, with changes the service hasn't got yet, stays as it was", async () => {
    const own = JSON.stringify({ ui: { preset: "founder" }, syncedVersion: 1, unsynced: true });
    const local = new Map<string, string>();
    await openPage({ search: "?demo=1", local });
    const { useWorkspaceUiStore, WORKSPACE_UI_CACHE_KEY } = await import("./workspaceUiStore");
    local.set(WORKSPACE_UI_CACHE_KEY, own);
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    useWorkspaceUiStore.getState().setLook({ accent: "#2563eb" });
    await useWorkspaceUiStore.getState().refreshWorkspaceUI();
    expect([...local]).toEqual([[WORKSPACE_UI_CACHE_KEY, own]]);
    nothingWentOut();
  });

  it("without ?demo=1 the same page asks the service and the account", async () => {
    const page = await openPage({ search: "", desktop: true });
    expect(page.account.accountTransport()).toBe("desktop");
    const client = page.bots.getSharedFluidBotsClient();
    expect(client.getBaseUrl()).toBe(page.bots.DESKTOP_ACCOUNT_BOTS_BASE_URL);
    await client.deleteBot("uno");
    expect(accountSpy).toHaveBeenCalledTimes(1);
  });

  it("shell stores, settings, theme and dev mode stay out of real browser storage in ?demo=1", async () => {
    const own: Array<[string, string]> = [
      ["uno-work:inbox-seen-at", "1000"],
      ["uno:sidebar-d-collapsed", "false"],
      ["t3code:client-settings:v1", JSON.stringify({ onboardingCompleted: true })],
      ["t3code:theme", "light"],
      ["uno:sidebar-mode", "chats"],
      ["uno:nav-layout", "sidebar"],
      ["ui_dev_mode", "0"],
    ];
    const local = new Map(own);
    const page = await openPage({ search: "?demo=1", local, desktop: true });
    const { DEFAULT_CLIENT_SETTINGS } = await import("@t3tools/contracts/settings");
    const Schema = await import("effect/Schema");
    const { renderToStaticMarkup } = await import("react-dom/server");
    const React = await import("react");

    const inbox = await import("../inbox/inboxBellStore");
    const sidebarD = await import("../components/sidebar/sidebarDState");
    const persistence = await import("../clientPersistenceStorage");
    const localApi = await import("../localApi");
    const useLocalStorage = await import("../hooks/useLocalStorage");
    const themeMod = await import("../hooks/useTheme");
    const nav = await import("../navigation/navStore");
    const devMode = await import("../devMode");

    inbox.useInboxBellStore.getState().setOpen(true);
    sidebarD.useSidebarDStore.getState().setCollapsedChoice(true);
    persistence.writeBrowserClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompleted: false,
    });
    await localApi.createLocalApi(undefined as never).persistence.setClientSettings({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompleted: false,
    });
    useLocalStorage.setLocalStorageItem("uno:sidebar-width", 320, Schema.Finite);
    nav.useNavStore.getState().setSidebarMode("files");
    nav.useNavStore.getState().setLayout("rail");
    devMode.setDevMode(true);

    let setThemeFn: ((next: "light" | "dark" | "system") => void) | null = null;
    function ThemeProbe() {
      setThemeFn = themeMod.useTheme().setTheme;
      return null;
    }
    renderToStaticMarkup(React.createElement(ThemeProbe));
    setThemeFn!("dark");

    expect([...local]).toEqual(own);
    expect([...page.session]).toEqual([]);
    expect(desktopSetClientSettingsSpy).not.toHaveBeenCalled();
    expect(desktopSetThemeSpy).not.toHaveBeenCalled();
  });
});
