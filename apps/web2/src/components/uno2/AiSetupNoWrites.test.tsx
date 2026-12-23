/**
 * Opening Settings → AI or a bot's settings never rewrites a bot (Misha's
 * live bots changed models just because the screen was opened). Effects are
 * collected during the render and run after it, as a browser would, and every
 * call to the bot service is counted: opening writes nothing; only a person's
 * change writes, and only to bots the person put on "Same as account".
 */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { type ReactNode, useEffect } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BotProfile, BotRoutingRule } from "../../uno2/types";

const effects = vi.hoisted(() => ({ queue: [] as Array<() => unknown> }));
const calls = vi.hoisted(() => ({ list: [] as Array<{ method: string; args: unknown[] }> }));
const botsHolder = vi.hoisted(() => ({ bots: [] as unknown[] }));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  const collect = (fn: () => unknown) => {
    effects.queue.push(fn);
  };
  return { ...actual, useEffect: collect, useLayoutEffect: collect };
});
vi.mock("../../uno2/fluidBotsClient", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../uno2/fluidBotsClient")>();
  const client = new Proxy(
    {},
    {
      get: (_target, method: string) => {
        if (method === "getMode") return () => "live";
        if (method === "getBaseUrl") return () => "https://bots.example";
        if (method === "getApiKey") return () => null;
        if (method === "listBots") return async () => botsHolder.bots;
        return async (...args: unknown[]) => {
          calls.list.push({ method, args });
          return {};
        };
      },
    },
  );
  return { ...actual, getSharedFluidBotsClient: () => client };
});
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
vi.mock("../../computersLifecycle/desktop", () => ({ useComputersLifecycleDesktop: () => false }));
vi.mock("../../computersLifecycle/useComputers", () => ({ useMyComputersHostId: () => null }));
vi.mock("../../localComputer/useMyComputers", () => ({
  useMyComputers: () => ({ enabled: false, computers: [], updatedAt: 0, settled: true }),
}));
vi.mock("../../hooks/useActiveMachine", () => ({
  useActiveMachine: () => ({ environmentId: "env-mac", isCloud: false }),
}));
vi.mock("../../hooks/useMachineRows", () => ({
  useMachineRows: () => [],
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
  useSavedEnvironmentRegistryStore: (selector: (s: { byId: Record<string, never> }) => unknown) =>
    selector({ byId: {} }),
}));
vi.mock("../../uno2/useCloudSession", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../uno2/useCloudSession")>()),
  useCloudSessionPath: () => ({ path: { kind: "legacy" }, refresh: vi.fn(async () => {}) }),
  useCloudSessionOn: () => false,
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

const { UnifiedAiSettings } = await import("./UnifiedAiSettings");
const { BotModelLine, modelCaption } = await import("./AiModelPicker");
const { BotSettingsBody } = await import("./BotSettingsSheet");
const { uno2QueryKeys } = await import("../../uno2/useUno2Data");
const { DEFAULT_ACCOUNT_AI_PREFS, FOLLOWS_ACCOUNT_NOTE } = await import("../../uno2/aiSetup.logic");
const { useAccountAiPrefsStore, useAccountAiSetup, useFollowingBotsWriter } =
  await import("../../uno2/useAiSetup");

/** Rows every bot got before the account's setup existed: the bot's own now. */
const OLD_ROWS: BotRoutingRule[] = [
  {
    task_type: "chat",
    tier: "voice",
    model: "claude-opus-5-5",
    harness: "claude",
    executor: "spark",
  },
  {
    task_type: "work",
    tier: "coder",
    model: "claude-opus-5-5",
    harness: "claude",
    executor: "native_harness",
  },
  {
    task_type: "hard",
    tier: "deep",
    model: "claude-fable-5-2",
    harness: "claude",
    executor: "native_harness",
  },
];
/** Put on the account's earlier, when the account had a Claude plan. */
const BEHIND_ROWS: BotRoutingRule[] = OLD_ROWS.map((rule) => ({
  ...rule,
  note: FOLLOWS_ACCOUNT_NOTE,
}));

function bot(id: string, rules: BotRoutingRule[] | undefined): BotProfile {
  return {
    id,
    name: id,
    emoji: "",
    role: "",
    projects: [],
    allowed_computers: [],
    model_roles: {} as BotProfile["model_roles"],
    engine: "fluid",
    ...(rules ? { routing_rules: rules } : {}),
    created_at: "",
    updated_at: "",
  };
}

const BOTS = [bot("legacy", OLD_ROWS), bot("follower", BEHIND_ROWS), bot("bare", undefined)];

function client() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(uno2QueryKeys.aiSources, { sources: [], policy: undefined });
  queryClient.setQueryData(uno2QueryKeys.bots, BOTS);
  return queryClient;
}

function open(node: ReactNode, queryClient = client()): string {
  effects.queue = [];
  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
  // Run what the screen does after it shows, twice, as a re-render would.
  for (let round = 0; round < 2; round += 1) {
    for (const effect of effects.queue.splice(0)) {
      try {
        effect();
      } catch {
        // An effect that needs a real DOM: not what this test is about.
      }
    }
  }
  return html;
}

const writes = () => calls.list.filter((call) => call.method !== "listBots");

beforeEach(() => {
  calls.list = [];
  botsHolder.bots = BOTS;
  useAccountAiPrefsStore.setState({ prefs: DEFAULT_ACCOUNT_AI_PREFS });
});

describe("opening an AI screen writes nothing", () => {
  it("Settings → AI: no request to change any bot", async () => {
    open(<UnifiedAiSettings />);
    await Promise.resolve();
    expect(writes()).toEqual([]);
  });

  it("the model line under a bot's message box: shows the bot's own rows, writes nothing", async () => {
    const html = open(
      <>
        {BOTS.map((item) => (
          <BotModelLine key={item.id} bot={item} />
        ))}
      </>,
    );
    await Promise.resolve();
    expect(writes()).toEqual([]);
    // Each bot keeps what it runs on; "Same as account" is a choice, not done for it.
    expect(html).toContain("Opus 5.5");
  });
});

describe("a bot's settings sheet, opened, writes nothing", () => {
  it("renders every bot's settings and its effects without a single request to change a bot", async () => {
    const html = open(
      <>
        {BOTS.map((item) => (
          <BotSettingsBody key={item.id} bot={item} />
        ))}
      </>,
    );
    await Promise.resolve();
    expect(writes()).toEqual([]);
    expect(html).toContain('data-testid="bot-routing-pick-work"');
  });
});

describe("the caption under a message box", () => {
  it("shows a concise icon + model (+ reasoning) without verbose prefixes", () => {
    const html = open(<BotModelLine bot={BOTS[2]!} />);
    expect(html).toContain("Opus 5.5");
    expect(html).not.toContain("Talking to you ·");
    expect(
      modelCaption({
        chat: {
          role: "chat",
          model: { id: "m", label: "Fable 5.2" } as never,
          source: "uno",
          sourceLabel: "Uno AI",
          auto: true,
        },
      }),
    ).toBe("Fable 5.2");
    expect(
      modelCaption({
        chat: {
          role: "chat",
          model: { id: "g", label: "Gemini 4 Neon (XHigh)" } as never,
          source: "src:ag",
          sourceLabel: "Antigravity (personal)",
          auto: false,
        },
      }),
    ).toBe("Gemini 4 Neon · XHigh");
  });
});

describe("a person's change writes only to bots put on the account's setup", () => {
  it("changing how plans are juggled rewrites the follower, never a bot with its own rows", async () => {
    let account: ReturnType<typeof useAccountAiSetup> | null = null;
    let effectsRan = false;
    function Probe() {
      const writer = useFollowingBotsWriter(BOTS);
      account = useAccountAiSetup({ onChange: writer });
      useEffect(() => {
        effectsRan = true;
      });
      return null;
    }
    open(<Probe />);
    // The harness does run effects: the "writes nothing" checks above mean something.
    expect(effectsRan).toBe(true);
    expect(writes()).toEqual([]);
    account!.setMode("spread");
    await Promise.resolve();
    const changed = writes().map((call) => [call.method, call.args[0]]);
    expect(changed).toEqual([["updateBot", "follower"]]);
  });
});
