/** A chat a bot leads, or one it has started, goes on with another subscription at the limit. */
import {
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type OrchestrationCommand,
  type OrchestrationThreadShell,
  type ServerProvider,
  type ServerSettings,
} from "@t3tools/contracts";
import { Effect, Option } from "effect";
import { describe, expect, it } from "vitest";

import {
  canGoElsewhere,
  chosenByPerson,
  moveAsked,
  selectionForMove,
  usualModel,
} from "./botChatMove.ts";
import { couldNotMove, makeBotHandedHost } from "./botHandedHttp.ts";

const ROOT = ThreadId.make("root");
const CHILD = ThreadId.make("child");
const NOW = "2026-12-26T10:00:00.000Z";
const FULL = "You've hit your usage limit.";

const provider = (driver: string, more: object = {}): ServerProvider =>
  ({
    instanceId: ProviderInstanceId.make(driver),
    driver,
    enabled: true,
    installed: true,
    status: "ready",
    auth: { status: "authenticated", type: driver === "codex" ? "chatgpt" : "max" },
    models: [
      driver === "codex"
        ? { slug: "gpt-6.3", name: "GPT-6.3", isCustom: false, capabilities: null }
        : {
            slug: "claude-opus-5-6",
            name: "Claude Opus 5.6",
            aliases: ["opus"],
            isCustom: false,
            capabilities: null,
          },
    ],
    ...more,
  }) as unknown as ServerProvider;
const BOTH = [provider("codex"), provider("claudeAgent")];
/** Signed in some other way than with a subscription: Codex stands, Claude is the only other one. */
const claudeBy = (auth: object) => ({ providers: [BOTH[0]!, provider("claudeAgent", { auth })] });

const shellOf = (id: ThreadId, more: object = {}): OrchestrationThreadShell =>
  ({
    id,
    projectId: ProjectId.make("shop"),
    title: "Photos",
    modelSelection: { instanceId: "codex", model: "gpt-6.3" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    latestTurn: { turnId: TurnId.make("turn-4"), state: "error" },
    archivedAt: null,
    session: {
      status: "error",
      providerName: "codex",
      providerInstanceId: "codex",
      activeTurnId: null,
      lastError: FULL,
    },
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...more,
  }) as unknown as OrchestrationThreadShell;
const handler = { kind: "bot", botId: "shop", mode: "takeover", pausedByHuman: false };
const child = (more: object = {}) =>
  shellOf(CHILD, { spawnedByThreadId: ROOT, controller: "agent", ...more });

const stand = (
  o: {
    root?: object;
    chats?: ReadonlyArray<OrchestrationThreadShell>;
    providers?: ReadonlyArray<ServerProvider>;
    last?: string;
  } = {},
) => {
  const sent: Array<OrchestrationCommand> = [];
  const messages: Array<{ id: string; role: string; text: string }> = [
    { id: "m1", role: "assistant", text: o.last ?? "Half of them are done." },
  ];
  const chats = [shellOf(ROOT, { handler, ...o.root }), ...(o.chats ?? [])];
  const find = (id: ThreadId) => Option.fromNullishOr(chats.find((chat) => chat.id === id));
  const host = makeBotHandedHost({
    engine: {
      dispatch: (command) =>
        Effect.sync(() => {
          sent.push(command);
          if (command.type === "thread.turn.start") {
            messages.push({ id: command.message.messageId, role: "user", text: "go on" });
          }
          return { sequence: sent.length };
        }),
    },
    projections: {
      getThreadShellById: (id) => Effect.succeed(find(id)),
      getThreadDetailById: (id) =>
        Effect.succeed(
          Option.map(
            find(id),
            (chat) => ({ ...chat, messages, activities: [], checkpoints: [] }) as never,
          ),
        ),
    },
    providers: Effect.succeed(o.providers ?? BOTH),
    nowMs: () => Date.parse(NOW),
  });
  const ask = (answers: object = {}, correlation = "move-1", queue = false) =>
    Effect.runPromise(
      host.reply(
        ROOT,
        {
          bot_id: "shop",
          action: "send_message",
          text: "Go on from there.",
          correlation_id: correlation,
          answers: {
            move_source: "aisrc_claude",
            move_harness: "claude",
            move_model: "opus",
            move_effort: "high",
            ...answers,
          },
        },
        { queue },
      ),
    );
  return { sent, ask };
};

describe("the bot sends a chat on with another subscription", () => {
  it("the same chat goes on with Claude, and stays with it", async () => {
    const { sent, ask } = stand();
    expect((await ask()).status).toBe(200);
    const selection = {
      instanceId: "claudeAgent",
      model: "claude-opus-5-6",
      options: [{ id: "effort", value: "high" }],
    };
    expect(sent).toMatchObject([
      {
        type: "thread.turn.start",
        threadId: ROOT,
        message: { text: "Go on from there." },
        modelSelection: selection,
        // What it may do there is what it might before.
        runtimeMode: "approval-required",
      },
      { type: "thread.meta.update", threadId: ROOT, modelSelection: selection },
    ]);
  });

  it("asked twice, it is moved once", async () => {
    const { sent, ask } = stand();
    await ask();
    expect((await ask()).status).toBe(200);
    expect(sent.filter((command) => command.type === "thread.turn.start")).toHaveLength(1);
  });

  it("Claude Code says it as its last answer: that is a limit too", async () => {
    const root = {
      session: {
        status: "ready",
        providerName: "claudeAgent",
        providerInstanceId: "claudeAgent",
        activeTurnId: null,
        lastError: null,
      },
    };
    const { sent, ask } = stand({ root, last: "You've hit your limit · resets 3pm" });
    expect((await ask({ move_harness: "codex", move_model: "gpt-6.3" })).status).toBe(200);
    expect(sent[0]).toMatchObject({
      modelSelection: {
        instanceId: "codex",
        model: "gpt-6.3",
        options: [{ id: "reasoningEffort", value: "high" }],
      },
    });
  });

  it("a chat it has started is moved, the led one is left alone", async () => {
    const { sent, ask } = stand({ chats: [child()] });
    expect((await ask({ move_chat: CHILD })).body).toMatchObject({ thread_id: CHILD });
    expect(sent.map((command) => "threadId" in command && command.threadId)).toEqual([
      CHILD,
      CHILD,
    ]);
  });

  const GRANDCHILD = ThreadId.make("grandchild");
  const grandchild = shellOf(GRANDCHILD, { spawnedByThreadId: CHILD, controller: "agent" });

  it("also one that such a chat has started", async () => {
    const { ask } = stand({ chats: [child(), grandchild] });
    expect((await ask({ move_chat: GRANDCHILD })).status).toBe(200);
  });

  const running = {
    session: {
      status: "running",
      providerName: "codex",
      providerInstanceId: "codex",
      activeTurnId: TurnId.make("turn-5"),
      lastError: null,
    },
    latestTurn: { turnId: TurnId.make("turn-5"), state: "running" },
  };

  it("one that works again is left alone", async () => {
    const { sent, ask } = stand({ root: running });
    expect(await ask()).toMatchObject({ status: 409, body: { error: "target_busy" } });
    expect(sent).toEqual([]);
  });

  for (const [name, options, answers] of [
    ["nobody else is signed in here", { providers: [provider("codex")] }, {}],
    ["the other one is signed out", claudeBy({ status: "unauthenticated" }), {}],
    ["the other one runs on paid Uno AI", claudeBy({ status: "authenticated", type: "unoAi" }), {}],
    [
      "the other one is paid for by a key",
      claudeBy({ status: "authenticated", type: "apiKey" }),
      {},
    ],
    ["nobody can say who pays for the other one", claudeBy({ status: "authenticated" }), {}],
    ["it is the one that is at its limit", {}, { move_harness: "codex", move_model: "gpt-6.3" }],
    ["nobody knows such an agent", {}, { move_harness: "somebody" }],
    [
      "it does not stand at a limit any more",
      { root: { session: { ...shellOf(ROOT).session, lastError: null } } },
      {},
    ],
    ["that chat is not one it has started", { chats: [shellOf(CHILD)] }, { move_chat: CHILD }],
    [
      "the person writes in that chat themselves",
      { chats: [child({ controller: "human" })] },
      { move_chat: CHILD },
    ],
    ["that chat has its own leader", { chats: [child({ handler })] }, { move_chat: CHILD }],
    [
      "that chat is closed to agents",
      { chats: [child({ agentsClosedAt: NOW })] },
      { move_chat: CHILD },
    ],
    [
      "that chat asks something",
      { chats: [child({ hasPendingApprovals: true })] },
      { move_chat: CHILD },
    ],
    [
      "the chat between them is closed to agents",
      { chats: [child({ agentsClosedAt: NOW }), grandchild] },
      { move_chat: GRANDCHILD },
    ],
    [
      "another bot leads the chat between them, and the person writes there now",
      { chats: [child({ handler: { ...handler, botId: "b", pausedByHuman: true } }), grandchild] },
      { move_chat: GRANDCHILD },
    ],
    [
      "the person has taken the chat between them",
      { chats: [child({ controller: "human" }), grandchild] },
      { move_chat: GRANDCHILD },
    ],
    ["there is no such chat", {}, { move_chat: "gone" }],
  ] as const) {
    it(`stays when ${name}`, async () => {
      const { sent, ask } = stand(options as never);
      expect(await ask(answers)).toMatchObject({ status: 409, body: { error: "cannot_move" } });
      expect(sent).toEqual([]);
    });
  }

  it("the person has taken the chat over: not moved", async () => {
    const { sent, ask } = stand({ root: { handler: { ...handler, pausedByHuman: true } } });
    expect(await ask()).toMatchObject({ status: 409, body: { error: "paused_by_human" } });
    expect(sent).toEqual([]);
  });

  it("from the queue of a Mac: that it stayed is kept for the bot, for this stop only", async () => {
    const { ask } = stand({ chats: [child()], providers: [provider("codex")] });
    await ask({ move_chat: CHILD });
    expect(couldNotMove(CHILD, "turn-4")).toBe(false);
    await ask({ move_chat: CHILD }, "move-2", true);
    expect([couldNotMove(CHILD, "turn-4"), couldNotMove(CHILD, "turn-6")]).toEqual([true, false]);
  });
});

describe("who can take a chat", () => {
  it("an ordinary answer asks for no move", () => {
    expect([
      moveAsked(undefined),
      moveAsked({ q1: "yes" }),
      moveAsked({ move_harness: " " }),
    ]).toEqual([null, null, null]);
  });

  it("no model named: the strongest it has; the bot's two names of Antigravity", () => {
    const move = { model: undefined, effort: undefined, chat: undefined };
    expect(selectionForMove({ ...move, harness: "codex" }, BOTH)?.model).toBe("gpt-6.3");
    const agy = provider("antigravity", {
      auth: { status: "authenticated", type: "google-keyring" },
    });
    for (const harness of ["antigravity", "gemini"]) {
      expect(selectionForMove({ ...move, harness, model: "neon" }, [agy])?.instanceId).toBe(
        "antigravity",
      );
    }
  });

  it("another account of the same maker is nobody else", () => {
    const second = provider("codex", { instanceId: "codex_account_2" });
    expect(canGoElsewhere("codex", [BOTH[0]!, second])).toBe(false);
    expect(canGoElsewhere("codex", BOTH)).toBe(true);
  });
});

describe("who pays for an agent", () => {
  const paid = (driver: string, type: string) =>
    canGoElsewhere("grok", [provider(driver, { auth: { status: "authenticated", type } })]);

  it("only a subscription may take a chat", () => {
    expect([
      paid("codex", "chatgpt"),
      paid("claudeAgent", "pro"),
      paid("antigravity", "google-file"),
      paid("gemini", "oauth-personal"),
    ]).toEqual([true, true, true, true]);
    expect([
      paid("codex", "apiKey"),
      paid("codex", "amazonBedrock"),
      paid("claudeAgent", "apiKey"),
      paid("antigravity", "gemini-api-key"),
      paid("antigravity", "agent-platform"),
      paid("gemini", "vertex-ai"),
    ]).toEqual([false, false, false, false, false, false]);
  });
});

describe("whose choice the model of a chat is", () => {
  const row = (model: string, origin?: object, options?: object) => ({
    payload: JSON.stringify({ modelSelection: { instanceId: "x", model, ...options } }),
    metadata: JSON.stringify(origin === undefined ? {} : { origin }),
  });
  const renamed = { payload: JSON.stringify({ title: "Photos" }), metadata: "{}" };
  const bot = { kind: "system", component: "bot-handed" };

  it.each([
    ["it began with what is theirs by default", [row("a"), renamed], false],
    ["they began it with another one", [row("b"), renamed], true],
    ["an agent began it with another one", [row("b", { kind: "agent" })], false],
    ["nothing is written of how it began", [renamed], true],
    ["they changed it", [row("a"), row("b")], true],
    ["they changed it in Telegram", [row("a"), row("b", { kind: "connector" })], true],
    ["only how long it thinks", [row("a"), row("a", undefined, { options: [1] })], false],
    ["the bot moved it since", [row("a"), row("b"), row("c", bot)], false],
    ["they changed it after the bot", [row("a"), row("b", bot), row("a")], true],
  ])("%s", (_name, rows, expected) => {
    expect(chosenByPerson(rows, ({ model }) => model === "a")).toBe(expected);
  });

  it("theirs by default: the project's own, else the computer's; nothing set is not known", () => {
    const settings = (model: string | null, own?: string) =>
      ({
        defaultModelSelection: model === null ? null : { instanceId: "claudeAgent", model },
        projectSettingsOverrides:
          own === undefined
            ? {}
            : { shop: { defaultModelSelection: { instanceId: "codex", model: own } } },
      }) as unknown as ServerSettings;
    const opus = { instanceId: "claudeAgent", model: "claude-opus-5-6" };
    const codex = { instanceId: "codex", model: "gpt-6.3" };
    expect(usualModel(settings("opus"), "shop", BOTH)(opus)).toBe(true);
    expect(usualModel(settings("opus"), "shop", BOTH)(codex)).toBe(false);
    expect(usualModel(settings("opus", "gpt-6.3"), "shop", BOTH)(codex)).toBe(true);
    expect(usualModel(settings("opus", "gpt-6.3"), "shop", BOTH)(opus)).toBe(false);
    expect(usualModel(settings(null), "shop", BOTH)(opus)).toBe(false);
  });
});
