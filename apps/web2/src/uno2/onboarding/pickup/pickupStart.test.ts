import { describe, expect, it, vi } from "vitest";

import type { BotTask } from "../../types";
import { createDemoFluidBotsStore } from "../../fluidBotsDemo";
import { applyOnboardingProposal, buildInitialReviewSelections } from "../onboardingApply";
import {
  hasRest,
  isLaterComputer,
  parsePickupJob,
  type PickupJob,
  pickupJobText,
  readPickupJob,
  stillKept,
  savePickupJob,
  updatePickupJob,
} from "./pickupJob";
import type { LiveChat, PickupBot, PickupPlan, PickupProject } from "./pickupPlan";
import {
  pickupLanguage,
  pickupProposal,
  pickupQuiz,
  projectKey,
  projectsToSync,
} from "./pickupProposal";
import { handOver, type HandOverResult, type PickupWords, whenAnswering } from "./pickupRun";
import {
  finishRest,
  landingBot,
  NotConfirmed,
  type RestDeps,
  StillGoing,
  startPickup,
  type StartPickupInput,
} from "./pickupStart";

const chat = (id: string, over: Partial<LiveChat> = {}): LiveChat => ({
  key: `env-1:${id}`,
  environmentId: "env-1",
  computerId: "computer:7",
  boxId: 7,
  computerName: "Cloud",
  threadId: id,
  title: `Чат ${id}`,
  project: "shop",
  projectTitle: "Магазин",
  reason: "working",
  createdAt: "2026-12-24T09:00:00.000Z",
  lastActiveAt: "2026-12-24T10:00:00.000Z",
  ...over,
});
const bot = (key: string, over: Partial<PickupBot> = {}): PickupBot => ({
  key,
  botId: null,
  isMain: key === "main",
  name: key === "main" ? "Uno" : "Магазин",
  emoji: "avatar:dawn",
  projects: key === "main" ? [] : ["shop"],
  chats: [],
  ...over,
});
const planOf = (bots: readonly PickupBot[]): PickupPlan => ({
  bots,
  projects: [
    {
      slug: "shop",
      title: "Магазин",
      computerId: "cloud",
      path: "/home/ann/work/shop",
      canSync: true,
    },
    {
      slug: "video",
      title: "video",
      computerId: "cloud",
      path: "/home/ann/work/video",
      canSync: false,
    },
  ],
  plansWaiting: 0,
});
const PLAN = planOf([bot("project:shop", { chats: [chat("a"), chat("b")] }), bot("main")]);
const JOB: PickupJob = {
  id: "press-1",
  at: 1,
  account: "42",
  lang: "ru",
  handed: false,
  later: [],
  keptChats: [],
  keptProjects: [],
};
const nothing: HandOverResult = { given: [], away: [], stayed: [] };
const REST: RestDeps = {
  syncProjects: async () => [],
  bringSetup: async () => undefined,
  carry: async () => undefined,
  update: () => undefined,
};

function start(over: Partial<StartPickupInput> = {}) {
  const saved: (PickupJob | null)[] = [];
  const started = startPickup({
    job: JOB,
    plan: PLAN,
    had: new Set(),
    rest: REST,
    settleKept: async () => undefined,
    botsAnswer: async () => undefined,
    makeBots: async (onBots) => {
      const made = { mainBotId: "uno", botIdByTempId: { "project:shop": "shop" } };
      onBots(made);
      return { ...made };
    },
    giveChats: async (input) => {
      for (const one of input.bots) input.onTold?.(one.botId);
      return nothing;
    },
    save: (job) => saved.push(job),
    ...over,
  });
  return { ...started, saved };
}

describe("one press", () => {
  it("begins once the computers have confirmed what stays on them", async () => {
    let confirm: () => void = () => undefined;
    const makeBots = vi.fn(async () => ({ mainBotId: "uno", botIdByTempId: {} }));
    const { done, saved } = start({
      settleKept: () => new Promise<void>((resolve) => (confirm = resolve)),
      makeBots,
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(makeBots).not.toHaveBeenCalled();
    expect(saved).toEqual([]);
    confirm();
    await done;
    expect(makeBots).toHaveBeenCalledTimes(1);
  });

  it("what the old assistant knew and did goes to the main bot behind the chats, and waits its time", async () => {
    const updates: PickupJob[] = [];
    const carry = vi.fn(async () => ({ botId: "uno", computers: ["env-2"] }));
    const { over, saved } = start({
      carryFrom: ["env-1", "env-2"],
      rest: { ...REST, carry, update: (job) => updates.push(job) },
    });
    await over;
    const left = { botId: "uno", computers: ["env-1", "env-2"] };
    expect(saved.at(-1)).toMatchObject({ handed: true, carry: left });
    expect(carry).toHaveBeenCalledWith(left);
    // One is too close to its time: the press isn't over, and a new window reads what is left.
    expect(updates.at(-1)?.carry).toEqual({ botId: "uno", computers: ["env-2"] });
    const kept = parsePickupJob(JSON.stringify({ ...updates.at(-1), at: Date.now() }));
    expect(kept?.carry).toEqual({ botId: "uno", computers: ["env-2"] });
    expect(hasRest(kept!)).toBe(true);
    expect(hasRest({ ...kept!, carry: undefined })).toBe(false);
  });

  it("a silent service is asked again, and the bots are made soon after it's back", async () => {
    vi.useFakeTimers();
    try {
      const makeBots = vi.fn(async () => ({ mainBotId: "uno", botIdByTempId: {} }));
      let back = false;
      const { done, saved } = start({
        botsAnswer: () => whenAnswering(() => (back ? Promise.resolve([]) : new Promise(() => undefined))),
        makeBots,
      });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(makeBots).not.toHaveBeenCalled();
      // The press is kept: a window closed meanwhile only puts it off.
      expect(saved).toHaveLength(1);
      back = true;
      await vi.advanceTimersByTimeAsync(25_000);
      await done;
      expect(makeBots).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("a computer that hasn't confirmed: nothing begins, nothing is kept for later, the person hears why", async () => {
    const makeBots = vi.fn(async () => ({ mainBotId: "uno", botIdByTempId: {} }));
    const giveChats = vi.fn(async () => nothing);
    const syncProjects = vi.fn(async () => []);
    const reports = { slug: "r", title: "Reports", computerId: "studio", path: "/r", canSync: true };
    const { landed, over, saved } = start({
      settleKept: () => Promise.reject(new NotConfirmed([reports])),
      makeBots,
      giveChats,
      rest: { ...REST, syncProjects },
    });
    await expect(landed).rejects.toThrow(/Nothing is handed over yet: the computer with Reports/);
    await over;
    expect([makeBots, giveChats, syncProjects].map((one) => one.mock.calls.length)).toEqual([0, 0, 0]);
    expect(saved).toEqual([]);
  });

  it("opens the bot that needs the person as soon as it has spoken; the rest goes on behind", async () => {
    let finish: (result: HandOverResult) => void = () => undefined;
    let endBots: () => void = () => undefined;
    const { landed, done, saved } = start({
      makeBots: async (onBots) => {
        const made = { mainBotId: "uno", botIdByTempId: { "project:shop": "shop" } };
        onBots(made);
        await new Promise<void>((resolve) => (endBots = resolve));
        return { ...made };
      },
      giveChats: (input) => {
        expect(input.bots.map((one) => [one.botId, one.chats.length, one.isMain])).toEqual([
          ["shop", 2, false],
          ["uno", 0, true],
        ]);
        input.onTold?.("shop");
        return new Promise((resolve) => (finish = resolve));
      },
    });
    await expect(landed).resolves.toBe("shop");
    // Memory, schedules and the other bots are still going: the press is kept.
    expect(saved.at(-1)).toMatchObject({ handed: false });
    finish(nothing);
    endBots();
    await expect(done).resolves.toMatchObject({ mainBotId: "uno" });
    expect(saved.at(-1)).toMatchObject({ handed: true, later: [] });
  });

  it("closed half way: what a bot has and hasn't said is kept", async () => {
    const { saved, done } = start({
      giveChats: async (input) => {
        input.onGiven?.(PLAN.bots[0]!.chats[0]!, "shop", { task_id: "t1", state: "dropped" });
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(done).rejects.toThrow("Failed to fetch");
    expect(saved.at(-1)).toMatchObject({
      handed: false,
      untold: { shop: [{ task_id: "t1", state: "dropped" }] },
    });
  });

  it("a computer that fell silent meanwhile is remembered next to those that were asleep", async () => {
    const { saved, done } = start({
      job: { ...JOB, later: [{ id: "row-9", boxId: 9, name: "Office" }] },
      giveChats: async () => ({
        given: [],
        stayed: [],
        away: [
          chat("a", { environmentId: "env-2", boxId: 8, computerName: "Studio" }),
          chat("b", { environmentId: "env-2", boxId: 8, computerName: "Studio" }),
          chat("c", { environmentId: "env-9", boxId: 9, computerName: "Office" }),
        ],
      }),
    });
    await done;
    expect(saved.at(-1)!.later).toEqual([
      { id: "row-9", boxId: 9, name: "Office" },
      // Seen and pressed: these go on by themselves when it answers, and nothing else of it.
      { id: "env-2", boxId: 8, name: "Studio", pressed: ["env-1:a", "env-1:b"] },
    ]);
  });

  it("what goes on behind the chats is kept until it is over", async () => {
    const updates: PickupJob[] = [];
    let sent: () => void = () => undefined;
    const syncProjects = vi.fn(
      () => new Promise<readonly PickupProject[]>((resolve) => (sent = () => resolve([]))),
    );
    const bringSetup = vi.fn(async () => {
      throw new Error("The model is busy");
    });
    const { saved, done, over } = start({
      job: { ...JOB, projects: PLAN.projects },
      had: new Set(["uno"]),
      hello: { brief: "09:00" },
      rest: { ...REST, syncProjects, bringSetup, update: (job) => updates.push(job) },
    });
    await done;
    // The main bot was there before; the shop's one is new and gets the person's rules.
    const setup = { mainBotId: "uno", botIds: ["shop"] };
    expect(saved[0]).toMatchObject({ hello: true, projects: PLAN.projects });
    expect(saved.at(-1)).toMatchObject({ handed: true, projects: PLAN.projects, setup });
    expect(saved.at(-1)!.hello).toBeUndefined();
    await vi.waitFor(() => expect(updates).toHaveLength(1));
    expect(syncProjects).toHaveBeenCalledWith(PLAN.projects);
    expect(bringSetup).toHaveBeenCalledWith(setup);
    // Tried once: only a closed window leaves a part of it for later.
    expect(updates[0]).toMatchObject({ projects: PLAN.projects, setup: undefined });
    sent();
    await over;
    expect(updates[1]).toMatchObject({ projects: undefined, setup: undefined });
  });

  it("the window was closed behind the chats: only what is left is done", async () => {
    const updates: PickupJob[] = [];
    const syncProjects = vi.fn(async () => []);
    const bringSetup = vi.fn(async () => undefined);
    await finishRest(
      { ...JOB, handed: true, projects: PLAN.projects },
      { ...REST, syncProjects, bringSetup, update: (job) => updates.push(job) },
    );
    expect(syncProjects).toHaveBeenCalledTimes(1);
    expect(bringSetup).not.toHaveBeenCalled();
    expect(updates).toEqual([expect.objectContaining({ projects: undefined })]);
  });

  it("bots that don't answer: after a minute the person hears so, and it goes on behind", async () => {
    vi.useFakeTimers();
    try {
      let give: () => void = () => undefined;
      const { landed, arrived, saved } = start({
        giveChats: (input) =>
          new Promise((resolve) => {
            give = () => {
              input.onTold?.("shop");
              resolve(nothing);
            };
          }),
      });
      const heard = vi.fn();
      landed.catch(heard);
      await vi.advanceTimersByTimeAsync(59_000);
      expect(heard).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1_000);
      expect(heard).toHaveBeenCalledWith(expect.any(StillGoing));
      expect(heard.mock.calls[0]![0].message).toMatch(/aren’t answering.*goes on by itself/);
      expect(saved.at(-1)).toMatchObject({ handed: false });
      give();
      await expect(arrived).resolves.toBe("shop");
    } finally {
      vi.useRealTimers();
    }
  });

  it("the main bot has summed it up: kept, so another try doesn't say it again", async () => {
    const { saved, done } = start({
      hello: { brief: "09:00" },
      giveChats: async (input) => {
        input.onTold?.("uno");
        throw new Error("The shop's bot is down");
      },
    });
    await expect(done).rejects.toThrow();
    expect(saved.at(-1)).toMatchObject({ handed: false, summed: true });
    expect(saved.at(-1)!.hello).toBeUndefined();
  });

  it("a project that stays on its computer is left to be told again, whatever goes wrong", async () => {
    const [shop, own] = [PLAN.projects[0]!, { ...PLAN.projects[0]!, slug: "own", path: "/w/own" }];
    const job = { ...JOB, handed: true, projects: [shop, own], keptProjects: [projectKey(own)] };
    const left = async (syncProjects: () => Promise<readonly PickupProject[]>) => {
      const updates: PickupJob[] = [];
      const bringSetup = async () => undefined;
      await finishRest(job, { ...REST, syncProjects, bringSetup, update: (one) => updates.push(one) });
      return updates.at(-1)!.projects;
    };
    await expect(left(async () => [own])).resolves.toEqual([own]);
    await expect(left(async () => Promise.reject(new Error("offline")))).resolves.toEqual([own]);
    await expect(left(async () => [])).resolves.toBeUndefined();
  });

  it("no bots, no press: the screen hears why", async () => {
    const { landed, done } = start({
      makeBots: async () => {
        throw new Error("Couldn't load your bots. Try again.");
      },
    });
    await expect(landed).rejects.toThrow("Couldn't load your bots");
    await expect(done).rejects.toThrow();
  });

  it("a bot that wasn't made after all leaves its chats to the main one", async () => {
    const giveChats = vi.fn(async (_input: Parameters<StartPickupInput["giveChats"]>[0]) => nothing);
    const { landed, done } = start({
      makeBots: async (onBots) => {
        onBots({ mainBotId: "uno", botIdByTempId: {} });
        return { mainBotId: "uno", botIdByTempId: {} };
      },
      giveChats,
    });
    await done;
    expect(giveChats.mock.calls[0]![0].bots).toEqual([
      expect.objectContaining({ botId: "uno", isMain: true, chats: PLAN.bots[0]!.chats }),
    ]);
    await expect(landed).resolves.toBe("uno");
  });

  it("where it lands: the first bot with chats, else the main one", () => {
    expect(landingBot(PLAN).key).toBe("project:shop");
    expect(landingBot(planOf([bot("project:shop"), bot("main")])).key).toBe("main");
  });
});

describe("the press that is kept", () => {
  it("pressed again: what was taken out stays out, unless they have put it back on the screen", () => {
    const before = ["shop", "blog", "far"];
    // The list shows the shop and the blog; the blog was put back.
    expect(stillKept(new Set(["shop"]), new Set(["shop", "blog"]), before)).toEqual(["shop", "far"]);
    expect(stillKept(new Set(["shop"]), new Set(["shop"]), undefined)).toEqual(["shop"]);
  });

  const store = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => void data.set(key, value),
      removeItem: (key: string) => void data.delete(key),
    };
  };

  it("comes back to the account that pressed, for a week, until nothing is left", () => {
    const box = store();
    const job = { ...JOB, at: 1_000, untold: { shop: [{ task_id: "t1" }] } };
    savePickupJob(job, box);
    expect(readPickupJob("42", box, 2_000)).toEqual(job);
    expect(readPickupJob("43", box, 2_000)).toBeNull();
    expect(readPickupJob(null, box, 2_000)).toBeNull();
    expect(parsePickupJob(pickupJobText(box), 2_000)).toEqual(job);
    expect(parsePickupJob(pickupJobText(box), 8 * 86_400_000)).toBeNull();
    savePickupJob({ ...job, handed: true, later: [{ id: "x", name: "Studio" }] }, box);
    expect(readPickupJob("42", box, 2_000)?.later).toHaveLength(1);
    savePickupJob({ ...job, handed: true }, box);
    expect(pickupJobText(box)).toBeNull();
    expect(parsePickupJob("{broken", 2_000)).toBeNull();
  });

  it("stays while anything is left behind the chats", () => {
    const box = store();
    const job: PickupJob = {
      ...JOB,
      at: 1_000,
      hello: true,
      projects: PLAN.projects,
      setup: { mainBotId: "uno", botIds: ["uno", "shop"] },
    };
    savePickupJob(job, box);
    expect(readPickupJob("42", box, 2_000)).toEqual(job);
    const now = { ...job, at: Date.now(), handed: true };
    savePickupJob(now, box);
    // Another press has taken its place: what this one still does is not written over it.
    updatePickupJob({ ...now, id: "press-0", setup: undefined }, box);
    expect(readPickupJob("42", box)?.setup).toEqual(job.setup);
    updatePickupJob({ ...now, setup: undefined }, box);
    expect(readPickupJob("42", box)).toMatchObject({ handed: true, projects: PLAN.projects });
    updatePickupJob({ ...now, setup: undefined, projects: undefined }, box);
    expect(pickupJobText(box)).toBeNull();
  });

  it("knows a cloud computer that slept by its number", () => {
    const later = { id: "box:9", boxId: 9, name: "Office" };
    expect(isLaterComputer(later, { id: "env-9", environmentId: "env-9", boxId: 9 })).toBe(true);
    expect(isLaterComputer(later, { id: "env-8", environmentId: "env-8", boxId: 8 })).toBe(false);
    expect(isLaterComputer({ id: "env-1", name: "Mac" }, { id: "env-1" })).toBe(true);
  });
});

describe("with the setup's own applier", () => {
  async function press(
    planFor: (bots: readonly { readonly id: string; readonly name: string }[]) => PickupPlan,
    before: readonly { readonly name: string; readonly projects: readonly string[] }[] = [],
  ) {
    const client = createDemoFluidBotsStore();
    for (const seeded of await client.listBots()) await client.deleteBot(seeded.id);
    for (const one of before) await client.createBot({ ...one, role: one.name });
    const existing = await client.listBots();
    const plan = planFor(existing);
    const said: { botId: string; pickup: PickupWords }[] = [];
    const lang = pickupLanguage(plan);
    const quiz = pickupQuiz(lang);
    const proposal = pickupProposal({
      plan,
      quiz,
      manifests: [],
      connectedAiSources: [],
      connectedEnvironments: [{ id: "cloud", label: "Cloud", kind: "cloud_vm", box_id: 7 }],
      connectedConnectors: ["github", "gmail"],
      existingBots: existing,
    });
    const completed = vi.fn(async () => undefined);
    const started = startPickup({
      job: { ...JOB, lang },
      plan,
      had: new Set(existing.map((one) => one.id)),
      rest: REST,
      settleKept: async () => undefined,
      botsAnswer: async () => undefined,
      hello: before.length === 0 ? { brief: "09:00" } : undefined,
      makeBots: (onBots) =>
        applyOnboardingProposal({
          proposal,
          selections: buildInitialReviewSelections(proposal),
          quiz,
          keepBotIds: new Set(existing.map((one) => one.id)),
          computers: { own: [], cloudHands: ["computer:7"] },
          withoutGreeting: true,
          onBots,
          deps: {
            botsClient: client,
            completeOnboardingSettings: completed,
            refreshUi: async () => undefined,
          },
        }),
      giveChats: (input) =>
        handOver({
          ...input,
          deps: {
            client: {
              steerTask: client.steerTask,
              createTask: async (_botId, task) =>
                ({ id: `task-${task.attached_thread!.thread_id}` }) as BotTask,
              handoverImport: async (botId, body) => {
                said.push({ botId, pickup: (body as { pickup: PickupWords }).pickup });
                return { ok: true };
              },
            },
            setHandler: async () => true,
            online: () => true,
          },
        }),
      save: () => undefined,
    });
    const landed = await started.landed;
    await started.done;
    return { client, existing, landed, said, proposal, completed };
  }

  it("a new person: a bot for the project and Uno, in their language, with no starter plan", async () => {
    const { client, landed, said, completed, proposal } = await press(() => PLAN);
    const bots = await client.listBots();
    expect(bots.map((one) => one.name).toSorted()).toEqual(["Uno", "Магазин"]);
    const shop = bots.find((one) => one.name === "Магазин")!;
    const uno = bots.find((one) => one.name === "Uno")!;
    expect(landed).toBe(shop.id);
    expect(shop).toMatchObject({
      projects: ["shop"],
      allowed_computers: ["ephemeral", "computer:7"],
      connectors: ["github"],
    });
    expect(uno).toMatchObject({ projects: ["shop", "video"], connectors: ["github", "gmail"] });
    expect(proposal.bots).toHaveLength(2);
    expect(await client.listDocs(uno.id)).toEqual([]);
    expect((await client.listSchedules(uno.id)).map((one) => one.name)).toEqual(["Morning Brief"]);
    expect(said).toEqual([
      {
        botId: shop.id,
        pickup: {
          id: "press-1",
          lang: "ru",
          chats: [{ task_id: "task-a" }, { task_id: "task-b" }],
        },
      },
      {
        botId: uno.id,
        pickup: {
          id: "press-1",
          chats: [],
          team: [{ name: "Магазин", chats: 2 }],
          brief: "09:00",
          lang: "ru",
        },
      },
    ]);
    expect(completed).toHaveBeenCalledTimes(1);
  });

  it("bots the person has: no second team, only the project they lacked is added", async () => {
    const { client, landed, said } = await press(
      (bots) =>
        planOf([
          bot("bot:shop", {
            botId: bots.find((one) => one.name === "Shop")!.id,
            name: "Shop",
            chats: [chat("a")],
          }),
          bot("main", { botId: bots.find((one) => one.name === "Uno")!.id }),
        ]),
      [
        { name: "Uno", projects: ["notes"] },
        { name: "Shop", projects: ["old-shop"] },
      ],
    );
    const bots = await client.listBots();
    const shop = bots.find((one) => one.name === "Shop")!;
    const uno = bots.find((one) => one.name === "Uno")!;
    expect(bots).toHaveLength(2);
    expect(shop.projects).toEqual(["old-shop", "shop"]);
    expect(uno.projects).toEqual(["notes"]);
    expect(await client.listSchedules(uno.id)).toEqual([]);
    expect(landed).toBe(shop.id);
    expect(said.map((one) => [one.botId, one.pickup])).toEqual([
      [shop.id, { id: "press-1", lang: "ru", chats: [{ task_id: "task-a" }] }],
      [uno.id, { id: "press-1", lang: "ru", chats: [], team: [{ name: "Shop", chats: 1 }] }],
    ]);
  });
});

it("projects that can't be synced are left where they are", () => {
  expect(projectsToSync(PLAN).map((project) => project.slug)).toEqual(["shop"]);
});
