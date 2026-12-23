import { beforeEach, describe, expect, it, vi } from "vitest";

import type { BotProfile } from "../../uno2/types";
import type { JarvisDirective } from "./jarvisContract";

/** The hook is one callback over its deps: run outside React, a turn is a plain call. */
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  useCallback: (fn: unknown) => fn,
}));

interface Taken {
  readonly botId: string;
  readonly text: string;
  readonly sentId: unknown;
}

const service = vi.hoisted(() => ({
  directives: [] as JarvisDirective[],
  routed: 0,
  /** Everything that reached the bots, also when its answer was lost on the way back. */
  taken: [] as Array<Taken>,
  /** Bots whose answer is lost. */
  lost: new Set<string>(),
  record: vi.fn(async (_botId: string, _items: ReadonlyArray<Record<string, unknown>>) => ({})),
}));
const voice = vi.hoisted(() => ({ clips: [] as Array<Record<string, unknown>> }));
vi.mock("../../uno2/fluidBotsClient", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getSharedFluidBotsClient: () => ({
    sendMessageStream: async (botId: string, input: Record<string, unknown>) => {
      service.taken.push({ botId, text: String(input["text"]), sentId: input["sent_id"] });
      if (service.lost.has(botId)) throw new Error("Bot stream ended without a reply.");
      return { reply: { text: "On it" }, spawned_tasks: [{ id: "tsk_1" }], steered_tasks: [] };
    },
    recordMessages: service.record,
    getMemory: async () => null,
  }),
}));
vi.mock("../../localApi", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  readLocalApi: () => ({ server: {} }),
}));
vi.mock("./quickBarVoice", () => ({
  // A phrase said aloud: its clip goes out once, with the first message.
  takeQuickBarVoice: () => {
    const clips = voice.clips.splice(0);
    return async () => clips.splice(0);
  },
}));
vi.mock("./jarvisContract", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  streamJarvisRequest: async () => {
    service.routed += 1;
    return {
      directives: service.directives,
      text: "Passing it on",
      transcript: "",
      cards: [],
      model: "m",
      ttftMs: 1,
      sttMs: null,
      totalMs: 1,
    };
  },
}));

const { useSummonTurn } = await import("./useSummonTurn");
const { forgetUnsentQuickTurn } = await import("./quickBarUnsent");

const bot = (id: string) => ({ id, name: id }) as BotProfile;
let draft = "";
let statusError: unknown = null;

function turn(overrides: Record<string, unknown> = {}) {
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
      setDraft: (value: unknown) => {
        draft =
          typeof value === "function" ? (value as (prev: string) => string)(draft) : String(value);
      },
      setStatusError: (value: unknown) => {
        statusError = value;
      },
      ...overrides,
    } as Record<string, unknown>,
    { get: (target, key: string) => (key in target ? target[key] : noop) },
  );
  return useSummonTurn(deps as never).runJarvisTurn;
}

/** Enter: what is in the box goes out. */
const enter = (options: Record<string, unknown> = {}) =>
  turn()({ text: draft, ...options } as never);

beforeEach(() => {
  service.directives = [];
  service.routed = 0;
  service.taken.length = 0;
  service.lost.clear();
  service.record.mockClear();
  voice.clips.length = 0;
  forgetUnsentQuickTurn();
  draft = "";
  statusError = null;
});

describe("the same words sent again from the quick bar", () => {
  it("are one message for the bot when its answer was lost", async () => {
    service.lost.add("uno");
    draft = "Pay the invoice from Acme";
    await enter({ forceBotDirect: true });
    expect(draft).toBe("Pay the invoice from Acme");
    expect(statusError).toContain("unavailable");

    service.lost.clear();
    await enter({ forceBotDirect: true });
    const [first, again] = service.taken;
    expect(service.taken).toHaveLength(2);
    expect(first!.sentId).toEqual(expect.any(String));
    expect(again).toEqual(first);
  });

  it("the usual way too: through the quick bar's own brain", async () => {
    service.lost.add("uno");
    draft = "Pay the invoice from Acme";
    await enter();
    expect(draft).toBe("Pay the invoice from Acme");
    service.lost.clear();
    await enter();
    expect(service.taken).toHaveLength(2);
    expect(service.taken[1]).toEqual(service.taken[0]);
    expect(service.taken[0]!.sentId).toEqual(expect.any(String));
  });

  it("said aloud: the clip goes with them the second time as well", async () => {
    voice.clips.push({
      name: "Dictation",
      durationMs: 2_000,
      startedAtIso: "",
      localPath: "/home/me/clip.webm",
      driveKey: null,
      shareUrl: null,
    });
    service.lost.add("uno");
    draft = "Pay the invoice";
    await enter({ forceBotDirect: true });
    service.lost.clear();
    await enter({ forceBotDirect: true });
    expect(service.taken[0]!.text).toContain("clip.webm");
    expect(service.taken[1]).toEqual(service.taken[0]);
  });

  it("changed words, other files or a new turn are a new message", async () => {
    service.lost.add("uno");
    draft = "Pay the invoice";
    await enter({ forceBotDirect: true });
    draft = "Pay the invoice tomorrow";
    await enter({ forceBotDirect: true });
    service.lost.clear();
    await enter({ forceBotDirect: true });
    // It went out: the same words later are a new order.
    draft = "Pay the invoice tomorrow";
    await enter({ forceBotDirect: true });
    const marks = service.taken.map((message) => message.sentId);
    expect(marks[1]).not.toBe(marks[0]);
    expect(marks[2]).toBe(marks[1]);
    expect(marks[3]).not.toBe(marks[2]);
  });

  it("cleared and typed anew are a new message", async () => {
    service.lost.add("uno");
    draft = "Pay the invoice";
    await enter({ forceBotDirect: true });
    // The box follows the person's typing (SummonBar tells about every change).
    forgetUnsentQuickTurn("");
    forgetUnsentQuickTurn("Pay the invoice");
    await enter({ forceBotDirect: true });
    expect(service.taken[1]!.sentId).not.toBe(service.taken[0]!.sentId);
  });

  it("go to the bot chosen now, not to the one before", async () => {
    service.lost.add("uno");
    draft = "Pay the invoice";
    await enter({ forceBotDirect: true });
    await turn({ activeBot: bot("maker"), activeBotId: "maker", memoryKey: "maker" })({
      text: draft,
      forceBotDirect: true,
    });
    expect(service.taken.map((message) => message.botId)).toEqual(["uno", "maker"]);
  });
});

describe("a task for another bot that didn't go out", () => {
  const task = { kind: "delegate", botId: "maker", task: "Make a page about our prices" } as never;

  it("gives the words back, and the same task goes once more", async () => {
    service.directives = [task];
    service.lost.add("maker");
    draft = "Сделай страницу про наши цены";
    expect(await enter()).toBe(false);
    expect(draft).toBe("Сделай страницу про наши цены");
    expect(statusError).toContain("unavailable");
    // Nothing was passed on: the history doesn't say it was.
    expect(service.record).not.toHaveBeenCalled();

    service.lost.clear();
    // Asked again, the quick bar's brain would word the task differently: a second task.
    service.directives = [{ kind: "delegate", botId: "maker", task: "A price page" } as never];
    expect(await enter()).toBe(true);
    expect(service.taken).toHaveLength(2);
    expect(service.taken[1]).toEqual(service.taken[0]);
    expect(service.taken[0]).toMatchObject({ text: "Make a page about our prices" });
    expect(service.routed).toBe(1);
    const said = service.record.mock.calls[0]![1].find((item) => item["sender"] === "user");
    expect(said).toMatchObject({ text: "Сделай страницу про наши цены", task_ids: ["tsk_1"] });
  });

  it("goes out alone when the other half of the words arrived", async () => {
    service.directives = [task, { kind: "converse" } as never];
    service.lost.add("maker");
    draft = "Answer Ana and make a page about our prices";
    await enter();
    service.lost.clear();
    await enter();
    expect(service.taken.map((message) => message.botId).toSorted()).toEqual([
      "maker",
      "maker",
      "uno",
    ]);
    expect(service.record).not.toHaveBeenCalled();
  });
});
