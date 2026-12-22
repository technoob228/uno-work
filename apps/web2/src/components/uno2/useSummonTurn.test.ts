import { beforeEach, expect, it, vi } from "vitest";

import type { BotProfile } from "../../uno2/types";
import type { JarvisDirective } from "./jarvisContract";

/** The hook is one callback over its deps: run outside React, a turn is a plain call. */
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCallback: (fn: unknown) => fn,
}));
const service = vi.hoisted(() => ({
  directives: [] as JarvisDirective[],
  describe: vi.fn(async (_input: unknown) => ({ description: "" })),
  send: vi.fn(async (_botId: string, _input: Record<string, unknown>) => ({
    reply: { text: "On it" },
    spawned_tasks: [{ id: "tsk_page" }],
    steered_tasks: [],
  })),
  record: vi.fn(async (_botId: string, _items: ReadonlyArray<Record<string, unknown>>) => ({})),
}));
vi.mock("../../uno2/fluidBotsClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSharedFluidBotsClient: () => ({
    sendMessageStream: service.send,
    recordMessages: service.record,
    getMemory: async () => null,
  }),
}));
vi.mock("../../localApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readLocalApi: () => ({ server: { describeScreen: service.describe } }),
}));
vi.mock("./jarvisContract", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  streamJarvisRequest: async () => ({
    directives: service.directives,
    text: "Passing it on",
    transcript: "",
    cards: [],
    model: "m",
    ttftMs: 1,
    sttMs: null,
    totalMs: 1,
  }),
}));

const { useSummonTurn } = await import("./useSummonTurn");

const bot = (id: string) => ({ id, name: id }) as BotProfile;
const picture = { imageBase64: "AAAA", mimeType: "image/jpeg", sourceTitle: "Mock-up" };

function turn() {
  const noop = () => undefined;
  const deps = new Proxy(
    {
      summonBridge: undefined,
      queryClient: {
        invalidateQueries: async () => undefined,
        getQueryData: () => ({ index: [], scopes: {} }),
      },
      bots: [bot("uno"), bot("maker")],
      botsUnavailable: false,
      activeBot: bot("uno"),
      activeBotId: "uno",
      memoryKey: "uno",
      streamMessages: [],
      tasksByBotId: {},
      needsYouItems: [],
      orchestratorState: null,
      frontmostApp: null,
      summonState: null,
      recentTurns: [],
      sending: false,
      voiceReplyEnabled: false,
      planAbortRef: { current: false },
      lastKeydownAtRef: { current: null },
      lastKeyupAtRef: { current: null },
      audioPlayerRef: { current: null },
      onFirstTtsAudioRef: { current: null },
    } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : noop) },
  );
  return useSummonTurn(deps as never).runJarvisTurn;
}

beforeEach(() => {
  service.send.mockClear();
  service.record.mockClear();
  service.describe.mockImplementation(async (input) => ({
    description:
      (input as { sourceTitle: string }).sourceTitle === "Camera"
        ? "A sketch on paper"
        : "A mock-up with a price table",
  }));
});

it("a task given with the second key goes to the bot with what the screen and camera saw", async () => {
  service.directives = [{ kind: "delegate", botId: "maker", task: "Make a page" } as never];
  await turn()({
    text: "Сделай страницу по этому макету",
    screen: { ok: true, ...picture } as never,
    camera: { ...picture, sourceTitle: "Camera" },
    pointed: true,
  });
  expect(service.send).toHaveBeenCalledTimes(1);
  const [botId, input] = service.send.mock.calls[0]!;
  expect(botId).toBe("maker");
  const excerpt = (input["active_panel"] as { content_excerpt: string }).content_excerpt;
  expect(excerpt).toContain("A mock-up with a price table");
  expect(excerpt).toContain("A sketch on paper");
});

it("the words kept in the history carry the task they started", async () => {
  service.directives = [{ kind: "delegate", botId: "maker", task: "Make a page" } as never];
  await turn()({ text: "Сделай страницу про наши цены" });
  const said = service.record.mock.calls[0]![1].find((item) => item["sender"] === "user");
  expect(said).toMatchObject({ surface: "quick", task_ids: ["tsk_page"] });
});
